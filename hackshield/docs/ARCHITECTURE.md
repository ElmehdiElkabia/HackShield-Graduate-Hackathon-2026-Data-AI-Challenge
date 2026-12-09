# Team architecture and technical choices

This describes what is built. The kit's reference design is in
[../ARCHITECTURE.md](../ARCHITECTURE.md); this prototype follows it, with the differences
listed at the end.

Level reached: **intermediate** (two modalities, EvidenceStore, contract retrieval with
citations, explainable fraud score, human review), plus two items from the advanced level
(parallel specialists, blind arbiter tested with raw files blocked).

## Pipeline

```text
claim file
   |
   v
1. validation ............ Pydantic: required fields, known policy, file types
   |
   v
2. form agent ............ date, type, description (side, severity), declared amount
   |
   v
3. image agent  ||  document agent     (run in parallel, one task per attachment)
   |                    |
   +---------+----------+
             v
4. contract reasoner ..... policy facts, coverage rule, BM25 clause retrieval
             |
             v
        EvidenceStore  <-- every finding is an Evidence with an id (ev-...)
             |
             v
5. consistency auditor ... cross-checks between modalities (reads the store only)
6. fraud aggregator ...... weighted signals -> score and risk band (store only)
7. schema check .......... store must pass contracts/evidence-store.schema.json
             |
             v
8. blind arbiter ......... decision + reasons, each reason cites ids (store only)
9. citation validator .... unknown id or uncited statement -> rejected, retried, then
             |              safe fallback (human review, citation_invalid)
             v
10. letter drafter ....... draft letter from the decision only (EN or FR)
```

The coordinator is plain Python (`src/vericlaim/pipeline.py`). It fixes the order of the
steps, the retries and the error states. No model chooses which checks to run.

## Code map

| File | Role |
| --- | --- |
| `src/vericlaim/models.py` | Pydantic models: Claim, Policy, Evidence, EvidenceStore, Decision, error states |
| `src/vericlaim/data.py` | Loads the kit data; accepts both claim formats of the kit |
| `src/vericlaim/agents/form_agent.py` | Form fields to evidence |
| `src/vericlaim/agents/image_agent.py` | Damage zone and severity per image; pluggable vision backends |
| `src/vericlaim/agents/document_agent.py` | Amount, date and zone from the repair estimate (`.txt`, `.pdf`) |
| `src/vericlaim/agents/contract_agent.py` | Policy facts, coverage rule table, BM25 retrieval |
| `src/vericlaim/consistency.py` | Cross-modal checks |
| `src/vericlaim/fraud.py` | Fraud score, weights and thresholds |
| `src/vericlaim/arbiter.py` | Decision rules; reads only the EvidenceStore |
| `src/vericlaim/citations.py` | Citation validator, JSON-schema check |
| `src/vericlaim/letter.py` | Draft letter |
| `src/vericlaim/pipeline.py` | Orchestrator |
| `src/vericlaim/perturbations.py` | Degraded inputs used by tests and eval |
| `src/vericlaim/evaluate.py` | Metrics and report |
| `src/vericlaim/cli.py` | `vericlaim` command |

## EvidenceStore

The store follows `contracts/evidence-store.schema.json` and is validated against it on
every run. The schema allows extra properties; we add these:

| Field | Why |
| --- | --- |
| `evidences[].attributes.kind` | Machine-readable type (`incident_date`, `estimate_amount`, `image_damage`, `clause`, ...) so the arbiter never parses sentences |
| `fraud.risk` | `low`, `medium`, `high` or `unknown` (unknown when evidence is missing) |
| `fraud.assessed` | `full`, `partial` (missing evidence) or `not_applicable` (claim excluded) |
| `fraud.signal_codes`, `fraud.evidence_ids` | Which signals fired and on which evidence |
| `consistency.details` | Each issue with a code and the evidence ids it compares |
| `errors` | Every failure with its step and error state |

Evidence id conventions:

| Prefix | Source |
| --- | --- |
| `ev-form-*` | Claim form, plus `ev-form-missing-*` and `ev-form-unusable-*` for gaps |
| `ev-image-<file>` | One per image |
| `ev-pdf-<file>-amount/date/zone` | Fields of a repair estimate |
| `ev-policy-*` | Policy coverage, period, deductible |
| `ev-contract-coverage-check` | Result of the coverage rule |
| `ev-contract-c-01` ... | Contract clauses; the decision cites them as `C-01` ... |

## Decision rules (arbiter)

First match wins:

| # | Condition | Decision | Route | Clause cited |
| --- | --- | --- | --- | --- |
| 1 | Coverage cannot be determined | undetermined | human_review | - |
| 2 | Contract excludes the claim, cover not in the policy, or date outside the policy period | not_covered | automatic | C-02 or C-01 |
| 3 | Fraud score >= 0.50 | undetermined | fraud_review | C-01, C-04 |
| 4 | Required evidence missing or unusable | undetermined | human_review | C-03 |
| 5 | Medium risk or any inconsistency | undetermined | human_review | C-04 |
| 6 | Otherwise | covered, amount = estimate - deductible | automatic | C-01, C-05 |

A covered decision with confidence below 0.80 goes to a handler as a proposal.
Confidence is the lowest confidence among the evidence the decision cites.

Required evidence: a collision needs at least one usable damage photo and a repair
estimate; other incident types need a repair estimate.

Why rule 2 comes before rule 3: when the contract excludes a claim, nothing is paid, so
fraud is not scored (`assessed = not_applicable`). The contradictions are still written in
the store and shown as an audit note. CLM-SYN-004 shows this: its attached estimate is the
kit's shared demo document and does not match the declared engine failure.

## Fraud score

```text
score = 1 - (1 - 0.05) * product(1 - weight) over the signals that fire
```

| Signal | Weight | Fires when |
| --- | ---: | --- |
| `estimate_before_incident` | 0.35 | estimate date earlier than the incident date |
| `amount_mismatch` | 0.30 (0.15 if gap <= 50 %) | declared amount differs from the estimate by more than 15 % |
| `zone_mismatch` | 0.25 | declared impact side shows no damage on the photos |
| `estimate_incident_mismatch` | 0.25 | bodywork estimate for a mechanical failure |
| `severity_mismatch` | 0.20 | "major damage" declared, photos show moderate or less |
| `early_claim` | 0.10 | incident in the first 60 days of the policy |

Bands: low < 0.30 <= medium < 0.60 <= high. Fraud review from 0.50.

The weights are set by hand, not learned. Any contradiction already sends the file to a
human (rule 5); the score decides between a human review and a fraud review. For example,
an estimate dated before the incident plus an amount gap over 50 % gives 0.57, so a fraud
review; CLM-SYN-003 has three signals and scores 0.65. With labelled data (for
example the Kaggle "Vehicle Insurance Claim Fraud Detection" set) the weights can be
replaced by a calibrated model, keeping the same signal names for explanations.

A signal is never presented as proof. The decision text says so, and the letter to the
policyholder does not mention fraud at all (clause C-04).

## Error states

| State | Raised when | Effect |
| --- | --- | --- |
| `invalid_input` | missing field, unknown policy, file not found, unsupported file type | stop safely, or mark the file unusable |
| `low_quality` | unreadable or empty image or document | file marked unusable, human review |
| `extraction_failed` | no vision/audio backend, document is not an estimate, amount not found | file or field missing, human review |
| `citation_invalid` | the arbiter cites an unknown id or makes an uncited statement | retried once, then human review |
| `invalid_output` | the EvidenceStore fails the JSON schema | stop before the arbiter, human review |
| `needs_human_review` | the route itself | `route` is `human_review` or `fraud_review` |

Every run ends with a decision and a letter, and the errors stay visible in
`decision.errors` and `evidence-store.errors`.

## How the kit's rules are met

| Rule (README.md) | Where |
| --- | --- |
| Synthetic data only | Only kit files and `examples/` (synthetic) are used |
| The arbiter reads only the EvidenceStore | `arbiter.py` imports no file or agent code; `test_arbiter_decides_with_raw_files_unavailable` blocks all file reads and still gets the decision |
| Every claim cites an existing `evidence_id` | `citations.check_decision`, run on every decision; tests for invented ids and uncited statements |
| Invalid output is rejected and stays visible | schema check and citation validator write to `errors`; fallback route is human review |
| Secrets stay in `.env` | No secret is needed; `.env` is git-ignored |

## Choices and trade-offs

- **Deterministic first.** Decisions, amounts and routing are rules over typed evidence.
  They are fast (about 1 ms per claim), free, repeatable and easy to explain to a jury.
  The cost: the rules only know the situations we wrote down.
- **Language models are optional and kept out of the decision.** If one is added, use it
  where errors are cheap and checkable (letter wording, or a vision backend whose output
  is validated like any evidence), and keep the arbiter's citation check.
- **Retrieval is checked against a rule table.** BM25 finds the clauses for the
  situation; the coverage rule names the clause that must be cited. The eval reports
  whether BM25 alone found every required clause.
- **Documents are parsed with patterns.** Text inside a document cannot instruct the
  pipeline; the `prompt_injection_in_document` perturbation checks this.

## Known limits

- **Images:** the default backend reads the annotations of the kit's SVG drawings, not
  pixels. Real photos need a vision backend (below).
- **Audio:** no backend; an audio file is marked `extraction_failed` and sent to review.
- **Evaluation:** the 4 kit cases were used to write the rules. The 100 % scores show the
  pipeline does what it was designed to do, not how it generalises. A hidden split is
  still needed.
- **Fraud weights** are hand-set and not calibrated on labelled data.
- **Keyword rules** (sides, severity, incident type) cover English and French words only.
- **Contract:** 5 short clauses. Long contracts with cross-references and amendments need
  section-aware chunking and a re-ranker.

## Next steps (towards the advanced level)

1. **Adding a real vision model.** Train or fine-tune a detector on VehiDE (for example
   YOLO via Ultralytics), then wrap it:

   ```python
   from vericlaim.agents.image_agent import register_backend

   class YoloBackend:
       name = "yolo-vehide"
       def analyze(self, path):
           # run the model, map boxes to a zone and a severity
           return {"zone": "front bumper", "damage": True, "severity": "moderate",
                   "sides": ["front"], "confidence": 0.82}

   register_backend(".jpg", YoloBackend())
   ```

   Measure it separately on the VehiDE validation split (precision and recall per damage
   class) before plugging it in.
2. **Real PDFs:** install the `pdf` extra; add scanned-PDF OCR if needed.
3. **Audio statement:** Whisper transcription, then the same keyword or LLM extraction,
   written as `source_type: audio` evidence.
4. **Hidden test split:** 20 to 50 new synthetic cases written by a teammate who did not
   write the rules; report the same metrics on them.
5. **API and review portal:** FastAPI endpoint around `run_claim`, and a page listing the
   `human_review` and `fraud_review` queue with the reasons and citations.
6. **Tracing:** send `timings_ms` and `errors` to Langfuse (keys in `.env`).

## Differences from the kit's reference architecture

- The consistency auditor runs before the fraud aggregator, because the fraud signals are
  built from the contradictions it finds.
- The contract reasoner and the fraud aggregator run one after the other; both take well
  under 1 ms, so running them in parallel would not change anything.
