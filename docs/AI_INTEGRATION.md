# Agents integration v1.0

[API_README.md](../apps/API_README.md) defines the wire contract. The AI service is the FastAPI application in `apps/agents` (`app/main.py`); see its [README](../apps/agents/README.md). The former `apps/ai-engine` skeleton is no longer tracked. The web app talks to it in `AI_ENGINE_MODE=live`; `mock` keeps the four static fixtures for work without the engine.

## Running live with Docker

```bash
make setup && make model && apps/agents/scripts/get_speech_model.sh && make up
```

`make up` starts the `live` Compose profile with `AI_ENGINE_MODE=live`, whatever the root `.env` says, and `make health` checks web → FastAPI → vision end to end. Inside Docker the web container always uses `http://agents:8000` and the engine always uses `http://vision:8080/v1` (set in `docker-compose.yml`); the root `.env`'s `AI_ENGINE_URL` and `LLM_BASE_URL` are the host addresses for `make dev`. The `live` profile adds two private services, without published ports, on an internal network that only the web container joins and that has no route to the internet:

- `agents`: the FastAPI service (`apps/agents/Dockerfile`), non-root and read-only. Its image holds the code, the policies, the contract, the kit drawings and the EvidenceStore schema. The kit claims and their expected results are left out: the API never reads them. Photo answers are cached in the `agents_photo_cache` volume.
- `vision`: the official llama.cpp CPU server image (pinned by digest) serving Qwen3-VL 2B. The weights are not in any image; they are mounted read-only from `VISION_MODEL_DIR` (default `apps/agents/models`, filled by `make model`). The engine receives only `LLM_BASE_URL`, `LLM_MODEL`, `LLM_TIMEOUT_S` and `SPEECH_MODEL_DIR`: no database or administrator secret.

The speech model (Whisper small) runs inside `agents`. Its weights are mounted read-only from `apps/agents/models/faster-whisper-small`, filled by `apps/agents/scripts/get_speech_model.sh`. Download them before the first `make up`: otherwise Docker creates that folder itself, and on Linux it then belongs to root.

For native development, `make dev` starts FastAPI on the host (`AI_ENGINE_URL`, default `http://127.0.0.1:8000`) next to Next.js when `AI_ENGINE_MODE=live`; `make agents` starts it alone. `app/config.py` reads `DATA_DIR`, `LLM_BASE_URL`, `LLM_MODEL`, `LLM_TIMEOUT_S` and `SPEECH_MODEL_DIR` from the environment, else from the root `.env` (parsed, never loaded into the process environment). The vision model is `apps/agents/scripts/start_model.sh` when `llama-server` is installed; otherwise run the same pinned image, reachable from this computer only:

```bash
docker run -d --name vericlaim-vision -p 127.0.0.1:8080:8080 -v "$PWD/apps/agents/models:/models:ro" \
  ghcr.io/ggml-org/llama.cpp:server@sha256:a43fd2e2f8bb0caf7cf5ba80cbd017e4ba350ee72cfa91dcde8777b6950b444b \
  --model /models/Qwen3VL-2B-Instruct-Q4_K_M.gguf --mmproj /models/mmproj-Qwen3VL-2B-Instruct-Q8_0.gguf \
  --host 0.0.0.0 --port 8080 --ctx-size 2048 --parallel 1 --cache-ram 0 --no-webui
```

`make mock` stops `agents` and `vision` (without removing anything) and starts web with `AI_ENGINE_MODE=mock`. On a CPU a fresh photo takes 9 to 28 s (18 to 28 s in Docker on a MacBook Air M3) and a cached one about 20 ms. `LLM_TIMEOUT_S` (default 14; formerly `VISION_TIMEOUT_S` in Compose) bounds the model's time per claim; raise `AI_ENGINE_POLL_TIMEOUT_MS` with it. Without a GPU, use `LLM_TIMEOUT_S=45` and `AI_ENGINE_POLL_TIMEOUT_MS=60000`. `make vision-check PHOTO=car.jpg` sends one real, timed request to the running model.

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
| AI_ENGINE_AUDIO_TIMEOUT_MS | Voice declaration (speech-to-text plus extraction) timeout, default 90000, max 300000 |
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

## Voice declaration (POST /claims/extract-audio)

The fourth intake method on **New claim** (Manual Claim, Import Dossier, Voice Declaration, Load Sample Dossier). The browser never calls FastAPI. It sends the recording to the web server (`POST /api/claims/extract-audio`, authenticated, same-origin, `claims:create`). The web server validates it and forwards it to the private engine. Speech-to-text and field extraction run in the agents service (`app/speech.py` and `app/agents/voice.py`). The web app validates the answer, shows the transcript, pre-fills the claim form, and saves nothing until the analyst confirms the claim.

**Status on 10 December 2026:** the agents service exposes this endpoint, and it was tested end to end in the application: a French recording became claim CLM-2026-000006, covered for 1,550 EUR. It uses Whisper small on the CPU, then rules that read the fields in French and English. In Arabic it returns the transcript only. It reads one recording at a time. Only computer voices were tested. Against an older engine without the endpoint, the web app answers `501 audio_not_supported` ("Enter the claim manually") and never substitutes the fixture. In mock mode it returns a labelled test fixture: `source: "test_fixture"`, `produced_by: "web-mock-fixture"`, a transcript beginning `[Test fixture, not a transcription of your recording]`, and a warning. The UI, the review step and the claim page all show it as a test fixture.

### Request (web server to engine)

`POST {AI_ENGINE_URL}/claims/extract-audio`, `multipart/form-data`, with `Authorization: Bearer {AI_ENGINE_TOKEN}` when configured.

| Part | Required | Content |
|---|---|---|
| `audio` | yes | One file, named `declaration.<ext>`, with a content type from the table below. The web server checks the format from the bytes |
| `language` | no | `fr`, `en` or `ar`. Absent means detect automatically |

| Format | Content type | Typical source |
|---|---|---|
| WEBM (Opus) | `audio/webm` | Chrome, Edge and Firefox MediaRecorder |
| OGG (Opus) | `audio/ogg` | Firefox MediaRecorder, uploads |
| MP4 / M4A (AAC) | `audio/mp4` | Safari MediaRecorder, phone recordings |
| MP3 | `audio/mpeg` | Uploads |
| WAV (PCM) | `audio/wav` | Uploads |

Limits enforced by the web app: at most 10 MiB, at least 512 bytes, and at most 2:00 of audio. Duration is checked in the browser: recording stops at 2:00 and longer uploads are refused when the browser can read their duration. The engine enforces the duration too (`422 audio_too_long`), because recorded WEBM often carries no duration header.

### Response (200)

```json
{
  "transcript": "Bonjour, j'appelle pour la police POL-SYN-AUTO-003 ...",
  "language": "fr",
  "extracted_claim": {
    "policy_id": "POL-SYN-AUTO-003",
    "incident": { "date": "2026-11-28", "type": "collision", "description": "..." },
    "estimated_amount_eur": null,
    "reported_by": "policyholder"
  },
  "missing_fields": ["estimated_amount_eur"],
  "warnings": [],
  "timings_ms": { "transcription": 4120, "extraction": 3, "total": 4123 },
  "produced_by": "agents-whisper-small"
}
```

- Each extracted value may be `null` or absent. **Do not infer values that were not said**: a field that was not stated must be `null` and listed in `missing_fields`. Field names: `policy_id`, `incident.date`, `incident.type`, `incident.description`, `estimated_amount_eur`, `reported_by`.
- The web app checks every value with the claim form's own rules: policy `^[A-Z0-9][A-Z0-9-]{2,63}$` (uppercased), date `YYYY-MM-DD` not in the future, type snake_case (`collision`, `mechanical_failure`, …), amount with at most two decimals, description up to 2000 characters, `reported_by` up to 80. A value that fails is left empty, with a warning. A field listed in `missing_fields` stays empty even if a value is also sent. The engine leaves relative dates such as "yesterday", and dates without a year, missing.
- `transcript` (up to 20 000 characters) is required. An empty transcript is reported as `422 no_speech`. `warnings` holds up to 20 strings of up to 500 characters. `timings_ms` maps step names to non-negative milliseconds. `produced_by` is optional (`[\w.:-]{1,80}`).
- Any other status, malformed JSON or schema violation becomes `502 invalid_response`.

### Errors (engine to web)

| Engine answer | Web answer to the browser |
|---|---|
| 404, 405 or 501 without an error body (endpoint missing) | 501 `audio_not_supported` |
| 400, 415 or 422 with `{"error": {"code": "...", "message": "..."}}` (code `^[a-z][a-z0-9_]{1,39}$`, message up to 300 characters, shown to the analyst) | 422 with the same code and message, for example `low_quality`, `audio_too_long`, `unsupported_audio`, `no_speech` |
| 413 | 413 `payload_too_large` |
| 429 or 503 (another recording is being read, or the speech model is not installed) | 503 `transcription_busy` |
| No connection | 503 `transcription_unavailable` |
| No answer within `AI_ENGINE_AUDIO_TIMEOUT_MS` | 504 `transcription_timeout` |
| Anything else | 502 `transcription_failed` |

### What the web app stores

Each successful extraction is recorded server-side as a `VoiceDeclaration` row: transcript, language, producer, a fixture flag, the validated fields, the SHA-256 and size of the audio, and its author. When the analyst confirms the claim (`POST /api/claims` with `intake: {"method": "voice", "declaration_id": "..."}`), that row is linked to the claim inside the same transaction. A declaration links once, only for its author, and within 24 hours. The claim's `intakeMethod` is `VOICE`. The browser then uploads the same recording to `POST /api/claims/{id}/voice`, which accepts only bytes whose SHA-256 matches. It is kept privately in evidence storage and played back through `GET /api/claims/{id}/voice/recording`. The storage cleanup treats it as referenced.

The transcript and the recording are a **declaration source**, not evidence. They are not `ClaimFile` rows, are never uploaded as `.txt` (which the engine could read as a repair estimate), and are not sent with `POST /claims`. The analysis receives the claim fields the analyst confirmed plus the evidence files, exactly as before. Forwarding raw audio or the transcript to `POST /claims` (as an `audio` source in the EvidenceStore) needs an explicit agreement between the web and AI sides first.

