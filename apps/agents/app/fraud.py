"""Fraud score: weighted signals, combined so the score never goes above 1.

Task T08. score = 1 - (1 - BASE_RISK) x (1 - weight 1) x (1 - weight 2) x ...
A high score means "a person must look at this", never "this is fraud" (clause C-04).
The weights are set by hand, not learned: the kit has no labelled fraud data.
An excluded claim is not scored, because nothing will be paid (case 004).
"""

from datetime import date

from app.models import EvidenceStore, Fraud, FraudRisk, Signal

BASE_RISK = 0.05
WEIGHTS = {
    "quote_before_incident": 0.40,
    "amount_mismatch": 0.30,  # a gap over 50 %
    "quote_not_for_incident": 0.25,
    "photo_quote_zone_mismatch": 0.25,
    "declared_side_mismatch": 0.25,
    "severity_mismatch": 0.15,
    "no_visible_damage": 0.15,
    "early_claim": 0.10,
}
SMALL_AMOUNT_GAP_WEIGHT = 0.15  # an amount gap of 15 to 50 % is only a doubt
EARLY_CLAIM_DAYS = 60
MEDIUM = 0.30
HIGH = 0.60
NOT_PROOF = "This is a signal, not proof of fraud."

def score_fraud(store: EvidenceStore) -> Fraud:
    """Reads the store after the consistency check has filled it in."""
    coverage = store.get("ev-contract-coverage")
    excluded_by = coverage.attributes.get("excluded_by") if coverage else None
    if excluded_by:
        note = (
            f"Not scored: the contract excludes this claim ({excluded_by}), so nothing will be paid. "
            "The consistency issues stay in the store for the audit."
        )
        return Fraud(score=0.0, risk="low", signals=[note])

    found = consistency_signals(store)
    if early := early_claim(store):
        found.append(early)

    keep = 1 - BASE_RISK
    for signal in found:
        keep *= 1 - signal.weight
    score = round(1 - keep, 3)

    risk = risk_band(score)
    evidence_missing = any(issue.code == "missing_evidence" for issue in store.consistency.details)
    if evidence_missing and risk != "high":
        risk = "unknown"  # we could not check everything, so we cannot say the risk is low

    lines = [f"{s.code} (+{s.weight:.2f}): {s.message} {NOT_PROOF}" for s in found]
    return Fraud(score=score, risk=risk, signals=lines, details=found)

def consistency_signals(store: EvidenceStore) -> list[Signal]:
    signals = []
    for issue in store.consistency.details:
        weight = WEIGHTS.get(issue.code)
        if weight is None:
            continue  # missing evidence is never a fraud signal (clause C-03)
        if issue.code == "amount_mismatch" and not issue.contradiction:
            weight = SMALL_AMOUNT_GAP_WEIGHT
        signals.append(Signal(code=issue.code, weight=weight, message=issue.message, evidence_ids=issue.evidence_ids))
    return signals

def early_claim(store: EvidenceStore) -> Signal | None:
    incident = store.get("ev-form-incident-date")
    period = store.get("ev-policy-period")
    if incident is None or period is None:
        return None

    started = date.fromisoformat(period.attributes["effective_from"])
    days = (date.fromisoformat(incident.attributes["incident_date"]) - started).days
    if 0 <= days < EARLY_CLAIM_DAYS:
        return Signal(
            code="early_claim",
            weight=WEIGHTS["early_claim"],
            message=f"The incident happened {days} days after the policy started.",
            evidence_ids=["ev-form-incident-date", "ev-policy-period"],
        )
    return None

def risk_band(score: float) -> FraudRisk:
    if score >= HIGH:
        return "high"
    if score >= MEDIUM:
        return "medium"
    return "low"
