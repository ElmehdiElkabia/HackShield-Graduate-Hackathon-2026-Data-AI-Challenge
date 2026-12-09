# VeriClaim agents

The AI service of VeriClaim. It reads a car-insurance claim, collects evidence from the form, the repair quote and the photos, and returns a decision with citations.

The model only extracts facts. Rules make every decision.

## Run it

Use Python 3.12 to 3.14.

```bash
cd apps/agents
python3.14 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env               # optional: the defaults work
pytest                             # run the tests
uvicorn app.main:app --port 8000   # start the API
```

Check it: http://127.0.0.1:8000/health returns `"status": "healthy"`.

The web app (`apps/web`) reaches this service through `AI_ENGINE_URL=http://127.0.0.1:8000`.

## Folders

Each file says in its first lines what it does and which task builds it.

| Path | What it does | Task |
|---|---|---|
| `app/main.py` | The API (FastAPI) | T01 |
| `app/config.py` | Settings from `.env` | T01 |
| `app/models.py` | Data shapes: claim, evidence, decision | T02 |
| `app/data.py` | Reads the kit's policies, claims and contract clauses | T03, T06 |
| `app/validation.py` | Rejects a bad claim (`invalid_input`) | T03 |
| `app/agents/form.py` | Reads the form and the policy | T03 |
| `app/agents/document.py` | Reads the repair quote | T04 |
| `app/agents/image_svg.py` | Reads the labels in the kit SVG photos | T05 |
| `app/contract.py` | Contract clauses and BM25 search | T06 |
| `app/consistency.py` | Finds contradictions | T07 |
| `app/fraud.py` | Fraud score | T08 |
| `app/arbiter.py` | Blind arbiter: decision and route | T09 |
| `app/citations.py` | Rejects unknown citations | T09 |
| `app/letter.py` | Draft letters | T10 |
| `app/pipeline.py` | Runs every step for one claim | T11 |
| `app/cli.py` | Command line | T11 |
| `app/llm_client.py` | Client for the local model server | T13 |
| `app/agents/image_vlm.py` | Reads real photos with Qwen3-VL-2B | T13 |
| `eval/vision_check.py` | Photo accuracy check | T14 |
| `eval/perturbations.py` | Stress tests | T15 |
| `eval/run_eval.py` | Writes `results/metrics.md` | T16 |
| `tests/` | Tests, run with `pytest` | all |
