# VeriClaim metrics

Measured on 2026-12-10 with 52 claims, on a MacBook Air M3 with 8 GB of memory.

| What we measured | Result |
|---|---|
| 40 new claims, first run | **36 of 40 (90%)** |
| The same 40 claims, after fixing our mistakes | 40 of 40 (100%) |
| 12 more claims, written before the fixes | 12 of 12 (100%), up from 5 |
| The 4 cases of the kit | 4 of 4 |
| Suspicious claims sent to fraud review, first run | 8 of 10 (80%) |
| Honest customers sent to fraud review | 0 of 20 |
| Proofs cited that don't exist | 0 of 353 |
| Average time per claim | 29 ms |
| Slowest claim with real photos | 8.8 s (our limit is 15 s) |
| Cost per claim | 0 EUR in API fees: everything runs on our Mac |

## How we tested

We did not use the kit's 4 cases for this score, because we built our rules with them. We wrote 40 new claims and their right answers from the contract, and only then ran them. The first score, on 2026-12-10, is the honest one. Then we fixed our mistakes, and a score on claims we already know proves little.

Two limits: we wrote both the rules and the test claims, and 40 claims is a small test. From the first run, the true score is probably between 77% and 96%.

**The sections about decisions, fraud, reading and money below are after the fixes**, on the 40 claims. On claims we have never seen, expect a little less.

## The 12 check claims

We wrote them before fixing our mistakes: the same problems in other words, and honest customers who look suspicious. Before the fixes 5 were right. We knew these claims while fixing, so they show that the fixes work, not how accurate we are. Our wrong answers are in bold.

| Claim | What it tests | Right answer | Our answer |
|---|---|---|---|
| CHECK-01 | The customer describes a wrecked car, but the photo only shows light scratches. | Fraud review | Fraud review |
| CHECK-02 | The description says 14 May, the form says 14 September. | Fraud review | Fraud review |
| CHECK-03 | Normal claim. The date of the quote is in a sentence. | Paid | Paid |
| CHECK-04 | Normal claim, with other English words on the quote. | Paid | Paid |
| CHECK-05 | The quote is older than the accident, but the accident date is written above it. | Fraud review | Fraud review |
| CHECK-06 | The quote is older than the accident, but its end date is written above it. | Fraud review | Fraud review |
| CHECK-07 | Honest: the other car is the one that was destroyed. | Paid | Paid |
| CHECK-08 | Honest: the description also gives the date of the garage visit. | Paid | Paid |
| CHECK-09 | Honest: the accident was around midnight, so one day of difference is normal. | Paid | Paid |
| CHECK-10 | Honest: the quote shows the accident date above its own date. | Paid | Paid |
| CHECK-11 | Honest: the rain and the traffic were heavy, not the damage. | Paid | Paid |
| CHECK-12 | Honest: the description speaks of an older accident too. | Paid | Paid |

## Our mistakes

None left on these claims.

Wrong in the first run, and fixed since:

- EVAL-08: Normal claim. The date of the quote is in a sentence, as on many French quotes.
- EVAL-10: Normal claim, with the usual words of an English quote.
- EVAL-39: The customer describes a destroyed car, but the photo only shows light scratches.
- EVAL-40: The description and the form give two different accident dates.

## Decisions

| Claims | Right answers |
|---|---|
| Good claims | 12 of 12 (100%) |
| Not covered | 8 of 8 (100%) |
| Incomplete or doubtful | 10 of 10 (100%) |
| Contradictions | 10 of 10 (100%) |

Every claim, by its right answer and by ours. The good answers are in bold:

| Right answer ↓ / our answer → | Paid | Covered, a person approves | Refused | Human review | Fraud review |
|---|---|---|---|---|---|
| Paid | **10** | 0 | 0 | 0 | 0 |
| Covered, a person approves | 0 | **2** | 0 | 0 | 0 |
| Refused | 0 | 0 | **8** | 0 | 0 |
| Human review | 0 | 0 | 0 | **10** | 0 |
| Fraud review | 0 | 0 | 0 | 0 | **10** |

| Route | Result |
|---|---|
| Claims decided with no person | 18 of 40 (45%) |
| Automatic decisions that are right | 18 of 18 (100%) |
| Human reviews that were needed | 10 of 10 (100%) |
| Claims where we say "we can't decide" | 20 of 40 (50%) |

Half of our test claims are unclear on purpose, so on real claims fewer should go to a person.

## Fraud

A claim goes to fraud review when its facts contradict each other, or when its score reaches 0.50. We never say that a customer cheated: a person decides.

|  | Sent to fraud review | Not sent |
|---|---|---|
| 10 suspicious claims | 10 | 0 |
| 30 other claims | 0 | 30 |

Precision 100%, recall 100%, F1 100%.

Missed (false negatives): none. False alarms (false positives): none.

| Claims | Lowest score | Middle score | Highest score |
|---|---|---|---|
| Good claims | 0.05 | 0.05 | 0.14 |
| Not covered | 0.00 | 0.00 | 0.00 |
| Incomplete or doubtful | 0.05 | 0.05 | 0.39 |
| Contradictions | 0.30 | 0.30 | 0.60 |

## Reading the files

The files of these claims are text quotes, PDF quotes and drawings. Real photos are measured apart.

| What we read | Right |
|---|---|
| Amount of the quote | 36 of 36 (100%) |
| Date of the quote | 36 of 36 (100%) |
| Damaged zone of the quote | 36 of 36 (100%) |
| Damage on the photo or not | 32 of 32 (100%) |
| Side of the car on the photo | 30 of 30 (100%) |

## Proofs

| Check | Result |
|---|---|
| Proofs cited that exist | 242 of 242 (100%) |
| Decisions with no proof at all | 0 |
| Dates and amounts in our reasons that their proofs don't show | 0, in 79 reasons |
| Evidence that doesn't follow the kit's schema | 0 of 40 |

## Speed

| Claims | Average | Middle (p50) | p95 | Slowest |
|---|---|---|---|---|
| 40 claims without real photos | 29 ms | 1 ms | 93 ms | 100 ms |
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
| Document agent | 38 files | 1 (3%) |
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
| Right answers | 17 of 40 (42%) | **40 of 40 (100%)** |
| Money paid that should have been stopped | 36240 EUR | **0 EUR** |

On these 40 claims, our checks stop **36240 EUR** of wrong or unchecked payments. A person may still pay a part of it after looking.
