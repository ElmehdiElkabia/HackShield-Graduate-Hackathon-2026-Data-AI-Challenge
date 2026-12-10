# VeriClaim release check · 10 December 2026

## Final release verification (Task 14.3)

Candidate: `b4e0a59` on `integration/osiris-live` (the root `.env` and Makefile release), plus the model-folder permission fix and documentation recorded below. `BRANCH_Osiris` and `origin/BRANCH_Osiris` are both `df38859`, an ancestor of the candidate (0 behind, 3 ahead). A fast-forward is possible, `git merge-tree` reports no conflicts, and `git diff --check` is clean.

**READY for merge review and the jury demonstration, once the fix below is committed and the pull request's CI passes.** On a fresh clone the committed candidate came up DEGRADED (vision unavailable), so `b4e0a59` alone should not be merged.

Method: `git clone --branch integration/osiris-live` of the public HTTPS URL into a disposable folder, then the README commands. The copy had its own Compose project, volumes, generated secrets and port (13020), and was removed afterwards. The 1.6 GB model download was not repeated: the weights were hard-linked from the existing checkout, and `make model` verified their SHA-256 checksums.

| Check | Actual result |
|---|---|
| Install | `make setup` created `.env` (mode 600) with POSTGRES_PASSWORD, AUTH_SECRET and ADMIN_PASSWORD generated (32, 64 and 24 characters), and validated Compose. `make install` took 22 s (720 npm packages, Prisma client, Python venv) |
| Quality | `make check` exit 0 in 71 s: Prisma schema, Compose file and shell syntax valid, ESLint, `next typegen` and `tsc`, 96/96 web unit tests, 1,853 engine tests, production build of 32 pages |
| HTTP and database | `make test-e2e` exit 0 in 52 s: all eight suites passed (18 authorization checks; 10, 10, 4, 9, 11 and 8 database-backed tests, 0 failures) on a disposable PostgreSQL. No container was left behind |
| Container smoke (the CI image job) | `scripts/ops/container-smoke.sh --ci` exit 0 in 53 s: production login, policies, four sample dossiers, private files, analysis, evidence, review and benchmark exports; persistence after restart; backup checksums; restore into a separate project |
| Defect found | `make setup` ran `umask 077` for `.env`, which also applied to the model folder it created (mode 700). The vision container runs as user 10002, so it could not open the weights and restarted in a loop. `make up` reported "DEGRADED, LIVE MODE" with exit 2 rather than success |
| Fix | `prepare_folders` resets the umask and makes the model folder searchable and the weights readable. `make model` does the same after a download. `make up` refuses to start while the container cannot read them. Verified on an existing 700 folder (refused, then repaired by `make setup`) and on a new folder (created 755) |
| Live start on an empty database | `make up` exit 0: 9 migrations applied, administrator created, policies seeded, engine and vision healthy, then "READY, LIVE MODE (multimodal)" |
| Official scenarios | Loaded through the API and analysed by the rule arbiter: 001 covered/automatic, 002 undetermined/human_review, 003 undetermined/fraud_review (risk high), 004 not_covered/automatic. These match the expected results |
| Evidence traceability | All four EvidenceStores have the official schema's required fields, evidence ID pattern, source types and confidences in [0, 1]. 29/29 assertion citations and 23/23 fraud and consistency references point to existing evidence. Cited clauses equal the union of the assertions' clauses (C-01, C-05; C-03; C-01, C-04; C-02). Evidence files are served signed in (`private, no-cache`) and refused without a session (401) |
| Authentication | Liveness is public. The API returns 401 and pages redirect without a session. A wrong password gets no session. The session cookie is HttpOnly and SameSite=Lax. A cross-origin POST with a valid session returns 403 |
| Human review | On 002 a human review opened (task HUMAN/IN_PROGRESS), both assertions were marked supported with their cited evidence, and CONFIRM_COVERAGE was recorded. The claim's review decision became approved, the AI decision stayed undetermined, the AI result was unchanged and the history records the review. 003 waits in the fraud queue |
| Vision inference | A new claim with one photo (`vehicle.png`, synthetic image) was analysed through the application. It produced `ev-photo-f1`, method `vision-model`, confidence 0.60, "The photo shows minor damage on the door", in 9,050 ms from submission to result, and was routed to human review. `make vision-check` answered in 13.7 s (fresh copy) and 17.4 s (main installation) |
| Evaluation | `make eval`: new live benchmark `bac9f018`, 4/4 pass, COMPLETED, engine mode live, provenance UNKNOWN. `make stress`: 65/65 perturbations, 300/300 seeded combinations, slowest claim 2.01 s |
| Mock mode | `make mock`: "READY, MOCK MODE", web `AI_ENGINE_MODE=mock`, agents and vision stopped. `make up` returned to live |
| Persistence | 10 claims, 18 files, 11 runs, 1 review task, 2 reviews, 1 benchmark and 2 users were identical after mock to live and after `make down` / `make up`; only sign-in audit rows grew. `make backup` checksums were valid. On the main installation `make restore` produced an identical copy (37 claims, 70 files, 45 runs) |
| Git and security | 4,640 added lines in `BRANCH_Osiris..b4e0a59` contain no private key, cloud or API token, credentialed URL or literal secret. Six distinct local secret values were searched for across every branch's history. The only match was the old `apps/web/.env.example` placeholder URL, which is a template default rather than a real credential. No `.env` file was ever committed. The range adds no binary or dataset file. Model weights, `.env`, `backups/` and the VehiDE download are ignored. Only synthetic kit data is tracked |
| Working tree finding | An `ADMIN_PASSWORD` value (24 characters, matching no local `.env`) appeared in the tracked `.env.example` at 21:35 UTC, after `b4e0a59`. It was never committed. The edited file was kept privately in `backups/` (git-ignored, mode 600) and the committed template was restored |
| Hosted CI | Not run on `b4e0a59`: the workflow runs on pull requests and pushes to `BRANCH_Osiris` or `main`, or on manual dispatch. The new `agents` job has never run on GitHub. Its commands (`make install-agents test-agents stress`) passed locally |

Not covered: the timed human rehearsal, a browser walk-through of the fresh copy (the pages were checked through the API, unit tests and the production build), and a model download over the network.

## Earlier pass on `9fff7f2` (Task 14.1)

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

The Task 14.3 changes are uncommitted on `integration/osiris-live`: the permission fix in `Makefile` and `scripts/ops/{lib,setup,stack}.sh`, plus `README.md`, `SUBMISSION.md`, `docs/DEPLOYMENT.md` and this report. The release audit made no commit, merge or push. The steps below are the maintainer's.

1. Commit those files on `integration/osiris-live` (check `git status` first: it must not list `.env`, `backups/` or a changed `.env.example`), then push the branch.
2. Open a pull request from `integration/osiris-live` into `BRANCH_Osiris`. That runs the three CI jobs (`web`, `agents`, `image`). Merge only when all three pass on the pushed head.
3. Fast-forward `BRANCH_Osiris`, either from the pull request or locally with a clean working tree:

```bash
git fetch origin
git switch BRANCH_Osiris
git pull --ff-only origin BRANCH_Osiris
git log --oneline HEAD..origin/integration/osiris-live
git diff --check HEAD...origin/integration/osiris-live
git merge --ff-only origin/integration/osiris-live
git push origin BRANCH_Osiris
```

If the fast-forward fails, `BRANCH_Osiris` has moved: review the divergence before going further. Never force-push. `main` is out of scope.
