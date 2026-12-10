#!/usr/bin/env bash
# Loads the four official sample dossiers into the running app and analyses them (idempotent).
set -euo pipefail
cd "$(dirname "$0")/../.."
if [[ -z "${ADMIN_PASSWORD:-}" ]]; then
  read -rsp "Password for ${ADMIN_EMAIL:-admin@vericlaim.example}: " ADMIN_PASSWORD
  printf '\n'
fi
export ADMIN_PASSWORD
exec node scripts/ops/load-samples.mjs
