#!/usr/bin/env bash
set -euo pipefail
if [[ $# != 2 || "$2" != --restore-into-empty-project || "${COMPOSE_PROJECT_NAME:-}" != vericlaim-restore-* ]]; then
  echo "Set COMPOSE_PROJECT_NAME=vericlaim-restore-<unique-name> and pass <backup-dir> --restore-into-empty-project." >&2
  exit 2
fi
archive=$(cd "$1" && pwd)
(cd "$archive" && sha256sum -c SHA256SUMS)
cd "$(dirname "$0")/../.."
running_web=$(docker compose ps --status running -q web)
if [[ -n "$running_web" ]]; then
  echo 'Stop web before restoring.' >&2
  exit 1
fi
docker compose up -d --wait postgres
empty=$(docker compose exec -T postgres sh -ec 'psql -XAt -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "SELECT count(*) FROM pg_class WHERE relnamespace = (SELECT oid FROM pg_namespace WHERE nspname = '\''public'\'')"')
if [[ "$empty" != 0 ]]; then echo 'Target database has existing objects.' >&2; exit 1; fi
docker compose run --rm --no-deps -T --entrypoint sh migrations -ec 'test -z "$(ls -A /var/lib/vericlaim/files)"'
# Restore only trusted archives created by backup.sh. Keep web stopped until both restores succeed.
docker compose run --rm --no-deps -T --entrypoint tar migrations --no-same-owner --no-same-permissions -C /var/lib/vericlaim/files -xzf - < "$archive/evidence.tar.gz"
docker compose exec -T postgres sh -ec 'pg_restore --no-owner --no-privileges --exit-on-error --single-transaction -U "$POSTGRES_USER" -d "$POSTGRES_DB"' < "$archive/postgres.dump"
echo 'Restore completed. Run the migration service before starting web.'
