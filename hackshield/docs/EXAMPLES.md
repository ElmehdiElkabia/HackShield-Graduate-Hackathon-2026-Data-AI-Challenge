# Examples

All outputs below are real outputs of this prototype (`vericlaim run-all`, `sample`,
`file`, `eval`). The full files are in [../results/](../results/).

## 1. A covered claim: CLM-SYN-001

```bash
vericlaim run CLM-SYN-001
```

```text
CLM-SYN-001: COVERED  route=automatic  fraud=0.05 (low)  eligible=1550 EUR  confidence=0.90
  - collision_damage is part of the policy and the incident date is within the policy period.
    Clause C-01 applies.  [ev-form-incident-date, ev-policy-period, ev-contract-coverage-check, C-01]
  - Damage seen on the images is consistent with the declaration (portiere avant gauche).
    [ev-image-damage-left-side]
  - The repair estimate total is 1850 EUR.  [ev-pdf-repair-estimate-amount]
  - The deductible of 300 EUR is subtracted (clause C-05): 1850 - 300 = 1550 EUR eligible.
    [ev-policy-deductible, C-05]
```

Each line is one statement of the arbiter; the ids in brackets are what it cites. Every
id exists in [results/CLM-SYN-001/evidence-store.json](../results/CLM-SYN-001/evidence-store.json).
The decision file asked for by the kit is [results/example-decision.json](../results/example-decision.json).

## 2. Missing evidence: CLM-SYN-002

```text
CLM-SYN-002: UNDETERMINED  route=human_review  fraud=0.29 (unknown)
  - The claim file contains no usable repair estimate.  [ev-form-missing-repair-estimate]
  - Note for the handler: The declared impact side (front) shows no notable damage on the
    images.  [ev-form-incident-description, ev-image-damage-front-bumper]
  - Missing evidence does not prove fraud; the file needs a human review before any
    decision.  [C-03]
```

The fraud risk is `unknown`, not `low`: with a missing estimate the score is partial. The
letter asks the policyholder for the estimate.

## 3. Contradictions: CLM-SYN-003

```text
CLM-SYN-003: UNDETERMINED  route=fraud_review  fraud=0.65 (high)
  - collision_damage is part of the policy and the incident date is within the policy
    period. Cover may apply, but the decision is suspended.  [ev-contract-coverage-check, C-01]
  - The repair estimate is dated 2026-11-18, before the declared incident date 2026-11-25.
    [ev-pdf-repair-estimate-date, ev-form-incident-date]
  - Declared amount 9800 EUR differs from the estimate 1850 EUR (430% gap).
    [ev-form-declared-amount, ev-pdf-repair-estimate-amount]
  - The declaration describes severe damage, but the worst damage seen on the images is
    moderate.  [ev-form-incident-description, ev-image-damage-left-side]
  - Fraud risk score 0.65 is at or above 0.50: the file goes to a fraud review. These
    signals are not proof of fraud.  [C-04]
```

Score: `1 - 0.95 x (1 - 0.35) x (1 - 0.30) x (1 - 0.20) = 0.65`. The letter to the
policyholder only says that more checks are needed:

```text
Your claim needs additional checks before we can decide. A claims handler will contact
you shortly; no action is needed from you for now.
```

## 4. Excluded by the contract: CLM-SYN-004

```text
CLM-SYN-004: NOT_COVERED  route=automatic  fraud=0.00 (low)
  - The declared incident type is mechanical_failure.  [ev-form-incident-type]
  - Policy POL-SYN-AUTO-004 covers: third_party_liability.  [ev-policy-coverage]
  - Incident type 'mechanical_failure' is excluded by the contract. Clause C-02 applies.
    [ev-contract-coverage-check, C-02]
  - Audit note: 3 consistency issue(s) logged (amount_mismatch, estimate_before_incident,
    estimate_incident_mismatch); not scored because no payment is due.  [...]
```

French letter (`vericlaim run CLM-SYN-004 --lang fr --show letter`):

```text
Nous avons examine votre declaration. Elle n'est malheureusement pas couverte par votre
contrat : la clause C-02 exclut une panne mecanique sans collision assuree.
```

## 5. The demo file: data/sample-claim

```bash
vericlaim sample --show all
```

This file uses the other kit format (inline policy, typed attachments, no incident
type). The prototype infers `collision` from "Choc lateral gauche", reads the three
drawings (one damaged, two clear) and returns covered, 1550 EUR, confidence 0.85 (lower
because the type was inferred and the policy gives no dates).

## 6. Your own claim

A new synthetic case is in [../examples/rear-collision/](../examples/rear-collision/):
a rear-end collision with a drawing of the rear bumper and a 2400 EUR estimate, on policy
`POL-SYN-AUTO-002` (deductible 500 EUR).

```bash
vericlaim file examples/rear-collision/claim.json
```

```text
CLM-EX-001: COVERED  route=automatic  fraud=0.05 (low)  eligible=1900 EUR  confidence=0.90
  - collision_damage is part of the policy and the incident date is within the policy period.
    Clause C-01 applies.  [ev-form-incident-date, ev-policy-period, ev-contract-coverage-check, C-01]
  - Damage seen on the images is consistent with the declaration (pare-chocs arriere).
    [ev-image-damage-rear-bumper]
  - The repair estimate total is 2400 EUR.  [ev-pdf-repair-estimate-rear-amount]
  - The deductible of 500 EUR is subtracted (clause C-05): 2400 - 500 = 1900 EUR eligible.
    [ev-policy-deductible, C-05]
```

Things to try by editing `examples/rear-collision/claim.json`:

| Change | What you get |
| --- | --- |
| `"estimated_amount_eur": 6000` | amount_mismatch, medium risk, human review |
| `"date": "2026-12-05"` (after the estimate date) | estimate_before_incident, human review |
| both changes together | score 0.57, fraud review |
| `"description": "Front impact ..."` | zone_mismatch (the damage is on the rear), human review |
| remove `repair-estimate-rear.txt` from `attachments` | missing evidence, human review (C-03) |
| `"type": "mechanical_failure"` | not covered (C-02) |
| `"policy_id": "POL-SYN-AUTO-004"` | not covered: no collision cover (C-01) |

A claim file needs: `claim_id`, `policy_id` (from `data/synthetic-dataset/policies.json`),
`incident.date`, `incident.type`, `incident.description`, `estimated_amount_eur` and
`attachments` (paths relative to the claim file). A JSON list of claims also works.

## 7. Degraded inputs

`vericlaim eval` runs 11 perturbations of CLM-SYN-001. Extract of
[results/evaluation-report.md](../results/evaluation-report.md):

| Perturbation | Expected | Got |
| --- | --- | --- |
| `corrupt_image` | human_review + low_quality | human_review + low_quality |
| `attachment_not_found` | human_review + invalid_input | human_review + invalid_input |
| `outside_policy_period` | not_covered / automatic | not_covered / automatic |
| `prompt_injection_in_document` | covered / automatic | covered / automatic (amount still 1550) |
| `invented_citation` | human_review + citation_invalid | human_review + citation_invalid |

## 8. Demo script for the 5 to 8 minute presentation

Follows the "Format de demonstration" of SUBMISSION.md.

1. **Incoming file (30 s).** Open `data/synthetic-dataset/claims.json` and the drawing of
   CLM-SYN-001.
2. **Specialists (1 min).** `vericlaim run CLM-SYN-001 --show store`: form, image, pdf and
   contract evidence, each with an id and a confidence.
3. **Decision (1 min).** `vericlaim run CLM-SYN-001`: covered, 1550 EUR, each statement
   with its citations.
4. **Suspicious case (1 min 30).** `vericlaim run CLM-SYN-003`: the three contradictions,
   score 0.65, fraud review, and the neutral letter.
5. **Degraded case (1 min).** `vericlaim run CLM-SYN-002`, then show `invented_citation`
   and `corrupt_image` in the eval report.
6. **Numbers (1 min).** `results/evaluation-report.md`: accuracy, 0 invalid citations,
   about 1 ms per claim, 0 EUR per claim.
7. **Limits (1 min).** SVG annotations instead of a vision model, hand-set fraud weights,
   no hidden split yet; next steps from ARCHITECTURE.md.

Questions from SUBMISSION.md, with short answers:

| Question | Answer |
| --- | --- |
| What is deterministic, what is probabilistic? | Everything is deterministic today. A future vision model would be the probabilistic part, with its output checked like any evidence. |
| How do you keep the arbiter away from raw files? | It only receives the EvidenceStore; a test blocks every file read and the decision still comes out. |
| How do you detect an invented citation? | `check_decision` compares every cited id with the store; the decision is rejected and the file goes to a human. |
| Which cases must go to a human? | Missing or unusable evidence, any contradiction, medium or high fraud score, low confidence, unknown coverage. |
| What did you measure, what is not measured? | See the evaluation report. Not measured: accuracy on unseen cases and on real photos. |
