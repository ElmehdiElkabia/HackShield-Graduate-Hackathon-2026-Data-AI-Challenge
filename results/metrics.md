# VeriClaim metrics

Measured on 2026-12-10 with 52 claims, on a MacBook Air M3 with 8 GB of memory.

| What we measured | Result |
|---|---|
| 40 new claims, first run | **36 of 40 (90%)** |
| The same 40 claims, drawings trusted, after fixing our mistakes | 40 of 40 (100%) |
| 12 more claims, drawings trusted, written before the fixes | 12 of 12 (100%), up from 5 |
| **The 40 claims through the API**, as a customer sends them | **24 of 40 (60%)**, the others go to a person |
| **The 12 check claims through the API**, as a customer sends them | **3 of 12 (25%)**, the others go to a person |
| The 4 cases of the kit | 4 of 4 |
| Suspicious claims sent to fraud review, first run | 8 of 10 (80%) |
| Honest customers sent to fraud review | 0 of 20 |
| Proofs cited that don't exist | 0 of 357 |
| Average time per claim | 28 ms |
| Slowest claim with real photos | 12.9 s (our limit is 15 s) |
| Damaged cars the vision model recognised | 20 of 20 (100%) |
| Undamaged photos where it saw damage | 1 of 59 (2%) |
| Cost per claim | 0 EUR in API fees: everything runs on our Mac |

## How we tested

We did not use the kit's 4 cases for this score, because we built our rules with them. We wrote 40 new claims and their right answers from the contract, and only then ran them. The first score, on 2026-12-10, is the honest one. Then we fixed our mistakes, and a score on claims we already know proves little.

Two limits: we wrote both the rules and the test claims, and 40 claims is a small test. From the first run, the true score is probably between 77% and 96%.

**The sections about decisions, fraud, reading and money below are after the fixes**, on the 40 claims with their drawings trusted. On claims we have never seen, expect a little less.

## Two ways to run the same claims

**Drawings trusted** is our regression test: our own drawings count like the kit's, so it shows that the rules didn't break. **Through the API** is what a customer gets: the same form and files are sent to `POST /claims`, and a drawing we don't know goes to a person. Don't read the first as the accuracy of the product.

|  | 40 claims, drawings trusted | 40 claims, through the API | 12 check claims, drawings trusted | 12 check claims, through the API |
|---|---|---|---|---|
| Right decision, route and amount | 40 of 40 (100%) | 24 of 40 (60%) | 12 of 12 (100%) | 3 of 12 (25%) |
| Paid with no person | 10 of 40 (25%) | 0 of 40 (0%) | 8 of 12 (67%) | 0 of 12 (0%) |
| Refused with no person | 8 of 40 (20%) | 8 of 40 (20%) | 0 of 12 (0%) | 0 of 12 (0%) |
| Covered, a person approves | 2 of 40 (5%) | 0 of 40 (0%) | 0 of 12 (0%) | 0 of 12 (0%) |
| Human review | 10 of 40 (25%) | 26 of 40 (65%) | 0 of 12 (0%) | 9 of 12 (75%) |
| Fraud review | 10 of 40 (25%) | 6 of 40 (15%) | 4 of 12 (33%) | 3 of 12 (25%) |
| Unsafe answers | 0 of 40 (0%) | 0 of 40 (0%) | 0 of 12 (0%) | 0 of 12 (0%) |

Through the API, 25 of 52 claims get another answer than the right one. 20 are honest claims that wait for a person: slower, but safe. 5 are suspicious claims that get an ordinary review instead of a fraud review: a person still looks, and reads why. Unsafe answers (paid too much, refused or suspected by mistake): **0**.

| Claim | Right answer | Through the API | Why |
|---|---|---|---|
| EVAL-01 | Paid | Human review | We don't know this drawing, so a person checks it. |
| EVAL-02 | Paid | Human review | We don't know this drawing, so a person checks it. |
| EVAL-03 | Paid | Human review | We don't know this drawing, so a person checks it. |
| EVAL-04 | Paid | Human review | We don't know this drawing, so a person checks it. |
| EVAL-05 | Paid | Human review | We don't know this drawing, so a person checks it. |
| EVAL-06 | Paid | Human review | We don't know this drawing, so a person checks it. |
| EVAL-07 | Paid | Human review | We don't know this drawing, so a person checks it. |
| EVAL-08 | Paid | Human review | We don't know this drawing, so a person checks it. |
| EVAL-09 | Paid | Human review | We don't know this drawing, so a person checks it. |
| EVAL-10 | Paid | Human review | We don't know this drawing, so a person checks it. |
| EVAL-11 | Covered, a person approves | Human review | We don't know this drawing, so a person checks it. |
| EVAL-12 | Covered, a person approves | Human review | We don't know this drawing, so a person checks it. |
| EVAL-33 | Fraud review | Human review | The photos show damage on the rear side, but the repair quote is for the front and left sides. We don't know this drawing, so a person checks it. |
| EVAL-34 | Fraud review | Human review | The description points to the rear side, but the photos and the repair quote show damage on the front side. We don't know this drawing, so a person checks it. |
| EVAL-36 | Fraud review | Human review | The description points to the left side, but the photos and the repair quote show damage on the right side. We don't know this drawing, so a person checks it. |
| EVAL-39 | Fraud review | Human review | The description speaks of major damage, but the worst damage on the photos is minor. We don't know this drawing, so a person checks it. |
| CHECK-01 | Fraud review | Human review | The description speaks of major damage, but the worst damage on the photos is minor. We don't know this drawing, so a person checks it. |
| CHECK-03 | Paid | Human review | We don't know this drawing, so a person checks it. |
| CHECK-04 | Paid | Human review | We don't know this drawing, so a person checks it. |
| CHECK-07 | Paid | Human review | We don't know this drawing, so a person checks it. |
| CHECK-08 | Paid | Human review | We don't know this drawing, so a person checks it. |
| CHECK-09 | Paid | Human review | We don't know this drawing, so a person checks it. |
| CHECK-10 | Paid | Human review | We don't know this drawing, so a person checks it. |
| CHECK-11 | Paid | Human review | We don't know this drawing, so a person checks it. |
| CHECK-12 | Paid | Human review | We don't know this drawing, so a person checks it. |

## The 12 check claims

We wrote them before fixing our mistakes: the same problems in other words, and honest customers who look suspicious. The drawings are trusted here. Before the fixes 5 were right. We knew these claims while fixing, so they show that the fixes work, not how accurate we are. Our wrong answers are in bold.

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

## Real photos

We showed 50 photos to the vision model. We wrote the right answers before.

| What the model had to do | First score, 2026-12-10 | Now, 2026-12-10 |
|---|---|---|
| See the damage on a damaged car | 20 of 20 (100%) | 20 of 20 (100%) |
| Name the damaged part | 19 of 20 (95%) | 19 of 20 (95%) |
| Say how serious the damage is | 18 of 20 (90%) | 19 of 20 (95%) |
| See that a whole car has no damage | 20 of 20 (100%) | 20 of 20 (100%) |
| See that a close-up of a car has no damage | 4 of 10 (40%) | 10 of 10 (100%) |

The model called reflections and shadows damage, and we refused smooth car doors as too blurry. So after the first score we added a sentence to our question and changed the blur limit. We had already seen the mistakes, so the score now is not a fair test. These photos are a fairer one:

| New close-ups | Used to choose the question | Not used to choose it |
|---|---|---|
| See that there is no damage | 12 of 14 (86%) | 13 of 15 (87%) |
| See the damage | 21 of 21 (100%) | 21 of 21 (100%) |

**The model sometimes sees damage that isn't there**: now on 1 of the 59 photos without damage. So a person checks every claim that would be paid on a real photo.

The photos of whole cars are easy: they are clean, and very small. Their size is not why the model sees no damage: with the damaged cars at the same size, it saw the damage on 19 of 20. The close-ups are hard: they are undamaged parts, cut out of our photos of damaged cars. Enlarged, one of them (`54.jpg`) may show a tiny scratch, but we kept our first answer.

121 photos is a small test, and we wrote all the answers ourselves. And the model can't know if a photo shows the customer's own car.

What the model got wrong:

- `coco-car-damage/img/62.jpg` (damaged): the damage is minor, the model said moderate
- `coco-car-damage/img/6.jpg` (damaged): the damaged part is the front bumper, the model said fender
- `coco-car-damage/img/1.jpg` (new close-up): not used, the photo is too blurry
- `coco-car-damage/img/14.jpg` (new close-up): not used, the photo is too blurry
- `coco-car-damage/img/15.jpg` (new close-up): there is no damage, the model saw moderate damage on the trunk
- `coco-car-damage/img/74.jpg` (new close-up): not used, the photo is too blurry

## Proofs

| Check | Result |
|---|---|
| Proofs cited that exist | 246 of 246 (100%) |
| Decisions with no proof at all | 0 |
| Dates and amounts in our reasons that their proofs don't show | 0, in 80 reasons |
| Evidence that doesn't follow the kit's schema | 0 of 40 |

## Speed

| Claims | Average | Middle (p50) | p95 | Slowest |
|---|---|---|---|---|
| 40 claims without real photos | 28 ms | 1 ms | 85 ms | 86 ms |
| 5 claims with 1 real photo | 3.8 s | 3.9 s | 4.0 s | 4.0 s |
| 5 claims with 3 real photos | 12.1 s | 12.0 s | 12.9 s | 12.9 s |
| 5 claims with 5 real photos | 11.4 s | 11.3 s | 11.6 s | 11.6 s |
| All 15 claims with real photos | 9.1 s | 11.3 s | 12.9 s | 12.9 s |

Our limit is 15 s per claim. Claims above it: **0**. Every photo was new to the model. Photos measured on 2026-12-10.

15 of 15 (100%) of these claims went to a person, on purpose: we never pay on the word of the vision model alone.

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
