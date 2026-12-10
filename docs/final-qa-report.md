# VeriClaim final QA report (Task 14)

Date: 2026-12-10 · Branch `BRANCH_Osiris` · Base commit `9cec3fc` plus the uncommitted audit fixes listed below.

All results here come from the **mock engine** (`AI_ENGINE_MODE=mock`, `produced_by: "web-mock"`). They verify
application behaviour and contract compatibility only. **No live AI inference has been verified**; Task 09 (the
private FastAPI service) is still blocked. Repeat sections 4–6 with the live engine before quoting any accuracy,
robustness or latency figure.

## 1. Environment

| Item | Value |
| --- | --- |
| Runtime | Node 24+, Next.js 16 (production build, `next start`), Prisma 7.10.1 |
| Database | Disposable PostgreSQL 17 container on `127.0.0.1:55490`, migrated from scratch, never the dev volume |
| Storage | Disposable private directory (`0700`), removed after the run |
| Auth | Single administrator `admin@vericlaim.example`, random test password generated for the run (not stored in Git) |
| AI engine | `mock`, no `AI_ENGINE_URL` |
| Docker | Disposable compose projects `vericlaim-smoke-<random>` and `vericlaim-restore-<random>`, port 13001 |

## 2. Commands and actual results

Run from `apps/web` with the disposable environment exported (same variables as `.github/workflows/web-ci.yml`).

| Command | Result |
| --- | --- |
| `npx prisma validate` / `generate` | Pass |
| `npx prisma migrate deploy` / `migrate status` | Pass, "Database schema is up to date" |
| `npx prisma db seed`, `npm run seed:dev-users` | Pass (policy catalog; 1 administrator created) |
| `npm run lint` | Pass, 0 problems |
| `npm test` (unit) | **87 / 87 pass** |
| `npx next typegen && npx tsc --noEmit` | Pass |
| `npm run build` | Pass (32 static pages) |
| `npm run test:auth-db` | **18 / 18** checks pass |
| `npm run test:claims-db` | Pass (access control, replay, file mapping, saved result, audit) |
| `npm run test:claim-management-db` | **10 / 10** |
| `npm run test:files-db` | **10 / 10** |
| `npm run test:analysis-db` | **4 / 4** |
| `npm run test:review-db` | **9 / 9** |
| `npm run test:evaluation-db` | **11 / 11** |
| `npm run test:security-db` (new) | **8 / 8** |
| `node scripts/ops/load-samples.mjs` (4 official dossiers) | 4 / 4 match expected decision, route, fraud risk and clauses |
| `bash scripts/ops/container-smoke.sh --ci` | Pass after B4 fix (first run failed; see section 9) |
| `npm audit --omit=dev` | 3 high advisories, one chain (see section 7) |

Remote GitHub Actions results were **not** observed in this audit; only local runs are reported.

## 3. Official challenge compliance matrix

Statuses: **Verified**, **Partially implemented**, **Not implemented**, **Blocked by live AI integration**.

| Official requirement (source) | Implementation | Verification | Status | Remaining limitation |
| --- | --- | --- | --- | --- |
| Validate the incoming dossier (BRIEF 1) | `src/lib/claims/schema.ts`, `service.ts`, `/api/claims` | claim-management-db (422 for unknown policy, invalid data, traversal), security-db | Verified | — |
| Analyse one or two modalities (BRIEF 2) | Engine contract `src/lib/ai/live.ts`, ordered multipart upload | ai unit tests, files-db (ordered files, re-analysis without re-upload) | Blocked by live AI integration | Mock marks inputs `ignored`; no image/document is actually analysed |
| Structured EvidenceStore (BRIEF 3) | `contracts/evidence-store.schema.json`, `src/lib/ai/validation.ts` | ai unit tests, analysis-db (invalid stored result shown as invalid) | Verified (contract) | Content quality depends on live engine |
| Contract clause retrieval with citations (BRIEF 4, intermediate) | Clause IDs on assertions, clause resolution in evidence views | load-samples: C-01/C-05, C-03, C-01/C-04, C-02 cited as expected | Partially implemented | Clauses come from mock fixtures; real RAG is the AI team's service |
| Explainable fraud score (BRIEF 5) | Fraud panel, Contradiction Explorer, `src/lib/analysis/contradictions.ts` | review-db (CLM-SYN-003), analysis-db | Partially implemented | Score and signals are mock fixtures; the app computes only declared-vs-extracted comparisons |
| Decision and draft letter (BRIEF 6) | Run view, letter review, letter export | review-db (letter unchanged, revised letter approval) | Verified (workflow) | Letter text is fixture text in mock |
| Route ambiguous/risky cases to a human (BRIEF 7) | Review and fraud queues, reopen with history | review-db 9/9, load-samples routes | Verified | — |
| Never present fraud as certainty (RESULTS) | UI wording "risk", "not proof"; fraud review route | review-db, UI copy | Verified | — |
| 100 % of citations point to existing evidence (RESULTS) | `validation.ts` rejects dangling citations | ai unit test "citation integrity"; SQL check: 0 dangling citations across 4 runs | Verified | — |
| Citation semantically supports the conclusion (EVALUATOR_GUIDE 3) | Per-assertion human verification (`assertions` review) | review-db | Partially implemented | Automated semantic check needs the live engine; today it is human-assessed |
| Blind arbiter without raw files (BRIEF advanced, EVALUATOR_GUIDE 4) | Not in the web app | — | Blocked by live AI integration | Must be shown in the AI team's orchestrator |
| Parallel orchestration (BRIEF advanced) | Engine side | — | Blocked by live AI integration | — |
| Review portal (BRIEF advanced) | `/review`, `/fraud`, annotations, revisions, exports | review-db, browser | Verified | — |
| Evaluation dashboard (BRIEF advanced) | `/evaluation` (9 tabs), benchmark runner, agreement | evaluation-db 11/11 | Verified (mock workflow) | All figures are mock; no live metrics yet |
| Four official cases with expected outcomes (RESULTS, EVALUATOR_GUIDE) | Benchmark runner, `load-samples.mjs` | 4/4 match `expected-results.json` in mock | Blocked by live AI integration | Mock results are fixtures chosen by policy, so the match is not evidence of AI accuracy |
| At least one perturbation test (RESULTS, EVALUATOR_GUIDE) | Stress lab: 7 perturbation kinds | evaluation-db; six kinds run in this audit | Partially implemented | Mock ignores files, amounts and dates: only "engine unavailable" changes the outcome. Robustness unmeasured until live |
| Metrics: accuracy, routing precision, fraud P/R/F1, confusion matrix, latency, failure rate (RESULTS) | `src/lib/evaluation/metrics.ts` with denominators | evaluation unit + DB tests | Partially implemented | Computation verified; values are mock. Cost per claim not measured |
| `results/example-decision.json` or equivalent (RESULTS) | `/api/evaluation/benchmarks/[id]/example-decision` download | evaluation-db | Partially implemented | No file in the repo; generate it from a live run, not from mock |
| Reproducible install and launch (SUBMISSION) | `docs/DEPLOYMENT.md`, `docker compose up -d --wait` | Container smoke test | Verified | — |
| EvidenceStore schema in the repo (SUBMISSION) | `contracts/evidence-store.schema.json` (unchanged) | Present | Verified | — |
| Limits, cost, latency and risks documented (SUBMISSION) | This report, evaluation "Limitations" tab | Review | Partially implemented | Live latency and cost not measured |
| No personal data or secrets in the repo (SUBMISSION) | Synthetic data only; `.env*` ignored | `git ls-files` + secret pattern scan: none found | Verified | — |
| Degraded case explains failure and keeps a usable state (EVALUATOR_GUIDE) | Structured AI errors, failed run kept, claim status restored | ai unit tests, stress "engine unavailable" → failed run with `unavailable` | Verified (simulated) | Real engine failure modes untested |

## 4. Official synthetic scenarios (mock)

| Case | Expected (dataset) | Observed | Clauses | Fraud |
| --- | --- | --- | --- | --- |
| CLM-SYN-001 | covered, automatic, low, C-01 C-05 | covered, automatic | C-01, C-05 | low (0.12) |
| CLM-SYN-002 | undetermined, human_review, unknown, C-03 | undetermined, human_review | C-03 | unknown (0.25) |
| CLM-SYN-003 | undetermined, fraud_review, high, C-01 C-04 | undetermined, fraud_review | C-01, C-04 | high (0.82) |
| CLM-SYN-004 | not_covered, automatic, low, C-02 | not_covered, automatic | C-02 | low (0.08) |

Expected labels were read from `data/synthetic-dataset/expected-results.json`; the engine never receives them
(evaluation-db "the engine never receives expected results").

## 5. Stress tests (mock, CLM-SYN-001)

| Perturbation | Baseline → perturbed | Interpretation |
| --- | --- | --- |
| Remove repair estimate | covered/automatic → covered/automatic | Mock ignores files; robustness not measured |
| Remove vehicle image | unchanged | Same |
| Change declared amount | unchanged | Same |
| Change incident date | unchanged | Same |
| Unreadable document | unchanged | Same |
| Engine unavailable | succeeded → failed (`unavailable`), no decision | Failure is explained and the claim stays usable |

Original dataset inputs were preserved (evaluation-db). The stress-test panel now states this mock limitation.

## 6. Authentication, review and evidence

- **Authentication (auth-db 18/18, security-db):** administrator login; wrong and unknown credentials give the same
  generic answer and no session; throttling; logout revokes copies of the cookie; idle session lifetime
  (`SESSION_IDLE_SECONDS`, JWT, refreshed every 15 min); retired `CLAIM_HANDLER`/`FRAUD_ANALYST` accounts cannot
  sign in or call the API; deactivation ends sessions; no registration endpoint; every data route returns 401
  anonymously (28 GET and 14 write routes probed); no legacy role check blocks the administrator.
- **Claims (claim-management-db, files-db, load-samples):** manual, JSON import and sample intake; unknown policy and
  invalid structure → 422; idempotent duplicates; versioned edits with conflict detection; declared values preserved;
  re-analysis reuses stored files.
- **Evidence (analysis-db, review-db):** run views are self-contained and isolated per run; runs are reachable only
  through their own claim; invalid stored results are never shown as decisions; annotations never modify the AI
  EvidenceStore; fraud score, assertions, EvidenceStore and AI letter are byte-identical after a full review.
- **Review (review-db 9/9):** human and fraud queues, per-assertion assessments with revision history and lost-update
  protection, evidence requests, overrides, completion, reopening with justification, revision history, letter
  approval rules, review and letter exports.

## 7. Security findings

| ID | Finding | Severity | Status |
| --- | --- | --- | --- |
| S1 | Workspace pages had no anti-framing headers (clickjacking on review actions), no `nosniff`, no `Referrer-Policy`, and advertised `X-Powered-By: Next.js` | P1 | **Fixed** in `next.config.ts`; regression test in `tests/security-db.mjs` |
| S2 | `npm audit`: `effect` ReDoS (GHSA-7589-6fvf-x4pw) via `prisma` → `@prisma/config` | P3 | Not fixed: build/migration-time CLI only, no request input reaches it; the offered fix downgrades to Prisma 6 |
| — | CSRF: cross-origin, `null` and missing-origin writes → 403 | — | Verified |
| — | Path traversal in claim, file, run, benchmark and job IDs and in attachment references → 400/404/422, no leaks | — | Verified |
| — | Active content: SVG with script/handlers/`javascript:`/external refs/XXE, HTML disguised as PNG, HTML, PDF with JavaScript → 422 | — | Verified |
| — | Stored files only via authorized route with `sandbox` CSP, `nosniff`, `CORP same-origin`; no static path to storage or `.env` | — | Verified |
| — | SQL injection payloads in search treated as text; invalid filters and page sizes → 422 | — | Verified |
| — | Malformed JSON bodies → 4xx without stack traces; oversized dataset body → 413 | — | Verified |
| — | Exports carry provenance and no storage paths | — | Verified (evaluation-db) |
| — | No secrets or real personal data committed | — | Verified |

## 8. Bugs discovered and fixed in this audit

| ID | Priority | Issue | Fix |
| --- | --- | --- | --- |
| B1 | P1 (security) | S1 above | Security headers for all non-API routes; `poweredByHeader: false` |
| B2 | P1 (evaluation honesty) | Mock stress tests showed "Expected: human review" next to an unchanged "covered/automatic" result without saying the mock ignores the perturbation | Warning on mock stress results (except engine unavailability, which the runner simulates) |
| B3 | P1 (layout, Task 13.1) | Declared-vs-extracted table overflowed into the sidebar; Status filter clipped and overlapped Risk | Scroll container, wrapping, container-query stacking, compact cards; stacked `FilterSelect` |

| B4 | P1 (deployment) | Compose `migrations` loaded `apps/web/.env.local` but did not pass a shell `ADMIN_PASSWORD`/`ADMIN_EMAIL`, so an operator-supplied password was silently replaced by `DEV_ADMIN_PASSWORD` on every start (broke the isolated smoke test) | Pass-through of both variables in `docker-compose.yml` (`migrations` and `samples`); verified with `docker compose config` and the smoke test |
| B5 | P2 (accessibility) | On narrow screens (≤850 px) the closed navigation drawer was off-screen but its 13 links stayed in the keyboard tab order | Closed drawer is `inert` (`src/components/layout/shell.tsx`); verified inert when closed, interactive when open, never inert on desktop |
| B6 | P3 (layout) | Declared/Observed cells never wrapped, so free-text values (damaged components) forced the comparison table to scroll even at 1920 px | Value cells wrap with a minimum width that keeps an amount on one line |
| B7 | P2 (layout) | `/dashboard` at 390 px scrolled sideways (594 px): an absolutely positioned `.sr-only` header label escaped its table scroller | Table scrollers (`.vc-tablewrap`, `.vc-tablescroll`, `.vc-compare-wrap`) are positioned containers (`kit.css`) |
| B8 | P2 (layout) | `/evaluation` at 390 px scrolled sideways (456 px): six metric tables had no scroll wrapper | Wrapped in `.vc-tablescroll` (`admin/evaluation.tsx`) |

Previously fixed during Task 13 (deployment): compose `DATABASE_URL` derivation, `read -rsp` under zsh, demo-claim
files stored without checksum/uploader. No P0 issue was found.

## 9. Docker and persistence

`bash scripts/ops/container-smoke.sh --ci` (disposable compose projects, random credentials, own volumes removed
afterwards; development volumes untouched). First run **failed** (B4); after the fix, **passed**:

- `docker compose config` for base, dev and AI overlays; both images build.
- PostgreSQL health, `migrate deploy`, `migrate status`, policy seed, administrator seed (created → unchanged on rerun).
- Container runs as non-root, contains no `.env*` file, storage directory is `0700`.
- Production login, policies, four sample dossiers, private files, analysis, evidence, review and benchmark exports.
- Restart: file checksums, claim, analysis, review and benchmark history persist; an interrupted benchmark is recovered.
- Storage maintenance dry-run and apply remove only the 2 planted orphan objects.
- Backup, then restore into an empty project: same checksums and history.

## 10. Responsive UI

Checked in Chrome (signed-in administrator, Docker app on `localhost:3000`) by loading each page in same-origin frames
of exact widths, so each width is a real viewport.

- Pages: `/dashboard`, `/claims`, `/claims/new`, `/claims/[id]` (+ `/analysis`, `/evidence`), `/review`, `/fraud`,
  `/evidence`, `/evaluation`, `/audit`, `/settings`; widths 1920, 1440, 1280, 1024, 768, 390.
- At 768 and 390 px every in-page tab was opened as well (9 evaluation tabs, 7 claim tabs).
- Checks: page-level horizontal scroll, focusable controls off-screen outside a scroller, clipped `select` values,
  overlapping filters, sidebar overlapping the case, comparison table escaping its card, error pages.
- First pass found B5–B8; final pass: **72 / 72 page-width combinations clean**, every tab clean.
- Navigation: there is no manual collapse control. It becomes an icon rail at 851–1100 px (covered by 1024) and an
  off-canvas drawer at ≤850 px (covered by 768 and 390; closed drawer is now `inert`).
- Task 13.1 fixes confirmed: Status/Risk labels above full-width selects, never clipped or overlapping; stacked in
  the 300 px queue, side by side when the queue is full width (≤1100 px); comparison table stays in its card at every
  width, the case sidebar stacks below 1440 px, and at 390 px each comparison is a labelled card with all six fields.
- Not covered: real touch devices, browser zoom, screen-reader output (only the accessibility tree and tab order).

## 11. Live integration blockers (Task 09)

- Real multimodal analysis (image and document), RAG clause retrieval, fraud scoring and letter generation.
- Blind-arbiter demonstration (arbiter receives only EvidenceStore, never raw files).
- Live benchmark: accuracy, routing precision, fraud P/R/F1, latency mean/p95, failure rate, cost per claim.
- Live stress tests (do the perturbations change the outcome as expected?).
- `results/example-decision.json` produced from a live run.

Run against the live engine with `AI_ENGINE_MODE=live AI_ENGINE_URL=… AI_ENGINE_TOKEN=…`, then rerun the benchmark and
stress tests from `/evaluation`; results will carry `LIVE` provenance.

## 12. Manual verification and demo checklist

1. `docker compose up -d --wait` → `curl http://localhost:3000/api/health/ready` returns `ok` for database and storage.
2. Sign in as the administrator; `/claims` lists the four sample claims and the demo claim.
3. Open CLM-SYN-001: covered, automatic, C-01 and C-05 cited, every evidence ID resolves.
4. Open CLM-SYN-003 in `/fraud`: contradictions table stays inside its card at every width; Status/Risk filters readable.
5. Complete a review on CLM-SYN-002, reopen it, check revision history and both exports.
6. `/evaluation`: run the official benchmark (mock badge visible), then a stress test with "engine unavailable".
7. State the limits: mock provenance, blind arbiter and live metrics pending Task 09.

- [x] Application builds and starts from Docker with migrations and administrator seeding
- [x] Four official cases flow end to end (mock)
- [x] Human and fraud review, reopen, exports
- [x] Evaluation lab with mock provenance clearly labelled
- [x] Security regression suite in CI
- [x] Browser sweep at six widths, all pages and tabs (Chrome)
- [ ] Live engine (Task 09) and live benchmark figures
- [ ] Remote CI run observed on GitHub
