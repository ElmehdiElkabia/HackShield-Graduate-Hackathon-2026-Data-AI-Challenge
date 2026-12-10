# VeriClaim metrics

Measured on 2026-12-10 with 40 new claims, on a MacBook Air M3 with 8 GB of memory.

| What we measured | Result |
|---|---|
| Claims with the right answer | **36 of 40 (90%)** |
| The 4 cases of the kit | 4 of 4 |
| Suspicious claims sent to fraud review | 8 of 10 (80%) |
| Honest customers sent to fraud review | 0 of 12 |
| Proofs cited that don't exist | 0 of 235 |
| Average time per claim | 26 ms |
| Slowest claim with real photos | 8.8 s (our limit is 15 s) |
| Cost per claim | 0 EUR in API fees: everything runs on our Mac |

## How we tested

We did not use the kit's 4 cases for this score, because we built our rules with them. We wrote 40 new claims and their right answers from the contract, and only then ran them. This is our first score, from 2026-12-10, with its mistakes.

Two limits: we wrote both the rules and the test claims, and 40 claims is a small test. The true score is probably between 77% and 96%.

## Decisions

| Claims | Right answers |
|---|---|
| Good claims | 10 of 12 (83%) |
| Not covered | 8 of 8 (100%) |
| Incomplete or doubtful | 10 of 10 (100%) |
| Contradictions | 8 of 10 (80%) |

Every claim, by its right answer and by ours. The good answers are in bold:

| Right answer ↓ / our answer → | Paid | Covered, a person approves | Refused | Human review | Fraud review |
|---|---|---|---|---|---|
| Paid | **8** | 0 | 0 | 2 | 0 |
| Covered, a person approves | 0 | **2** | 0 | 0 | 0 |
| Refused | 0 | 0 | **8** | 0 | 0 |
| Human review | 0 | 0 | 0 | **10** | 0 |
| Fraud review | 2 | 0 | 0 | 0 | **8** |

| Route | Result |
|---|---|
| Claims decided with no person | 18 of 40 (45%) |
| Automatic decisions that are right | 16 of 18 (89%) |
| Human reviews that were needed | 10 of 12 (83%) |
| Claims where we say "we can't decide" | 20 of 40 (50%) |

Half of our test claims are unclear on purpose, so on real claims fewer should go to a person.

## Our mistakes

| Claim | What it tests | Right answer | Our answer | What it costs |
|---|---|---|---|---|
| EVAL-08 | Normal claim. The date of the quote is in a sentence, as on many French quotes. | Paid | Human review | Slower: a person must look at it |
| EVAL-10 | Normal claim, with the usual words of an English quote. | Paid | Human review | Slower: a person must look at it |
| EVAL-39 | The customer describes a destroyed car, but the photo only shows light scratches. | Fraud review | Paid | **4600 EUR paid, it should have been stopped** |
| EVAL-40 | The description and the form give two different accident dates. | Fraud review | Paid | **900 EUR paid, it should have been stopped** |

## Fraud

A claim goes to fraud review when its facts contradict each other, or when its score reaches 0.50. We never say that a customer cheated: a person decides.

|  | Sent to fraud review | Not sent |
|---|---|---|
| 10 suspicious claims | 8 | 2 |
| 30 other claims | 0 | 30 |

Precision 100%, recall 80%, F1 89%.

Missed (false negatives): EVAL-39, EVAL-40. False alarms (false positives): none.

| Claims | Lowest score | Middle score | Highest score |
|---|---|---|---|
| Good claims | 0.05 | 0.05 | 0.14 |
| Not covered | 0.00 | 0.00 | 0.00 |
| Incomplete or doubtful | 0.05 | 0.05 | 0.39 |
| Contradictions | 0.05 | 0.30 | 0.60 |

## Reading the files

The files of these claims are text quotes, PDF quotes and drawings. Real photos are measured apart.

| What we read | Right |
|---|---|
| Amount of the quote | 35 of 36 (97%) |
| Date of the quote | 34 of 36 (94%) |
| Damaged zone of the quote | 35 of 36 (97%) |
| Damage on the photo or not | 32 of 32 (100%) |
| Side of the car on the photo | 27 of 30 (90%) |

Read wrong (`None` and `[]` mean we found nothing):

- EVAL-10, amount of the quote: it is `2990`, we read `None`
- EVAL-08, date of the quote: it is `2026-04-20`, we read `None`
- EVAL-10, date of the quote: it is `2026-03-02`, we read `None`
- EVAL-10, damaged zone of the quote: it is `front left wing`, we read `None`
- EVAL-02, side of the car on the photo: it is `['rear']`, we read `[]`
- EVAL-10, side of the car on the photo: it is `['front', 'left']`, we read `[]`
- EVAL-12, side of the car on the photo: it is `['right']`, we read `[]`

## Proofs

| Check | Result |
|---|---|
| Proofs cited that exist | 235 of 235 (100%) |
| Decisions with no proof at all | 0 |
| Dates and amounts in our reasons that their proofs don't show | 0, in 78 reasons |
| Evidence that doesn't follow the kit's schema | 0 of 40 |

## Speed

| Claims | Average | Middle (p50) | p95 | Slowest |
|---|---|---|---|---|
| 40 claims without real photos | 26 ms | 1 ms | 82 ms | 85 ms |
| 5 claims with 1 real photo | 2.8 s | 2.8 s | 2.9 s | 2.9 s |
| 5 claims with 3 real photos | 8.6 s | 8.6 s | 8.8 s | 8.8 s |
| 5 claims with 5 real photos | 8.1 s | 8.0 s | 8.8 s | 8.8 s |
| All 15 claims with real photos | 6.5 s | 8.0 s | 8.8 s | 8.8 s |

Our limit is 15 s per claim. Claims above it: **0**. Every photo was new to the model. Photos measured on 2026-12-10.

15 of 15 (100%) of these claims went to a person, on purpose: we don't know yet how often the vision model is right, so we never pay on its word alone.

## Failures

Crashes: **0**. A file we can't read is not a crash: the claim goes to a person. Two of these files are bad on purpose, a blurry photo and a scan with no text.

| Agent | Work | Could not do it |
|---|---|---|
| Form agent | 40 forms | 0 |
| Document agent | 38 files | 2 (5%) |
| Image agent | 33 files | 1 (3%) |
| Vision model | 45 real photos | 0 (0%), plus 0 photos too dark, too blurry or without a car |

| What goes wrong | What we do |
|---|---|
| No quote | Human review |
| No photo | Human review |
| Broken PDF | Human review |
| Broken drawing | Human review |
| Vision model switched off | Human review |

## Compared with a simple system

The simple system pays every collision within the policy dates, minus the deductible. It checks nothing else.

|  | Simple system | VeriClaim |
|---|---|---|
| Right answers | 17 of 40 (42%) | **36 of 40 (90%)** |
| Money paid that should have been stopped | 36240 EUR | **5500 EUR** |

On these 40 claims, our checks stop **30740 EUR** of wrong or unchecked payments. A person may still pay a part of it after looking.
