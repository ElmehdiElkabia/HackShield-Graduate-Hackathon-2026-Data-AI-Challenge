#!/usr/bin/env bash
# Host-side development with hot reload, configured by the root .env only.
#   dev     PostgreSQL in Docker on 127.0.0.1:POSTGRES_PORT, migrations and seeders, then FastAPI
#           (live mode) and Next.js on the host until Ctrl+C.
#   web     Next.js only.   agents  FastAPI only.
# The vision model on the host needs llama-server: apps/agents/scripts/start_model.sh.
source "$(dirname "$0")/lib.sh"

port_open() { (exec 3<> "/dev/tcp/$1/$2") 2> /dev/null; }
url_port() { local p=${1##*:}; p=${p%%/*}; [[ $p =~ ^[0-9]+$ ]] && printf '%s' "$p" || printf '%s' "$2"; }

check_legacy() {
  local file found=()
  for file in apps/web/.env apps/web/.env.local apps/web/.env.development apps/web/.env.development.local; do
    [[ -f $file ]] && found+=("$file")
  done
  ((${#found[@]} == 0)) || die "Next.js reads ${found[*]} before the root .env, so it would override it. Run make setup (it copies their values), check .env, then move them out of apps/web."
}

check_web() {
  [[ -x apps/web/node_modules/.bin/next ]] || die "Web dependencies are missing. Run: make install-web"
  check_legacy
  local host port
  host=$(env_get WEB_BIND_HOST 127.0.0.1) port=$(env_get WEB_PORT 3000)
  [[ $host == 0.0.0.0 ]] && host=127.0.0.1
  if port_open "$host" "$port"; then
    [[ $(service_state web) == running ]] && die "The Docker web container uses port $port. Stop the stack with make down (data is kept), or set WEB_PORT."
    die "Port $port is already in use on $host. Stop that process or set WEB_PORT."
  fi
}

run_web() {
  local host port
  host=$(env_get WEB_BIND_HOST 127.0.0.1) port=$(env_get WEB_PORT 3000)
  step "Next.js on http://$host:$port (AI_ENGINE_MODE=$(env_get AI_ENGINE_MODE unset))"
  [[ $(env_get AUTH_URL) == *":$port"* ]] || warn "AUTH_URL ($(env_get AUTH_URL)) does not use port $port: sign-in redirects may go elsewhere"
  cd apps/web || exit 1
  exec ./node_modules/.bin/next dev --hostname "$host" --port "$port"
}

agents_cmd() {
  [[ -x apps/agents/.venv/bin/python ]] || die "Agents dependencies are missing. Run: make install-agents"
  local port
  port=$(url_port "$(env_get AI_ENGINE_URL http://127.0.0.1:8000)" 8000)
  if port_open 127.0.0.1 "$port"; then die "Port $port is already in use (another FastAPI?). Stop it or change AI_ENGINE_URL."; fi
  if port_open 127.0.0.1 "$(url_port "$(env_get LLM_BASE_URL http://127.0.0.1:8080/v1)" 8080)"; then
    ok "A vision model answers at $(env_get LLM_BASE_URL http://127.0.0.1:8080/v1)"
  else
    warn "No vision model at $(env_get LLM_BASE_URL http://127.0.0.1:8080/v1): photos will be reported unreadable (start apps/agents/scripts/start_model.sh)"
  fi
  step "FastAPI agents on http://127.0.0.1:$port (reload on change)"
  AGENTS_CMD=(apps/agents/.venv/bin/python -m uvicorn app.main:app --app-dir apps/agents --reload --reload-dir apps/agents/app --host 127.0.0.1 --port "$port")
}

dev() {
  require_env
  require_docker
  check_web
  [[ $(env_get AI_ENGINE_MODE) == live ]] && agents_cmd

  step "PostgreSQL (Docker) on 127.0.0.1:$(env_get POSTGRES_PORT 5432)"
  docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d --wait postgres
  step "Migrations and seeders (policies, administrator)"
  (
    cd apps/web || exit 1
    ./node_modules/.bin/prisma migrate deploy
    node prisma/seed.mts
    node prisma/seed-dev-users.mts --deployment
  )

  if [[ -n ${AGENTS_CMD-} ]]; then
    "${AGENTS_CMD[@]}" &
    agents_pid=$!
    trap 'kill "$agents_pid" 2> /dev/null || true; wait "$agents_pid" 2> /dev/null || true' EXIT
    for _ in $(seq 30); do port_open 127.0.0.1 "$(url_port "$(env_get AI_ENGINE_URL)" 8000)" && break; sleep 1; done
  else
    note "AI_ENGINE_MODE=$(env_get AI_ENGINE_MODE): FastAPI not started (results are labelled Mock)"
  fi
  run_web_child
}

# Like run_web, but as a child so the EXIT trap can stop FastAPI when Next.js ends.
run_web_child() {
  local status=0
  (run_web) || status=$?
  return "$status"
}

case "${1-}" in
  dev) dev ;;
  web)
    require_env
    check_web
    port_open 127.0.0.1 "$(env_get POSTGRES_PORT 5432)" || warn "Nothing listens on 127.0.0.1:$(env_get POSTGRES_PORT 5432): make dev starts PostgreSQL"
    run_web
    ;;
  agents)
    require_env
    agents_cmd
    exec "${AGENTS_CMD[@]}"
    ;;
  *) die "Usage: $0 dev|web|agents" ;;
esac
