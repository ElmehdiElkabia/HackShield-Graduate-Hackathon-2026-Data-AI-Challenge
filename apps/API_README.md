# VeriClaim Agents API: guide for the web app

This file is the contract between the **web app** (`apps/web`, Next.js) and the **agents service** (`apps/agents`, FastAPI). If both sides follow it, we can build separately and plug together without surprises.

**Contract version:** 1.0 (2026-12-09)

**What's built today (10 December 2026):** everything in this file, plus `POST /claims/extract-audio` for a spoken claim, described in [AI_INTEGRATION.md](../docs/AI_INTEGRATION.md#voice-declaration-post-claimsextract-audio). The web app also has a **mock** mode, to work without the engine.

---

## Contents

1. [How the engine works](#1-how-the-engine-works)
2. [The flow in 3 calls](#2-the-flow-in-3-calls)
3. [Send a claim: `POST /claims`](#3-send-a-claim-post-claims)
4. [Follow the job: `GET /claims/jobs/{job_id}`](#4-follow-the-job-get-claimsjobsjob_id)
5. [The result, field by field](#5-the-result-field-by-field)
6. [EvidenceStore and evidence-backed assertions](#6-evidencestore-and-evidence-backed-assertions)
7. [Speed and latency](#7-speed-and-latency)
8. [Errors](#8-errors)
9. [The 4 test cases](#9-the-4-test-cases)
10. [Code for the web side](#10-code-for-the-web-side)
11. [Test it with curl](#11-test-it-with-curl)
12. [Rules we both follow](#12-rules-we-both-follow)

---

## 1. How the engine works

A claim goes through 10 steps. **The AI model only reads files and extracts facts. The rules make every decision.** That makes each decision explainable: every sentence in the result points to the evidence behind it.

```text
claim form + photos + repair quote
        │
        ▼
 1. validation       is the claim complete? are the files allowed?
 2. form_agent       reads the form and the policy
 3. document_agent   reads the repair quote: amount, date, damaged zone
 4. image_agent      reads the photos: damaged zone, severity
        │            (each agent writes "evidence" into the EvidenceStore)
        ▼
 5. contract         finds the contract clauses that apply (C-01 to C-05)
 6. consistency      compares the evidence: do amounts, dates and zones match?
 7. fraud            fraud score from the contradictions found
 8. arbiter          decides, reading ONLY the EvidenceStore
 9. citation_check   rejects any statement whose evidence does not exist
10. letter           writes a draft letter for a human to check
        │
        ▼
 decision + route + evidence + letter + timings
```

The contract clauses, from the kit's synthetic policy:

| Clause | Meaning |
|---|---|
| C-01 | Collision damage is covered within the policy dates |
| C-02 | Mechanical failure (for example engine failure) is excluded |
| C-03 | A missing piece of evidence sends the claim to human review |
| C-04 | Contradictions send the claim to fraud review. A signal is not proof |
| C-05 | The deductible is subtracted from the amount |

---

## 2. The flow in 3 calls

```text
Web app                                   Agents service
   │  POST /claims  (claim + files)            │
   │ ─────────────────────────────────────────►│  creates a job
   │ ◄──── 202 { job_id, status: "queued" } ───│
   │                                           │  runs the 10 steps
   │  GET /claims/jobs/{job_id}   (every 500 ms)
   │ ─────────────────────────────────────────►│
   │ ◄──── 200 { status: "running", progress } │
   │  ...                                      │
   │ ◄──── 200 { status: "done", result }  ────│
```

- **Base URL:** `AI_ENGINE_URL=http://127.0.0.1:8000`
- **Call the engine from Next.js server routes** (`app/api/...`), never from the browser. That avoids CORS problems and keeps the engine URL private.
- `GET /health` returns `{"service": "vericlaim-ai-engine", "status": "healthy"}`. Use it to show whether the engine is on.

---

## 3. Send a claim: `POST /claims`

### Request

The body is `multipart/form-data` with two kinds of fields:

| Field | Type | Required | Content |
|---|---|---|---|
| `claim` | text (a JSON string) | yes | The claim form, see below |
| `files` | file, repeated | no | One `files` field per file |

The `files` rules:

| Rule | Value |
|---|---|
| Photos | `.jpg`, `.jpeg`, `.png`, `.webp`, `.svg` |
| Documents (repair quote) | `.pdf`, `.txt` |
| Max number of files | 6 |
| Max size per file | 10 MB |

You don't say which file is a photo or a quote: the engine detects that from the file type. You don't send the policy either: the engine finds it from `policy_id`.

The `claim` JSON:

```json
{
  "claim_id": "CLM-SYN-001",
  "policy_id": "POL-SYN-AUTO-001",
  "incident": {
    "date": "2026-11-17",
    "type": "collision",
    "description": "Lateral impact while parking."
  },
  "estimated_amount_eur": 1850,
  "reported_by": "policyholder"
}
```

| Field | Type | Required | Meaning |
|---|---|---|---|
| `claim_id` | string | yes | Your ID for the claim, for example `CLM-SYN-001` |
| `policy_id` | string | yes | The insurance policy, for example `POL-SYN-AUTO-001` |
| `incident.date` | string `YYYY-MM-DD` | yes | When it happened |
| `incident.type` | string | yes | For example `collision`, `engine_failure` |
| `incident.description` | string | no | Free text from the policyholder |
| `estimated_amount_eur` | number | no | The amount the policyholder asks for, in EUR |
| `reported_by` | string | no | For example `policyholder` |

### Response: `202 Accepted`

The claim is accepted and a job is created. The answer is immediate; the analysis runs in the background.

```json
{
  "job_id": "job-7f3a9c",
  "claim_id": "CLM-SYN-001",
  "status": "queued",
  "status_url": "/claims/jobs/job-7f3a9c",
  "created_at": "2026-12-09T18:02:11.120Z"
}
```

If the claim is invalid (for example no `policy_id`), you get `422` at once and no job is created. See [Errors](#8-errors).

---

## 4. Follow the job: `GET /claims/jobs/{job_id}`

Call it every **500 ms** until `status` is `done` or `failed`.

| `status` | Meaning | What to show |
|---|---|---|
| `queued` | Waiting to start | "Starting…" |
| `running` | Steps are running | The progress bar and step list |
| `done` | Finished. `result` is filled | The result page |
| `failed` | The engine crashed. `error` is filled | "Analysis failed, try again" |

### While it runs

```json
{
  "job_id": "job-7f3a9c",
  "claim_id": "CLM-SYN-001",
  "status": "running",
  "progress": {
    "percent": 45,
    "current_step": "image_agent",
    "steps": [
      { "name": "validation", "status": "done", "ms": 12 },
      { "name": "form_agent", "status": "done", "ms": 5 },
      { "name": "document_agent", "status": "done", "ms": 30 },
      { "name": "image_agent", "status": "running" },
      { "name": "contract", "status": "pending" },
      { "name": "consistency", "status": "pending" },
      { "name": "fraud", "status": "pending" },
      { "name": "arbiter", "status": "pending" },
      { "name": "citation_check", "status": "pending" },
      { "name": "letter", "status": "pending" }
    ]
  },
  "created_at": "2026-12-09T18:02:11.120Z",
  "started_at": "2026-12-09T18:02:11.135Z",
  "finished_at": null,
  "result": null,
  "error": null
}
```

| Field | Meaning |
|---|---|
| `progress.percent` | 0 to 100. The image step counts for more, because it is the slowest |
| `progress.current_step` | The step running now, or `null` when finished |
| `progress.steps[]` | All 10 steps, always in the same order |
| `steps[].status` | `pending`, `running`, `done`, `skipped` or `failed` |
| `steps[].ms` | How long the step took, once it is `done` |

A step is `skipped` when it has nothing to do. For example, `image_agent` is skipped when there is no photo, and `fraud` is skipped when an exclusion already decides the claim (case 004).

### When it is done

`status` is `"done"`, `progress.percent` is `100`, `finished_at` is set, and `result` holds the full answer described in the next section.

---

## 5. The result, field by field

This is case `CLM-SYN-001`: a collision, covered, paid 1550 EUR.

```json
{
  "claim_id": "CLM-SYN-001",
  "decision": "covered",
  "route": "automatic",
  "confidence": 0.9,
  "needs_human_review": false,
  "eligible_amount_eur": 1550,
  "fraud_score": 0.0,
  "fraud_risk": "low",
  "fraud_signals": [],
  "explanation": "Collision covered within the policy period (C-01). 1850 EUR quote minus 300 EUR deductible (C-05) = 1550 EUR.",
  "assertions": [
    {
      "statement": "The incident on 2026-11-17 is a collision inside the policy period, so it is covered.",
      "evidence_ids": ["ev-form-incident-date", "ev-policy-period", "ev-contract-c-01"],
      "clause_ids": ["C-01"]
    },
    {
      "statement": "The photo shows damage on the front left door, which matches the declared side impact.",
      "evidence_ids": ["ev-image-damage-left-side"],
      "clause_ids": []
    },
    {
      "statement": "Eligible amount: 1850 EUR quote minus 300 EUR deductible = 1550 EUR.",
      "evidence_ids": ["ev-pdf-estimate-amount", "ev-policy-deductible", "ev-contract-c-05"],
      "clause_ids": ["C-05"]
    }
  ],
  "citations": [
    "ev-form-incident-date",
    "ev-policy-period",
    "ev-contract-c-01",
    "ev-image-damage-left-side",
    "ev-pdf-estimate-amount",
    "ev-policy-deductible",
    "ev-contract-c-05"
  ],
  "inputs": [
    {
      "file_id": "f1",
      "filename": "damage-left-side.svg",
      "kind": "image",
      "content_type": "image/svg+xml",
      "size_bytes": 2048,
      "status": "used",
      "evidence_ids": ["ev-image-damage-left-side"]
    },
    {
      "file_id": "f2",
      "filename": "repair-estimate.txt",
      "kind": "document",
      "content_type": "text/plain",
      "size_bytes": 512,
      "status": "used",
      "evidence_ids": ["ev-pdf-estimate-amount"]
    }
  ],
  "evidence_store": {
    "claim_id": "CLM-SYN-001",
    "domain": "auto",
    "evidences": [
      {
        "evidence_id": "ev-form-incident-date",
        "source_type": "form",
        "source_ref": "claim#/incident/date",
        "claim": "The declared incident date is 2026-11-17.",
        "confidence": 1.0,
        "attributes": { "incident_date": "2026-11-17" }
      },
      {
        "evidence_id": "ev-policy-period",
        "source_type": "contract",
        "source_ref": "POL-SYN-AUTO-001#period",
        "claim": "The incident date is inside the policy period.",
        "confidence": 1.0,
        "attributes": { "in_period": true }
      },
      {
        "evidence_id": "ev-policy-deductible",
        "source_type": "contract",
        "source_ref": "POL-SYN-AUTO-001#deductible",
        "claim": "The deductible is 300 EUR.",
        "confidence": 1.0,
        "attributes": { "deductible_eur": 300 }
      },
      {
        "evidence_id": "ev-contract-c-01",
        "source_type": "contract",
        "source_ref": "auto-policy-synthetic.md#C-01",
        "claim": "Collision damage is covered within the policy dates.",
        "confidence": 0.95,
        "attributes": { "clause_id": "C-01" }
      },
      {
        "evidence_id": "ev-contract-c-05",
        "source_type": "contract",
        "source_ref": "auto-policy-synthetic.md#C-05",
        "claim": "The deductible is subtracted from the eligible amount.",
        "confidence": 0.95,
        "attributes": { "clause_id": "C-05" }
      },
      {
        "evidence_id": "ev-pdf-estimate-amount",
        "source_type": "pdf",
        "source_ref": "f2#Montant total TTC",
        "claim": "The repair quote total is 1850 EUR.",
        "confidence": 0.99,
        "attributes": { "amount_eur": 1850 }
      },
      {
        "evidence_id": "ev-image-damage-left-side",
        "source_type": "image",
        "source_ref": "f1#left-door",
        "claim": "The photo shows moderate damage on the front left door.",
        "confidence": 0.9,
        "attributes": { "zone": "front left door", "severity": "moderate" }
      }
    ],
    "fraud": { "score": 0.0, "signals": [] },
    "consistency": { "status": "consistent", "issues": [] }
  },
  "letter": {
    "language": "en",
    "text": "Dear policyholder, your claim CLM-SYN-001 is covered. After the 300 EUR deductible, we will pay 1550 EUR.",
    "needs_human_check": true
  },
  "timings_ms": {
    "total": 2412,
    "validation": 12,
    "form_agent": 5,
    "document_agent": 30,
    "image_agent": 2210,
    "contract": 8,
    "consistency": 3,
    "fraud": 2,
    "arbiter": 4,
    "citation_check": 1,
    "letter": 3
  },
  "errors": [],
  "produced_by": "rule-arbiter"
}
```

### The decision

| Field | Type | Meaning |
|---|---|---|
| `decision` | `covered` · `not_covered` · `undetermined` | Is the damage covered by the contract? `undetermined` means a human must decide |
| `route` | `automatic` · `human_review` · `fraud_review` | Who handles the claim next |
| `confidence` | number 0 to 1 | How sure the engine is. Below 0.7, the claim goes to `human_review` |
| `needs_human_review` | boolean | `true` when `route` is not `automatic` |
| `eligible_amount_eur` | number or `null` | The amount to pay. A number only when `decision` is `covered`, otherwise `null` |
| `explanation` | string | A short summary built only from the assertions |

The 4 combinations you will see:

| `decision` + `route` | Meaning | UI suggestion |
|---|---|---|
| `covered` + `automatic` | Covered, pay `eligible_amount_eur` | Green: "Covered, 1550 EUR" |
| `not_covered` + `automatic` | Refused by a contract exclusion | Gray: "Not covered" plus the clause |
| `undetermined` + `human_review` | Missing piece, poor photo or low confidence | Orange: "Needs a human check" |
| `undetermined` + `fraud_review` | Contradictions found | Red: "Needs fraud review" |

### Fraud

| Field | Type | Meaning |
|---|---|---|
| `fraud_score` | number 0 to 1 | Combined score of the fraud signals |
| `fraud_risk` | `low` · `medium` · `high` · `unknown` | Below 0.3 is `low`, 0.3 to 0.5 is `medium`, 0.5 and above is `high`. `unknown` when a key piece is missing |
| `fraud_signals` | string[] | Plain-English reasons, for example "The claimed amount (9800 EUR) is far above the quote (1850 EUR)." |

**Important:** never show "fraud" as an accusation. A signal is not proof (clause C-04). Write "Needs fraud review", not "Fraud detected".

### Evidence and proof

| Field | Meaning |
|---|---|
| `assertions` | The statements behind the decision, each one with its proof. See [section 6](#6-evidencestore-and-evidence-backed-assertions) |
| `citations` | Every evidence ID used by the assertions, in one list (the kit's format) |
| `evidence_store` | Every piece of evidence the engine collected |

### Files

`inputs` lists every file you sent, in the same order, and what the engine did with it:

| Field | Meaning |
|---|---|
| `file_id` | `f1`, `f2`, … in the order you sent the files. Evidence points to files with this ID |
| `filename` | The original file name |
| `kind` | `image` or `document` |
| `content_type` | The file type, for example `image/png` |
| `size_bytes` | The file size |
| `status` | `used` (evidence extracted), `low_quality` (blurry or dark photo), `unreadable` (could not be opened), `ignored` (not needed) |
| `evidence_ids` | The evidence that came from this file |

With `evidence_ids` you can show, under each uploaded photo, what the engine saw in it.

### Letter, timings, errors

| Field | Meaning |
|---|---|
| `letter.text` | A draft letter for the policyholder |
| `letter.language` | `en` or `fr` |
| `letter.needs_human_check` | Always `true`: a person reads the letter before it is sent |
| `timings_ms` | Milliseconds per step, and `total`. See [section 7](#7-speed-and-latency) |
| `errors` | Problems that did not stop the analysis, for example a blurry photo. Empty when all went well |
| `produced_by` | Who decided: `rule-arbiter` |

---

## 6. EvidenceStore and evidence-backed assertions

### What is the EvidenceStore?

It is the list of every fact the engine found, and where it found it. The agents write into it; the arbiter reads **only** this list to decide, never the raw files. It follows the kit's schema (`contracts/evidence-store.schema.json`).

| Field | Meaning |
|---|---|
| `evidence_id` | A unique ID, always `ev-` plus lowercase letters, digits and dashes |
| `source_type` | Where it comes from: `form`, `image`, `pdf`, `audio` or `contract` |
| `source_ref` | The exact place: a file ID plus the part of the file, for example `f2#Montant total TTC` |
| `claim` | The fact in one sentence. In the kit's schema, "claim" means "statement", not the insurance claim |
| `confidence` | 0 to 1: how sure the agent is about this fact |
| `attributes` | The raw values, for example `{ "amount_eur": 1850 }` |

`evidence_store.fraud` repeats the fraud score and signals. `evidence_store.consistency.status` is `consistent`, `ambiguous` or `inconsistent`, and `issues` lists the contradictions.

Contract clauses are evidence too: `ev-contract-c-01` to `ev-contract-c-05`.

### What is an evidence-backed assertion?

Each assertion is one statement behind the decision, with the IDs of the evidence that proves it:

```json
{
  "statement": "Eligible amount: 1850 EUR quote minus 300 EUR deductible = 1550 EUR.",
  "evidence_ids": ["ev-pdf-estimate-amount", "ev-policy-deductible", "ev-contract-c-05"],
  "clause_ids": ["C-05"]
}
```

The engine guarantees 3 rules:

1. Every assertion cites **at least one** `evidence_id`.
2. Every cited ID **exists** in `evidence_store.evidences`. The `citation_check` step tests this.
3. If a check fails, the engine never shows the unproven statement. Instead, the result has `decision: "undetermined"`, `route: "human_review"`, and an error with code `citation_invalid`.

So in the UI you can safely make each evidence ID clickable: find it in `evidence_store.evidences` and show its sentence, its source and its confidence.

---

## 7. Speed and latency

| Situation | Time per claim |
|---|---|
| Claim without a real photo | Under **0.1 s** |
| Claim with new photos, on a GPU | 3 to 13 s |
| Each new photo, on a CPU (Docker) | 9 to 28 s |
| Photos the engine has already seen (cached) | Under **1 s** |
| Worst case (the vision model is slow and gets cut off) | **15 s** by default |

If the vision model is too slow, the engine stops it and the rules answer alone, so you always get a full result. The limit is `LLM_TIMEOUT_S`, 14 s by default. A computer without a GPU needs more: with 45 s, also set `AI_ENGINE_POLL_TIMEOUT_MS=60000` for the web app.

How you can read the latency:

- `result.timings_ms.total` and each step's time. `total` is the real time from start to end, so it is a little more than the sum of the steps
- `progress.steps[].ms` while the job runs
- The timestamps: queue time is `started_at − created_at`, total time is `finished_at − created_at`

On the web side: poll every 500 ms, and stop after **20 s** (`AI_ENGINE_POLL_TIMEOUT_MS`) with a "Taking too long, try again" message.

---

## 8. Errors

Every error uses the same shape:

```json
{
  "status": "error",
  "claim_id": "CLM-SYN-001",
  "error": {
    "code": "invalid_input",
    "message": "policy_id is missing",
    "field": "policy_id"
  }
}
```

| Case | Where | HTTP | What you get |
|---|---|---|---|
| Bad claim: missing field, unknown policy, wrong file type, more than 6 files, file over 10 MB | `POST /claims` | `422` | The error shape with `code: "invalid_input"` and the `field` |
| Blurry photo, unreadable quote, missing piece | `GET` job | `200` | `status: "done"`, `route: "human_review"`, and the reason in `result.errors` |
| Bug in the engine during the job | `GET` job | `200` | `status: "failed"` and `error: { "code": "internal_error", ... }` |
| Unknown or expired `job_id` | `GET` job | `404` | The error shape with `code: "job_not_found"` |
| 20 claims are already waiting | `POST /claims` | `503` | The error shape with `code: "internal_error"`. Send the claim again later |
| Engine off or not answering | your server route | `503` | Your route returns `{"status":"unavailable"}` |

A blurry photo is not a failure: the claim still gets a safe answer (a human checks it). In `result.errors` it looks like this:

```json
{ "code": "low_quality", "file_id": "f1", "message": "The photo is too dark to read." }
```

All error codes:

| Code | Meaning |
|---|---|
| `invalid_input` | The claim or a file is not allowed |
| `low_quality` | A photo or document is too poor to read |
| `extraction_failed` | A file could not be read at all |
| `citation_invalid` | A statement cited evidence that does not exist |
| `internal_error` | A bug in the engine, a model that is off or too slow, or too many claims waiting |
| `job_not_found` | The job ID is unknown or expired |
| `payload_too_large`, `no_speech`, `audio_too_long`, `unsupported_audio` | A recording can't be used (`POST /claims/extract-audio` only) |

Jobs are kept **in memory for 1 hour**. If the engine restarts, old job IDs give `404`: send the claim again.

---

## 9. The 4 test cases

The kit has 4 synthetic claims in `data/synthetic-dataset/claims.json`, with their files in `data/sample-claim/`. Use them to test every state of your UI:

| Case | Story | `decision` | `route` | `fraud_risk` | `eligible_amount_eur` | Clauses |
|---|---|---|---|---|---|---|
| `CLM-SYN-001` | Side collision, quote of 1850 EUR | `covered` | `automatic` | `low` | `1550` | C-01, C-05 |
| `CLM-SYN-002` | The repair quote is missing | `undetermined` | `human_review` | `unknown` | `null` | C-03 |
| `CLM-SYN-003` | Asks for 9800 EUR but the quote says 1850, and the quote is dated before the incident | `undetermined` | `fraud_review` | `high` | `null` | C-01, C-04 |
| `CLM-SYN-004` | Engine failure, which the contract excludes | `not_covered` | `automatic` | `low` | `null` | C-02 |

---

## 10. Code for the web side

### TypeScript types

```ts
export type Decision = "covered" | "not_covered" | "undetermined";
export type Route = "automatic" | "human_review" | "fraud_review";
export type FraudRisk = "low" | "medium" | "high" | "unknown";
export type JobStatus = "queued" | "running" | "done" | "failed";
export type StepStatus = "pending" | "running" | "done" | "skipped" | "failed";
export type StepName =
  | "validation" | "form_agent" | "document_agent" | "image_agent" | "contract"
  | "consistency" | "fraud" | "arbiter" | "citation_check" | "letter";
export type ErrorCode =
  | "invalid_input" | "low_quality" | "extraction_failed"
  | "citation_invalid" | "internal_error" | "job_not_found";

export interface ApiError {
  code: ErrorCode;
  message: string;
  field?: string;
  file_id?: string;
}

export interface Step {
  name: StepName;
  status: StepStatus;
  ms?: number;
}

export interface Evidence {
  evidence_id: string;
  source_type: "form" | "image" | "pdf" | "audio" | "contract";
  source_ref?: string;
  claim: string;
  confidence: number;
  attributes?: Record<string, unknown>;
}

export interface EvidenceStore {
  claim_id: string;
  domain: "auto";
  evidences: Evidence[];
  fraud: { score: number; signals: string[] };
  consistency: { status: "consistent" | "ambiguous" | "inconsistent"; issues: string[] };
}

export interface Assertion {
  statement: string;
  evidence_ids: string[];
  clause_ids: string[];
}

export interface InputFile {
  file_id: string;
  filename: string;
  kind: "image" | "document";
  content_type: string;
  size_bytes: number;
  status: "used" | "low_quality" | "unreadable" | "ignored";
  evidence_ids: string[];
}

export interface ClaimResult {
  claim_id: string;
  decision: Decision;
  route: Route;
  confidence: number;
  needs_human_review: boolean;
  eligible_amount_eur: number | null;
  fraud_score: number;
  fraud_risk: FraudRisk;
  fraud_signals: string[];
  explanation: string;
  assertions: Assertion[];
  citations: string[];
  inputs: InputFile[];
  evidence_store: EvidenceStore;
  letter: { language: "en" | "fr"; text: string; needs_human_check: boolean };
  timings_ms: { total: number } & Partial<Record<StepName, number>>;
  errors: ApiError[];
  produced_by: string;
}

export interface Job {
  job_id: string;
  claim_id: string;
  status: JobStatus;
  progress: { percent: number; current_step: StepName | null; steps: Step[] };
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  result: ClaimResult | null;
  error: ApiError | null;
}
```

### Server route: send the claim

```ts
// app/api/claims/route.ts
export async function POST(req: Request) {
  const form = await req.formData(); // "claim" + "files" from the browser

  try {
    const res = await fetch(`${process.env.AI_ENGINE_URL}/claims`, {
      method: "POST",
      body: form, // don't set Content-Type: fetch adds the multipart boundary
      signal: AbortSignal.timeout(5000),
    });
    return new Response(await res.text(), {
      status: res.status,
      headers: { "Content-Type": "application/json" },
    });
  } catch {
    return Response.json({ status: "unavailable" }, { status: 503 });
  }
}
```

### Server route: read the job

```ts
// app/api/claims/jobs/[jobId]/route.ts
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ jobId: string }> },
) {
  const { jobId } = await params;

  try {
    const res = await fetch(`${process.env.AI_ENGINE_URL}/claims/jobs/${encodeURIComponent(jobId)}`, {
      cache: "no-store",
      signal: AbortSignal.timeout(3000),
    });
    return new Response(await res.text(), {
      status: res.status,
      headers: { "Content-Type": "application/json" },
    });
  } catch {
    return Response.json({ status: "unavailable" }, { status: 503 });
  }
}
```

### Browser: send, then poll

```ts
import type { Job } from "./types";

export async function analyzeClaim(claim: object, files: File[]): Promise<Job> {
  const form = new FormData();
  form.append("claim", JSON.stringify(claim));
  for (const file of files) form.append("files", file);

  const start = await fetch("/api/claims", { method: "POST", body: form });
  if (!start.ok) throw await start.json(); // 422 invalid_input or 503

  const { job_id } = await start.json();
  const deadline = Date.now() + 20_000;

  while (Date.now() < deadline) {
    const res = await fetch(`/api/claims/jobs/${job_id}`, { cache: "no-store" });
    if (!res.ok) throw await res.json(); // 404 job_not_found or 503

    const job: Job = await res.json();
    if (job.status === "done" || job.status === "failed") return job;
    // here you can update the progress bar with job.progress

    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw { status: "error", error: { code: "timeout", message: "Taking too long, try again" } };
}
```

---

## 11. Test it with curl

Run these from the repository root, with the engine started (`cd apps/agents && .venv/bin/uvicorn app.main:app --port 8000`).

```bash
# 1. Is the engine on?
curl http://127.0.0.1:8000/health

# 2. Send case 001 with its photo and quote
curl -X POST http://127.0.0.1:8000/claims \
  -F 'claim={"claim_id":"CLM-SYN-001","policy_id":"POL-SYN-AUTO-001","incident":{"date":"2026-11-17","type":"collision","description":"Lateral impact while parking."},"estimated_amount_eur":1850,"reported_by":"policyholder"}' \
  -F files=@data/sample-claim/damage-left-side.svg \
  -F files=@data/sample-claim/repair-estimate.txt

# 3. Read the job (use the job_id from step 2)
curl http://127.0.0.1:8000/claims/jobs/job-7f3a9c
```

---

## 12. Rules we both follow

- Field names are `snake_case`. Dates are `YYYY-MM-DD`; timestamps are ISO 8601 in UTC. Amounts are numbers in EUR.
- The values in the tables above are the only ones. A new value means a new contract version, agreed by both sides first.
- The agents side may **add** new fields without notice. The web side must ignore fields it doesn't know.
- Removing or renaming a field needs a new contract version, agreed by both sides first.
- All data is synthetic. No real personal data goes through this API.
