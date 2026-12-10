#!/usr/bin/env bash
# The Docker side of the Makefile: up (live), mock, down, health, demo, eval, vision-check, samples.
# Nothing here removes a volume, resets the database or deletes a claim or a result.
source "$(dirname "$0")/lib.sh"

web_url() { env_get AUTH_URL "http://localhost:$(env_get WEB_PORT 3000)"; }

up_live() {
  require_env
  require_docker
  model_present || die "The vision model is not in $(model_dir). Run make model (about 1.6 GB), or make mock to start without AI."
  model_readable || die "The vision container (user 10002) cannot read $(model_dir). Run make setup (it fixes the permissions), or chmod a+rx the folder and a+r the .gguf files."
  step "Starting VeriClaim in live mode: PostgreSQL, migrations, FastAPI agents, vision model, web"
  local status=0
  # Long-running services only: --wait counts an exited one-shot container as a failure, even
  # with exit code 0. Migrations still run first (web depends on their success).
  COMPOSE_PROFILES=live AI_ENGINE_MODE=live docker compose up -d --wait --wait-timeout "${WAIT_TIMEOUT:-900}" \
    postgres web agents vision || status=$?
  if ((status == 0)); then
    step "Official sample dossiers (idempotent: each is loaded and analysed once)"
    compose_all run --rm --no-deps samples || { status=$?; bad "loading the sample dossiers failed (above)"; }
  else
    bad "docker compose up reported a problem (make logs shows the details)"
  fi
  health || status=$?
  return "$status"
}

up_mock() {
  require_env
  require_docker
  # Stop (never remove) the AI services, so nothing can be mistaken for live inference.
  if [[ -n $(compose_all ps -q --status running agents vision 2> /dev/null) ]]; then
    step "Stopping the live AI services (agents, vision); their data is kept"
    compose_all stop agents vision
  fi
  step "Starting VeriClaim in mock mode: PostgreSQL, migrations, web (no FastAPI, no vision model)"
  note "Official sample dossiers are not loaded in mock mode, so they are never analysed by the mock."
  local status=0
  COMPOSE_PROFILES='' AI_ENGINE_MODE=mock docker compose up -d --wait --wait-timeout "${WAIT_TIMEOUT:-600}" web || status=$?
  health || status=$?
  return "$status"
}

down() {
  require_docker
  step "Stopping every VeriClaim service"
  compose_all down
  ok "Containers stopped and removed. Volumes kept: postgres_data, vericlaim_files, agents_photo_cache"
}

# health: one line per service, then the real end-to-end checks and a verdict.
# Exit 0 ready (live multimodal or mock), 1 not ready, 2 live but degraded (vision unavailable).
health() {
  require_docker
  step "Services"
  local service state healthy
  for service in postgres migrations web samples agents vision; do
    state=$(service_state "$service")
    healthy=$(service_health "$service")
    case "$state" in
      running) [[ -z $healthy || $healthy == healthy ]] && ok "$service: running${healthy:+ ($healthy)}" || warn "$service: running ($healthy)" ;;
      exited)
        case "$service" in
          migrations | samples) note "$service: exited (one-shot jobs exit when done)" ;;
          *) note "$service: stopped (live mode only; make up starts it)" ;;
        esac
        ;;
      '') note "$service: not created" ;;
      *) warn "$service: $state" ;;
    esac
  done

  step "Checks"
  if [[ $(service_state web) != running ]]; then
    bad "web is not running: start it with make up (live) or make mock"
    return 1
  fi
  local mode engine=0 vision=0 ready=0
  mode=$(compose_all exec -T web printenv AI_ENGINE_MODE 2> /dev/null || true)
  if compose_all exec -T web node -e 'fetch("http://127.0.0.1:3000/api/health/ready",{signal:AbortSignal.timeout(5000)}).then(r=>process.exit(r.ok?0:1),()=>process.exit(1))' 2> /dev/null; then
    ready=1; ok "web ready: database schema and private evidence storage"
  else
    bad "web not ready (make logs SERVICE=web)"
  fi
  if command -v curl > /dev/null && curl -fsS -o /dev/null --max-time 5 "$(web_url)/api/health/live"; then
    ok "web published at $(web_url)"
  else
    warn "$(web_url) did not answer from this machine (check WEB_PORT, WEB_BIND_HOST and AUTH_URL)"
  fi
  if [[ $mode == live ]]; then
    # Docker networking end to end: web -> agents over the private "ai" network, agents -> vision.
    if compose_all exec -T web node -e 'fetch(process.env.AI_ENGINE_URL+"/health",{signal:AbortSignal.timeout(5000)}).then(r=>process.exit(r.ok?0:1),()=>process.exit(1))' 2> /dev/null; then
      engine=1; ok "web reaches the FastAPI engine ($(compose_all exec -T web printenv AI_ENGINE_URL 2> /dev/null))"
    else
      bad "web cannot reach the FastAPI engine"
    fi
    if [[ $(service_state agents) == running ]] && compose_all exec -T agents python -c 'import os,sys,urllib.request as u; sys.exit(0 if u.urlopen(os.environ["LLM_BASE_URL"].removesuffix("/v1")+"/health",timeout=5).status==200 else 1)' 2> /dev/null; then
      vision=1; ok "the engine reaches the vision model (llama.cpp, $(compose_all exec -T agents printenv LLM_MODEL 2> /dev/null))"
    else
      bad "the engine cannot reach a ready vision model (still loading, or make logs SERVICE=vision)"
    fi
  fi

  echo
  if ((!ready)); then
    printf '%sNOT READY%s: the web application is not ready.\n' "$R" "$N"; return 1
  elif [[ $mode == mock ]]; then
    printf '%sREADY, MOCK MODE%s at %s: a labelled fake engine. Results are marked Mock and are not AI inference.\n' "$Y" "$N" "$(web_url)"
  elif [[ $mode == live ]] && ((engine && vision)); then
    printf '%sREADY, LIVE MODE%s at %s: rules engine and vision model (multimodal).\n' "$G" "$N" "$(web_url)"
  elif [[ $mode == live ]] && ((engine)); then
    printf '%sDEGRADED, LIVE MODE%s at %s: the vision model is unavailable. Documents and forms are analysed; photos are reported unreadable and their claims go to human review.\n' "$Y" "$N" "$(web_url)"
    return 2
  elif [[ $mode == live ]]; then
    printf '%sNOT READY, LIVE MODE%s: the engine is unreachable. Claims and reviews stay available, analyses are refused and nothing is sent. Run make up.\n' "$R" "$N"
    return 1
  else
    printf '%sNOT READY%s: AI_ENGINE_MODE is "%s" in the web container (expected live or mock).\n' "$R" "$N" "$mode"; return 1
  fi
}

# Read-only SQL in the postgres container (the transaction cannot write).
sql() {
  compose_all exec -T -e ADMIN_EMAIL="$(env_get ADMIN_EMAIL admin@vericlaim.example)" postgres sh -c \
    'psql -XAtq -v ON_ERROR_STOP=1 -v email="$ADMIN_EMAIL" -U "$POSTGRES_USER" -d "$POSTGRES_DB"' <<< "SET default_transaction_read_only = on; $1"
}

demo() {
  step "Configuration"
  require_env
  require_docker
  local password
  password=$(env_get ADMIN_PASSWORD)
  ((${#password} >= 12)) || die "ADMIN_PASSWORD must have at least 12 characters"
  unset password
  ok "Administrator $(env_get ADMIN_EMAIL admin@vericlaim.example), password set in .env"
  model_present && ok "Vision model files in $(model_dir)" || die "The vision model is missing: make model (the demonstration runs live). For a walkthrough without AI: make mock"

  step "Official sample assets"
  local file missing=0
  for file in data/synthetic-dataset/claims.json data/synthetic-dataset/expected-results.json data/synthetic-dataset/policies.json \
    data/synthetic-dataset/contracts/auto-policy-synthetic.md data/sample-claim/damage-left-side.svg \
    data/sample-claim/damage-front-bumper.svg data/sample-claim/repair-estimate.txt contracts/evidence-store.schema.json; do
    [[ -s $file ]] || { bad "missing $file"; missing=1; }
  done
  ((missing)) && die "Restore the kit files above (git checkout -- data contracts)"
  ok "Four official claims, expected results, policies, contract, sample files and EvidenceStore schema"

  step "Services, migrations and idempotent seeding (live)"
  local status=0
  up_live || status=$?
  ((status == 1)) && die "The application is not ready (above)."

  step "Data (read-only checks)"
  local admins policies samples benchmarks
  admins=$(sql "SELECT count(*) FROM \"User\" WHERE email = lower(:'email') AND role = 'ADMIN' AND active;")
  policies=$(sql 'SELECT count(*) FROM "Policy";')
  samples=$(sql "SELECT count(DISTINCT \"sourceReference\") FROM \"Claim\" WHERE purpose = 'WORKSPACE' AND \"sourceReference\" IN ('CLM-SYN-001','CLM-SYN-002','CLM-SYN-003','CLM-SYN-004');")
  benchmarks=$(sql 'SELECT count(*) FROM "BenchmarkRun";')
  ((admins == 1)) && ok "administrator account active" || bad "no active administrator for that email (check ADMIN_PASSWORD and make logs SERVICE=migrations)"
  ((policies > 0)) && ok "$policies synthetic policies" || bad "no policy (make seed)"
  ((samples == 4)) && ok "the four official dossiers are loaded" || warn "$samples of 4 official dossiers loaded (make samples, then make logs SERVICE=samples)"
  note "$benchmarks benchmark runs kept from earlier sessions (never modified)"

  echo
  printf '%sOpen %s%s and sign in as %s (password: ADMIN_PASSWORD in .env).\n' "$B" "$(web_url)" "$N" "$(env_get ADMIN_EMAIL admin@vericlaim.example)"
  note "Claims -> an official dossier -> Analysis run -> Evidence explorer; Human Review; Fraud Investigation; Evaluation."
  return "$status"
}

eval_live() {
  require_env
  require_docker
  [[ $(service_state web) == running ]] || die "The application is not running. Start it with make up."
  [[ $(compose_all exec -T web printenv AI_ENGINE_MODE 2> /dev/null) == live ]] || die "The application runs in mock mode. make eval measures the real engine: start it with make up."
  step "Live benchmark of the ${DATASET:-official-synthetic} dataset through the application"
  compose_all run --rm --no-deps -T -e DATASET="${DATASET:-}" -e PUBLIC_URL="$(web_url)" \
    -v "$ROOT/scripts/ops/benchmark.mjs:/app/scripts/ops/benchmark.mjs:ro" --entrypoint node samples /app/scripts/ops/benchmark.mjs
}

vision_check() {
  require_docker
  step "Vision model"
  [[ $(service_state vision) == running ]] || die "The vision service is not running. Start the live stack with make up."
  [[ $(service_state agents) == running ]] || die "The agents service is not running. Start the live stack with make up."
  ok "vision container: $(service_health vision)"
  # From the agents container, the only one allowed on the private network: health, model list,
  # then (with PHOTO) one real multimodal request, timed. Nothing is cached or stored.
  local photo=${PHOTO-} script
  script=$(cat << 'PY'
import base64, json, os, sys, time, urllib.request
base = os.environ["LLM_BASE_URL"].removesuffix("/v1")
with urllib.request.urlopen(base + "/health", timeout=5) as r: print("  health:", json.load(r).get("status"))
with urllib.request.urlopen(base + "/v1/models", timeout=5) as r: print("  model:", ", ".join(m["id"] for m in json.load(r)["data"]))
image = sys.stdin.buffer.read()
if not image:
    print("  no PHOTO given: no inference was run (make vision-check PHOTO=path/to/car.jpg)"); sys.exit(0)
kind = "png" if image[:4] == b"\x89PNG" else "webp" if image[8:12] == b"WEBP" else "jpeg"
request = {"model": os.environ["LLM_MODEL"], "temperature": 0, "max_tokens": 80, "messages": [{"role": "user", "content": [
    {"type": "image_url", "image_url": {"url": f"data:image/{kind};base64," + base64.b64encode(image).decode()}},
    {"type": "text", "text": "In one sentence: is this a vehicle, and what damage is visible?"}]}]}
start = time.monotonic()
req = urllib.request.Request(base + "/v1/chat/completions", json.dumps(request).encode(), {"content-type": "application/json"})
with urllib.request.urlopen(req, timeout=float(os.environ.get("CHECK_TIMEOUT_S", "120"))) as r: answer = json.load(r)
print(f"  answer in {time.monotonic() - start:.1f} s:", answer["choices"][0]["message"]["content"].strip())
print("  tokens:", answer.get("usage", {}))
PY
  )
  if [[ -n $photo ]]; then
    [[ -f $photo && -r $photo ]] || die "PHOTO=$photo is not a readable file"
    (($(wc -c < "$photo") <= 10485760)) || die "PHOTO is larger than 10 MB"
    step "One multimodal request with $(basename -- "$photo") (CPU: about 10 s, longer when cold)"
    compose_all exec -T agents python -c "$script" < "$photo"
  else
    compose_all exec -T agents python -c "$script" < /dev/null
  fi
}

samples() {
  require_env
  require_docker
  [[ $(service_state web) == running ]] || die "The application is not running. Start it with make up."
  step "Loading the four official sample dossiers (idempotent; an existing dossier is not analysed again)"
  compose_all run --rm --no-deps samples
}

case "${1-}" in
  up) up_live ;;
  mock) up_mock ;;
  down) down ;;
  health) health ;;
  demo) demo ;;
  eval) eval_live ;;
  vision-check) vision_check ;;
  samples) samples ;;
  *) die "Usage: $0 up|mock|down|health|demo|eval|vision-check|samples" ;;
esac
