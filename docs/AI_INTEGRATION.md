# Agents integration v1.0

[API_README.md](../apps/API_README.md) defines the wire contract. The current checkout contains FastAPI under `apps/ai-engine` and implements health. The team plans to ship the service-side mock before inference.

## Request lifecycle

1. A trusted developer sends `POST /api/claims` with multipart field `claim` containing JSON and repeated `files` parts in display order. The app accepts six files up to 10 MiB each, with JPG, JPEG, PNG, WEBP, SVG, PDF and TXT extensions. The engine must verify file contents during processing.
2. Next.js reserves an analysis run, stores the submitted form and maps each ordered file ID to a persistent ClaimFile record. It forwards bytes once to `POST /claims`. File contents and SVG markup are used solely as upload bytes. The database stores metadata. The application does not serve uploaded SVGs or keep a replayable copy of the files.
3. FastAPI returns 202. Next.js saves the external ID and acknowledgement. The browser receives a same-origin status URL and polling settings. Pass the acknowledgement's `job_id` and `polling` to `useAnalysisJob(job_id, polling)`. Retain the ID in the caller's page state or URL for resuming after navigation.
4. The hook reads `GET /api/claims/jobs/{job_id}` sequentially. The server calls `GET /claims/jobs/{job_id}` and validates the full job, including all ten progress steps. A done job carries its result inline. Next.js checks the official EvidenceStore, references, expected claim and file mapping before saving the complete job and EvidenceStore in one transaction. It serializes concurrent completion writes and records one terminal audit event. Further reads use PostgreSQL. Human reviews remain separate.
5. The browser stops on completion, failure, unmount, an HTTP error or deadline. Resume polls the existing ID. A done job routed to human review is a successful analysis. A failed job has an engine error. The server preserves the most recent validated progress for each observed job.

## Configuration

Set these variables in `apps/web/.env`. Run `npx prisma migrate deploy` and `npx prisma generate` from `apps/web` before starting Next.js.

| Variable | Purpose |
|---|---|
| AI_ENGINE_MODE | Explicitly select mock or live |
| AI_ENGINE_URL | FastAPI origin. Use http://127.0.0.1:8000 for host processes. Between containers use the agents service DNS name and container port |
| AI_ENGINE_TOKEN | Optional server-side bearer credential |
| AI_ENGINE_SUBMIT_TIMEOUT_MS | Submission timeout, default 5000 |
| AI_ENGINE_STATUS_TIMEOUT_MS | Health and job HTTP timeout, default 3000 |
| AI_ENGINE_POLL_INTERVAL_MS | Delay after each completed poll, default 500 |
| AI_ENGINE_POLL_TIMEOUT_MS | Browser polling deadline, default 20000 |
| AI_ENGINE_MOCK_SCENARIO | Use normal or processing_failure with the web mock |
| CLAIMS_ACCESS_PASSWORD | Shared developer HTTP Basic password for username developer. An empty value disables claim routes |

Use loopback for local development, or TLS on a private deployment. The temporary Basic gate grants access to every synthetic claim. Per-user authentication and authorization are pending. The browser can authenticate using the Basic challenge on a job URL. For CLI requests use curl's `-u developer` option and enter the password at the prompt. Keep the password out of browser bundles.

The web mock provides four static synthetic fixtures and labels its result `web-mock`. Live mode means HTTP transport to FastAPI. The app retains the service's `produced_by` and additional response fields. Identifying actual inference versus an agents-side mock requires provenance from that service.

## Recovery and limits

Invalid submissions return 422, unknown jobs return 404, and an unavailable engine returns 503. The engine retains jobs for one hour and may lose them on restart. Completed results survive once Next.js has retrieved them. With no active poller an unobserved completion can expire. Repeated identical submissions reuse the local acknowledgement. A timed-out POST leaves the local run awaiting reconciliation because the engine might have accepted it. A deliberate new attempt after reconciliation requires the original bytes and a new application-level Idempotency-Key header. This key is local to Next.js.

The AI team still needs to define engine-side idempotency, evaluation result retrieval, and provenance for service-side mocks. Confirm how an interrupted vision step surfaces skipped or low-quality evidence and routes uncertain cases to review. Citation checks establish referential integrity. Assessing semantic support requires a separate evaluation.

Run `npm test`, `npx tsc --noEmit`, `npm run lint`, `npx prisma validate` and `npm run build` from `apps/web`. For a database-backed check, start PostgreSQL and the migrated web app in mock mode and run `npm run test:claims-db` against it with the same CLAIMS_ACCESS_PASSWORD in the test process environment.
