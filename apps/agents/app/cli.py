"""Command line: run one claim or the 4 kit cases.

Task T11.
    python -m app.cli             all the kit cases, compared with the expected results
    python -m app.cli 3           case 003 in detail
    python -m app.cli 3 --json    case 003, as the API sends it
"""

import argparse
import sys

from app.agents.form import eur
from app.data import load_expected_results, load_kit_claims
from app.models import ClaimResult
from app.pipeline import run_claim

def main(args: list[str] | None = None) -> int:
    claims = load_kit_claims()
    parser = argparse.ArgumentParser(prog="python -m app.cli", description="Run the kit claims through VeriClaim.")
    parser.add_argument("case", nargs="?", type=int, choices=range(1, len(claims) + 1), help="one kit case")
    parser.add_argument("--json", action="store_true", help="print the full result as JSON")
    options = parser.parse_args(args)

    if options.case is None:
        if options.json:
            parser.error("--json needs a case number")
        return show_all(claims)

    result = run_claim(claims[options.case - 1])
    print(result.model_dump_json(indent=2) if options.json else describe(result))
    return 0

def show_all(claims: list[dict]) -> int:
    """Returns 0 when every case matches, 1 otherwise, so a script can check it."""
    row = "{:<12} {:<13} {:<13} {:<8} {:>9} {:>9}  {}"
    print(row.format("Claim", "Decision", "Route", "Fraud", "Amount", "Time", "Expected"))

    correct = 0
    for claim, expected in zip(claims, load_expected_results()):
        result = run_claim(claim)
        ok = matches(result, expected)
        correct += ok
        print(row.format(
            result.claim_id,
            result.decision,
            result.route,
            result.fraud_risk,
            amount(result),
            f"{result.timings_ms['total']:.1f} ms",
            "ok" if ok else "WRONG",
        ))

    print(f"\n{correct} of {len(claims)} kit cases match the expected results.")
    return 0 if correct == len(claims) else 1

def matches(result: ClaimResult, expected: dict) -> bool:
    return (
        result.claim_id == expected["claim_id"]
        and result.decision == expected["coverage_decision"]
        and result.route == expected["route"]
        and result.fraud_risk == expected["fraud_risk"]
        and result.cited_clauses == expected["required_citations"]
    )

def describe(result: ClaimResult) -> str:
    lines = [
        f"Claim:      {result.claim_id}",
        f"Decision:   {result.decision}",
        f"Route:      {result.route}",
        f"Amount:     {amount(result)}",
        f"Fraud risk: {result.fraud_risk} (score {result.fraud_score:.2f})",
        f"Confidence: {result.confidence:.0%} (our weakest proof, not a chance of being right)",
        "",
        "Why:",
    ]
    for a in result.assertions:
        lines += [f"- {a.statement}", f"  proof: {', '.join(a.evidence_ids)}"]

    if result.fraud_signals:
        lines += ["", "Fraud signals:", *(f"- {signal}" for signal in result.fraud_signals)]
    if result.errors:
        lines += ["", "Problems:", *(f"- {error.message}" for error in result.errors)]

    lines += ["", "Files:", *(f"- {f.filename}: {f.status}" for f in result.inputs)]
    lines += ["", "Draft letter, to check before sending:", ""]
    lines += [f"  {line}".rstrip() for line in result.letter.text.strip().splitlines()]
    lines += ["", "Time of each step:"]
    lines += [f"  {name:<15}{ms:>8.2f} ms" for name, ms in result.timings_ms.items()]
    return "\n".join(lines)

def amount(result: ClaimResult) -> str:
    return "-" if result.eligible_amount_eur is None else eur(result.eligible_amount_eur)

if __name__ == "__main__":
    sys.exit(main())
