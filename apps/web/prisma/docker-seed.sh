#!/bin/sh
# Container start-up for the migrations service: apply migrations, then (unless VERICLAIM_AUTO_SEED=false)
# run every seeder. All seeders are idempotent, so this is safe on every start.
#   1. policy catalog            prisma/seed.mts
#   2. designated administrator  prisma/seed-dev-users.mts --deployment
#      password: ADMIN_PASSWORD from the root .env (Compose passes it), else DEV_ADMIN_PASSWORD; skipped when neither is set
#   3. demo claim with history   prisma/seed-evaluation.mts
# The password is passed through the environment only; it is never printed or written to disk.
set -eu

./node_modules/.bin/prisma migrate deploy

if [ "${VERICLAIM_AUTO_SEED:-true}" = "false" ]; then
  echo "VERICLAIM_AUTO_SEED=false: seeders skipped."
  exit 0
fi

node prisma/seed.mts

ADMIN_PASSWORD="${ADMIN_PASSWORD:-${DEV_ADMIN_PASSWORD:-}}"
if [ -n "$ADMIN_PASSWORD" ]; then
  ADMIN_PASSWORD="$ADMIN_PASSWORD" node prisma/seed-dev-users.mts --deployment
else
  echo "No ADMIN_PASSWORD or DEV_ADMIN_PASSWORD: administrator seed skipped (set ADMIN_PASSWORD in the root .env with make setup, then make seed)."
fi
unset ADMIN_PASSWORD DEV_ADMIN_PASSWORD

node prisma/seed-evaluation.mts
