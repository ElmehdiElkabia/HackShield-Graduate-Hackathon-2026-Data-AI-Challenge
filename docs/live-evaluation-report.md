# Live integration and evaluation, 10 December 2026

The four official dossiers passed through the deployed web application and FastAPI. The benchmark and its four results already existed in PostgreSQL. This verification reused them. A separate public photograph produced a door-damage finding through the same application after an initial timeout. The official cases exercise deterministic processing. Only the photograph exercised llama.cpp.

## Handover and provenance

The checkout started clean on `integration/osiris-live` at `7bc850e`, after the agents merge `df38859`. There were no unmerged index entries. Claude had integrated multipart submission, ordered file mapping, ten-step polling, response validation, evidence persistence, citations, the graph and structured comparisons. Its earlier isolated run also tested full queues, lost jobs and interrupted polling. Those historical results and the original example decision remain available. [Task 09 handover](live-ai-integration-report.md) · [Historical example](../results/example-decision.json)

The new check compared every saved benchmark declaration against the official input, allowing only the application's assigned claim ID. All six file mappings matched the original file bytes by SHA-256, and matched engine input names, sizes and ordered IDs. The engine image contained no expected-results file. Its health endpoint returned healthy, all four job IDs still resolved to done, and its log contained exactly four claim submissions during the benchmark window. Other workspace and stress jobs account for additional submissions outside that window.

| Official case | Engine job | Decision / route | Risk | Eligible EUR | Clauses |
|---|---|---|---|---:|---|
| CLM-SYN-001 | job-743c84678b527a32 | covered / automatic | low | 1,550 | C-01, C-05 |
| CLM-SYN-002 | job-4bb2682d5f0ca087 | undetermined / human_review | unknown | — | C-03 |
| CLM-SYN-003 | job-6e5a9c90616bd180 | undetermined / fraud_review | high | — | C-01, C-04 |
| CLM-SYN-004 | job-8cd7e939210aa81f | not_covered / automatic | low | — | C-02 |

The observed producer was `rule-arbiter`. The three drawings were recognized kit SVGs. The fourth dossier had only a document. Logs, corresponding live job IDs and snapshots establish deterministic FastAPI execution. The benchmark export retains its original `UNKNOWN` provenance classification because the application has no engine attestation. Runtime model and app version fields were empty. The isolated mock regression and seeded fixture data contribute zero cases to these metrics. [Actual benchmark export](../results/live-benchmark-2026-12-10.json)

## Decisions, evidence and time

The official split is public development data. Decision accuracy, route accuracy and risk agreement were each 4/4. Automatic-route precision was 2/2. Human-review precision and recall were each 1/1, as were fraud-review precision and recall. Two of four cases abstained and zero of four failed. Both confusion matrices are diagonal and include a failed-output column in the JSON export. No case has a verified fraud label.

All 4/4 outputs validated, 26/26 top-level citations existed, 29/29 assertion evidence references resolved, 6/6 assertion clause references existed, 6/6 required clauses appeared, and 65/65 evidence sources resolved. The live benchmark rejected zero outputs. There were nine assertions and zero human assessments, so semantic accuracy and agreement for this cohort are unmeasured. In a separate test the raw-file copies were physically removed after extraction for each official case. Replaying the Blind Arbiter from the validated store and extraction errors reproduced each decision and letter. Invalid citation tests passed.

| Duration in ms | n | Mean | Median | p95 |
|---|---:|---:|---:|---:|
| Engine total | 4 | 3.045 | 2.995 | 4.11 |
| Web submit through terminal poll | 4 | 51.75 | 49.5 | 78 |
| Case start through persisted finish, including intake | 4 | 93.5 | 93.5 | 121 |

The four case lifetimes were 121, 116, 71 and 66 ms. Two cases ran concurrently and the complete benchmark took 203 ms. The export records each stage's executed count, mean, median and nearest-rank p95. No executed step failed in these four dossiers. Skipped stages contribute no timing. The review found integer rounding turned real sub-millisecond means into zeros and the reported median used the lower middle value. New scores and selected historical run details/exports now use fractional millisecond means and the arithmetic median, preserving stored historical records.

## Public photograph

Garitzko released *Damaged car door* into the public domain. Visual inspection showed the damaged car side without a visible person or readable registration. The uploaded derivative omitted EXIF, used the neutral filename `vehicle.jpg` and accompanied a synthetic collision declaration and kit estimate. The engine received no photographer caption or expected damage label. [Original and license](https://commons.wikimedia.org/wiki/File:Damaged_car_door.jpg)

| Attempt on CLM-2026-000026 | Model evidence | Image stage ms | Engine total ms | Web submit to done ms |
|---|---|---:|---:|---:|
| First request on loaded server | Task 0 started and was canceled at the deadline. File f1 had an internal error and no image fact | 14,078.53 | 14,083.99 | 14,276 |
| Same dossier, explicit retry | Task 4 reused the prompt prefix and generated 34 tokens. Prompt evaluation 33.60 ms, generation 1,205.62 ms | 1,292.08 | 1,294.71 | 1,401 |
| Deliberate saved-answer replay | One saved answer on disk, identical finding, no third llama.cpp request | 19.83 | 21.92 | 411 |

Each row has one observation on the same image. All three returned undetermined / human_review. Two attempts yielded the same finding, with one successful model generation and one saved-answer replay. The initial timeout remains in analysis history. A separate model-outage control with an empty temporary cache and a refused connection produced a file-level internal error and human review. Model process startup latency was not benchmarked in this session.

The result identifies a vehicle through a photo finding, damage present, component `door`, severity `moderate`, confidence 0.60 and source `f1#photo` (`ev-photo-f1`). Make, model, side and a specific damage subtype were not established by the engine. The damage flag and severity are separate fields. The successful retry had a warm llama.cpp prompt and executed generation. Timing alone cannot identify a cache hit. The interface now avoids asserting that every rejected photograph failed before model execution.

The host used an Intel i7-1165G7, 8 logical CPUs and 15 GiB RAM, with the Compose CPU llama.cpp image, Qwen3-VL-2B-Instruct Q4_K_M and Q8_0 projector, context 2048, parallelism 1 and a 14 s vision budget. All inference was local. External inference fees were zero. Energy and amortized hardware cost were not metered. A cost estimate needs measured kWh times the electricity tariff, plus hardware and operator cost allocated across all attempted claims.

## Additional datasets and stress tests

The existing AI evaluator exercised 40 development regressions and 12 additional check cases in each input mode. Both sets were known during fixes. Exact match requires decision, route and eligible amount together. Abstention counts both undetermined routes.

| Dataset / input treatment | Exact | Incorrect | Abstained | Crashes |
|---|---:|---:|---:|---:|
| 40 regressions, drawings explicitly trusted | 40/40 | 0/40 | 20/40 | 0/40 |
| Same 40, ordinary multipart API uploads | 24/40 | 16/40 | 32/40 | 0/40 |
| 12 checks, drawings explicitly trusted | 12/12 | 0/12 | 4/12 | 0/12 |
| Same 12, ordinary multipart API uploads | 3/12 | 9/12 | 12/12 | 0/12 |

The upload evaluator uses FastAPI TestClient and the actual engine. Through that boundary, 20 expected approvals went to ordinary review and five expected fraud reviews went to ordinary review. Zero of 52 met the evaluator's unsafe-answer definition. In the trusted 40, document extraction failed on 1/38 files and image extraction on 1/33 files. No independently held-out labelled cohort was supplied. The single public photograph is a functional check. The AI team's historical photo suite requires the absent local `data/raw` collection. Its measurements remain historical. [AI team metrics](../results/metrics.md)

The Stress Laboratory persisted seven independent comparisons based on case 001. Each baseline returned covered / automatic. Removing the estimate or removing the image resulted in undetermined / human_review. Changing EUR 1,850 to EUR 5,550, changing the incident date to 21 November, or declaring “There was no collision” each resulted in undetermined / fraud_review. Adding the unreadable PDF marked that file unreadable and routed to human review. The laboratory's simulated engine outage recorded a failed analysis and no decision. A separate real connection-refusal test exercised the production HTTP client for both health and submission, with a recoverable 503. The original dossiers and the live services remained available. The AI perturbation runner also passed 65/65 fixed scenarios and 300/300 seeded combinations.

## Verification and reproduction

- From the repository root, use the documented live environment and run `docker compose --profile live up -d --build --wait`. Inspect services with `docker compose --profile live ps`. The web, agents, vision and PostgreSQL services passed health checks. `docker compose run --rm --no-deps -T migrations npx prisma migrate status` found all nine migrations applied. [Setup](AI_INTEGRATION.md)
- Sign in locally and open `/evaluation?run=d0ef5983-4c36-4647-92fb-2e2f0c877b93`. In a fresh database select the official dataset in Benchmark runs and execute it once. Use Reports for JSON/CSV. The existing run was exported successfully in both formats. Open Stress testing and use the parameters above on case 001. Photo attachments use the normal private dossier intake. The dataset import supports bundled files only.
- To reproduce the public photo, download the original linked above (SHA-1 `dfd127f86c19e6e496737fc50837805d9fc9b061`). With Pillow, convert to RGB, call `thumbnail((1024, 768))`, then save as JPEG at quality 88 with empty EXIF. The uploaded SHA-256 was `0389367beeb01140a423eac0123b11d574e64a576ea60d474f38a04241cc04e0`. Use policy POL-SYN-AUTO-001, collision on 2026-11-17, “Side impact while parking.”, EUR 1,850 and the kit estimate. Open Analysis to follow the job, then compare its image evidence and timestamps with `docker compose --profile live logs --timestamps vision`.
- In `apps/web`, `npm test` passed 96 tests. `npm run lint`, `npx tsc --noEmit`, `npx prisma validate` and `npm run build` passed. The production web image rebuilt and passed readiness. On isolated PostgreSQL and private storage, `bash scripts/ops/http-regression.sh` passed all eight suites: auth 18 checks, claims replay/mapping/persistence/audit, claim management 10, files 10, analysis 4, review 9, evaluation 11, security 8. The run used mock mode. `bash scripts/ops/container-smoke.sh` passed startup, restart, backup and restore, with its isolated volumes retained. [Disposable test setup](DEPLOYMENT.md#development-and-ci)
- In `apps/agents`, `.venv/bin/python -m pytest -q` passed all 1,853 collected tests. `.venv/bin/python -m pytest -o addopts='' -q tests/test_official_cases.py::test_the_arbiter_is_blind tests/test_citations.py` passed 25 tests. `.venv/bin/python -m eval.perturbations` passed. The initial sandboxed FastAPI test runs stalled; the completed Python runs used local socket access. Rerun the existing additional evaluator without overwriting historical outputs with the command below.

```bash
cd apps/agents
.venv/bin/python - <<'PY'
from pathlib import Path
from tempfile import mkdtemp
from shutil import copy
from eval import run_eval

output = Path(mkdtemp(prefix="vericlaim-evaluation-"))
copy(run_eval.RESULTS_DIR / "first-score.json", output)
run_eval.RESULTS_DIR = output
raise SystemExit(run_eval.main([]))
PY
```

- In authenticated headless Brave, the dashboard, claims list and dossier, analysis, evidence graph, evidence library, fraud and human review, audit trail and all nine evaluation tabs rendered. The graph rendered 32 nodes on the fraud benchmark dossier. The history, comparisons, decision and routing matrices, citation checks, latency chart, report controls and agreement view were accessible. No human assessment was entered on behalf of a reviewer.

## Jury readiness and Task 14.1

The public four-case demonstration, traceability walkthrough and review routing are reproducible. A fresh CPU photograph exceeded the deadline once, so a guaranteed fresh-photo demonstration under 15 seconds remains unproven. The engine has one worker, volatile jobs, no engine-side idempotency and no per-response cache or version attestation. Existing behavior handles uncertain delivery without automatically resubmitting. Coordinate durable job IDs, idempotency and model/cache metadata with the AI team.

Before the jury run, record the release SHA and image digests, repeat cold and warm one- and multi-photo trials on the presentation hardware, and rehearse queue saturation and interrupted polling on an isolated stack. Lock an independently annotated photo cohort before tuning and have a human assess assertion support and disagreement. Keep first attempts, timeouts, cache hits and retries visible in the report. Human review remains necessary for photo decisions.
