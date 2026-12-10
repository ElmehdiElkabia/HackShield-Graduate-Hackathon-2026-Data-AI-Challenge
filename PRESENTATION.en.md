# VeriClaim

**Team Orisis, HackShield Graduate Hackathon 2026**  
English rehearsal script for the Data & AI Challenge

The seven slides take about 4 minutes 45 seconds at a conversational pace, with two brief pauses for the demo. The last two slides are for questions. The [onsite schedule](https://axa-hackshield-hackathon.sec-dojo.com/) allows five minutes per team.

## Before the pitch

Open the slides and a terminal in the project folder. Run the commands below once to check the four official synthetic cases. These cases use the kit drawings and documents, so they work without the vision server.

```bash
cd apps/agents
.venv/bin/python -m app.cli
```

For a short demo, have these two commands ready in separate terminal tabs in `apps/agents`. Use the slides alone if switching windows costs too much time.

```bash
.venv/bin/python -m app.cli 1
.venv/bin/python -m app.cli 3
```

## On stage

### 1. Would you approve this repair? (0:00–0:25)

*Pause for a beat after the question.*

Hi, we’re Team Orisis. A driver sends you a repair quote for €1,850 after a parking accident. Would you approve the claim?

I’d want to check two things first. When did the accident happen? And what does the policy cover? That’s where VeriClaim comes in.

### 2. What the policy covers (0:25–1:05)

*Point to €1,850 first, then €1,550. If you show the terminal, run the command for case 1 while you speak.*

The driver reports a side impact while parking on the 17th. The drawing marks the front left door. The next day, the garage quotes €1,850 for repairs to that same area.

The policy covers the collision. The customer pays the first €300, so VeriClaim recommends €1,550. If the driver wants to know why, we can show them the exact clause and the original quote.

### 3. Why the second file needs a specialist (1:05–1:45)

*Let the dates sit on screen before you explain them. If you show the terminal, run case 3 and point to the two lines in the customer letter.*

Keep an eye on the quote. It’s still dated the 18th. In this second file, the driver says the accident happened on the 25th. How did the garage price the repair a week before the accident?

Maybe the driver uploaded an old quote. Maybe it’s a typo. And the amount they’re asking for is €9,800. A specialist gets both discrepancies. The driver gets a letter asking them to check the details.

### 4. Where the dates came from (1:45–2:20)

*Point from each date to its source.*

Say I’m the person reviewing this file. I can follow each date back to the document it came from. VeriClaim keeps those links in a record called the EvidenceStore.

The decision rules only see that record. They can’t follow instructions someone typed into the quote. Across the four official cases, all 26 citations led to an existing fact. I still need to check what that fact means.

### 5. Whose car is this? (2:20–3:00)

*Let the audience look at the door before you ask who owns the car.*

Both claims used drawings. What happens with a real photo? I ran this one through Qwen3-VL on our Mac. It picked out severe damage to the door.

Now, can you tell whether this car belongs to the driver? Neither can the model. We give photo evidence a fixed score of 0.60, below the 0.70 we require for automatic payment. A claims handler checks the picture before any money moves.

### 6. What the upload test showed (3:00–3:55)

*Point to 52 and then 27. The test files stayed the same.*

We wrote 40 synthetic claims and got 36 right on the first run. We fixed those mistakes and checked 12 more cases. When we let the engine trust our own drawings, all 52 matched.

But a customer can’t mark an attachment as trusted. So we uploaded exactly the same files through the API. Only 27 matched the expected decision, route and amount.

The other 25 went to general review. Twenty customers with covered claims would have waited longer. Five cases should have reached a fraud specialist. Those five are the ones I’d look at first.

### 7. When the driver isn’t sure (3:55–4:45)

*End here. Keep the next two slides for questions.*

Back to the first driver. Let’s keep the drawing and quote and change one sentence. “I don’t know whether there was a collision.” Would you still approve €1,550?

Our earlier version did. We fixed that, and now the draft letter asks the driver to explain how the car got damaged. We passed all 14 checks on that set of English and French examples. Other wording can still fool the rules.

I’d like claims handlers to write the next test set. They know how customers actually describe an accident. Until then, every recommendation needs a reason someone can check and challenge. Thank you.

## Questions from the jury

### 8. What happens when a document is missing?

Run `.venv/bin/python -m app.cli 2`. A driver sends a drawing without a repair quote. Under C-03, VeriClaim asks for the missing document. It leaves the amount open.

| Official case | Reason | Decision | Key clause |
| --- | --- | --- | --- |
| 001 | The drawing agrees with the quote | Approve €1,550 | C-01 and C-05 |
| 002 | The quote is missing | Ask for the quote | C-03 |
| 003 | The date and amount conflict | Refer to a fraud specialist | C-04 |
| 004 | A breakdown with no collision | Decline coverage | C-02 |

To check the dates on case 003, use `.venv/bin/python -m app.cli 3 --json`. Look for `ev-form-incident-date` and `ev-pdf-estimate-date` in the evidence store. A valid link tells us the source exists. A reviewer must still judge whether it supports the conclusion.

### 9. Where does 0.66 come from?

We start at 0.05. We chose weights of 0.40 for the date mismatch, 0.30 for the amount mismatch and 0.15 for the difference in severity. The calculation is `1 − (0.95 × 0.60 × 0.70 × 0.85) = 0.66085`. The display rounds that to 0.66. The fraud review threshold is 0.50. The score helps decide who checks the file. It cannot establish fraud.

### How do you know the image model works?

We ran Qwen3-VL locally on the red car shown in slide 5. It identified severe damage to the door. In our broader photo tests it flagged damage in one of 59 images we had labelled undamaged. We chose those images and labels ourselves, so we still need an independent test.

### What still goes wrong?

In one extra test we changed the description to “I can rule out a collision. The cars stayed apart.” We kept the drawing and quote from case 001. The engine missed the denial and still recommended €1,550. We need to catch more ways of saying that a collision never happened.

### Can you promise a result in 15 seconds?

Our Mac benchmark finished all 15 photo claims in under 15 seconds. The slowest took 12.9 seconds. In a separate web test the first request hit the deadline and a retry worked. We would keep a human review path available when the model times out.

## Evidence for the presenter

- [Challenge evaluator guide](https://github.com/ElmehdiElkabia/HackShield-Graduate-Hackathon-2026-Data-AI-Challenge/blob/b4e0a5923caf855cfcaeea9cf15edd0ca28599c1/EVALUATOR_GUIDE.md)
- [Synthetic examples](https://github.com/ElmehdiElkabia/HackShield-Graduate-Hackathon-2026-Data-AI-Challenge/blob/b4e0a5923caf855cfcaeea9cf15edd0ca28599c1/data/synthetic-dataset/claims.json) and the [repair quote](https://github.com/ElmehdiElkabia/HackShield-Graduate-Hackathon-2026-Data-AI-Challenge/blob/b4e0a5923caf855cfcaeea9cf15edd0ca28599c1/data/sample-claim/repair-estimate.txt)
- [Coverage rules](https://github.com/ElmehdiElkabia/HackShield-Graduate-Hackathon-2026-Data-AI-Challenge/blob/b4e0a5923caf855cfcaeea9cf15edd0ca28599c1/data/synthetic-dataset/contracts/auto-policy-synthetic.md) and [fraud calculation](https://github.com/ElmehdiElkabia/HackShield-Graduate-Hackathon-2026-Data-AI-Challenge/blob/b4e0a5923caf855cfcaeea9cf15edd0ca28599c1/apps/agents/ARCHITECTURE.md#the-fraud-score)
- [Team evaluation](https://github.com/ElmehdiElkabia/HackShield-Graduate-Hackathon-2026-Data-AI-Challenge/blob/b4e0a5923caf855cfcaeea9cf15edd0ca28599c1/results/metrics.md) and [live integration tests](https://github.com/ElmehdiElkabia/HackShield-Graduate-Hackathon-2026-Data-AI-Challenge/blob/b4e0a5923caf855cfcaeea9cf15edd0ca28599c1/docs/live-evaluation-report.md)
