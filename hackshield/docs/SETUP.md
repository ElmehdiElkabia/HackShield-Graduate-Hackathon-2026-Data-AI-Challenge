# Setup and run

This is the team prototype for the VeriClaim challenge. It runs fully offline: no API key,
no cloud service, no GPU. Everything below was tested on macOS with Python 3.14.

## 1. Requirements

- Python 3.10 to 3.14 (3.15 is very new; some packages may not ship wheels for it yet).
- Git.
- About 50 MB of disk for the virtual environment.

## 2. Install

macOS / Linux:

```bash
git clone https://github.com/BendaoudHamza/HackShield-Graduate-Hackathon-2026-Data-AI-Challenge.git hackshield
cd hackshield
python3 -m venv .venv
source .venv/bin/activate
pip install -e ".[dev]"
```

Windows (PowerShell):

```powershell
py -3.12 -m venv .venv
.venv\Scripts\Activate.ps1
pip install -e ".[dev]"
```

Optional extra, only if you replace the `.txt` estimate with a real PDF:

```bash
pip install -e ".[pdf]"
```

## 3. Check that it works

```bash
pytest
```

Expected: `53 passed`. Then:

```bash
vericlaim run-all
```

You should see one block per case: `CLM-SYN-001` covered (1550 EUR), `CLM-SYN-002` human
review, `CLM-SYN-003` fraud review, `CLM-SYN-004` not covered.

## 4. Commands

| Command | What it does |
| --- | --- |
| `vericlaim run CLM-SYN-001` | Run one case of `data/synthetic-dataset` |
| `vericlaim run-all` | Run the 4 cases and write `results/example-decision.json` |
| `vericlaim sample` | Run the demo file `data/sample-claim/claim.json` |
| `vericlaim file path/to/claim.json` | Run your own claim file (see [EXAMPLES.md](EXAMPLES.md)) |
| `vericlaim eval --repeat 50` | Metrics, perturbations and latency; writes `results/evaluation-report.md` |
| `vericlaim search "deductible"` | BM25 search over the contract clauses |

Useful options for `run`, `run-all`, `sample` and `file`:

- `--show summary|decision|store|letter|all` chooses what is printed;
- `--lang fr` drafts the letter in French;
- `--out other-folder` writes the results somewhere else.

`python -m vericlaim ...` works too if the `vericlaim` command is not on your PATH.

## 5. What gets written

```text
results/
  example-decision.json        decision for CLM-SYN-001 (asked for by RESULTS_EXPECTATIONS.md)
  metrics.json                 all metrics, machine-readable
  evaluation-report.md         the same, as tables for the slides
  <claim_id>/decision.json     decision, citations, reasons, errors
  <claim_id>/evidence-store.json   the EvidenceStore (validated against the kit schema)
  <claim_id>/letter.md         draft letter
  <claim_id>/timings.json      time per pipeline step
```

## 6. Optional: VehiDE images

The pipeline does not need VehiDE to run. You only need it to build a real vision model
(see "Adding a real vision model" in [ARCHITECTURE.md](ARCHITECTURE.md)).

1. Create a Kaggle account and an API token (Kaggle > Settings > API). Keep the token in
   `~/.kaggle/kaggle.json`, never in the repository.
2. Download (about 2.35 GB):

   ```bash
   pip install kaggle
   kaggle datasets download -d hendrichscullen/vehide-dataset-automatic-vehicle-damage-detection -p data/vehide --unzip
   ```

3. The images stay local: `.gitignore` excludes everything in `data/vehide/` except its
   README.

## 7. Optional: language model

The core decision path uses no language model, on purpose (see ARCHITECTURE.md). If you
add one later, for the letter wording or as a vision backend, use free options first:
a local model with Ollama, or a free tier (Groq, Gemini). Put keys in `.env` (copy
`.env.example`); `.env` is git-ignored.

## 8. Team workflow (from COLLABORATION.md)

```bash
git checkout -b team-01
git add .
git commit -m "Implement VeriClaim prototype"
git push -u origin team-01
```

Push to your team branch on the central repository, never to `main`. Pushing needs the
Write role on `BendaoudHamza/Hackathon_src`, given by the organiser.

## 9. Troubleshooting

| Problem | Fix |
| --- | --- |
| `vericlaim: command not found` | Activate the venv (`source .venv/bin/activate`) or use `python -m vericlaim` |
| `pip` fails to build `pydantic-core` | Use Python 3.12 to 3.14 |
| `PDF support needs: pip install -e '.[pdf]'` in a decision | You attached a `.pdf`; install the `pdf` extra |
| `no vision backend configured for .jpg files` | Expected: only the kit's SVG drawings are read today. Add a backend (ARCHITECTURE.md) |
| Results from another folder | Set `VERICLAIM_ROOT=/path/to/repo` |
