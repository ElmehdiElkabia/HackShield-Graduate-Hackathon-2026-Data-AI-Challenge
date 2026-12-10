"""Fraud aggregator: explainable weighted signals combined with a noisy-OR.

score = 1 - (1 - PRIOR) * prod(1 - weight_i) over the signals that fire.

A high score means "a handler must look at this", never "this is fraud" (clause C-04).
Weights are hand-set from the kit's guidance; they are NOT learned. With labelled data
(e.g. the Kaggle "vehicle claim fraud" set) they can be replaced by a calibrated model.
"""

from __future__ import annotations

import datetime as dt

from vericlaim.models import EvidenceStore, Fraud

PRIOR = 0.05
WEIGHTS = {
    "estimate_before_incident": 0.35,
    "amount_mismatch": 0.30,       # gap > 50 %; 0.15 for a gap between 15 % and 50 %
    "zone_mismatch": 0.25,
    "estimate_incident_mismatch": 0.25,
    "severity_mismatch": 0.20,
    "early_claim": 0.10,           # incident in the first EARLY_CLAIM_DAYS of the policy
}
EARLY_CLAIM_DAYS = 60
MEDIUM_THRESHOLD = 0.30
HIGH_THRESHOLD = 0.60
REVIEW_THRESHOLD = 0.50  # used by the arbiter: at or above -> fraud_review


def risk_band(score: float) -> str:
    if score >= HIGH_THRESHOLD:
        return "high"
    if score >= MEDIUM_THRESHOLD:
        return "medium"
    return "low"


def aggregate(store: EvidenceStore) -> Fraud:
    coverage = store.first("coverage_check")
    if coverage and coverage.attributes.get("covered") is False:
        return Fraud(
            score=0.0,
            risk="low",
            assessed="not_applicable",
            signals=["Not assessed: the contract excludes this claim, so no payment is at "
                     "stake. Consistency issues stay logged for audit."],
        )

    fired: list[tuple[str, float, str, list[str]]] = []
    for issue in store.consistency.details:
        if issue.code not in WEIGHTS:
            continue
        weight = WEIGHTS[issue.code]
        if issue.code == "amount_mismatch" and issue.value is not None and issue.value <= 0.5:
            weight = 0.15
        fired.append((issue.code, weight, issue.message, issue.evidence_ids))

    inc_date = store.first("incident_date")
    period = store.first("policy_period")
    if inc_date and period and period.attributes.get("from"):
        days = (dt.date.fromisoformat(inc_date.value)
                - dt.date.fromisoformat(period.attributes["from"])).days
        if 0 <= days < EARLY_CLAIM_DAYS:
            fired.append((
                "early_claim", WEIGHTS["early_claim"],
                f"The incident happened {days} days after the policy started.",
                [inc_date.evidence_id, period.evidence_id],
            ))

    keep = 1 - PRIOR
    for _, weight, _, _ in fired:
        keep *= 1 - weight
    score = round(1 - keep, 3)

    incomplete = bool(store.of_kind("missing_attachment") or store.of_kind("unusable_attachment"))
    return Fraud(
        score=score,
        risk="unknown" if incomplete else risk_band(score),
        assessed="partial" if incomplete else "full",
        signals=[f"{code} (+{w:.2f}): {msg} This is a signal, not proof of fraud."
                 for code, w, msg, _ in fired],
        signal_codes=[code for code, _, _, _ in fired],
        evidence_ids=sorted({i for _, _, _, ids in fired for i in ids}),
    )
