#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../../apps/web"
for suite in auth claims claim-management files analysis review evaluation security; do
  npm run "test:$suite-db"
done
