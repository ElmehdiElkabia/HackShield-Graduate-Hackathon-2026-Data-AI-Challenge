#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."

if [[ -z "${ADMIN_PASSWORD:-}" ]]; then
  read -rsp 'Administrator password (at least 12 characters): ' ADMIN_PASSWORD
  printf '\n'
fi
if (( ${#ADMIN_PASSWORD} < 12 )); then
  echo 'Administrator password must be at least 12 characters.' >&2
  exit 1
fi
export ADMIN_PASSWORD ADMIN_EMAIL="${ADMIN_EMAIL:-admin@vericlaim.example}"
exec docker compose run --rm -e ADMIN_EMAIL -e ADMIN_PASSWORD migrations node prisma/seed-dev-users.mts --deployment
