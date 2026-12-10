#!/usr/bin/env bash
# Shared helpers for the Makefile's scripts. Source it: it moves to the repository root.
# The root .env is read with env_get, which parses one key at a time and never executes the file.
set -euo pipefail

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
cd "$ROOT"
ENV_FILE="$ROOT/.env"
MODEL_FILES=(Qwen3VL-2B-Instruct-Q4_K_M.gguf mmproj-Qwen3VL-2B-Instruct-Q8_0.gguf)

if [[ -t 1 && -z ${NO_COLOR-} ]]; then
  B=$'\e[1m' G=$'\e[32m' Y=$'\e[33m' R=$'\e[31m' D=$'\e[2m' N=$'\e[0m'
else
  B='' G='' Y='' R='' D='' N=''
fi
step() { printf '%s==>%s %s\n' "$B" "$N" "$*"; }
ok() { printf '  %s✓%s %s\n' "$G" "$N" "$*"; }
note() { printf '  %s-%s %s\n' "$D" "$N" "$*"; }
warn() { printf '  %s!%s %s\n' "$Y" "$N" "$*" >&2; }
bad() { printf '  %s✗%s %s\n' "$R" "$N" "$*" >&2; }
die() { printf '%sError:%s %s\n' "$R" "$N" "$*" >&2; exit 1; }

# env_get KEY [DEFAULT]: the shell's value if set and non-empty, else the last KEY= line of the
# root .env (quotes removed, inline " # comment" dropped), else DEFAULT.
env_get() {
  local key=$1 default=${2-} line value='' found=''
  if [[ -n ${!key-} ]]; then printf '%s' "${!key}"; return; fi
  if [[ -f $ENV_FILE ]]; then
    while IFS= read -r line || [[ -n $line ]]; do
      [[ $line =~ ^[[:space:]]*(export[[:space:]]+)?${key}[[:space:]]*=(.*)$ ]] || continue
      value=${BASH_REMATCH[2]} found=1
      value=${value#"${value%%[![:space:]]*}"}
      if [[ $value =~ ^\"(.*)\"[[:space:]]*(#.*)?$ || $value =~ ^\'(.*)\'[[:space:]]*(#.*)?$ ]]; then
        value=${BASH_REMATCH[1]}
      else
        value=${value%%[[:space:]]#*}
        value=${value%"${value##*[![:space:]]}"}
      fi
    done < "$ENV_FILE"
  fi
  if [[ -n $found && -n $value ]]; then printf '%s' "$value"; else printf '%s' "$default"; fi
}

require_env() {
  [[ -f $ENV_FILE ]] || die "There is no .env at the repository root. Run: make setup"
  local key missing=()
  for key in POSTGRES_USER POSTGRES_PASSWORD POSTGRES_DB AUTH_SECRET ADMIN_PASSWORD; do
    [[ -n $(env_get "$key") ]] || missing+=("$key")
  done
  ((${#missing[@]} == 0)) || die "Empty in .env: ${missing[*]}. Run: make setup"
}

require_docker() {
  command -v docker > /dev/null || die "Docker is not installed. See https://docs.docker.com/get-docker/"
  docker compose version > /dev/null 2>&1 || die "Docker Compose v2 is missing (the 'docker compose' plugin)."
  docker info > /dev/null 2>&1 || die "The Docker daemon is not reachable. Start Docker, then retry."
}

# The model folder as an absolute path (VISION_MODEL_DIR is relative to the repository root).
model_dir() {
  local dir
  dir=$(env_get VISION_MODEL_DIR ./apps/agents/models)
  [[ $dir == /* ]] || dir="$ROOT/${dir#./}"
  printf '%s' "$dir"
}
model_present() {
  local file dir
  dir=$(model_dir)
  for file in "${MODEL_FILES[@]}"; do [[ -s "$dir/$file" ]] || return 1; done
}
# The vision container runs as another user (10002), so the model folder must be searchable and the
# weights readable by others. model_readable tests that; model_permissions grants it (public weights).
model_readable() {
  local dir
  dir=$(model_dir)
  [[ -d $dir ]] || return 0
  [[ -n $(find "$dir" -maxdepth 0 -perm -005) && -z $(find "$dir" -maxdepth 1 -name '*.gguf' ! -perm -004) ]]
}
model_permissions() {
  model_readable && return 0
  local dir
  dir=$(model_dir)
  chmod a+rx "$dir" 2> /dev/null && find "$dir" -maxdepth 1 -name '*.gguf' -exec chmod a+r {} + 2> /dev/null && model_readable
}

# Compose with the live services visible, for commands that must see every service.
compose_all() { docker compose --profile live "$@"; }
# The state of one service's container: running, exited, ... or empty when it does not exist.
service_state() { compose_all ps -a --format '{{.State}}' "$1" 2> /dev/null | head -n 1 || true; }
service_health() { compose_all ps -a --format '{{.Health}}' "$1" 2> /dev/null | head -n 1 || true; }

# Python for apps/agents: its virtual environment, else the agents image with the repository
# mounted read-only (no network, no root .env). Arguments are passed to python.
agents_python() {
  local venv="$ROOT/apps/agents/.venv/bin/python"
  if [[ -x $venv ]]; then
    (cd "$ROOT/apps/agents" && VERICLAIM_ENV_FILE='' PYTHONDONTWRITEBYTECODE=1 "$venv" "$@")
  elif docker image inspect "${VERICLAIM_AGENTS_IMAGE:-vericlaim-agents:local}" > /dev/null 2>&1; then
    note "No apps/agents/.venv: using the agents image (make install-agents for a local one)."
    docker run --rm --network none -e VERICLAIM_ENV_FILE='' -e PYTHONDONTWRITEBYTECODE=1 \
      -v "$ROOT:/srv:ro" -w /srv/apps/agents "${VERICLAIM_AGENTS_IMAGE:-vericlaim-agents:local}" python "$@"
  else
    die "Python for apps/agents is not installed. Run: make install-agents (or make build)"
  fi
}
