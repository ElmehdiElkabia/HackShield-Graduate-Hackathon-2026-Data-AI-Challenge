# Task 09.2: live FastAPI and multimodal AI integration report

Branch `integration/osiris-live`, 2026-12-10. Every result below was observed on this machine (8 logical cores, 15 GB RAM, no GPU in Docker). Nothing was committed or pushed. The agents service (`apps/agents/app`) was not modified.

## 1. API compatibility report

| Area | Engine (`apps/agents`) | Web before | Status |
|---|---|---|---|
| `GET /health` | `{service, status: "healthy"}` | reads it | compatible |
| `POST /claims` | multipart: `claim` (JSON string) + `files[]`; 202 `{job_id, claim_id, status: "queued", status_url, created_at}` | same shape (`ackSchema`) | compatible |
| `GET /claims/jobs/{id}` | job with the same 10 step names, result inline | `jobSchema` checks names and order | compatible |
| Error body | `{status: "error", claim_id, error, errors[]}`, the same 6 codes | `apiError` enum | compatible |
| Files | `f1…fN` in upload order; `inputs[]` echo filename, size, MIME | manifest checked per index (filename, size) | compatible, verified on all live runs |
| SVG trust | trusted when the SHA-256 (CRLF-normalised) matches a kit drawing | the web validates SVG but never rewrites bytes | compatible: kit drawings trusted (0.90, `svg-labels`); an altered SVG gets 0.60 and `unknown-svg-labels` and goes to a person. Upload security unchanged |
| Routing | covered above the 5,000 EUR payout limit → `human_review` | refine required `undetermined ⇔ needs_human_review` | **incompatible**: valid engine results were rejected. Fixed (one-way rule) |
| Extra fields | `cited_clauses`, `fraud.risk`, `fraud.details[]`, `consistency.details[]` | kept by loose parsing, but untyped, unvalidated, unused | now typed, validated when present, used by the graph |
| Extracted damage | `attributes.zone` (estimate, drawings, photos) | component keys lacked `zone` | fixed |
| Policy period | `ev-policy-period` (`effective_from/to`, `incident_in_period`) | row had no source | now cited |
| Queue full | 503, `internal_error`, "Too many claims are waiting…" (more than 20 queued) | treated as unknown outcome | now `engine_busy` (definite: no job created) |
| Job lifetime | in memory, 1 h after finishing; lost on restart → 404 `job_not_found` | open run stayed open | now closed as `job_lost` |
| Auth | none (trusts its network) | Bearer only if `AI_ENGINE_TOKEN` set | engine kept private (see 3) |
| Provenance | `produced_by` is always `rule-arbiter`; `attributes.method` per fact; no model version, no cache flag | engine mode only | see 8 |

## 2. Integration changes

Web (`apps/web`):

- `lib/ai/validation.ts`: one-way rule (undetermined ⇒ human review). `cited_clauses` must equal the ordered union of the assertions' clause IDs. Every `details[].evidence_ids` entry must exist. All required-field and reference checks are unchanged.
- `lib/ai/types.ts`: optional `cited_clauses`, `fraud.risk`, `fraud.details`, `consistency.details` (`EvidenceDetail`).
- `lib/ai/live.ts`, `http.ts`: the engine's own 503 becomes `engine_busy` with a plain message; proxy 503s stay "unknown outcome".
- `lib/ai/persistence.ts`: `engine_busy` ends the run, releases its key and restores the claim's previous status. A "job not found" for an open run records a failed job (`job_lost`), audited, and never resubmits. Earlier runs are untouched.
- `lib/ai/config.ts`: empty duration variables count as unset. This bug was found by the live run: Compose passes unset variables as `""`.
- `lib/analysis/graph.ts`: signal and issue nodes link to the evidence named in `details[].evidence_ids`, matched by code. A missing ID becomes a broken edge. Per-file engine messages appear on file nodes.
- `lib/analysis/contradictions.ts`: `zone` read, one row per extracted zone with its own source, policy period cites `ev-policy-period`. Nothing missing is filled in.
- `lib/analysis/inference.ts` (new): provenance from documented fields, and per-file errors as plain warnings that keep the engine's message.
- `features/workspace/claim/provenance.tsx`, `explorer.tsx`, `review.tsx`, `kit/kit.css`: the notice "How this live result was produced" and the plain warnings.
- Tests: `lib/ai/agents.test.ts` (new, 6 tests on real engine responses saved in `lib/ai/agents-responses/`), 2 more in `ai.test.ts`.
- `scripts/ops/load-samples.mjs`: follows a run left queued or running by an interrupted start, instead of reporting it as unfinished.

Deployment: `apps/agents/Dockerfile` (new), `docker-compose.yml`, `.dockerignore`, `.env.example`, `docs/AI_INTEGRATION.md`, `README.md`.

## 3. Live service configuration

- `docker compose --profile live up -d --build` with `AI_ENGINE_MODE=live`, `AI_ENGINE_URL=http://agents:8000`. Without the profile, the stack is the mock-only stack as before (`docker compose config --services`: postgres, migrations, web, samples).
- `agents` (247 MB image): Python 3.12 slim, non-root (uid 10001), read-only root, `/tmp` tmpfs, all capabilities dropped, healthcheck on `/health`. The photo cache is the `agents_photo_cache` volume. The image holds the code, policies, contract, kit drawings and schema. It does **not** hold `claims.json` or `expected-results.json`, so the API demonstrably works without the expected labels.
- `vision`: official `ghcr.io/ggml-org/llama.cpp:server` (build 13151), pinned by digest. CPU, 4 threads, `--ctx-size 2048 --parallel 1 --cache-ram 0 --no-webui`, uid 10002, read-only, weights mounted read-only from `VISION_MODEL_DIR`. The model loads in about 6 s.
- Network: `ai` is `internal: true`, so neither service publishes a port, neither can reach the internet, and only `web` joins both networks.
- Native development: see `docs/AI_INTEGRATION.md` (uvicorn on 8000, vision container on `127.0.0.1:8080`).

## 4. Actual official scenario results

The run was an isolated stack (project `vericlaim-livecheck`, port 3099, its own volumes and image tags). The `samples` job created the four dossiers through the web API, uploaded the kit files and analysed them live.

| Case | Web reference | Decision | Route | Risk | Eligible | Clauses | Expected | Match |
|---|---|---|---|---|---|---|---|---|
| CLM-SYN-001 | CLM-2026-000001 | covered | automatic | low | 1,550.00 EUR | C-01, C-05 | covered / automatic / low / 1550 / C-01, C-05 | yes |
| CLM-SYN-002 | CLM-2026-000002 | undetermined | human_review | unknown | — | C-03 | undetermined / human_review / C-03 | yes |
| CLM-SYN-003 | CLM-2026-000003 | undetermined | fraud_review | high | — | C-01, C-04 | undetermined / fraud_review / high / C-01, C-04 | yes |
| CLM-SYN-004 | CLM-2026-000004 | not_covered | automatic | low | — | C-02 | not_covered / automatic / C-02 | yes |

- No mismatches; the expected labels were not changed.
- Engine `produced_by` was `rule-arbiter` and engine time 3–5 ms: these four cases contain drawings and text, no photographs, so no model ran.
- There was one analysis run per claim and exactly four `POST /claims` in the engine log.
- The engine received the web's references (CLM-2026-…), not the official IDs.
- The first attempt failed with a 500 after a successful submission (the empty-variable bug above). After the fix, the interrupted run was completed by polling its existing job, not resubmitted.

## 5. Real photograph inference result

**Not completed with a real photograph.** No authorized vehicle photo exists on this machine. `data/vehide/` holds only its README, and VehiDE needs a Kaggle download, which only the user can do. Following the synthetic-data rule, I drew a synthetic car with a dented, scratched front door (1024×640 PNG). This exercises the full path, but the answer says nothing about accuracy on real photos.

Measured with the CPU vision container:

| Case | Path | Result | Time |
|---|---|---|---|
| Synthetic car, fresh | engine only | `ev-photo-f1` "minor damage on the door", confidence 0.60, `method: vision-model`, `zone: door` → undetermined / human_review | 8.4 s (llama.cpp: prompt 6.2–7.1 s for 454–518 tokens, generation 1.1–1.2 s for 33 tokens) |
| Same photo again | engine only | identical answer from the engine's photo cache | 20 ms |
| Synthetic car (CLM-2026-000005) | web → engine → vision | same fact; run valid, provenance live, claim awaiting review, file f1 mapped to the stored upload | engine 8,981 ms, browser poll wall 9.5 s |
| Non-car pattern | engine only | per-file `low_quality` "doesn't show a car", no fact | 7.3 s |
| Model too slow (`VISION_TIMEOUT_S=2`, CLM-2026-000006) | web | per-file `internal_error` "was too slow", no fact, human review, valid | 2.2 s |
| Model down (container stopped, CLM-2026-000007) | web | "the vision model is not available", no fact, human review, valid | 0.6 s |
| Two fresh photos in one claim | engine only | f1 analysed; **f2 "too slow"**: the 14 s budget is per claim | 14.0 s |

The AI team's conservative rules held in every case: the fixed 0.60 confidence and human review whenever a photo is involved.

## 6. Evidence visualization verification

Unit tests on real engine responses (`agents.test.ts`) confirm the logic:

- **CLM-SYN-003 graph:** each of the 3 fraud signals and 3 consistency issues links to the two pieces of evidence its detail compares, with no broken edges. For example, the date signal links `ev-form-incident-date` and `ev-pdf-estimate-date`.
- **Declared vs Extracted:** amount EUR 1,850.00 from `ev-pdf-estimate-amount`; date 2026-11-18; two zone rows ("aile avant gauche et portiere avant gauche", "portiere avant gauche"), each with its source and no invented declared value; policy period within, citing `ev-policy-period`.
- **Provenance:** rules + kit drawing + no photos for the kit cases; "Vision model unavailable" for a failed photo.

**Browser check of these pages: pending.** It needs a sign-in on the live-check stack (port 3099), which only the user can do.

## 7. Error handling verification

| Situation | How verified | Observed |
|---|---|---|
| Invalid input (422) | unit tests | `invalid_input`, run failed, no replay |
| Low quality | engine (blurry photo; non-car) | per-file `low_quality`, plain warning, human review |
| Extraction failure | engine (broken PDF) | per-file `extraction_failed`, other evidence kept, human review |
| Citation failure | unit (mapping only) | not triggerable from outside the engine; shown as "rejected a citation, sent to a person" |
| Queue saturation | live: 21 queued photo jobs with the model paused, then a web submission | engine 503 on the 22nd and 23rd; web `503 engine_busy` "The AI engine is busy…"; run FAILED `engine_busy`, key released, claim back to RECEIVED, audited; the same request later succeeded as a new run, the failed one kept |
| Expired or lost job | live: engine restarted mid-job (CLM-2026-000010) | run FAILED `job_lost` with "Start a new analysis", claim failed, audited, not resubmitted; FAILED claims can be analysed again |
| Engine unavailable | unit tests, model-down run | 503 unavailable, no details leaked |
| Polling timeout | unit test | stops at the deadline, job keeps running |
| Uncertain submission | unit test, plus the live 500 above | `submission_unknown`, never resubmitted; the loader resumed by polling |

## 8. Provenance limitations

The live notice lists the following, each read from a documented field:

- **Rule arbiter:** from `produced_by`.
- **Kit drawing / Untrusted drawing:** from `attributes.method` (`svg-labels` / `unknown-svg-labels`).
- **Vision model:** a photo fact with `method: vision-model`.
- **Vision model unavailable:** a per-file `internal_error` on a photo.
- **Photo rejected:** a per-file `low_quality` or `extraction_failed`.
- **Unknown producer:** any other `produced_by`.

Two things cannot be told from the response, so the app does not claim them: whether a photo answer was fresh or cached, and the model version. A fresh and a cached answer are byte-identical apart from `timings_ms.image_agent` (about 9,000 ms vs under 50 ms), and timing is not used as proof. "Live" means the engine answered, not that a model ran.

## 9. Docker deployment instructions

```bash
apps/agents/scripts/get_model.sh                          # once: 1.5 GB of weights into apps/agents/models
# in .env: AI_ENGINE_MODE=live and AI_ENGINE_URL=http://agents:8000
docker compose --profile live up -d --build --wait
```

- Mock only, as before: `docker compose up -d --wait`.
- On CPU, keep one fresh photo per claim, or raise `VISION_TIMEOUT_S` and `AI_ENGINE_POLL_TIMEOUT_MS` together; this trades away the 15 s target.
- For a GPU host, set `VERICLAIM_VISION_IMAGE` to a CUDA build of llama.cpp.

## 10. Actual test results

| Check | Result |
|---|---|
| `npm test` (web unit) | 95 pass, 0 fail |
| `npx tsc --noEmit`, `npm run lint`, `npx prisma validate`, `migrate status` | OK |
| `npm run build` | OK |
| DB regression `scripts/ops/http-regression.sh` (disposable PostgreSQL, mock mode, port 3001) | auth 18 checks; claims OK; management 10/10; files 10/10; analysis 4/4; review 9/9; evaluation 11/11; security 8/8 |
| Agents `pytest` | 1853 passed |
| `docker compose config` (default and `--profile live`) | valid |
| Live stack | four official cases match (4); photo and error paths (5, 7) |
| Browser | pending sign-in (6) |

Mock mode still works: the regression suites run against the web mock, and the user's own stack on port 3000 (mock) was not touched.

## 11. Remaining blockers

1. **No real photograph tested yet.** An authorized vehicle photo is needed, for example from VehiDE (Apache 2.0) in `data/vehide/`, never committed.
2. **CPU latency.** About 9 s per fresh photo, so a second fresh photo in the same claim exceeds the engine's 14 s budget. A GPU or a different budget is a deployment decision; the AI rules are unchanged.
3. **Engine-side gaps.** No authentication (kept private by the network instead), no idempotency on `POST /claims`, jobs in memory only, a single worker, and no model version or cache flag in the response.
4. **Browser visual check** of the live pages is pending.

## 12. Recommended commit message

```
feat(ai): connect the web app to the live agents service and llama.cpp vision

- accept covered/refused results routed to human review (payout limit);
  undetermined must still go to a person
- type and validate the engine's cited_clauses and fraud/consistency details;
  link graph signals and issues to the evidence they compare
- read extracted zones and the policy-period evidence in Declared vs Extracted
- show how a live result was produced (rules, kit drawing, vision model,
  model unavailable) from documented fields only
- handle a full engine queue (engine_busy) and jobs the engine forgot
  (job_lost) without resubmitting; plain per-file warnings
- treat empty env durations as unset (Compose pass-through)
- Docker: private agents service and pinned llama.cpp CPU server behind the
  "live" profile on an internal network; weights mounted read-only
- tests against real agents responses; loader resumes interrupted runs
```

## 13. Requirements for Task 12.1: real AI evaluation

1. **Data.** The user downloads an authorized photo set (VehiDE, Apache 2.0, cite it) into `data/vehide/`; it is never committed. Pick a fixed, documented subset and map its annotation classes to the engine's parts (`door`, `hood`, `front_bumper`, `rear_bumper`, `headlamp`, `fender`, `trunk`, `window`, `other`) and to severity. Pair the photos with synthetic declarations. Labels stay in the evaluation dataset only and never reach the engine.
2. **Runner.** The evaluation lab must accept photo attachments in imported datasets (today a case lists bundled kit files only), stored privately like uploads. Every case goes through the web API, `analyseCase` and FastAPI, exactly like a user claim.
3. **Metrics per photo:** car detected, damage present (precision and recall), part accuracy, severity agreement, `low_quality` rejections, timeouts. **Per claim:** decision, route and clause agreement, the share routed to people (every photo claim is today, because of the fixed 0.60), and the payout-limit cases.
4. **Timing.** p50/p95 for engine total and `image_agent`, measured with the photo cache emptied (a fresh `agents_photo_cache` volume) and reported separately from cached runs. State the hardware (CPU threads or GPU) and `VISION_TIMEOUT_S`. Include claims with one, two and three photos.
5. **Honesty rules.** Never mix `web-mock` or synthetic-fixture results with live ones. Report `produced_by` and `method` for every case. Count model errors and timeouts as failures, not exclusions. Run with expected labels absent from the engine image, as now.
6. **Asks to the AI team** (do not change their code from the web side): model ID and version, a cache-hit flag per photo fact, an idempotency key on `POST /claims`, and a shared token for the engine.
