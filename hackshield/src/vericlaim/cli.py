"""Command line: ``vericlaim run|run-all|sample|file|eval|search``."""

from __future__ import annotations

import argparse
import json
import shutil
import sys
from pathlib import Path

from vericlaim.agents.contract_agent import retrieve
from vericlaim.data import RESULTS_DIR, SAMPLE_DIR, load_synthetic
from vericlaim.evaluate import evaluate, write_report
from vericlaim.pipeline import RunResult, run_claim


def _summary(res: RunResult) -> str:
    d = res.decision
    eligible = "-" if d.eligible_amount_eur is None else f"{d.eligible_amount_eur:g} EUR"
    lines = [
        f"{d.claim_id}: {d.decision.upper()}  route={d.route}  "
        f"fraud={d.fraud_score:.2f} ({d.fraud_risk})  eligible={eligible}  "
        f"confidence={d.confidence:.2f}  {res.total_ms:.1f} ms",
    ]
    for r in d.reasons:
        lines.append(f"  - {r.statement}  [{', '.join(r.citations)}]")
    if d.errors:
        lines.append("  errors:")
        lines += [f"    * {e}" for e in d.errors]
    return "\n".join(lines)


def _show(res: RunResult, what: str) -> None:
    if what in ("summary", "all"):
        print(_summary(res))
    if what in ("decision", "all"):
        print(json.dumps(res.decision.model_dump(mode="json"), indent=2, ensure_ascii=False))
    if what in ("store", "all"):
        print(json.dumps(res.store.model_dump(mode="json"), indent=2, ensure_ascii=False))
    if what in ("letter", "all"):
        print(res.letter)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="vericlaim", description=__doc__)
    sub = parser.add_subparsers(dest="cmd", required=True)

    def add_common(p):
        p.add_argument("--lang", choices=["en", "fr"], default="en", help="letter language")
        p.add_argument("--show", choices=["summary", "decision", "store", "letter", "all"],
                       default="summary")
        p.add_argument("--out", type=Path, default=RESULTS_DIR, help="results folder")

    p_run = sub.add_parser("run", help="run one case from data/synthetic-dataset")
    p_run.add_argument("claim_id")
    add_common(p_run)
    add_common(sub.add_parser("run-all", help="run the 4 synthetic cases"))
    add_common(sub.add_parser("sample", help="run data/sample-claim/claim.json"))
    p_file = sub.add_parser("file", help="run your own claim JSON (kit format)")
    p_file.add_argument("path", type=Path)
    add_common(p_file)
    p_eval = sub.add_parser("eval", help="metrics on the 4 cases + perturbations")
    p_eval.add_argument("--repeat", type=int, default=20, help="runs per case for latency")
    p_eval.add_argument("--out", type=Path, default=RESULTS_DIR)
    p_search = sub.add_parser("search", help="BM25 search over the contract clauses")
    p_search.add_argument("query")
    p_search.add_argument("-k", type=int, default=3)

    args = parser.parse_args(argv)
    ds = load_synthetic()

    if args.cmd == "search":
        for clause, score in retrieve(ds.clauses, args.query, args.k):
            print(f"{clause.clause_id}  {score:.3f}  {clause.title}: {clause.text}")
        return 0

    if args.cmd == "eval":
        report = evaluate(ds, repeat=args.repeat)
        metrics_path, report_path = write_report(report, args.out)
        print(report_path.read_text(encoding="utf-8"))
        print(f"Saved {metrics_path} and {report_path}")
        m = report["metrics"]
        ok = (m["decision_accuracy"] == 1 and m["route_accuracy"] == 1
              and m["perturbations_passed"] == m["perturbations_total"])
        return 0 if ok else 1

    runs: list[RunResult] = []
    if args.cmd == "run":
        runs.append(run_claim(ds.claim(args.claim_id), ds.policies, ds.clauses,
                              ds.attachments_dir, lang=args.lang))
    elif args.cmd == "run-all":
        runs += [run_claim(raw, ds.policies, ds.clauses, ds.attachments_dir, lang=args.lang)
                 for raw in ds.claims]
    elif args.cmd == "sample":
        raw = json.loads((SAMPLE_DIR / "claim.json").read_text(encoding="utf-8"))
        runs.append(run_claim(raw, ds.policies, ds.clauses, SAMPLE_DIR, lang=args.lang))
    elif args.cmd == "file":
        raw = json.loads(args.path.read_text(encoding="utf-8"))
        items = raw if isinstance(raw, list) else [raw]
        runs += [run_claim(item, ds.policies, ds.clauses, args.path.parent.resolve(),
                           lang=args.lang) for item in items]

    for res in runs:
        _show(res, args.show)
        folder = res.save(args.out)
        print(f"  saved -> {folder}\n")
    if args.cmd in ("run", "run-all"):
        first = next((r for r in runs if r.claim_id == "CLM-SYN-001"), None)
        if first is not None:
            args.out.mkdir(parents=True, exist_ok=True)
            shutil.copy(args.out / "CLM-SYN-001" / "decision.json",
                        args.out / "example-decision.json")
    return 0


if __name__ == "__main__":
    sys.exit(main())
