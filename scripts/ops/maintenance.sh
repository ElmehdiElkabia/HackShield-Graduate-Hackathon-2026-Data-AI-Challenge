#!/usr/bin/env bash
# make backup / make restore / make clean. Reuses scripts/ops/backup.sh and restore.sh.
source "$(dirname "$0")/lib.sh"

# backup: web is the only writer; backup.sh refuses to run while it is up, so stop it for the
# few seconds of the dump and start it again afterwards, even when the backup fails.
backup() {
  require_env
  require_docker
  [[ $(service_state postgres) == running ]] || die "PostgreSQL is not running. Start the stack (make up or make mock) first."
  local destination=${BACKUP_DIR:-$ROOT/backups}
  if [[ $(service_state web) == running ]]; then
    step "Stopping web for a consistent backup (it restarts right after)"
    compose_all stop web
    # start (not up): the same container and settings, so a mock stack stays mock.
    trap 'step "Starting web again"; docker compose --profile live start web' EXIT
  fi
  step "Backing up the database and the private evidence files to $destination"
  bash scripts/ops/backup.sh "$destination"
  note "The archive holds credential hashes and private uploads: keep it private. Verify it with: (cd <dir> && sha256sum -c SHA256SUMS)"
}

# restore: never touches the running project. The backup goes into a new, empty Compose project
# (vericlaim-restore-<time>) on another port, after an explicit confirmation.
restore() {
  require_env
  require_docker
  local archive=${BACKUP-} project answer port=${RESTORE_WEB_PORT:-13002}
  if [[ -z $archive ]]; then
    local available=() dir
    for dir in "$ROOT"/backups/vericlaim-*/; do [[ -d $dir ]] && available+=("backups/$(basename "$dir")"); done
    die "Choose a backup: make restore BACKUP=<dir>. Available: ${available[*]:-none (make backup creates one)}"
  fi
  [[ -f $archive/SHA256SUMS && -f $archive/postgres.dump && -f $archive/evidence.tar.gz ]] || die "$archive is not a VeriClaim backup (made by make backup)"
  project="vericlaim-restore-$(date -u +%Y%m%d%H%M%S)"
  step "Restore $archive"
  note "Into the new project $project (its own volumes), served on port $port. The current project and its data are not touched."
  if [[ ${CONFIRM-} != yes ]]; then
    [[ -t 0 ]] || die "Run interactively, or add CONFIRM=yes"
    read -rp "  Type 'restore' to continue: " answer
    [[ $answer == restore ]] || die "Cancelled."
  fi
  export COMPOSE_PROJECT_NAME=$project WEB_PORT=$port AUTH_URL="http://localhost:$port"
  COMPOSE_PROFILES='' docker compose build web migrations
  bash scripts/ops/restore.sh "$archive" --restore-into-empty-project
  COMPOSE_PROFILES='' docker compose run --rm migrations ./node_modules/.bin/prisma migrate deploy
  COMPOSE_PROFILES='' AI_ENGINE_MODE=mock docker compose up -d --wait web
  ok "Restored copy running at http://localhost:$port in mock mode (sign in with the restored accounts)."
  note "Stop it: COMPOSE_PROJECT_NAME=$project docker compose down   (its volumes stay until you remove them yourself)"
}

# clean: build caches only. Never node_modules, .venv, model weights, backups, volumes or data.
clean() {
  local dry=${DRY_RUN:-0} path found=0
  local -a targets=(apps/web/.next apps/web/tsconfig.tsbuildinfo apps/agents/.pytest_cache)
  while IFS= read -r -d '' path; do targets+=("${path#./}"); done < <(find apps/agents scripts -name __pycache__ -type d -not -path '*/.venv/*' -print0 2> /dev/null)
  step "$([[ $dry == 1 ]] && echo 'Would remove (dry run)' || echo 'Removing') temporary build artifacts"
  for path in "${targets[@]}"; do
    [[ -e $path ]] || continue
    found=1
    if [[ $dry == 1 ]]; then note "$path"; else rm -rf -- "$path"; ok "$path"; fi
  done
  ((found)) || ok "nothing to clean"
  note "Kept: dependencies, the vision model, backups, Docker images and every volume (claims, evidence, results)."
}

case "${1-}" in
  backup) backup ;;
  restore) restore ;;
  clean) clean ;;
  *) die "Usage: $0 backup|restore|clean" ;;
esac
