# VeriClaim deployment

Everything runs from the repository root with `make`; nobody needs to enter `apps/web` or `apps/agents`. Run `make` alone for the command list.

## Prerequisites

| Needed for | Software |
| --- | --- |
| Everything (Docker path) | Docker Engine with the Compose v2 plugin (2.20 or newer), GNU Make, Bash, `curl`, `openssl` (or `/dev/urandom`) |
| Live mode | About 1.6 GB of disk for the vision model, 0.5 GB for the speech model, and 4 GB of free memory. A GPU is not needed: the pinned llama.cpp image runs on the CPU |
| Host-side development, `make check`, `make test` | Node.js 24.7+ and npm; Python 3.12, 3.13 or 3.14 |
| Vision model on the host (optional) | `llama-server` from llama.cpp. Docker brings its own |

`make setup` checks all of these and says what is missing and what it is needed for.

## Quick start

```bash
git clone --branch BRANCH_Osiris https://github.com/ElmehdiElkabia/HackShield-Graduate-Hackathon-2026-Data-AI-Challenge.git
cd HackShield-Graduate-Hackathon-2026-Data-AI-Challenge
make setup    # creates .env from .env.example and generates its secrets
make model    # downloads and verifies the vision model (resumable)
apps/agents/scripts/get_speech_model.sh   # downloads the speech model, for voice declarations
make up       # live mode: PostgreSQL, migrations, FastAPI, vision model, web
```

`BRANCH_Osiris` is the branch that carries the whole application. Without the speech model everything works except voice declarations. Except for that model, added later, this sequence was run end to end on a fresh clone on 10 December 2026 (see [the release check](release-readiness.md)).

Open `http://localhost:3000` and sign in as `ADMIN_EMAIL` (default `admin@vericlaim.example`) with the password `make setup` generated: `grep '^ADMIN_PASSWORD=' .env`. The first `make up` builds the images (several minutes) and loads the four official dossiers. `make demo` does the same with every pre-demonstration check (configuration, model, kit files, services, administrator, policies, dossiers, engine) and prints the URL.

Without the model, or for work that needs no AI, `make mock` starts the application with the labelled mock engine instead.

## Root configuration

The root `.env` is the only runtime configuration file. `.env.example` is its documented template; there is no `.env` or `.env.example` under `apps/`. `make setup`:

- creates `.env` (mode 600, git-ignored) from the template, or keeps the existing one and appends only the settings it lacks;
- fills `POSTGRES_PASSWORD`, `AUTH_SECRET` and `ADMIN_PASSWORD` when they are empty, and never replaces a value that is set. It refuses to invent a database password when a database volume already exists, because the volume keeps the password it was created with;
- imports values from the former `apps/web/.env`, `apps/web/.env.local` and `apps/agents/.env` into settings that are still empty (for example `DEV_ADMIN_PASSWORD` becomes `ADMIN_PASSWORD`), names any conflicting value without printing it, and warns while those files exist;
- replaces an `AI_ENGINE_URL` that names the `agents` service with the host address (its former Docker-only meaning; Compose now sets that address itself).

Running it again changes nothing. No command prints a secret.

How each part reads the file:

| Consumer | Loading |
| --- | --- |
| Docker Compose | Reads the root `.env` for interpolation. Each container receives only the variables listed for it in `docker-compose.yml`; no `.env` file is copied into an image (`.dockerignore` excludes them) |
| Next.js, Prisma CLI, seeders, HTTP test suites | `apps/web/root-env.mjs`, imported by `next.config.ts`, `prisma.config.ts`, `prisma/*.mts` and `tests/*.mjs`. It parses the file with dotenv and never executes it |
| FastAPI (`apps/agents`) | `app/config.py` parses the file with python-dotenv and takes only `DATA_DIR`, `LLM_BASE_URL`, `LLM_MODEL`, `LLM_TIMEOUT_S` and `SPEECH_MODEL_DIR`; nothing from it enters the process environment |
| Makefile scripts | `scripts/ops/lib.sh` `env_get` reads one key at a time without evaluating the file |

Precedence is the same everywhere: a variable already in the environment (CI, an `export`, a deployment platform) wins over the file, and an empty value in the file means "use the default". `VERICLAIM_ENV_FILE` names another file for the Node.js and Python loaders; set it empty to read none (the isolated tests do). Write `KEY=value`; quote a value with spaces, and put a value containing `$` in single quotes, because Compose interpolates `$` in unquoted and double-quoted values.

Host and Docker addresses differ, and Compose handles the difference:

| Connection | From the host (`make dev`) | Inside Docker |
| --- | --- | --- |
| Web → PostgreSQL | `DATABASE_URL`, default derived from `POSTGRES_*` as `127.0.0.1:POSTGRES_PORT` | Derived from `POSTGRES_*` with the `postgres` service name (`prisma/docker-env.sh`); `DOCKER_DATABASE_URL` overrides it |
| Web → FastAPI | `AI_ENGINE_URL`, default `http://127.0.0.1:8000` | `http://agents:8000` on the internal `ai` network; `DOCKER_AI_ENGINE_URL` overrides it |
| FastAPI → vision model | `LLM_BASE_URL`, default `http://127.0.0.1:8080/v1` | `http://vision:8080/v1` |
| Evidence storage | `FILE_STORAGE_ROOT`, default `~/.local/share/vericlaim/files` | The `vericlaim_files` volume at `/var/lib/vericlaim/files` |

The settings, grouped as in `.env.example`:

| Setting | Use |
| --- | --- |
| `AI_ENGINE_MODE`, `COMPOSE_PROFILES` | `live` or `mock`, and the profile a plain `docker compose up` starts. `make up` forces live and `make mock` forces mock, whatever these say |
| `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB` | Bootstrap values for a new database volume. An existing volume keeps its own; change credentials through PostgreSQL |
| `POSTGRES_PORT`, `DATABASE_URL` | Loopback port published only by `make dev`, and an optional host-side database override (percent-encode the password) |
| `AUTH_SECRET` | Random, at least 32 characters, stable across restarts. Server-only: never use a `NEXT_PUBLIC_` name |
| `AUTH_URL`, `WEB_PORT`, `WEB_BIND_HOST` | The browser-facing origin, port 3000 and loopback by default. Change `AUTH_URL` with the port or hostname. Public deployments need a trusted HTTPS reverse proxy and an HTTPS `AUTH_URL`; Compose enables Auth.js host trust |
| `ADMIN_EMAIL`, `ADMIN_NAME`, `ADMIN_PASSWORD` | The single administrator, created or updated on every start. A new password updates the account and signs out its sessions. The seeder refuses a second administrator under a different email |
| `VERICLAIM_AUTO_SEED` | `true`: every start seeds policies, the administrator and the demo claim `CLM-DEMO-001`, and `make up` loads the four official dossiers. `false`: no demonstration data |
| `AI_ENGINE_URL`, `AI_ENGINE_TOKEN`, `AI_ENGINE_*_MS` | Host address of FastAPI, optional bearer token, and the web app's timeouts (submit 5000, status 3000, poll interval 500, poll deadline 20000, voice 90000) |
| `LLM_BASE_URL`, `LLM_MODEL`, `LLM_TIMEOUT_S`, `VISION_MODEL_DIR`, `DATA_DIR` | Engine → model address (host), model name, seconds per claim for the model (14; use 45 without a GPU), the weights folder (mounted read-only into `vision`) and the kit data folder |
| `FILE_STORAGE_ROOT` | Host-side Next.js only: an absolute folder outside the repository |
| `EVAL_CONCURRENCY`, `EVAL_CASE_TIMEOUT_MS`, `VERICLAIM_APP_VERSION` | Benchmark parallelism (1-4, default 2), per-case deadline (default 60000) and the release label recorded on benchmark runs |
| `DOCKER_DATABASE_URL`, `DOCKER_AI_ENGINE_URL`, `AI_DOCKER_NETWORK` | Docker-only overrides for an external database or a FastAPI deployed elsewhere (`docker-compose.ai.yml`). Normally empty |

## Live mode

`make up` builds missing images and starts, in order: PostgreSQL (health-checked), `migrations` (migrations then every idempotent seeder, `apps/web/prisma/docker-seed.sh`), the `vision` model and the `agents` engine, then `web` once migrations succeeded and the engine is healthy. It waits for every health check, then loads the four official dossiers through the API exactly like **New Claim → Load Sample Dossier** (each is created and analysed once; a rerun reuses them) and prints their decisions. It ends with `make health`.

`make health` checks the containers, web readiness (schema and a private-storage write), the published URL, web → FastAPI over the private network and FastAPI → vision, then gives one verdict:

| Verdict | Meaning | Exit code |
| --- | --- | --- |
| READY, LIVE MODE | Rules engine and vision model reachable: multimodal analysis | 0 |
| DEGRADED, LIVE MODE | The engine works but the vision model is not ready (still loading, or failed). Forms and documents are analysed; photos are reported unreadable and their claims go to human review | 2 |
| NOT READY, LIVE MODE | The engine is unreachable. Claims and reviews stay available; analyses are refused and nothing is sent | 1 |
| READY, MOCK MODE | The labelled mock engine; results are marked Mock and are never AI inference | 0 |

The vision model needs up to a minute to load. `agents` and `vision` publish no port: only the web container reaches them, over an internal network without internet access, and neither receives a database or administrator secret.

## Mock mode

`make mock` stops `agents` and `vision` if they run (nothing is removed), then starts PostgreSQL, migrations and web with `AI_ENGINE_MODE=mock`. It does not load the official dossiers, so they are never analysed by the mock; `make samples` loads them explicitly. The application never falls back from live to mock by itself: in live mode an unreachable engine is reported as unavailable. Switch back with `make up`. Data is shared between the modes, and every result records which engine produced it.

## Command reference

| Group | Command | What it runs |
| --- | --- | --- |
| Setup | `make setup` | `scripts/ops/setup.sh`: prerequisites, `.env`, secrets, folders, Compose validation |
| | `make install`, `install-web`, `install-agents` | `npm ci` and `prisma generate` in `apps/web`; a Python virtual environment in `apps/agents/.venv` |
| | `make model` | `apps/agents/scripts/get_model.sh` (checksums verified, resumable) |
| | `apps/agents/scripts/get_speech_model.sh` | The speech model (checksum verified, resumable). Run it before the first `make up` |
| Development | `make dev` | PostgreSQL in Docker on `127.0.0.1:POSTGRES_PORT`, `prisma migrate deploy`, the policy and administrator seeders, then FastAPI (live mode) and `next dev`, until Ctrl+C |
| | `make web`, `make agents` | One of the two processes alone |
| Docker | `make build`, `up`, `mock`, `down`, `restart` | Build all images; start live; start mock; stop and remove containers (volumes kept); down then up |
| | `make logs SERVICE=web TAIL=100`, `status`, `health`, `samples` | Follow logs; container states; end-to-end readiness; load the official dossiers |
| Database | `make migrate`, `seed`, `db-status` | `prisma migrate deploy`; migrations plus every idempotent seeder; `prisma migrate status`, all in the release image |
| Quality | `make lint`, `typecheck`, `validate`, `test-web`, `test-agents`, `web-build` | ESLint; `next typegen` and `tsc`; Prisma schema, Compose file and shell syntax; web unit tests; engine tests; production build |
| | `make test-e2e` | The eight HTTP and database suites on a disposable database (below) |
| | `make check`, `make test` | validate, lint, typecheck, unit and engine tests and build; all three test suites |
| Evaluation | `make eval DATASET=official-synthetic` | A new live benchmark through the application (below) |
| | `make stress` | `python -m eval.perturbations` in the engine |
| | `make vision-check PHOTO=car.jpg` | The model's health and name; with `PHOTO`, one real timed request |
| Maintenance | `make backup BACKUP_DIR=…`, `restore BACKUP=…`, `clean DRY_RUN=1` | Below |
| Demonstration | `make demo` | Every check, a live start and the URL |

No target resets the database, removes a volume, deletes a claim or overwrites a measured result.

## Database migrations

Migrations are applied by the one-shot `migrations` service on every start (`prisma migrate deploy`, never `reset` or `dev`). `make migrate` and `make db-status` run the same commands on demand. To change the schema, edit `apps/web/prisma/schema.prisma`, then from `apps/web` with `make dev` running: `npx prisma migrate dev --name describe_the_change` against the development database, and commit the new migration folder. Stop web before a schema change in a shared environment and take a backup first.

## Testing

| Command | Resources | Engine |
| --- | --- | --- |
| `make test-web` | none | fixtures |
| `make test-agents` | `apps/agents/.venv` (or the agents image), no root `.env`, no network | the real engine code |
| `make test-e2e` | a PostgreSQL container without a named volume on a random loopback port, a temporary evidence folder, generated secrets, a mock-mode production build on a random port; all removed on exit. The root `.env` is not read | mock |
| `bash scripts/ops/container-smoke.sh` | two disposable Compose projects; checks startup, restart, backup and restore. Local runs keep their volumes and backup for inspection | mock |

`make test-e2e` replaces `apps/web/.next` with its build. Mock results check the workflow, never AI quality. CI (`.github/workflows/web-ci.yml`) runs `make lint test-web typecheck` and `make web-build` with the HTTP suites, `make install-agents test-agents stress`, and the container smoke test.

## Evaluation

`make eval` signs in as the administrator, refuses to continue unless the running application is in live mode with a reachable engine, starts a benchmark of the official dataset through **Evaluation → Benchmark runs**, waits for it and prints each case next to its expected outcome. Every run is stored as a new benchmark; earlier ones are never changed. The run's provenance is `UNKNOWN` because the engine does not report a model version. `DATASET=release-141-controls` runs the frozen QA controls.

`make stress` runs the engine's robustness runner (65 fixed perturbations and 300 seeded combinations) in-process. The application's own Stress Laboratory is in **Evaluation → Stress testing**. `make vision-check PHOTO=…` times one real request to the model; it measures one photo, not accuracy.

## Backup and recovery

`make backup` stops web for the few seconds of the dump (`scripts/ops/backup.sh` requires no writer), writes `backups/vericlaim-<timestamp>-<suffix>/` with the PostgreSQL dump, the evidence archive, a manifest and checksums, then starts the same web container again, even when the backup fails. `BACKUP_DIR` writes elsewhere. The archives contain credential hashes and private uploads: keep them private.

`make restore BACKUP=backups/vericlaim-…` never touches the running project. It verifies the checksums and, after you type `restore` (or with `CONFIRM=yes`), restores into a new Compose project `vericlaim-restore-<time>` with its own empty volumes, migrates it and serves it in mock mode on `RESTORE_WEB_PORT` (13002). Inspect it, then stop it with the `docker compose down` command it prints. To make a restored copy the main installation, do it deliberately in a maintenance window.

`make down` removes containers and networks only. The `postgres_data`, `vericlaim_files` and `agents_photo_cache` volumes keep claims, evidence, analyses, reviews, benchmark results, audit records and photo answers through restarts and image rebuilds.

For orphaned uploads, preview then apply with web stopped:

```bash
bash scripts/ops/storage-maintenance.sh --dry-run
docker compose stop web
bash scripts/ops/storage-maintenance.sh --apply
docker compose start web
```

It removes only staged uploads and unreferenced objects older than seven days, never a file with a `ClaimFile` record. `make clean` removes build caches only (`apps/web/.next`, `tsconfig.tsbuildinfo`, `__pycache__`, `.pytest_cache`); `DRY_RUN=1` lists them first.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| `make up` says the model is missing | `make model`, or set `VISION_MODEL_DIR` to the folder with both GGUF files |
| DEGRADED in `make health` right after start | The model is loading; run `make health` again after a minute, else `make logs SERVICE=vision` |
| `vision` keeps restarting, `Permission denied` on the GGUF files in its log | The container runs as user 10002 and must read the model folder. `make setup` makes the folder searchable and the weights readable (`make up` refuses to start until they are); then `make down` and `make up` |
| NOT READY, engine unreachable | `make status`; the stack may have been started without the live profile (a plain `docker compose up` with `COMPOSE_PROFILES` empty). Run `make up` |
| Sign-in fails | `ADMIN_EMAIL` and `ADMIN_PASSWORD` in `.env`, then `make seed`; `AUTH_URL` must match the address in the browser |
| `make dev`: port 3000 in use | The Docker web container: `make down` (data kept), or set `WEB_PORT` and `AUTH_URL` |
| `make dev` refuses `apps/web/.env*` | Next.js would read those first. `make setup` has copied their values into `.env`; move them out of `apps/web` |
| `docker compose config` fails on `POSTGRES_PASSWORD` | It is empty: `make setup` (or the existing volume's password) |
| Web not ready | `make logs SERVICE=web`, then `make logs SERVICE=migrations`; storage readiness needs the `vericlaim_files` volume to be owned by UID 1000 |
| Slow photos on a CPU | Set `LLM_TIMEOUT_S=45` and `AI_ENGINE_POLL_TIMEOUT_MS=60000` in `.env`, then `make up` |
| Voice declarations always answer "busy" | The speech model is missing (`make logs SERVICE=agents` says so): run `apps/agents/scripts/get_speech_model.sh`, then `docker compose restart agents` |
| Voice declarations are "not supported" after an update | The engine image is old: `make build`, then `make up` |

Public probes: `/api/health/live` (process) and `/api/health/ready` (schema and storage). `/api/ai/health` (signed in) reports the mode and engine connectivity.

## Known deployment limitations

- One web replica and one engine worker. Engine jobs live in memory for an hour and are lost on an engine restart; the web app never resubmits a possibly accepted job automatically. Interrupted benchmarks are marked interrupted on the next start.
- The engine has no authentication or idempotency of its own; it relies on its private network. It does not report a model version or whether a photo answer came from its cache.
- On a CPU a fresh photo takes 9 to 28 s, more when the model is cold or the image is large, against a default budget of 14 s per claim. A photo that takes too long is reported unreadable and the claim goes to a person. See Troubleshooting for a longer budget.
- One recording is read at a time, and voice slows down while a photo is being read.
- Host-side development (`make dev`) shares the Docker database but not the Docker evidence volume: files uploaded through the Docker app are not readable from `next dev`, and the reverse.
- `make up` publishes the web app on loopback only. A public deployment needs a reverse proxy with HTTPS.
- `docker compose up --wait` (without `make`) reports the one-shot `samples` service as a failure even when it succeeds; `make up` starts it separately for that reason.

## Upgrade

```bash
make backup
make build
make up
make db-status
```

The supervisor forwards termination signals and Compose gives web 45 seconds to stop. On startup the single web instance marks abandoned runs interrupted, closes unfinished benchmark cases, recomputes partial metrics and keeps finished cases and analysis records. Keep one web replica and avoid overlapping old and new web processes on the same database.

## FastAPI deployed elsewhere

When the AI service runs in another Docker deployment, have its owner attach it to a private shared network with a stable DNS alias. Set `AI_ENGINE_MODE=live`, `DOCKER_AI_ENGINE_URL` to the alias and port, and `AI_DOCKER_NETWORK` to the network name, then start web with the override:

```bash
docker compose -f docker-compose.yml -f docker-compose.ai.yml up -d --wait web
```

The engine remains private. Keep using the same Compose files for operations on that deployment.
