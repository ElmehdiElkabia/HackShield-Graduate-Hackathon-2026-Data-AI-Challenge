# VeriClaim deployment

Use a current Docker Engine with Compose v2 or newer. Node.js 24.7+ is needed on the host for scripts and host-side development. Mock mode runs without FastAPI or model downloads.

## First installation

Clone the repository and check out the team branch.

```bash
git clone https://github.com/ElmehdiElkabia/HackShield-Graduate-Hackathon-2026-Data-AI-Challenge.git
cd HackShield-Graduate-Hackathon-2026-Data-AI-Challenge
git switch BRANCH_Osiris
cp .env.example .env
chmod 600 .env
```

For an existing installation, keep its current `.env`, PostgreSQL credentials and Compose project name. Update the following values in the root `.env`. Generate a secret with `openssl rand -hex 32`.

| Setting | Container configuration |
| --- | --- |
| `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB` | PostgreSQL bootstrap settings. Change the example password before the first initialization. |
| `DATABASE_URL` | Optional override. Compose builds the URL from `POSTGRES_*` and uses `postgres:5432`. For an explicit override, percent-encode reserved characters and use a host reachable from inside Docker. |
| `AUTH_SECRET` | Random value of at least 32 characters. Keep it stable across restarts. |
| `AUTH_URL` | The browser-facing origin, such as `http://localhost:3000`. Change it when changing the port or hostname. |
| `WEB_PORT`, `WEB_BIND_HOST` | Default to port 3000 and loopback. Public deployments need a trusted HTTPS reverse proxy and an HTTPS `AUTH_URL` for secure cookies. Compose enables Auth.js host trust. |
| `VERICLAIM_APP_VERSION` | Optional release label or Git SHA recorded on benchmark runs. |
| `AI_ENGINE_MODE` | `mock` for the standalone demo. Use `live` only with a configured private engine. |
| `AI_ENGINE_URL`, `AI_ENGINE_TOKEN` | Server-only service address and optional token. Use the service DNS name on a shared network or a private HTTPS origin. |
| `FILE_STORAGE_ROOT` | Compose sets `/var/lib/vericlaim/files` in each image. For a host process, configure an absolute directory outside the repository. |
| `ADMIN_EMAIL`, `ADMIN_NAME`, `ADMIN_PASSWORD` | Supplied to the one-shot administrator initialization. Use the existing administrator email when re-running it. Without `ADMIN_PASSWORD`, start-up seeding uses `DEV_ADMIN_PASSWORD` from `apps/web/.env.local`. |
| `VERICLAIM_AUTO_SEED` | Default `true`: every start runs all seeders and loads the four sample dossiers. Set `false` for a deployment that must not contain demo data. |

Run the release operations from the repository root.

```bash
docker compose config --quiet
docker compose build web migrations
docker compose up -d --wait
curl -fsS http://localhost:3000/api/health/ready
```

`docker compose up` does everything in order, and every step is idempotent, so restarts never duplicate data:

1. `migrations` applies migrations, then runs every seeder (`apps/web/prisma/docker-seed.sh`): the policy catalog, the designated administrator (password from `ADMIN_PASSWORD`, else `DEV_ADMIN_PASSWORD` in `apps/web/.env.local`; skipped when neither is set) and the demo claim `CLM-DEMO-001` with its stored files and review history.
2. `web` starts once migrations and seeding succeed.
3. `samples` signs in through the API once web is healthy, loads the four official dossiers `CLM-SYN-001`…`004` exactly like **Load Sample Dossier**, analyses them and prints each decision and route next to the expected outcome (`docker compose logs samples`).

The password is read by Compose from `apps/web/.env.local` for the two one-shot seed containers only; it is excluded from the build context and never printed. A changed `DEV_ADMIN_PASSWORD` updates the administrator password on the next start and signs out existing sessions. Without a password in either place, use `bash scripts/ops/seed-admin.sh` (it prompts). Set `VERICLAIM_AUTO_SEED=false` in the root `.env` to start without demo data.

Sign in at `http://localhost:3000`. Open **New Claim → Load Sample Dossier**, choose an official case, review it and select **Save and analyse**. The four official cases, policies, sample files, synthetic contract and EvidenceStore schema are included. The policy seed only updates the supplied policy records. The administrator command is idempotent for the designated email and refuses to initialize a different administrator when one already exists. The optional evaluation seed is for synthetic fixture history.

The runtime image runs Next.js standalone as UID 1000. Migration tooling is in a separate release image. Compose runs migrations to completion before starting web. PostgreSQL has no host-published port. The named `postgres_data` and `vericlaim_files` volumes keep data through restarts and image replacements. The private volume is initialized from an image directory owned by UID/GID 1000 with mode `0700`. If importing an existing volume, arrange UID/GID 1000 ownership and owner-only access during maintenance before starting web. Its contents are served only by authorized claim file endpoints.

## Upgrade and recovery

Stop web before changing schema or taking a coordinated backup. Build the replacement images, run the release migration step, then start web again.

```bash
docker compose stop web
bash scripts/ops/backup.sh
docker compose build web migrations
docker compose run --rm migrations
docker compose up -d --wait web
docker compose run --rm migrations ./node_modules/.bin/prisma migrate status
```

The supervisor forwards termination signals and Compose provides a 45-second grace period. Next.js handles HTTP shutdown. In-process benchmark and stress workers can still be interrupted. On startup the single web instance marks abandoned runs interrupted, closes unfinished cases, recomputes partial benchmark metrics and preserves finished cases and analysis records. A stress test records a completed baseline link before starting the perturbed run. Use **Run benchmark** to start a new run after checking the interrupted one. Recovery never resubmits a potentially accepted AI job. Check its stored AnalysisRun before retrying an uncertain submission. An HTTP request or upload interrupted during shutdown may need a client retry. Storage cleanup covers old staged and unreferenced objects.

Keep one web replica and avoid overlapping old and new web processes on the same database. The deployment does not provide distributed workers, lossless job handover or exactly-once AI submission. If a container fails, inspect health and logs, then recreate it with the same volumes. If a volume is lost or damaged, restore a verified backup into a separate project.

## Health and troubleshooting

- `/api/health/live` checks HTTP process liveness. `/api/health/ready` checks the application database schema and a private-storage write. Compose uses readiness. `/api/db/health` remains a database-only probe.
- Authenticated `/api/ai/health` reports the engine mode and connectivity. An engine outage leaves claim records, evidence and human review available.
- Use `docker compose ps`, `docker compose logs --tail=100 web migrations` and `docker compose logs --tail=100 postgres`. Check origin and cookie settings for login issues. Check storage ownership for readiness failures. PostgreSQL bootstrap values apply to a fresh volume. For an existing volume, change credentials through an explicit PostgreSQL operation.
- Business and recovery events use the application audit trail. Recovery logs record benchmark IDs. Public probes return subsystem status only.

## Backup, restore and cleanup

Use a maintenance window with web and all other writers stopped. Keep PostgreSQL running for the dump. Archive directories are private and belong outside both active volumes.

```bash
docker compose stop web
bash scripts/ops/backup.sh /absolute/path/to/private-backups
(cd /absolute/path/to/private-backups/vericlaim-<timestamp>-<suffix> && sha256sum -c SHA256SUMS)
docker compose up -d --wait web
```

To rehearse restoration, use an unused Compose project with a name beginning `vericlaim-restore-`, and an unused web port. Restore accepts a trusted verified backup, checks that the target database and file volume are empty, and leaves the primary project alone.

```bash
export COMPOSE_PROJECT_NAME=vericlaim-restore-rehearsal
export WEB_PORT=13002 AUTH_URL=http://localhost:13002
docker compose build web migrations
bash scripts/ops/restore.sh /absolute/path/to/private-backups/vericlaim-<timestamp>-<suffix> --restore-into-empty-project
docker compose run --rm migrations
docker compose up -d --wait web
```

Sign in with the account restored from the database and inspect its claims and evidence. To stop only the rehearsal, run `docker compose down` with the rehearsal project name still set, then unset `COMPOSE_PROJECT_NAME WEB_PORT AUTH_URL`. A failed restore may leave files in the target volume. Use a fresh rehearsal project after investigating. Retain backup files safely since the database archive contains credential hashes and the evidence archive contains private uploads.

For cleanup, preview the action, take a backup, then stop writers before applying.

```bash
bash scripts/ops/storage-maintenance.sh --dry-run
docker compose stop web
bash scripts/ops/storage-maintenance.sh --apply
docker compose up -d --wait web
```

Cleanup reports server-generated keys for files older than seven days. It considers staged uploads and orphaned storage objects only, retains all objects with a `ClaimFile` reference (including removed and historical records), skips symlinks, and leaves evaluation records intact. The existing data model keeps analysis references tied to ClaimFile metadata. Backups are ignored when written to the default repository `backups/` directory.

## Development and CI

Use the local commands in [apps/web/README.md](../apps/web/README.md) for a host Next.js process. Enable the PostgreSQL loopback port explicitly with `docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d --wait postgres`. If migrating an existing host-development setup to Compose, stop the host Next.js process before starting container web.

For the mock regression suites use a disposable database and storage directory, seed the development administrator and policies, and run the test server on port 3001. Copy the variables from the GitHub Actions workflow for a reproducible test environment.

```bash
cd apps/web
npm ci
npx prisma validate
npx prisma generate
npx prisma migrate deploy
npx prisma db seed
npm run seed:dev-users
npm run lint
npm test
npx next typegen
npx tsc --noEmit
npm run build
npm run start -- --hostname 127.0.0.1 --port 3001
# From the repository root in another shell, with the same disposable test settings.
CLAIMS_TEST_URL=http://127.0.0.1:3001 bash scripts/ops/http-regression.sh
```

Run `bash scripts/ops/container-smoke.sh` to create two disposable Compose projects, exercise mock workflows, restart web and rehearse restoring a backup. Use `SMOKE_WEB_PORT=13011` if the default port 13001 is occupied. Local runs retain volumes and the verified backup. CI removes only its own disposable resources. The recovery smoke stages an abandoned benchmark with one completed case so it can verify preservation deterministically.

## Returning to Task 09

Confirm the actual private FastAPI endpoint and expected API contract with the AI team. Agree on trustworthy inference provenance, engine and model versions, timing semantics, per-file extraction errors and input-file mappings, localization fields, submission timeouts and uncertain-submission reconciliation. Prepare held-out datasets and verified fraud labels where available. The mock can exercise the entire application workflow. Live accuracy, inference latency and robustness require the real service and the agreed evaluation inputs.

When the AI service runs in Docker, have its owner attach it to a private shared network with a stable DNS alias. With that network provisioned, use `AI_ENGINE_MODE=live`, set `AI_ENGINE_URL` to the alias and port, and start web with the optional override.

```bash
docker compose -f docker-compose.yml -f docker-compose.ai.yml up -d --wait web
```

The override joins the external network named by `AI_DOCKER_NETWORK` (default `vericlaim_ai`). The engine remains private. Keep using the same Compose files for operations on that deployment.
