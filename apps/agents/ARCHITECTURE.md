# How VeriClaim works

VeriClaim reads a car-insurance claim and decides if it can be paid, refused or must go to a person. Agents read the files and write down facts. Rules then decide from these facts, and each reason names the facts that prove it.

To install it and run it, see the [README](README.md).

## From the claim to the decision

```mermaid
flowchart TD
    claim[Claim form and files] --> validation[Validation]
    validation --> form[Form agent]
    validation --> document[Document agent]
    validation --> image[Image agents]
    validation --> contract[Contract step]
    form --> store[(Evidence store)]
    document --> store
    image --> store
    contract --> store
    store --> consistency[Consistency check]
    consistency --> fraud[Fraud score]
    fraud --> arbiter[Blind arbiter]
    arbiter --> citations[Citation check]
    citations --> letter[Decision and draft letter]
```

| Step | What it reads | What it gives | Code |
|---|---|---|---|
| Validation | The claim and its files | Stops a broken claim | [validation.py](app/validation.py) |
| Form agent | The claim form and the policy | Dates, amount asked, guarantees, deductible | [form.py](app/agents/form.py) |
| Document agent | The repair quote (`.txt` or `.pdf`) | Total, date, damaged zone | [document.py](app/agents/document.py) |
| Image agents | The kit drawings, or real photos | Damage or not, where, how serious | [image_svg.py](app/agents/image_svg.py), [image_vlm.py](app/agents/image_vlm.py) |
| Contract | The contract clauses | Does the contract cover this incident? | [contract.py](app/contract.py) |
| Consistency | The evidence store | Contradictions and doubts | [consistency.py](app/consistency.py) |
| Fraud | The evidence store | A score from 0 to 1, and its signals | [fraud.py](app/fraud.py) |
| Arbiter | The evidence store | The decision and who handles it | [arbiter.py](app/arbiter.py) |
| Citation check | The decision and the store | Stops a decision with a fake proof, and takes it out of the answer | [citations.py](app/citations.py) |
| Letter | The decision and the store | A draft letter for the customer | [letter.py](app/letter.py) |

A customer can also speak instead of filling in the form. This happens before these steps, see [A spoken claim](#a-spoken-claim).

The steps always run in this order, and [pipeline.py](app/pipeline.py) is plain code: no model chooses what to run.

## A spoken claim

```mermaid
flowchart LR
    recording[Recording] --> whisper[Whisper small]
    whisper --> text[Text]
    text --> voice[Voice agent]
    voice --> person[A person checks the form]
    person --> claim[Claim form]
```

| Part | What it does | Code |
|---|---|---|
| Whisper small | Turns up to 2 minutes of speech into text, on this computer | [speech.py](app/speech.py) |
| Voice agent | Finds six fields in the text with rules, in French or English: policy number, date, type, description, amount, who reports | [voice.py](app/agents/voice.py) |

The voice agent invents nothing: what was not said, or not clearly, stays empty, and a warning says why. The policy must exist. Nothing is saved until a person has checked the form, and then the claim follows the same steps as any other. The recording is not evidence, so the arbiter never sees it.

## The evidence store

Each fact has an ID, its source, a sentence and a confidence. This is one fact of case 001:

```json
{
  "evidence_id": "ev-pdf-estimate-amount",
  "source_type": "pdf",
  "source_ref": "f2#Montant total TTC",
  "claim": "The repair quote total is 1850 EUR.",
  "confidence": 0.99,
  "attributes": {"amount_eur": 1850.0}
}
```

The store follows the kit's schema, [evidence-store.schema.json](../../contracts/evidence-store.schema.json), and we check this on every claim. The data shapes are in [models.py](app/models.py).

**The arbiter is blind**: it gets the store and the list of files we couldn't read, never the files. A test deletes the files before the decision, and the answer stays the same (`test_the_arbiter_is_blind` in [test_official_cases.py](tests/test_official_cases.py)).

## How the arbiter decides

It tries these rules in order. The first that matches wins.

| | When | Decision | Who handles it |
|---|---|---|---|
| 1 | The contract excludes this incident (clause C-02). If the customer speaks of an impact too, a person checks (rule 6) | Not covered | Automatic |
| 2 | The policy doesn't include the guarantee | Not covered | Automatic |
| 3 | The incident is outside the policy dates. If the description gives a date inside them, a person checks (rule 6) | Not covered | Automatic |
| 4 | The contract says nothing about this incident | Undetermined | A person |
| 5 | Facts we are sure about contradict each other, or the fraud score is 0.50 or more | Undetermined | Fraud review |
| 6 | Something is missing, doubtful, unreadable or not sure enough, or no clause describes the guarantee (theft, glass) | Undetermined | A person |
| 7 | Everything checks out | Covered | Automatic |

**Not sure enough** (rule 6) means that a fact has a confidence under 0.70. All real photos are in this case, and every drawing that isn't exactly one of the kit's. A claim that reaches rule 7 still goes to a person when the payment is above 5000 EUR.

The customer's own words are compared with the rest:

| The description | What happens |
|---|---|
| Is missing, or says nothing: "N/A", "unknown", "see photos" | A person checks, and the letter asks for one (C-03). The fraud score doesn't move |
| Says clearly that there was no collision | Fraud review (C-04) |
| May say it: someone else says so, or it isn't clear | A person checks (C-03) |
| Isn't sure that there was a collision: "maybe", "I don't know whether…" | A person checks (C-03) |
| Isn't sure about something else: "I don't know who hit me" | Nothing changes |
| Tells of a near miss: "a car almost hit me" | A person checks (C-03) |
| Says that there is no damage, or speaks of theft or hail | A person checks (C-03) |
| Gives two places that don't fit: "hit on the left, but the damage is on the right" | A person checks (C-03) |
| Gives another side of the car than a photo we are sure about | Fraud review (C-04) |
| Gives another side than the quote only | A person checks (C-03): a garage can write the wrong side |
| Speaks of an impact, but a breakdown is declared, and the policy covers collisions | A person checks what happened first (C-02, C-03) |

Front or rear and left or right are compared apart: front left and front right are not the same place. When customers correct themselves ("the left door, sorry, I mean the right one"), the last version counts.

Before any of this, the text is cleaned: extra spaces, new lines, accents, hidden characters and the many kinds of apostrophes make no difference.

The payment is the repair quote, or the amount asked if it's lower, minus the deductible. When there are two quotes, they must say the same. If not, or if we can't read one of them, a person chooses (rule 6).

## Three numbers, three meanings

None of them is a chance of being right. We chose them by hand, and the kit has no data to check them.

| Number | What it says | Where it comes from |
|---|---|---|
| **Confidence of a fact** | How much we trust this kind of proof | A fixed rule for each kind. Each fact says why, in `confidence_reason` |
| **Fraud score** | How many facts don't fit together | The weights below. A high score asks a person to look, and proves nothing |
| **Confidence of a decision** | How good its weakest proof is | The lowest confidence among the facts it cites |

| Kind of proof | Confidence | Why |
|---|---|---|
| The form, the policy, the contract | 1.00 | Copied as it is |
| A quote in a text file | 0.99 | Read with rules |
| A quote in a PDF, a kit drawing, the customer's own words | 0.90 | Read with rules, which can be wrong |
| A real photo | 0.60 | The model can be wrong, and can't know if it is the customer's car |
| Any other drawing | 0.60 | Anybody can write in a drawing |

The 0.60 is not how often the model is right, which we measure in the [photo check](README.md#photo-check). It is only there to be under 0.70, so that a person always looks. And a decision at 1.00 can still be wrong: its proofs were copied, not guessed, and that is all it says.

## The fraud score

Each signal has a weight. The score starts at 0.05 and grows with each signal, but never goes above 1:

`score = 1 - (1 - 0.05) x (1 - weight 1) x (1 - weight 2) x ...`

| Signal | Weight |
|---|---|
| The quote is older than the incident | 0.40 |
| The amount asked and the quote differ by more than 50 % | 0.30 |
| The quote is for another kind of problem | 0.25 |
| The photos and the quote show different sides of the car | 0.25 |
| The photos and the description give different sides | 0.25 |
| A collision is declared, but the description says there was none | 0.25 |
| The form and the description give different dates | 0.25 |
| The amount asked and the quote differ by 15 to 50 % | 0.15 |
| The description is much worse than the photos | 0.15 |
| A collision, but no damage on the photos | 0.15 |
| The incident is in the first 60 days of the policy | 0.10 |

From 0.30 the risk is medium, from 0.50 it is high. Sure facts that contradict each other give at least 0.30. A missing file is never a fraud signal: it makes the risk "unknown". What we aren't sure about, like a real photo, never raises the score. **A score is not proof**: a person always decides, and the letter never accuses the customer.

## Our choices, and why

| Choice | Why |
|---|---|
| The model reads, rules decide | The same facts always give the same decision, and we can explain it. Text hidden in a file can't approve a claim |
| A small model on our computer (Qwen3-VL-2B) | Photos stay private, there are no API fees, and it fits in 8 GB of memory |
| The model only fills in a form with 4 fields | We can check its answer, and it can't write anything else |
| A small speech model (Whisper small), and rules to read its text | The recording stays private, and the model can't fill in a field by itself |
| The quote is read with rules, not with the model | An amount must be exact, and rules take a few milliseconds |
| Keyword search (BM25) in the contract, no vector database | The contract has 5 clauses. The search only ranks them, and rules pick the one that decides |
| Fraud weights set by hand | The kit has no labelled fraud data to learn from |
| One claim at a time, in the background | The model reads one photo at a time on 8 GB, and the web app can show the progress |
| A PDF is read in its own program, for 2 s at most | A 4 KB file can be made to take minutes, and would block all the other claims |
| The arbiter never reads the customer's words | They are only compared with the other facts, so "approve this claim" does nothing |

## When something goes wrong

| State | When | What happens |
|---|---|---|
| `invalid_input` | A field is missing, the policy is unknown, or a file is too big or of the wrong type | The API answers 422 and says what to fix |
| `extraction_failed` | A file is broken or has no useful text | A person looks at the claim |
| `low_quality` | A photo is too dark, too blurry, too big (more than 50 megapixels) or doesn't show a car, or a drawing can't be read | A person looks, and the letter asks for a better photo |
| `internal_error` | The vision model is off or too slow | A person looks at the claim |
| `no_speech`, `audio_too_long`, `unsupported_audio` | A recording has no words, lasts more than 2 minutes or can't be read | The API answers 422 and says what to fix |
| `internal_error` | The speech model is not installed, or is busy for more than 30 s | The API answers 503, and the form can be filled in by hand |
| `internal_error` | 20 claims are already waiting | The API answers 503 and asks to try again in a few minutes |
| `citation_invalid` | The decision cites a fact that doesn't exist | The fake proof is removed, a person looks, and nothing is paid |
| `job_not_found` | The job is unknown or older than 1 hour | The API answers 404 |

One unreadable file never stops the claim, and neither does a disk where we can't save the model's answers. If rules 1 to 3 already refuse the claim, it is refused without waiting for a person.

If our own code crashes, the job ends as `failed` and the customer can send the claim again. The stress tests look for these crashes: today there are none.

## Limits

**Photos**
- The kit's photos are drawings with labels, so reading them is easy. Anybody can write "damage" in a drawing, so any other drawing goes to a person.
- On real photos, the model first saw damage on 4 of 30 undamaged photos. With a better question it is 1 of 59, but that is a small test. So a person always checks before we pay.
- We can't tell if a photo shows the customer's own car. Any photo from the internet could pass.
- We don't ask the model for the side of the car, because it guesses. So on real photos we can't compare the side with the quote.
- iPhone photos (`.heic`) are refused.

**Fraud**
- We look at one claim at a time, so we don't notice when the same claim is sent twice.
- We look for words in the customer's description and the quote, in French and English. Other words can fool us. To measure it, we wrote 412 new sentences, in four groups, and ran each group once before fixing what it showed. The first time, 359 got the right answer, 25 others went to a person or to fraud review, and 28 were paid or refused by mistake. Of those 28 we fixed all but one: "I got out of the way just before the collision" is still paid. New words will show new mistakes, and the last group was the hardest: 51 of 70.
- The weights and the limits are our own choice. They were not learned from real cases.

**Tests**
- We wrote both the rules and the test claims, and 40 claims is a small test. See [metrics.md](../../results/metrics.md).
- The 40 of 40 trusts our own test drawings. Sent through the API like a customer does, 24 of 40 get the right answer and the 16 others go to a person.
- A claim with the customer's own photos is never paid without a person, so today only refusals are automatic for real customers.

**Service**
- It handles one claim at a time, and a restart forgets the jobs.
- The API has no login, so it must stay on this computer (`127.0.0.1`).
- The letters are in English only.
- A scanned quote has no text we can read, so it goes to a person.
- Voice was only tested with computer voices. It reads the fields in French and English; in Arabic you only get the text. A date without its year stays empty.
- A computer without a GPU needs 9 to 28 s for each new photo, so the default limit of 14 s can be too short. See [the settings](README.md#vision-model).
