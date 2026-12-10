# VeriClaim release check · 10 December 2026

Candidate `9fff7f21d1bc28ea309c3b99bc8eac7beece3bcf` on `integration/osiris-live`. The remote target `BRANCH_Osiris` was `df3885926a70d5e11b4897535d7938651dc2673c`, an ancestor of the candidate. The checkout initially had no changes or merge conflicts. This audit changed submission documentation only.

**READY for the AXA hackathon web demonstration and merge review.** The candidate passed local full-stack regression and both hosted CI jobs. The principal demonstration risk is a fresh CPU photograph exceeding the vision deadline. This audit used the already verified photograph and retained the timeout alongside the successful retry. [GitHub Actions run 48626585748](https://github.com/ElmehdiElkabia/HackShield-Graduate-Hackathon-2026-Data-AI-Challenge/actions/runs/48626585748)

## Live results

The web application reported a healthy live engine. The four stored benchmark declarations, six file hashes, names, sizes and mappings matched the official inputs. The current database reproduced the metrics in the published export. Task 09 had verified the engine's four accepted submissions, job polling, queue saturation and lost-job handling. Task 12.1 had correlated the benchmark job IDs with FastAPI logs. [Integration handover](live-ai-integration-report.md) · [Evaluation protocol](live-evaluation-report.md) · [Machine-readable results](../results/live-benchmark-2026-12-10.json)

| Official claim | Decision and route | Risk | Clauses |
|---|---|---|---|
| 001 | Covered, €1,550 eligible, automatic | Low | C-01, C-05 |
| 002 | Undetermined, human review | Unknown | C-03 |
| 003 | Undetermined, fraud review | High | C-01, C-04 |
| 004 | Not covered, automatic | Low | C-02 |

Decision, routing and risk each matched 4/4 labels. There were two abstentions and zero failed analyses. All 4/4 stores validated, 26/26 citations and 29/29 assertion references existed, 6/6 required clauses appeared and 65/65 evidence sources resolved. Case 003's date, amount and severity signals each named two evidence items. Case 002's evidence recorded a €4,200 declaration and no visible bumper damage. Its single-file manifest held no estimate and its letter requested a quote and clearer images under C-03.

Mean / median / p95 were 3.045 / 2.995 / 4.11 ms in FastAPI and 51.75 / 49.5 / 78 ms from web submission to terminal poll (four claims). The official cases used deterministic rules and kit evidence. The live export retains `UNKNOWN` for unconfirmed model provenance. The independent mock-mode suite exercised fixture data.

All three saved attempts on photograph dossier `CLM-2026-000026` matched the recorded engine replies and licensed JPEG checksum. Qwen3-VL-2B Q4_K_M and its projector passed the download script's checksums. On the CPU host the first model attempt timed out at 14 s. The retry generated 34 tokens and returned moderate door damage, confidence 0.60, linked to `f1#photo` (1.401 s application time). The saved-answer replay took 0.411 s. Every attempt routed to human review. The retry used a warm prompt. The verification read the stored photo results without submitting it again. [Photo source, hardware, timings and attribution](live-evaluation-report.md#public-photograph)

### Fresh benchmark and stress controls

Three additional synthetic declarations and their expected labels were frozen before submission on this candidate. They reused kit evidence and policy POL-SYN-AUTO-001. The Evaluation Laboratory persisted run `751090e0-dcfe-44a0-8dba-257a727a3765` under dataset `release-141-controls`, version 1. All three matched the predeclared decision, route, risk and clauses. Median web latency was 36 ms, p95 was 43 ms and no case failed. This small regression sample shares the original contract and evidence.

| Input | Expected and observed |
|---|---|
| Left door struck while parking, 14 November, €1,800, kit drawing and estimate | Covered, automatic, low, C-01/C-05. Eligible €1,500 |
| Parked vehicle clipped, 10 November, €1,750, estimate only | Undetermined, human review, unknown, C-03 |
| Gearbox failure without impact, 12 November, €1,275, no attachments | Not covered, automatic, low, C-02 |

All seven persisted stress comparisons matched the earlier live records. Starting from covered/automatic, removing the quote or image and adding an unreadable PDF each led to human review. Changing the requested amount, incident date or declaration each led to fraud review. The laboratory's simulated engine outage visibly failed without a decision. Separate Task 12.1 controls verified actual engine connection refusal and model unavailability. The AI team's earlier perturbation execution passed 65/65 fixed scenarios and 300/300 seeded mixes.

## Independent re-verification

A second, separate pass on the same candidate re-ran every check that needs no new inference and traced the earlier claims to their records:

- **GitHub:** `gh run view 48626585748` shows "VeriClaim web CI", jobs `web` and `image` successful, head SHA `9fff7f2`.
- **Database:** the photo dossier's three runs (14,084 ms timeout; 1,295 ms `ev-photo-f1` "moderate damage on the door", 0.60, `vision-model`; 22 ms replay), both live benchmark runs (4/4 and 3/3) and all seven stress comparisons are stored with engine job IDs and outcomes matching the tables above.
- **Official results:** on the four official live runs, 26/26 citations, 29/29 assertion references, 9/9 clause IDs (against the contract file) and 23/23 signal and issue evidence references exist, and all 65 evidence items carry structured attributes.
- **Repeated locally:** the full web sequence (96 unit tests, 9 migrations, lint, types, build), all eight HTTP/database suites, `pytest` (1,853 passed in 52 s) and `scripts/ops/container-smoke.sh` (build, migrate, sample dossiers, analysis, review and benchmark exports, restart, backup and restore) all passed. A headless Brave sweep of all 17 route patterns at 390, 768 and 1440 px on an isolated mock-mode server found no overflow, error screen, console error or failed request in 51 page views.

It made no inference request. It did not open the live application in a browser: signing in with the operator's own administrator password was not authorised for an automated check. The live result pages were checked through their stored data and unit tests instead.

## Release checks

| Check | Actual result |
|---|---|
| Local web | Clean isolated install, Prisma validate/generate/deploy/status, ESLint, TypeScript and Next.js production build passed. All 96 web unit tests passed |
| HTTP and database | All eight suites passed on a separate PostgreSQL instance and storage directory. Auth 18 checks, claims replay/persistence, claim management 10, files 10, analysis 4, review 9, evaluation 11 and security 8 |
| Reviewer workflow | Tests saved assertion assessments, revised annotations, recorded a justified override, preserved the original draft, exported verified HTML and review records, and marked a reopened letter export as draft |
| Python | 1,853 passed in 42.70 s, including the Blind Arbiter tests which remove raw files before arbitration |
| Browser | Headless Brave checked 14 page templates at 390, 768 and 1440 CSS pixels, plus the root redirect. Login, dashboard, list, intake, dossier, analysis, graph, library, both reviews, evaluation, audit, profile and settings loaded. No document overflow, browser errors or failed app responses in 42 checks |
| Docker | Live web, PostgreSQL 17, agents and vision all healthy. Nine migrations applied. Both migration and sample jobs exited 0. The isolated smoke test rebuilt images, restarted web, verified file checksums and restored analysis, review and benchmark history |
| Git and security | Inspected the integration diff, 539 tracked paths and 982 distinct blobs reachable from the candidate. No sensitive artifact paths, known private local credential values or common private-key/token signatures were found. Only example env files are tracked. Model weights, local env, backups and raw data tested ignored. The re-verification found `data/vehide/` not ignored, although its README forbids committing the 2.35 GB download; `.gitignore` now ignores everything there except the README. Loopback-only web binding and private engine network verified. Pattern scans cannot detect every possible secret |
| Hosted CI | Dispatched the existing VeriClaim web CI for the published integration branch. Both the web and image jobs finished successfully for the exact candidate SHA. The subsequent local documentation edits are outside that run |
| Code changes | No new critical or high-priority application defect reproduced. The jury checklist's two stale counts were corrected against the actual stress suite and benchmark export |

Local commands included `npm ci`, `npx prisma validate`, `npx prisma generate`, `npx prisma migrate deploy`, `npx prisma migrate status`, `npx prisma db seed`, `npm run seed:dev-users`, `npm run lint`, `npm test`, `npx next typegen`, `npx tsc --noEmit`, `npm run build`, `bash scripts/ops/http-regression.sh`, `bash scripts/ops/container-smoke.sh` and, from apps/agents, `.venv/bin/python -m pytest -o addopts='' -q`. The full HTTP suites and seed commands used isolated test settings. [Reproduction environment](DEPLOYMENT.md#development-and-ci)

## Official submission audit

| Official requirement | Evidence and limitations |
|---|---|
| BRIEF · complete dossier and multimodal processing | Form, private file intake, document/image evidence, BM25 clauses, risk, Blind Arbiter, letter and human routing demonstrated. The advanced parallel-orchestration item is partial. Benchmarks dispatch multiple cases, while one engine worker processes each dossier's specialist stages sequentially |
| EVALUATION · seven scoring areas | Working prototype and operations checks above, the verified photograph and fraud case 003, measured regression and traceability, documented code and a timed presentation outline. The jury assigns points |
| EVALUATOR_GUIDE · install, dependencies, four cases, perturbation, trace a decision | Reproduction commands below. The local CPU model has no external inference fee. All four official outcomes and the seven recorded comparisons are available. The raw-file-free arbiter and invalid-citation validator ran in pytest |
| RESULTS_EXPECTATIONS · output fields, decision and fraud | The example contains claim ID, decision, route, confidence, payout, citations and risk. Export includes confusion matrices, route precision/recall, scores and an abstention rate of 2/4. There were zero uncited coverage decisions among two coverage decisions. Fraud-review routing uses synthetic labels. Verified fraud precision/recall is unavailable |
| RESULTS_EXPECTATIONS · extraction and operations | Historical development regression includes quote amount/date/zone exact matches of 36/36 each. Current benchmark contains structural reference validity and per-stage timings. Semantic quality lacks independent human scoring (0 of 9 official assertions reviewed). No live regenerated-output counter is available. External inference fees were zero; power and depreciation were unmetered |
| RESULTS_EXPECTATIONS · unseen data | The three release controls were created after code freeze. No independently labelled, representative holdout was available. With ordinary uploads the earlier evaluator matched 24/40 regressions and 3/12 check cases. Five expected fraud escalations went to ordinary review |
| SUBMISSION · artifacts, demo, privacy | README, setup, official EvidenceStore schema, example decision, benchmark report, measurements, error behavior, limitations and presentation are present. The web demo uses the public photo dossier. The separate five-scene CLI needs its documented optional local COCO photo. A timed human rehearsal remains an organizer activity |

Other operating limits are the 14-second CPU photo budget, single engine worker, in-memory job retention and lack of engine-side idempotency or signed per-response model/cache identity. The web records uncertain submissions and avoids automatic duplicate submission. No customer decisions or real fraud claims are made by this prototype.

## Start the live application

From the repository root. On the configured machine `make setup` keeps the existing root `.env`, database volume and administrator; on a new machine it creates `.env` and generates its secrets (Task 14.2 centralized configuration). [Deployment instructions](DEPLOYMENT.md)

```bash
make setup
make model
VERICLAIM_APP_VERSION="$(git rev-parse HEAD)" make up
make health
```

`make up` applies migrations, seeds the policies and the administrator (`ADMIN_EMAIL` / `ADMIN_PASSWORD` from `.env`), starts the engine and the vision model, waits for every health check and loads the four official dossiers (reused when they exist). Open http://localhost:3000. `make demo` runs the same start with every pre-demonstration check.

## Merge handoff

Recommended commit for the remaining changes (this report, `SUBMISSION.md`, `.gitignore`): `docs(release): record final live regression and jury readiness`, with the body line `chore(git): never track the downloaded VehiDE dataset`. The release audit made no commit, merge or push. For a reviewed fast-forward, the maintainer can run the following **after** committing and publishing the intended documentation and obtaining CI for the chosen head. The repository also accepts a PR targeting `BRANCH_Osiris` if branch protection requires one.

```bash
git fetch origin
git switch BRANCH_Osiris
git pull --ff-only origin BRANCH_Osiris
git log --oneline HEAD..origin/integration/osiris-live
git diff --check HEAD...origin/integration/osiris-live
git merge --ff-only origin/integration/osiris-live
```

Run these with a clean working tree. A failed fast-forward requires a fresh review of branch divergence before proceeding. Publishing the target is a separate maintainer action.
