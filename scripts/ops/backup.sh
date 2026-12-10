#!/usr/bin/env bash
set -euo pipefail
umask 077
repository=$(cd "$(dirname "$0")/../.." && pwd)
destination=${1:-"$repository/backups"}
mkdir -p "$destination"
destination=$(cd "$destination" && pwd)
cd "$repository"

running_web=$(docker compose ps --status running -q web)
if [[ -n "$running_web" ]]; then
  echo 'Stop web and any other writers before taking the backup.' >&2
  exit 1
fi
stamp=$(date -u +%Y%m%dT%H%M%SZ)
archive=$(mktemp -d "$destination/vericlaim-$stamp-XXXX")
docker compose exec -T postgres sh -ec 'pg_dump --format=custom --no-owner --no-privileges --username "$POSTGRES_USER" "$POSTGRES_DB"' > "$archive/postgres.dump"
docker compose run --rm --no-deps -T --entrypoint tar migrations -C /var/lib/vericlaim/files -czf - . > "$archive/evidence.tar.gz"
printf 'format=vericlaim-backup-v1\ncreated_at_utc=%s\n' "$stamp" > "$archive/manifest.txt"
(cd "$archive" && sha256sum postgres.dump evidence.tar.gz manifest.txt > SHA256SUMS)
printf 'Backup created at %s\n' "$archive"
