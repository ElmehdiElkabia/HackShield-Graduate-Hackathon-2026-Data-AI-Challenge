#!/bin/sh
set -eu

if [ -z "${DATABASE_URL:-}" ]; then
  DATABASE_URL=$(node --input-type=module -e '
    const { POSTGRES_USER, POSTGRES_PASSWORD, POSTGRES_DB } = process.env;
    if (!POSTGRES_USER || !POSTGRES_PASSWORD || !POSTGRES_DB) {
      console.error("Set DATABASE_URL or supply POSTGRES_USER, POSTGRES_PASSWORD and POSTGRES_DB.");
      process.exit(1);
    }
    const encode = encodeURIComponent;
    process.stdout.write("postgresql://" + encode(POSTGRES_USER) + ":" + encode(POSTGRES_PASSWORD) +
      "@postgres:5432/" + encode(POSTGRES_DB) + "?schema=public");
  ')
  export DATABASE_URL
fi

exec "$@"
