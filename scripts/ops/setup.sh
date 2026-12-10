#!/usr/bin/env bash
# make setup / make install-web / make install-agents.
#
# setup prepares the root .env and the local folders. It is idempotent: it never changes a value
# that is already set (one documented exception below), only fills empty secrets, and never prints
# a secret. It does not start, stop or delete anything.
source "$(dirname "$0")/lib.sh"

secret() { # secret BYTES: URL-safe random text (base64url without padding).
  if command -v openssl > /dev/null; then
    openssl rand -base64 "$1" | tr -d '\n=' | tr '+/' '-_'
  else
    head -c "$1" /dev/urandom | base64 | tr -d '\n=' | tr '+/' '-_'
  fi
}

# set_value KEY VALUE: replaces the last "KEY=" line of .env (or appends one). The value travels
# through the environment, so awk never interprets it.
set_value() {
  local tmp
  tmp=$(mktemp "$ROOT/.env.XXXXXX")
  KEY=$1 VALUE=$2 awk '
    { lines[NR] = $0; if ($0 ~ "^[[:space:]]*(export[[:space:]]+)?" ENVIRON["KEY"] "[[:space:]]*=") last = NR }
    END {
      for (i = 1; i <= NR; i++) print (i == last ? ENVIRON["KEY"] "=" ENVIRON["VALUE"] : lines[i])
      if (!last) print ENVIRON["KEY"] "=" ENVIRON["VALUE"]
    }' "$ENV_FILE" > "$tmp"
  chmod 600 "$tmp"
  mv "$tmp" "$ENV_FILE"
}
has_key() { grep -Eq "^[[:space:]]*(export[[:space:]]+)?$1[[:space:]]*=" "$ENV_FILE"; }

# legacy_get FILE KEY: a value from an old app-level env file, parsed like env_get.
legacy_get() { ENV_FILE=$1 env_get_file "$2"; }
env_get_file() { local saved=${!1-}; unset "$1"; env_get "$1"; [[ -z $saved ]] || export "$1=$saved"; }

prerequisites() {
  step "Prerequisites"
  local missing=0 version
  if command -v docker > /dev/null && docker compose version > /dev/null 2>&1; then
    version=$(docker compose version --short 2> /dev/null || true)
    ok "Docker Compose ${version:-v2}"
    if docker info > /dev/null 2>&1; then ok "Docker daemon reachable"; else bad "Docker daemon not reachable: start Docker"; missing=1; fi
  else
    bad "Docker with the Compose v2 plugin is required: https://docs.docker.com/get-docker/"; missing=1
  fi
  command -v openssl > /dev/null && ok "openssl" || note "openssl absent: secrets come from /dev/urandom"
  command -v curl > /dev/null && ok "curl" || note "curl absent: make model needs it"
  # Optional: only host-side development, tests and evaluation need these.
  if command -v node > /dev/null; then
    version=$(node -p 'process.versions.node')
    if node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>24||(a===24&&b>=7)?0:1)'; then ok "Node.js $version (host-side web)"
    else warn "Node.js $version: host-side web needs 24.7 or newer (Docker does not)"; fi
  else
    note "Node.js absent: needed only for make dev, make check and make test (not for Docker)"
  fi
  if python=$(agents_python_bin); then ok "Python $("$python" -c 'import platform;print(platform.python_version())') (host-side agents)"
  else note "Python 3.12-3.14 absent: make test-agents and make stress fall back to the agents image"; fi
  command -v llama-server > /dev/null && ok "llama-server (host-side vision model)" || note "llama-server absent: photos on the host need it; Docker brings its own"
  return $missing
}

agents_python_bin() {
  local candidate
  for candidate in python3.14 python3.13 python3.12 python3; do
    command -v "$candidate" > /dev/null || continue
    "$candidate" -c 'import sys; sys.exit(0 if (3, 12) <= sys.version_info[:2] <= (3, 14) else 1)' 2> /dev/null || continue
    command -v "$candidate"; return 0
  done
  return 1
}

# The PostgreSQL volume of this Compose project, if it already exists.
existing_database_volume() {
  local name
  command -v docker > /dev/null && docker info > /dev/null 2>&1 || return 1
  # A placeholder password lets Compose resolve the project name while POSTGRES_PASSWORD is empty.
  name=$(POSTGRES_PASSWORD=unused COMPOSE_PROFILES='' docker compose config --format json 2> /dev/null | sed -n 's/^  "name": *"\([^"]*\)".*/\1/p' | head -n 1)
  [[ -n $name ]] && docker volume inspect "${name}_postgres_data" > /dev/null 2>&1
}

configure_env() {
  step "Root configuration (.env)"
  umask 077
  if [[ ! -f $ENV_FILE ]]; then
    cp .env.example "$ENV_FILE"
    ok "Created .env from .env.example"
  else
    ok "Kept the existing .env"
  fi
  chmod 600 "$ENV_FILE"

  # Settings the template has and this .env lacks are appended with the template's default.
  local key added=() line
  while IFS= read -r line; do
    [[ $line =~ ^([A-Z][A-Z0-9_]*)= ]] || continue
    key=${BASH_REMATCH[1]}
    has_key "$key" && continue
    if ((${#added[@]} == 0)); then printf '\n# Added by make setup on %s (defaults from .env.example)\n' "$(date -u +%Y-%m-%d)" >> "$ENV_FILE"; fi
    printf '%s\n' "$line" >> "$ENV_FILE"
    added+=("$key")
  done < .env.example
  ((${#added[@]} == 0)) && ok "Every documented setting is present" || ok "Added ${#added[@]} missing settings: ${added[*]}"

  # Values from the old per-application files (apps/web/.env.local, apps/web/.env, apps/agents/.env)
  # fill settings that are still empty here. A set root value always wins; a different legacy
  # value is reported by name only.
  local file legacy_key root_key value current
  local -a pairs=(
    DEV_ADMIN_PASSWORD:ADMIN_PASSWORD ADMIN_PASSWORD:ADMIN_PASSWORD AUTH_SECRET:AUTH_SECRET
    ADMIN_EMAIL:ADMIN_EMAIL ADMIN_NAME:ADMIN_NAME FILE_STORAGE_ROOT:FILE_STORAGE_ROOT
    AI_ENGINE_TOKEN:AI_ENGINE_TOKEN AI_ENGINE_SUBMIT_TIMEOUT_MS:AI_ENGINE_SUBMIT_TIMEOUT_MS
    AI_ENGINE_STATUS_TIMEOUT_MS:AI_ENGINE_STATUS_TIMEOUT_MS AI_ENGINE_POLL_INTERVAL_MS:AI_ENGINE_POLL_INTERVAL_MS
    AI_ENGINE_POLL_TIMEOUT_MS:AI_ENGINE_POLL_TIMEOUT_MS LLM_BASE_URL:LLM_BASE_URL LLM_MODEL:LLM_MODEL
    LLM_TIMEOUT_S:LLM_TIMEOUT_S DATA_DIR:DATA_DIR
  )
  for file in apps/web/.env apps/web/.env.local apps/agents/.env; do
    [[ -f $file ]] || continue
    for pair in "${pairs[@]}"; do
      legacy_key=${pair%%:*} root_key=${pair#*:}
      value=$(legacy_get "$ROOT/$file" "$legacy_key")
      [[ -n $value ]] || continue
      current=$(env_get_file "$root_key")
      if [[ -z $current ]]; then
        set_value "$root_key" "$value"
        ok "$root_key taken from $file ($legacy_key)"
      elif [[ $current != "$value" ]]; then
        warn "$root_key differs in $file; the root .env value is kept"
      fi
    done
  done

  # The one rewrite: an AI_ENGINE_URL naming the Compose service is the old Docker-only meaning.
  # Compose now sets that address itself, and the root value is the host address.
  current=$(env_get_file AI_ENGINE_URL)
  if [[ $current =~ ^https?://agents(:|/|$) ]]; then
    set_value AI_ENGINE_URL http://127.0.0.1:8000
    ok "AI_ENGINE_URL: replaced the Docker service address with the host address (Compose sets http://agents:8000 itself)"
  fi

  # Secrets: generated only when empty. A database password is never invented for an existing
  # volume, because the volume keeps the password it was created with.
  if [[ -z $(env_get_file POSTGRES_PASSWORD) ]]; then
    if existing_database_volume; then
      warn "POSTGRES_PASSWORD is empty but a database volume exists: put its password in .env"
    else
      set_value POSTGRES_PASSWORD "$(secret 24)"; ok "Generated POSTGRES_PASSWORD"
    fi
  fi
  [[ -n $(env_get_file AUTH_SECRET) ]] || { set_value AUTH_SECRET "$(secret 48)"; ok "Generated AUTH_SECRET"; }
  [[ -n $(env_get_file ADMIN_PASSWORD) ]] || { set_value ADMIN_PASSWORD "$(secret 18)"; ok "Generated ADMIN_PASSWORD (read it with: grep '^ADMIN_PASSWORD=' .env)"; }

  for key in POSTGRES_PASSWORD AUTH_SECRET ADMIN_PASSWORD; do
    value=$(env_get_file "$key")
    [[ $value =~ ^(change[_-]?me|changeme|password|secret)$ ]] && warn "$key still has a placeholder value: replace it"
  done
  value=$(env_get_file AUTH_SECRET); ((${#value} >= 32)) || warn "AUTH_SECRET is shorter than 32 characters"
  value=$(env_get_file ADMIN_PASSWORD); ((${#value} >= 12)) || warn "ADMIN_PASSWORD is shorter than 12 characters: the administrator will not be created"
  [[ $(env_get_file AI_ENGINE_MODE) =~ ^(live|mock)$ ]] || warn "AI_ENGINE_MODE must be live or mock"
  chmod 600 "$ENV_FILE"

  for file in apps/web/.env apps/web/.env.local apps/agents/.env; do
    [[ -f $file ]] && warn "$file is obsolete (its values are in .env now). Next.js would still read apps/web ones first: remove it once you have checked .env"
  done
  return 0
}

prepare_folders() {
  step "Folders"
  umask 022 # configure_env narrowed it for .env; each folder below sets its own mode
  install -d -m 700 backups && ok "backups/ (private, git-ignored)"
  local dir
  dir=$(model_dir)
  mkdir -p "$dir"
  if ! model_readable; then
    if model_permissions; then ok "Model folder made readable by the vision container"; else warn "$dir is not readable by other users: the vision container (user 10002) cannot load the model"; fi
  fi
  if model_present; then ok "Vision model present in ${dir#"$ROOT"/}"; else note "Vision model not downloaded yet: make model (about 1.6 GB)"; fi
  dir=$(env_get FILE_STORAGE_ROOT "$HOME/.local/share/vericlaim/files")
  install -d -m 700 "$dir" && ok "Host-side evidence storage: $dir (Docker uses the vericlaim_files volume)"
}

validate_compose() {
  step "Docker Compose configuration"
  command -v docker > /dev/null && docker compose version > /dev/null 2>&1 || { note "skipped (no Docker)"; return 0; }
  if compose_all config --quiet; then ok "docker-compose.yml is valid with this .env"; else bad "docker compose config failed"; return 1; fi
}

install_web() {
  command -v npm > /dev/null || die "npm is missing: install Node.js 24.7 or newer"
  step "Web dependencies (apps/web)"
  (cd apps/web && npm ci --no-audit --no-fund && ./node_modules/.bin/prisma generate)
}

install_agents() {
  local python
  python=$(agents_python_bin) || die "Python 3.12, 3.13 or 3.14 is required for apps/agents"
  step "Agents dependencies (apps/agents/.venv, $("$python" --version))"
  [[ -x apps/agents/.venv/bin/python ]] || "$python" -m venv apps/agents/.venv
  apps/agents/.venv/bin/python -m pip install --disable-pip-version-check -q -r apps/agents/requirements.txt
  ok "apps/agents/.venv is ready"
}

case "${1:-setup}" in
  setup)
    status=0
    configure_env
    prepare_folders
    validate_compose || status=1
    prerequisites || status=1
    echo
    if ((status)); then
      printf '%sSetup finished with problems (above).%s The .env is ready; fix the missing prerequisites, then run make setup again.\n' "$Y" "$N"
    else
      printf '%sSetup complete.%s Next: %smake up (live) or make mock (no AI).\n' "$G" "$N" "$(model_present || echo 'make model (vision weights), then ')"
    fi
    exit $status
    ;;
  install-web) install_web ;;
  install-agents) install_agents ;;
  *) die "Usage: $0 [setup|install-web|install-agents]" ;;
esac
