# VeriClaim agents

The AI service of VeriClaim. It reads a car-insurance claim, collects evidence from the form, the repair quote and the photos, and returns a decision with citations. It can also turn a recording into a claim form.

The models only extract facts. Rules make every decision. [How it works](ARCHITECTURE.md) explains the steps, our choices, the errors and the limits.

## Run it

Use Python 3.12 to 3.14.

```bash
cd apps/agents
python3.14 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
pytest                             # run the tests
uvicorn app.main:app --port 8000   # start the API
```

Settings come from the environment, else from the repository's root `.env` (`make setup` creates it; the defaults work): `DATA_DIR`, `LLM_BASE_URL`, `LLM_MODEL`, `LLM_TIMEOUT_S` and `SPEECH_MODEL_DIR`. Only those five are read from the file, and nothing from it enters the process environment. From the repository root, `make install-agents`, `make test-agents` and `make agents` do the same as the commands above.

Check it: http://127.0.0.1:8000/health returns `"status": "healthy"`.

The web app (`apps/web`) reaches this service through `AI_ENGINE_URL=http://127.0.0.1:8000`.

## Try the kit claims

```bash
python -m app.cli             # the 4 kit cases, compared with the expected results
python -m app.cli 3           # case 003: decision, reasons, letter and timings
python -m app.cli 3 --json    # the same, as the API sends it
```

## Demo

```bash
python -m eval.demo            # five claims for the jury, in French: press Enter to go on
python -m eval.demo --check    # all at once, to check that everything is ready
```

Claim 4 is a real photo, so start the [vision model](#vision-model) first and download the [photos](#photo-check). What to say is in [`PRESENTATION.md`](../../PRESENTATION.md).

## Stress tests

```bash
python -m eval.perturbations
```

It sends 65 broken or tricky claims (missing files, wrong dates, fake totals, hidden instructions, files made to be slow) and 300 random mixes of them. For each case we wrote the right answer before fixing the code. Whatever the claim, the agents must never crash, cite a fake proof, accuse the customer or pay a broken claim automatically.

The first run had 40 of 57 cases right; now it's 65 of 65. We fixed the code with these claims, so this is not our accuracy score.

## Metrics

```bash
python -m eval.run_eval             # the 52 test claims, in both ways, in a few seconds
python -m eval.run_eval --photos    # also times real photos, about 2 minutes
```

The second one needs the vision model, see below. Both write these files in [`results/`](../../results):

| File | What it is |
|---|---|
| [`metrics.md`](../../results/metrics.md) | The report: accuracy, fraud, proofs, speed and every mistake |
| [`example-decision.json`](../../results/example-decision.json) | Case 001, as the API sends it |
| `first-score.json` | Our first score, never changed |
| `photo-speed.json` | The last measure with real photos |
| `photo-score.json` | The first score of the vision model, never changed, see [Photo check](#photo-check) |
| `photo-score-latest.json` | Its last score |

It runs the same claims in two ways, and only the second says what a customer gets:

| | 40 claims | 12 check claims |
|---|---|---|
| **Drawings trusted**: a regression test, our own drawings count like the kit's | 40 of 40 | 12 of 12 |
| **Through the API**: the same files sent to `POST /claims`, where a drawing we don't know is not trusted | 24 of 40 | 3 of 12 |

The other 25 claims all go to a person: 20 honest ones that wait, and 5 suspicious ones that get an ordinary review instead of a fraud review. None is paid, refused or suspected by mistake. `tests/test_upload.py` checks both ways.

The 40 claims are in `eval/test_claims.json`. Their right answers come from the contract and were written before the first run. `eval/check_claims.json` has 12 more, written before we fixed the mistakes of the first run. Never change an answer because the code got it wrong.

## API

| Endpoint | What it does |
|---|---|
| `POST /claims` | Send a claim: a `claim` field (JSON) and up to 6 `files`. Returns 202 and a `job_id`, 422 if the claim is not valid, or 503 if 20 claims are already waiting |
| `GET /claims/jobs/{job_id}` | The job: `queued`, `running`, `done` or `failed`, with its progress and the result. 404 if unknown or older than 1 hour |
| `POST /claims/extract-audio` | Send a recording: an `audio` file and, if known, its `language` (`fr`, `en` or `ar`). Returns the text and the claim's fields it found. It saves nothing |
| `GET /health` | Is the service running? |

With the API running, send case 001 from the repository root:

```bash
curl -X POST http://127.0.0.1:8000/claims \
  -F 'claim={"claim_id":"CLM-SYN-001","policy_id":"POL-SYN-AUTO-001","incident":{"date":"2026-11-17","type":"collision","description":"Lateral impact while parking."},"estimated_amount_eur":1850}' \
  -F files=@data/sample-claim/damage-left-side.svg \
  -F files=@data/sample-claim/repair-estimate.txt
```

Then read the job with the `job_id` from the answer: `curl http://127.0.0.1:8000/claims/jobs/<job_id>`

## Voice

Whisper small turns a recording into text, on this computer. Then the voice agent reads the claim's fields in the text with rules, in French or English, so it can't invent anything. What was not said, or not clearly, stays `null`, and a warning says why.

```bash
scripts/get_speech_model.sh            # once: downloads the model, 484 MB
curl -X POST http://127.0.0.1:8000/claims/extract-audio -F audio=@recording.m4a -F language=fr
```

A date without its year, or "yesterday", stays empty: we don't guess. In Arabic you only get the text. It reads one recording at a time, of up to 2 minutes (WEBM, OGG, M4A, MP3 or WAV). A 16-second recording takes 3 to 11 s on a MacBook Air M3, in Docker or not, and up to 22 s if a photo is being read at the same time.

Without the model the API answers 503, and the form can still be filled in by hand. In Docker, download the model before the first `make up`.

## Vision model

Qwen3-VL-2B reads real photos. It runs on this computer with llama.cpp, so no photo leaves it. Start it before the API. Without it everything still works, but a claim with real photos goes to a person.

```bash
brew install llama.cpp
scripts/get_model.sh                   # once: downloads the model, about 1.6 GB
scripts/start_model.sh                 # starts it, stop with Ctrl+C
python -m eval.model_check photo.jpg   # in another terminal: describes a photo and measures it
```

Measured on a MacBook Air M3 with 8 GB of memory, with other apps open:

| Measure | 768 px | 512 px |
|---|---|---|
| One photo, on average | 2.6 s | 1.3 s |
| Slowest photo | 3.5 s (of 40) | 1.6 s (of 10) |
| Memory used by the model | 1.9 GB | 1.9 GB |

We use **768 px** for 1 to 3 photos and **512 px** for 4 to 6. All the photos of a claim share 14 s by default (`LLM_TIMEOUT_S`), so a claim then takes 15 s at most. Through the API, a claim took 3.4 s with 1 new photo, 8.8 s with 3 and 8.1 s with 5. After many photos in a row the Mac gets slower: up to 12.9 s.

Those times use the Mac's GPU. Docker only has the CPU, where a new photo takes 9 to 28 s. To give it enough time, put `LLM_TIMEOUT_S=45` and `AI_ENGINE_POLL_TIMEOUT_MS=60000` in the root `.env`. A claim can then take more than 15 s.

The model is ready about 10 s after it starts. Its answers are saved in `.cache/photos/`, so a photo it has already seen takes 0.1 s. You can delete that folder at any time.

The model only fills in a short form (car, damage, part, severity). Its facts always get a confidence of 0.60, under the 0.70 we need to pay, so a person checks any claim that would be paid on a real photo. This is [our rule](ARCHITECTURE.md#three-numbers-three-meanings), not a chance of being right. It is never asked for the side of the car, because it often guesses wrong.

### Photo check

```bash
python -m eval.vision_check    # with the model running, about 7 minutes
```

It shows 121 photos to the model and compares its answers with `eval/photo_labels.json` and `eval/new_photo_labels.json`, which we wrote before the model saw them. Never change an answer because the model got it wrong.

| What the model had to do | First score | Now |
|---|---|---|
| See the damage on a damaged car | 20 of 20 | 20 of 20 |
| Name the damaged part | 19 of 20 | 19 of 20 |
| Say how serious the damage is | 18 of 20 | 19 of 20 |
| See that a whole car has no damage | 20 of 20 | 20 of 20 |
| See that a close-up of a car has no damage | 4 of 10 | 10 of 10 |
| The same, on 29 new close-ups | | 25 of 29 |
| See the damage on 42 new close-ups | | 42 of 42 |

After the first score, we told the model that reflections, shadows and dirt are not damage, and we stopped refusing smooth car doors as too blurry. We knew the first 10 close-ups by then, so the new ones are the fairer test. It is still small, and the model still sees damage that isn't there (1 photo of 59), so we keep its confidence at 0.60.

The first score is kept in `results/photo-score.json` and never changes. The last one is in `results/photo-score-latest.json`. Run `eval.run_eval` to put it in the report.

The photos are not in Git. They come from two Kaggle datasets, both CC0, and go in `data/raw/`:

| Folder | Dataset |
|---|---|
| `coco-car-damage/` | [COCO Car Damage](https://www.kaggle.com/datasets/lplenka/coco-car-damage-detection-dataset), all of it |
| `used-cars/` | [Cars classification](https://www.kaggle.com/datasets/boulahchichenadir/algerian-used-cars), the folders inside `dataset/DATA/` |

## Folders

Each file says in its first lines what it does and which task builds it.

| Path | What it does | Task |
|---|---|---|
| [`ARCHITECTURE.md`](ARCHITECTURE.md) | How it works, our choices, the errors and the limits | T17 |
| `app/main.py` | The API (FastAPI) | T01, T11 |
| `app/config.py` | Settings from the environment or the root `.env` | T01 |
| `app/models.py` | Data shapes: claim, evidence, decision | T02 |
| `app/data.py` | Reads the kit's policies, claims and contract clauses | T03, T06 |
| `app/validation.py` | Rejects a bad claim (`invalid_input`) | T03 |
| `app/text.py` | Reads words without accents, and dates | T04, T16 |
| `app/agents/form.py` | Reads the form and the policy | T03 |
| `app/agents/document.py` | Reads the repair quote | T04 |
| `app/agents/pdf_text.py` | Reads a PDF in its own program, stopped after 2 s | T15 |
| `app/agents/image_svg.py` | Reads the labels in the kit SVG photos | T05 |
| `app/contract.py` | Contract clauses and BM25 search | T06 |
| `app/places.py` | Finds the damaged side of the car in a text, and compares two of them | T27 |
| `app/impact.py` | Reads if the customer speaks of an impact, says there was none, or isn't sure | T27 |
| `app/missing.py` | Finds a description that says nothing, like "N/A" | T27 |
| `app/confidence.py` | Says why each fact has its confidence | T27 |
| `app/consistency.py` | Finds contradictions | T07 |
| `app/fraud.py` | Fraud score | T08 |
| `app/arbiter.py` | Blind arbiter: decision and route | T09 |
| `app/citations.py` | Rejects unknown citations | T09 |
| `app/letter.py` | Draft letters | T10 |
| `app/pipeline.py` | Runs every step for one claim | T11 |
| `app/cli.py` | Command line | T11 |
| `app/jobs.py` | Runs the API's claims in the background, one at a time | T11 |
| `app/llm_client.py` | Client for the local model server | T13 |
| `app/agents/image_vlm.py` | Reads real photos with Qwen3-VL-2B | T13 |
| `app/speech.py` | Turns a recording into text with Whisper | |
| `app/agents/voice.py` | Reads the claim's fields in what the customer said | |
| `scripts/get_speech_model.sh` | Downloads the speech model | |
| `scripts/get_model.sh` | Downloads the vision model | T12 |
| `scripts/start_model.sh` | Starts the vision model | T12 |
| `eval/model_check.py` | Speed and memory of the vision model | T12 |
| `eval/vision_check.py` | Measures how often the vision model is right | T14 |
| `eval/photo_labels.json` | The right answers for its 50 photos | T14 |
| `eval/new_photo_labels.json` | The right answers for 71 more close-ups | T23 |
| `eval/perturbations.py` | Stress tests | T15 |
| `eval/run_eval.py` | Writes `results/metrics.md` | T16 |
| `eval/upload.py` | Sends a test claim through the API | T27 |
| `eval/test_claims.json` | The 40 test claims and their right answers | T16 |
| `eval/check_claims.json` | 12 more claims, to check the fixes of T16 | T16 |
| `eval/demo.py` | The demo for the jury | T18 |
| `tests/` | Tests, run with `pytest` | all |
| `tests/wordings.json` | 409 more sentences a customer could write, sorted by the answer they get | T27 |
