#!/usr/bin/env bash
# make test-e2e: the eight authenticated HTTP and database suites (scripts/ops/http-regression.sh)
# against a production build in mock mode, on resources created for this run only: a PostgreSQL
# container without a named volume on a random loopback port, a temporary evidence folder and
# generated secrets. The root .env is not read (VERICLAIM_ENV_FILE is empty), so a developer's
# database, storage or credentials cannot be touched. Everything is removed on exit.
source "$(dirname "$0")/lib.sh"
require_docker
[[ -x apps/web/node_modules/.bin/next ]] || die "Web dependencies are missing. Run: make install-web"

run_id=$(openssl rand -hex 4 2> /dev/null || printf '%s' "$RANDOM$RANDOM")
container="vericlaim-test-$run_id"
temp=$(mktemp -d)
chmod 700 "$temp"
server_pid=''
cleanup() {
  [[ -n $server_pid ]] && { kill "$server_pid" 2> /dev/null || true; wait "$server_pid" 2> /dev/null || true; }
  docker rm -f -v "$container" > /dev/null 2>&1 || true
  rm -rf -- "$temp"
}
trap cleanup EXIT

port_free() { ! (exec 3<> "/dev/tcp/127.0.0.1/$1") 2> /dev/null; }
pick_port() { local p; for _ in $(seq 50); do p=$((20000 + RANDOM % 20000)); port_free "$p" && { printf '%s' "$p"; return; }; done; die "No free port"; }

db_port=$(pick_port)
web_port=${TEST_WEB_PORT:-$(pick_port)}
db_password=$(openssl rand -hex 16)

export VERICLAIM_ENV_FILE=''
export DATABASE_URL="postgresql://vericlaim_test:$db_password@127.0.0.1:$db_port/vericlaim_test?schema=public"
export AUTH_SECRET DEV_ADMIN_PASSWORD
AUTH_SECRET=$(openssl rand -hex 32)
DEV_ADMIN_PASSWORD=$(openssl rand -hex 24)
export FILE_STORAGE_ROOT="$temp/files" AI_ENGINE_MODE=mock AI_ENGINE_URL='' AI_ENGINE_TOKEN=''
export AUTH_URL="http://127.0.0.1:$web_port" AUTH_TRUST_HOST=true CLAIMS_TEST_URL="http://127.0.0.1:$web_port"
export VERICLAIM_DEV_SEED=true ADMIN_EMAIL=admin@vericlaim.example ADMIN_PASSWORD=''
mkdir -m 700 "$FILE_STORAGE_ROOT"

step "Disposable PostgreSQL 17 ($container, 127.0.0.1:$db_port)"
docker run -d --rm --name "$container" -e POSTGRES_USER=vericlaim_test -e POSTGRES_DB=vericlaim_test \
  -e POSTGRES_PASSWORD="$db_password" -p "127.0.0.1:$db_port:5432" postgres:17-alpine > /dev/null
for _ in $(seq 60); do docker exec "$container" pg_isready -h 127.0.0.1 -U vericlaim_test -d vericlaim_test > /dev/null 2>&1 && break; sleep 1; done

cd apps/web || exit 1
step "Schema, migrations and test seed"
./node_modules/.bin/prisma validate
./node_modules/.bin/prisma generate > /dev/null
./node_modules/.bin/prisma migrate deploy
node prisma/seed.mts
node prisma/seed-dev-users.mts

step "Production build (mock mode)"
npm run build > "$temp/build.log" 2>&1 || { tail -40 "$temp/build.log"; die "next build failed"; }
ok "built"

step "Test server on 127.0.0.1:$web_port"
./node_modules/.bin/next start --hostname 127.0.0.1 --port "$web_port" > "$temp/server.log" 2>&1 &
server_pid=$!
for _ in $(seq 60); do
  curl -fsS -o /dev/null "$CLAIMS_TEST_URL/api/health/ready" 2> /dev/null && break
  kill -0 "$server_pid" 2> /dev/null || { cat "$temp/server.log"; die "the test server stopped"; }
  sleep 1
done
curl -fsS -o /dev/null "$CLAIMS_TEST_URL/api/health/ready" || { tail -40 "$temp/server.log"; die "the test server is not ready"; }
ok "ready"

step "HTTP and database suites (mock engine: workflow checks, not AI accuracy)"
bash ../../scripts/ops/http-regression.sh
echo
ok "All eight suites passed. The disposable database, storage and server are removed now."
