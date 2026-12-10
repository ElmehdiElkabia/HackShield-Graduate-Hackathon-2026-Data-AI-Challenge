#!/usr/bin/env bash
set -euo pipefail
umask 077
cd "$(dirname "$0")/../.."

temp=$(mktemp -d)
suffix=$(openssl rand -hex 5)
primary="vericlaim-smoke-$suffix"
restore="vericlaim-restore-$suffix"
port=${SMOKE_WEB_PORT:-13001}
export COMPOSE_PROJECT_NAME="$primary"
export COMPOSE_ENV_FILES="$temp/compose.env"
export POSTGRES_USER=vericlaim_smoke POSTGRES_DB=vericlaim_smoke
export POSTGRES_PASSWORD="$(openssl rand -hex 24)"
export ADMIN_PASSWORD="$(openssl rand -hex 24)" ADMIN_EMAIL=admin@vericlaim.example
export AUTH_SECRET="$(openssl rand -hex 32)"
export AI_ENGINE_MODE=mock AI_ENGINE_URL= AI_ENGINE_TOKEN=
export WEB_PORT="$port" WEB_BIND_HOST=127.0.0.1
export CLAIMS_TEST_URL="http://127.0.0.1:$port" AUTH_URL="http://127.0.0.1:$port"
unset DATABASE_URL # Exercise Compose URL derivation with a fresh root configuration.
export VERICLAIM_WEB_IMAGE="vericlaim-smoke-web:$suffix" VERICLAIM_RELEASE_IMAGE="vericlaim-smoke-release:$suffix"
# Prevent Compose from reading a developer's normal .env.
touch "$COMPOSE_ENV_FILES"
finish() {
  local code=$?
  if (( code != 0 )); then
    COMPOSE_PROJECT_NAME="$primary" docker compose logs --tail=35 web migrations >&2 || true
    COMPOSE_PROJECT_NAME="$restore" docker compose logs --tail=35 web migrations >&2 || true
  fi
  for project in "$primary" "$restore"; do
    # Fresh project names and credentials above are scoped to this smoke run.
    COMPOSE_PROJECT_NAME="$project" docker compose down >/dev/null 2>&1 || true
  done
  if [[ "${1:-}" == --ci ]]; then
    docker volume rm "${primary}_postgres_data" "${primary}_vericlaim_files" "${restore}_postgres_data" "${restore}_vericlaim_files" >/dev/null 2>&1 || true
    rm -rf -- "$temp"
  else
    printf 'Stopped the isolated smoke projects. Volumes and backup retained. Backup directory %s\n' "$temp/backups"
    # The env file is empty, and the assertion state contains no session cookies or credentials.
  fi
  return "$code"
}
trap 'finish "${1:-}"' EXIT

docker compose config --quiet
docker compose -f docker-compose.yml -f docker-compose.dev.yml config --quiet
docker compose -f docker-compose.yml -f docker-compose.ai.yml config --quiet
docker compose build web migrations
docker compose up -d --wait postgres
docker compose run --rm migrations
docker compose run --rm migrations ./node_modules/.bin/prisma migrate status
docker compose run --rm migrations node prisma/seed.mts
bash scripts/ops/seed-admin.sh
bash scripts/ops/seed-admin.sh
docker compose up -d --wait web
docker compose exec -T web sh -ec 'test "$(id -u)" != 0; test -z "$(find /app -name .env -o -name .env.local -o -name .env.production)"; test "$(stat -c %a /var/lib/vericlaim/files)" = 700'
node scripts/ops/container-smoke.mjs create "$temp/state.json"

# Simulate an abandoned runner with one previously persisted result and one unfinished case.
# The test deliberately avoids interrupting a real in-flight AI request.
benchmark=$(node -p 'JSON.parse(require("node:fs").readFileSync(process.argv[1])).benchmarkId' "$temp/state.json")
interrupted=$(docker compose exec -T postgres sh -ec 'psql -XqAt -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v source="$1"' sh "$benchmark" <<'SQL'
INSERT INTO "BenchmarkRun" (id, "datasetId", status, provenance, "engineMode", "engineConfig", "caseIds", concurrency, "startedById", "heartbeatAt")
SELECT gen_random_uuid(), "datasetId", 'RUNNING', provenance, "engineMode", "engineConfig",
       ARRAY['CLM-SYN-001', 'CLM-SYN-002'], concurrency, "startedById", now()
FROM "BenchmarkRun" WHERE id = :'source' RETURNING id \gset
INSERT INTO "BenchmarkCaseResult" (id, "benchmarkRunId", "caseId", status, "claimId", "claimReference", "analysisRunId", expected, outcome)
SELECT gen_random_uuid(), :'id', "caseId", status, "claimId", "claimReference", "analysisRunId", expected, outcome
FROM "BenchmarkCaseResult" WHERE "benchmarkRunId" = :'source' AND "caseId" = 'CLM-SYN-001';
INSERT INTO "BenchmarkCaseResult" (id, "benchmarkRunId", "caseId", status, expected)
SELECT gen_random_uuid(), :'id', "caseId", 'RUNNING', expected
FROM "BenchmarkCaseResult" WHERE "benchmarkRunId" = :'source' AND "caseId" = 'CLM-SYN-002';
SELECT :'id';
SQL
)
docker compose restart web
docker compose up -d --wait web
node scripts/ops/container-smoke.mjs restarted "$temp/state.json" "$interrupted"
docker compose stop web
test_dir=/var/lib/vericlaim/files/claims/11111111-1111-4111-8111-111111111111
orphan="$test_dir/22222222-2222-4222-8222-222222222222"
staged="$orphan.staged-33333333-3333-4333-8333-333333333333"
docker compose run --rm --no-deps -T --entrypoint sh migrations -ec '
  umask 077
  mkdir -p "$1"
  touch -d "9 days ago" "$2" "$3"
  find /var/lib/vericlaim/files/claims -type f -exec touch -d "9 days ago" {} +
' sh "$test_dir" "$orphan" "$staged"
scripts/ops/storage-maintenance.sh --dry-run | tee "$temp/cleanup-preview.log"
grep -F "2 eligible storage objects" "$temp/cleanup-preview.log"
docker compose run --rm --no-deps -T --entrypoint sh migrations -ec 'test -f "$1" && test -f "$2"' sh "$orphan" "$staged"
scripts/ops/storage-maintenance.sh --apply | tee "$temp/cleanup-apply.log"
grep -F "2 removed storage objects" "$temp/cleanup-apply.log"
docker compose run --rm --no-deps -T --entrypoint sh migrations -ec 'test ! -e "$1" && test ! -e "$2"' sh "$orphan" "$staged"
scripts/ops/backup.sh "$temp/backups"
archive=$(find "$temp/backups" -mindepth 1 -maxdepth 1 -type d -print -quit)

export COMPOSE_PROJECT_NAME="$restore"
scripts/ops/restore.sh "$archive" --restore-into-empty-project
docker compose up -d --wait web
node scripts/ops/container-smoke.mjs restored "$temp/state.json" "$interrupted"
