# VeriClaim web and database setup

For production-style Compose, private storage, backups and CI, see the [deployment guide](../../docs/DEPLOYMENT.md).

Use Node.js 24.7+ (required for built-in Argon2id password hashing), npm, and Docker with the Compose plugin. The only configuration file is the repository's root `.env`; there is no `.env` in `apps/web`. From the repository root:

```bash
make setup         # creates or completes the root .env and generates its secrets
make install-web   # npm ci and prisma generate
make dev           # PostgreSQL in Docker, migrations and seeders, then FastAPI (live mode) and Next.js
```

`next.config.ts`, `prisma.config.ts`, the seeders in `prisma/` and the suites in `tests/` import `root-env.mjs`, which parses the root `.env` with dotenv (it never executes it). A variable already in the environment wins, an empty value counts as unset, and `DATABASE_URL` defaults to `postgresql://POSTGRES_USER:POSTGRES_PASSWORD@127.0.0.1:POSTGRES_PORT/POSTGRES_DB`. `VERICLAIM_ENV_FILE` names another file; set it empty to read none. Do not add `apps/web/.env*` files: Next.js reads them before the root `.env`, and `make dev` refuses to start while one exists.

`make dev` publishes PostgreSQL on `127.0.0.1:POSTGRES_PORT` only (`docker-compose.dev.yml`) and keeps its data in the `postgres_data` volume shared with the Docker stack. The PostgreSQL image uses the bootstrap credentials only when initializing an empty volume. Without `make`, the same steps are:

```bash
docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d --wait postgres
cd apps/web
npx prisma migrate deploy
npx prisma db seed
node prisma/seed-dev-users.mts --deployment   # the administrator from ADMIN_* in the root .env
npm run dev
```

From another terminal, check database connectivity through the app.

```bash
curl -i http://localhost:3000/api/db/health
```

The endpoint returns HTTP 200 when PostgreSQL responds and HTTP 503 when it is unavailable. `npx prisma db seed` loads the official synthetic policy catalog and the standalone sample policy. The optional evaluation seed (`prisma/seed-evaluation.mts`) uses the official sample claim and EvidenceStore fixture, adds one retired, inactive historical reviewer (never able to sign in), stores the five sample files in private evidence storage (`FILE_STORAGE_ROOT`, same metadata as a real upload), and creates a failed run, a successful retry, a human review and an audit event. Both can be rerun without duplicating records; a rerun also repairs file rows written by older versions of the seed. In Docker: `docker compose run --rm migrations node prisma/seed-evaluation.mts`.

From `apps/web`, run `npm run build` and then `npm run start` for a production-mode smoke test. The build generates the Prisma client automatically.

From `apps/web`, use the following commands to verify the database and app code.

```bash
npx prisma migrate status
npx prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --exit-code
npx tsc --noEmit
npm run lint
```

After editing the Prisma schema, run `npx prisma migrate dev --name describe_the_change` against a development database, then run `npx prisma generate`. Apply committed migrations to an existing environment with `npx prisma migrate deploy`. Use `docker compose stop postgres` from the repository root to stop the local database while keeping its volume.

## Hackathon demonstration

Sign in as `admin@vericlaim.example` (Demo Insurance Analyst) for the complete walkthrough, including Audit Trail.

Open **New Claim** and choose an intake method. Manual Claim searches the official synthetic policy catalog. Import Dossier accepts a JSON declaration or an array such as `data/synthetic-dataset/claims.json`. Select the declaration and supply local evidence separately. Imported paths are matched by filename and never fetched. The nested declaration in `data/sample-claim/claim.json` has its own policy and requires analyst confirmation of the incident type. The web mock recognizes the four catalog policies only. Load Sample Dossier opens one of the four official inputs with its referenced sample attachments. Voice Declaration records the declaration in the browser (MediaRecorder) or takes an uploaded WEBM, OGG, M4A, MP3 or WAV file (2 minutes, 10 MiB at most). The server sends it to the engine's `POST /claims/extract-audio` and shows the transcript and the proposed fields. The analyst verifies them before anything is saved; the recording and transcript are then kept with the claim, not as evidence (see `docs/AI_INTEGRATION.md`). The mock engine answers with a labelled test fixture. All methods allow verification, edits and submission with missing files.

The wizard saves the facts through the authenticated JSON claim endpoint, uploads each evidence file to private storage, then optionally starts an analysis, which reads the stored files. Next.js assigns a new claim reference per intake and retains each analysis run. Retrying a submission uses its existing idempotency key. Starting another sample intake creates a separate record. Expected outcomes are used in Evaluation.

## Authentication and roles

Sign-in uses Auth.js (`next-auth@5` beta) with email and password. Passwords are hashed with Argon2id (Node's built-in `crypto.argon2`, m=19 MiB, t=2, p=1). Sessions are signed JWTs in an HttpOnly, SameSite=Lax cookie (`Secure` with a `__Secure-` prefix over HTTPS), idle after 8 hours and absolute after 12. Every request re-reads the account, so deactivation, a role change or a sign-out ends all of that user's sessions immediately. The protected administration API handles account provisioning. Settings shows the authenticated account and application information.

`make setup` generates `AUTH_SECRET` in the root `.env` (git-ignored, mode 600) and never replaces an existing one. Never use a `NEXT_PUBLIC_` name for it. In production behind a proxy or on a custom domain, also set `AUTH_URL`; Compose sets `AUTH_TRUST_HOST=true`.

VeriClaim has **one application role, the administrator**, with access to the whole workspace (claims, dossier intake, evidence, analyses, human review, fraud investigation, evaluation, audit trail and settings). The single designated administrator comes from `ADMIN_EMAIL`, `ADMIN_NAME` and `ADMIN_PASSWORD` (12+ characters, generated by `make setup`) in the root `.env`. Every Docker start, `make seed` and `make dev` run `prisma/seed-dev-users.mts --deployment`: it is idempotent, hashes the password with Argon2id, never touches other accounts, never promotes a retired account, and refuses a second administrator under a different email. Disposable test databases use the development variant instead (`VERICLAIM_DEV_SEED=true` and `DEV_ADMIN_PASSWORD` in the environment, refused when `NODE_ENV=production`), as `make test-e2e` and CI do:

```bash
npm run seed:dev-users
```

There is no registration and no in-app account creation. Accounts that held the former `CLAIM_HANDLER` or `FRAUD_ANALYST` roles were retired by migration `20261213000000_single_admin_role`: they stay in the database so historical claims, reviews and audit records keep their author, their former role is kept in `User.retiredRole`, they are inactive, their sessions were revoked, and a database check prevents any account without a role from being active. Every page, API route and action still verifies on the server that the session belongs to an active administrator, and every service still checks that files, runs, reviews and annotations belong to the claim in the URL. `GET /api/db/health` stays public as a liveness probe and returns no data.

The authenticated HTTP and database suites run with `make test-e2e`, on a disposable PostgreSQL container, a temporary evidence folder and a mock-mode production build; the root `.env` is not read. To run one suite against a server you started yourself, export a disposable `DATABASE_URL`, `DEV_ADMIN_PASSWORD` and `CLAIMS_TEST_URL` first:

```bash
npm run test:auth-db
npm run test:claims-db
```

`test:auth-db` creates disposable `itest-*@vericlaim.example` accounts and leaves them deactivated. Each run makes about eight failed sign-ins from one client, and the server allows 30 per 60 seconds per client, so wait a minute after three runs in a row.

For AI integration, set `AI_ENGINE_MODE=mock` in the root `.env` for local development, or `AI_ENGINE_MODE=live` with `AI_ENGINE_URL` (host address of FastAPI, default `http://127.0.0.1:8000`). Check `GET /api/ai/health` and run the integration contract tests with `npm test`. See the [AI integration guide](../../docs/AI_INTEGRATION.md) for endpoint, fixture, and configuration details.
