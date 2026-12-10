# Agents integration v1.0

[API_README.md](../apps/API_README.md) defines the wire contract. The AI service is the FastAPI application in `apps/agents` (`app/main.py`); see its [README](../apps/agents/README.md). The former `apps/ai-engine` skeleton is no longer tracked. The web app talks to it in `AI_ENGINE_MODE=live`; `mock` keeps the four static fixtures for work without the engine.

## Running live with Docker

```bash
make setup && make model && make up
```

`make up` starts the `live` Compose profile with `AI_ENGINE_MODE=live`, whatever the root `.env` says, and `make health` checks web → FastAPI → vision end to end. Inside Docker the web container always uses `http://agents:8000` and the engine always uses `http://vision:8080/v1` (set in `docker-compose.yml`); the root `.env`'s `AI_ENGINE_URL` and `LLM_BASE_URL` are the host addresses for `make dev`. The `live` profile adds two private services, without published ports, on an internal network that only the web container joins and that has no route to the internet:

- `agents`: the FastAPI service (`apps/agents/Dockerfile`), non-root and read-only. Its image holds the code, the policies, the contract, the kit drawings and the EvidenceStore schema. The kit claims and their expected results are left out: the API never reads them. Photo answers are cached in the `agents_photo_cache` volume.
- `vision`: the official llama.cpp CPU server image (pinned by digest) serving Qwen3-VL 2B. The weights are not in any image; they are mounted read-only from `VISION_MODEL_DIR` (default `apps/agents/models`, filled by `make model`). The engine receives only `LLM_BASE_URL`, `LLM_MODEL` and `LLM_TIMEOUT_S`: no database or administrator secret.

For native development, `make dev` starts FastAPI on the host (`AI_ENGINE_URL`, default `http://127.0.0.1:8000`) next to Next.js when `AI_ENGINE_MODE=live`; `make agents` starts it alone. `app/config.py` reads `DATA_DIR`, `LLM_BASE_URL`, `LLM_MODEL` and `LLM_TIMEOUT_S` from the environment, else from the root `.env` (parsed, never loaded into the process environment). The vision model is `apps/agents/scripts/start_model.sh` when `llama-server` is installed; otherwise run the same pinned image, reachable from this computer only:

```bash
docker run -d --name vericlaim-vision -p 127.0.0.1:8080:8080 -v "$PWD/apps/agents/models:/models:ro" \
  ghcr.io/ggml-org/llama.cpp:server@sha256:a43fd2e2f8bb0caf7cf5ba80cbd017e4ba350ee72cfa91dcde8777b6950b444b \
  --model /models/Qwen3VL-2B-Instruct-Q4_K_M.gguf --mmproj /models/mmproj-Qwen3VL-2B-Instruct-Q8_0.gguf \
  --host 0.0.0.0 --port 8080 --ctx-size 2048 --parallel 1 --cache-ram 0 --no-webui
```

`make mock` stops `agents` and `vision` (without removing anything) and starts web with `AI_ENGINE_MODE=mock`. On a CPU a fresh photo takes about 9 s (measured on 4 threads) and a cached one about 20 ms. `LLM_TIMEOUT_S` (default 14; formerly `VISION_TIMEOUT_S` in Compose) bounds the model's time per claim; raise `AI_ENGINE_POLL_TIMEOUT_MS` with it. `make vision-check PHOTO=car.jpg` sends one real, timed request to the running model.

## Request lifecycle

1. An authenticated analyst verifies an imported, manual or sample declaration in the web wizard. Next.js saves the facts through JSON `POST /api/claims` and assigns the public claim reference. Evidence files are then stored one per request through `POST /api/claims/[id]/files` (content-verified, private storage, see [FILE_STORAGE.md](FILE_STORAGE.md)); official sample files are copied server-side from an allowlist. **Save and analyse** calls `POST /api/claims/[id]/analyses` with an empty body.
2. Next.js reserves an analysis run under the claim's lock, reads the claim's stored files in upload order, verifies each SHA-256 and sends them as `files` parts to `POST /claims` with the claim rebuilt from PostgreSQL. The run's `fileManifest` records `f1…fN` → ClaimFile ID, file name, size, content type and SHA-256. A re-analysis reuses the stored files; no new upload is needed. Files used by a run keep their bytes even if later removed from the dossier.
3. FastAPI returns 202. Next.js saves the external ID and acknowledgement. The browser receives a same-origin status URL and polling settings. Pass the acknowledgement's `job_id` and `polling` to `useAnalysisJob(job_id, polling)`. Retain the ID in the caller's page state or URL for resuming after navigation.
4. The hook reads `GET /api/claims/jobs/{job_id}` sequentially. The server calls `GET /claims/jobs/{job_id}` and validates the full job, including all ten progress steps. A done job carries its result inline. Next.js checks the official EvidenceStore, references, expected claim and file mapping before saving the complete job and EvidenceStore in one transaction. It serializes concurrent completion writes and records one terminal audit event. Further reads use PostgreSQL. Human reviews remain separate.
5. The browser stops on completion, failure, unmount, an HTTP error or deadline. Resume polls the existing ID. A done job routed to human review is a successful analysis. A failed job has an engine error. The server preserves the most recent validated progress for each observed job.

## Configuration

Set these variables in the root `.env` (the only configuration file). Compose passes them to the web container, except `AI_ENGINE_URL`, which it replaces with the private service address (`DOCKER_AI_ENGINE_URL` overrides that).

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

An empty value counts as unset, so Compose pass-through (`VAR: ${VAR:-}`) keeps the defaults.

Use loopback for local development, or TLS on a private deployment. Claim routes require a signed-in user with the matching role (see the web README). `POST /api/claims` needs `claims:create` and a same-origin request. `GET /api/claims/jobs/[jobId]` checks the persisted analysis run and the caller's access to its claim before contacting FastAPI, and answers 404 for anything the caller may not see. FastAPI itself stays private behind Next.js.

The web mock provides four static synthetic fixtures and labels its result `web-mock`. Live mode means HTTP transport to FastAPI; it does not by itself mean a model ran. For a live result the claim page lists what produced it, read only from documented fields (`src/lib/analysis/inference.ts`):

| Shown | Read from |
|---|---|
| Rule arbiter | `produced_by: "rule-arbiter"`: the decision comes from the engine's deterministic rules |
| Kit drawing / Untrusted drawing | `attributes.method` `svg-labels` (checksum matches a kit file) / `unknown-svg-labels` (confidence 0.60, a person checks) |
| Vision model | `attributes.method: "vision-model"` on a photo fact |
| Vision model unavailable | a per-file `internal_error` on a photo ("not available" or "too slow") |
| Photo rejected | a per-file `low_quality` or `extraction_failed` on a photo |
| Unknown producer | any other `produced_by` |

The response does not say whether a photo answer was computed now or read from the engine's cache, nor which model version produced it, so the app claims neither.

### Fields beyond the official schema

The agents service adds `cited_clauses`, `evidence_store.fraud.risk`, `evidence_store.fraud.details[]` and `evidence_store.consistency.details[]` (`code`, `message`, `evidence_ids`, plus `weight` or `contradiction`). They are optional, kept as received and validated when present: `cited_clauses` must equal the ordered union of the assertions' clause IDs, and every `details[].evidence_ids` entry must name existing evidence. The Evidence Graph links each fraud signal and consistency issue to the evidence its detail compares (matched by the code that starts the text). Declared vs Extracted reads the engine's structured attributes (`amount_eur`, `estimate_date`, `zone`, the policy period on `ev-policy-period`) and never fills a missing value.

A covered or refused decision may be routed to a person (the engine does this above its payout limit); only `undetermined` must always go to human review.

## Recovery and limits

Invalid submissions return 422, unknown jobs return 404, and an unavailable engine returns 503. When the engine's own 503 says its queue is full (more than 20 claims waiting), no job exists: the run ends as `engine_busy`, the claim returns to its previous status and the analyst sees "The AI engine is busy"; the same attempt can be sent again later. Any other failure after sending leaves the run awaiting reconciliation and is never resubmitted automatically. The engine retains jobs for one hour and loses them on restart. Completed results survive once Next.js has retrieved them. When the engine answers "job not found" for a run that is still open, the run ends as `job_lost` with an explanation and the claim becomes failed; earlier results are untouched and a new analysis can be started. Per-file engine errors are shown as plain warnings on the file, in the graph and in the review panel, with the engine's own message. Repeated identical submissions reuse the local acknowledgement. A timed-out POST leaves the local run awaiting reconciliation because the engine might have accepted it. A deliberate new attempt after reconciliation requires the original bytes and a new application-level Idempotency-Key header. This key is local to Next.js.

Still open on the engine side: idempotency of `POST /claims`, authentication (the service trusts its private network), model version and cache status in the response. Citation checks establish referential integrity; assessing semantic support requires a separate evaluation.

Run `make check` (validation, lint, types, unit tests, engine tests, build) and `make test-e2e` (the HTTP and database suites on a disposable database in mock mode). `make eval` runs a new live benchmark through the application. `src/lib/ai/agents.test.ts` checks the validators and evidence views against real agents responses saved in `src/lib/ai/agents-responses/`.
