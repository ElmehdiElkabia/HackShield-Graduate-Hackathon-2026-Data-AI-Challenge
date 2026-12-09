"""Evaluation bench: the 4 kit cases + the perturbation suite, with metrics.

Writes results/metrics.json and results/evaluation-report.md.
"""

from __future__ import annotations

import json
import math
import platform
import statistics
import tempfile
import time
from collections import Counter, defaultdict
from pathlib import Path

from vericlaim import __version__
from vericlaim.citations import check_decision, schema_errors
from vericlaim.data import Dataset
from vericlaim.perturbations import PERTURBATIONS, build
from vericlaim.pipeline import run_claim

ROUTES = ("automatic", "human_review", "fraud_review")


def _p95(values: list[float]) -> float:
    ordered = sorted(values)
    return ordered[max(0, math.ceil(0.95 * len(ordered)) - 1)]


def evaluate(dataset: Dataset, repeat: int = 20) -> dict:
    cases, latencies = [], []
    steps: dict[str, list[float]] = defaultdict(list)
    schema_error_count = 0
    agent_errors: Counter[str] = Counter()

    for raw in dataset.claims:
        claim_id = raw["claim_id"]
        result = None
        for _ in range(repeat):
            t0 = time.perf_counter()
            result = run_claim(raw, dataset.policies, dataset.clauses, dataset.attachments_dir)
            latencies.append((time.perf_counter() - t0) * 1000)
            for name, ms in result.timings_ms.items():
                steps[name].append(ms)
        schema_error_count += len(schema_errors(result.store))
        for err in result.store.errors:
            agent_errors[err.step] += 1

        d, store = result.decision, result.store
        exp = dataset.expected.get(claim_id, {})
        required = set(exp.get("required_citations", []))
        clause_ev = {e.attributes["clause_id"]: e for e in store.of_kind("clause")}
        cases.append({
            "claim_id": claim_id,
            "expected": {
                "decision": exp.get("coverage_decision"),
                "route": exp.get("route"),
                "fraud_risk": exp.get("fraud_risk"),
                "required_citations": sorted(required),
            },
            "got": {
                "decision": d.decision,
                "route": d.route,
                "fraud_risk": d.fraud_risk,
                "fraud_score": d.fraud_score,
                "eligible_amount_eur": d.eligible_amount_eur,
                "confidence": d.confidence,
                "citations": d.citations,
            },
            "decision_ok": d.decision == exp.get("coverage_decision"),
            "route_ok": d.route == exp.get("route"),
            "fraud_risk_ok": d.fraud_risk == exp.get("fraud_risk"),
            "required_citations_found": sorted(required & set(d.citations)),
            "citation_problems": check_decision(d, store),
            "bm25_found_required": sorted(
                c for c in required if c in clause_ev
                and "bm25" in clause_ev[c].attributes["found_by"]),
        })

    n = len(cases)
    n_required = sum(len(c["expected"]["required_citations"]) for c in cases)
    all_cites = [cid for c in cases for cid in c["got"]["citations"]]
    invalid_cites = sum(len(c["citation_problems"]) for c in cases)
    final = [c for c in cases if c["got"]["decision"] in ("covered", "not_covered")]
    auto = [c for c in cases if c["got"]["route"] == "automatic"]
    needs_human = [c for c in cases if c["expected"]["route"] != "automatic"]

    confusion = {e: {g: 0 for g in ROUTES} for e in ROUTES}
    for c in cases:
        if c["expected"]["route"] in confusion:
            confusion[c["expected"]["route"]][c["got"]["route"]] += 1

    fraud_tp = sum(1 for c in cases if c["expected"]["fraud_risk"] == "high"
                   and c["got"]["route"] == "fraud_review")
    fraud_fp = sum(1 for c in cases if c["expected"]["fraud_risk"] != "high"
                   and c["got"]["route"] == "fraud_review")
    fraud_fn = sum(1 for c in cases if c["expected"]["fraud_risk"] == "high"
                   and c["got"]["route"] != "fraud_review")

    perturbation_rows = []
    for p in PERTURBATIONS:
        with tempfile.TemporaryDirectory() as tmp:
            claim, base = build(p, dataset, Path(tmp))
            res = run_claim(claim, dataset.policies, dataset.clauses, base, arbiter=p.arbiter)
        states = sorted({e.state.value for e in res.store.errors})
        ok = (res.decision.decision == p.expect_decision and res.decision.route == p.expect_route
              and (p.expect_error is None or p.expect_error in states))
        perturbation_rows.append({
            "name": p.name,
            "description": p.description,
            "expected": f"{p.expect_decision} / {p.expect_route}"
                        + (f" + {p.expect_error}" if p.expect_error else ""),
            "got": f"{res.decision.decision} / {res.decision.route}"
                   + (f" + {', '.join(states)}" if states else ""),
            "pass": ok,
        })

    return {
        "version": __version__,
        "python": platform.python_version(),
        "repeat": repeat,
        "cases": cases,
        "metrics": {
            "n_cases": n,
            "decision_accuracy": sum(c["decision_ok"] for c in cases) / n,
            "route_accuracy": sum(c["route_ok"] for c in cases) / n,
            "fraud_risk_accuracy": sum(c["fraud_risk_ok"] for c in cases) / n,
            "required_citation_recall": (
                sum(len(c["required_citations_found"]) for c in cases) / n_required
                if n_required else 1.0),
            "bm25_retrieval_recall": (
                sum(len(c["bm25_found_required"]) for c in cases) / n_required
                if n_required else 1.0),
            "citation_validity": (1 - invalid_cites / len(all_cites)) if all_cites else 1.0,
            "final_decisions_without_valid_citation": sum(
                1 for c in final if c["citation_problems"]),
            "review_rate": sum(1 for c in cases if c["got"]["route"] != "automatic") / n,
            "automatic_route_precision": (
                sum(1 for c in auto if c["expected"]["route"] == "automatic") / len(auto)
                if auto else None),
            "human_review_recall": (
                sum(1 for c in needs_human if c["got"]["route"] != "automatic") / len(needs_human)
                if needs_human else None),
            "fraud_review_precision": fraud_tp / (fraud_tp + fraud_fp) if fraud_tp + fraud_fp else None,
            "fraud_review_recall": fraud_tp / (fraud_tp + fraud_fn) if fraud_tp + fraud_fn else None,
            "schema_errors": schema_error_count,
            "agent_errors_on_kit_cases": dict(agent_errors),
            "latency_ms_mean": round(statistics.mean(latencies), 3),
            "latency_ms_p50": round(statistics.median(latencies), 3),
            "latency_ms_p95": round(_p95(latencies), 3),
            "step_latency_ms_mean": {k: round(statistics.mean(v), 3) for k, v in steps.items()},
            "cost_eur_per_claim": 0.0,
            "perturbations_passed": sum(r["pass"] for r in perturbation_rows),
            "perturbations_total": len(perturbation_rows),
        },
        "route_confusion": confusion,
        "perturbations": perturbation_rows,
    }


def _pct(x) -> str:
    return "n/a" if x is None else f"{x:.0%}"


def write_report(report: dict, out_dir: Path) -> tuple[Path, Path]:
    out_dir.mkdir(parents=True, exist_ok=True)
    metrics_path = out_dir / "metrics.json"
    metrics_path.write_text(json.dumps(report, indent=2, ensure_ascii=False) + "\n",
                            encoding="utf-8")
    m = report["metrics"]
    lines = [
        "# Evaluation report",
        "",
        f"Generated by `vericlaim eval` (version {report['version']}, Python "
        f"{report['python']}, {report['repeat']} runs per case for latency).",
        "",
        "> The four kit cases were used to write the rules, so these numbers show the "
        "pipeline works as designed; they are not a measure on unseen data. The "
        "perturbation suite is a small extra check, not a hidden test split.",
        "",
        "## Kit cases",
        "",
        "| Case | Expected | Got | Fraud score | Eligible | Required citations | OK |",
        "| --- | --- | --- | ---: | ---: | --- | :-: |",
    ]
    for c in report["cases"]:
        e, g = c["expected"], c["got"]
        ok = c["decision_ok"] and c["route_ok"] and c["fraud_risk_ok"] and \
            len(c["required_citations_found"]) == len(e["required_citations"])
        eligible = "-" if g["eligible_amount_eur"] is None else f"{g['eligible_amount_eur']:g} EUR"
        lines.append(
            f"| `{c['claim_id']}` | {e['decision']} / {e['route']} / {e['fraud_risk']} "
            f"| {g['decision']} / {g['route']} / {g['fraud_risk']} | {g['fraud_score']:.2f} "
            f"| {eligible} | {', '.join(c['required_citations_found']) or '-'} "
            f"| {'yes' if ok else 'NO'} |")
    lines += [
        "",
        "## Metrics",
        "",
        "| Metric | Value |",
        "| --- | ---: |",
        f"| Decision accuracy | {_pct(m['decision_accuracy'])} |",
        f"| Route accuracy | {_pct(m['route_accuracy'])} |",
        f"| Fraud risk band accuracy | {_pct(m['fraud_risk_accuracy'])} |",
        f"| Required clause citations found | {_pct(m['required_citation_recall'])} |",
        f"| ... of which found by BM25 alone | {_pct(m['bm25_retrieval_recall'])} |",
        f"| Citations that exist in the EvidenceStore | {_pct(m['citation_validity'])} |",
        f"| Final decisions without a valid citation | {m['final_decisions_without_valid_citation']} |",
        f"| Review rate (human + fraud) | {_pct(m['review_rate'])} |",
        f"| Automatic route precision | {_pct(m['automatic_route_precision'])} |",
        f"| Cases needing a human that got one | {_pct(m['human_review_recall'])} |",
        f"| Fraud review precision / recall | {_pct(m['fraud_review_precision'])} / "
        f"{_pct(m['fraud_review_recall'])} |",
        f"| Schema errors | {m['schema_errors']} |",
        f"| Latency per claim, mean / p50 / p95 | {m['latency_ms_mean']:.2f} / "
        f"{m['latency_ms_p50']:.2f} / {m['latency_ms_p95']:.2f} ms |",
        f"| Cost per claim | {m['cost_eur_per_claim']:.2f} EUR (no paid API) |",
        f"| Perturbations passed | {m['perturbations_passed']} / {m['perturbations_total']} |",
        "",
        "## Route confusion matrix (rows: expected, columns: got)",
        "",
        "| expected \\ got | " + " | ".join(ROUTES) + " |",
        "| --- | " + " | ".join("---:" for _ in ROUTES) + " |",
    ]
    for exp, row in report["route_confusion"].items():
        lines.append(f"| {exp} | " + " | ".join(str(row[g]) for g in ROUTES) + " |")
    lines += [
        "",
        "## Perturbations (variants of CLM-SYN-001)",
        "",
        "| Perturbation | What changes | Expected | Got | Pass |",
        "| --- | --- | --- | --- | :-: |",
    ]
    for r in report["perturbations"]:
        lines.append(f"| `{r['name']}` | {r['description']} | {r['expected']} | {r['got']} "
                     f"| {'yes' if r['pass'] else 'NO'} |")
    lines += [
        "",
        "## Mean time per step (ms)",
        "",
        "| Step | ms |",
        "| --- | ---: |",
    ]
    for step, ms in m["step_latency_ms_mean"].items():
        lines.append(f"| {step} | {ms:.3f} |")
    report_path = out_dir / "evaluation-report.md"
    report_path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return metrics_path, report_path
