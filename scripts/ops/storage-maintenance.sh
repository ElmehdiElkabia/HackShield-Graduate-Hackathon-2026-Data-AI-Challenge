#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
case "${1:---dry-run}" in
  --dry-run) args=() ;;
  --apply)
    running_web=$(docker compose ps --status running -q web)
    if [[ -n "$running_web" ]]; then
      echo "Stop web before applying cleanup." >&2
      exit 1
    fi
    args=(--apply)
    ;;
  *) echo "Usage: $0 [--dry-run|--apply]" >&2; exit 2 ;;
esac
docker compose run --rm --no-deps -T migrations node prisma/cleanup-storage.mts "${args[@]}"
