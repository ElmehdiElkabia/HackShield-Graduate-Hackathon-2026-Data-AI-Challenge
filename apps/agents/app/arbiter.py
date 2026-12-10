"""Blind arbiter: turns the evidence store into a decision.

Task T09. It reads only the structured facts in the store, never the raw files or the free
text, so a hidden instruction cannot reach it. The rules run in order and the first that
matches wins. Rules 1 to 3 mean "nothing to pay", so they come before any fraud question.
A breakdown after an impact is not refused by rule 1: the contract may cover it.
"""

from app.agents.form import eur
from app.consistency import MIN_CONFIDENCE, attribute, damaged_photos, exclusion_in_doubt, outside_policy, sides_of
from app.models import Assertion, Decision, DecisionValue, ErrorInfo, EvidenceStore, Route
from app.places import names

PAYOUT_LIMIT_EUR = 5000  # a covered claim above this amount still goes to a person

def decide(store: EvidenceStore, errors: list[ErrorInfo] | None = None) -> Decision:
    """Needs the store with the consistency check and the fraud score filled in.

    `errors` are the problems the agents reported, for example a photo they could not read.
    """
    errors = errors or []
    coverage = store.get("ev-contract-coverage")
    guarantee = coverage.attributes["guarantee"]
    excluded_by = coverage.attributes["excluded_by"]
    clauses = [coverage.attributes["clause_id"]] if coverage.attributes["clause_id"] else []

    # 1. The contract excludes this type of incident.
    if excluded_by and not exclusion_in_doubt(store):
        reason = f"{coverage.claim} The claim is not covered."
        return build(store, "not_covered", "automatic", errors, [
            assertion(reason, ["ev-form-incident-type", "ev-contract-coverage"], clauses),
        ])

    # 2. The policy does not include the guarantee this incident needs.
    if guarantee and not coverage.attributes["in_policy"]:
        reason = f"{coverage.claim} The claim is not covered."
        return build(store, "not_covered", "automatic", errors, [
            assertion(reason, ["ev-form-incident-type", "ev-contract-coverage", "ev-policy-coverage"], clauses),
        ])

    # 3. The incident happened outside the policy dates.
    if outside_policy(store):
        reason = f"{store.get('ev-policy-period').claim} The claim is not covered."
        return build(store, "not_covered", "automatic", errors, [
            assertion(reason, ["ev-form-incident-date", "ev-policy-period"], clauses),
        ])

    # 4. The contract says nothing about this type of incident.
    if guarantee is None and not excluded_by:
        reason = f"{coverage.claim} A person must decide."
        return build(store, "undetermined", "human_review", errors, [
            assertion(reason, ["ev-form-incident-type", "ev-contract-coverage"], clauses),
        ])

    # 5. The facts contradict each other, or the fraud risk is high (clause C-04).
    contradictions = [issue for issue in store.consistency.details if issue.contradiction]
    if contradictions or store.fraud.risk == "high":
        reasons = [assertion(
            "The damage is not consistent with the declared event, so the coverage cannot be confirmed.",
            ["ev-form-incident-type", "ev-contract-coverage"],
            clauses,
        )]
        reasons += [assertion(issue.message, issue.evidence_ids, ["C-04"]) for issue in contradictions]
        return build(store, "undetermined", "fraud_review", errors, reasons)

    # 6. Something is missing, doubtful or unreadable (clause C-03).
    quote = attribute(store, "ev-pdf-estimate-amount", "amount_eur")
    doubts = [issue for issue in store.consistency.details if not issue.contradiction]
    reasons = [assertion(issue.message, issue.evidence_ids, ["C-03"]) for issue in doubts]
    if excluded_by:
        reasons.append(assertion(
            f"Clause {excluded_by} excludes it only if no insured collision caused it, "
            "so a person must check what happened first: the impact or the breakdown.",
            ["ev-contract-coverage", "ev-form-described-impact"],
            [excluded_by, "C-03"],
        ))
    if not clauses:  # theft and glass: in the policy, but no clause to check the claim against
        reasons.append(assertion(
            f"The policy includes {guarantee}, but no clause of the contract describes it, so a person must decide.",
            ["ev-form-incident-type", "ev-contract-coverage"],
            [],
        ))
    if errors:
        unread = "; ".join(error.message for error in errors)
        reasons.append(assertion(f"Some files could not be used: {unread}.", [], ["C-03"]))
    if quote is None and not reasons:
        reasons.append(assertion("There is no repair quote, so no amount can be paid.", [], ["C-03"]))
    # A payment can't rest on a fact we are not sure about, so a person checks it.
    if weak := weak_facts(store):
        reasons.append(weak)
    if reasons:
        return build(store, "undetermined", "human_review", errors, reasons)

    # 7. Everything checks out: the claim is covered.
    amount, amount_reason = eligible_amount(store, quote)
    reasons = [
        assertion(
            f"A {kind(store)} on {attribute(store, 'ev-form-incident-date', 'incident_date')} "
            f"is inside the policy period and covered by {guarantee}.",
            ["ev-form-incident-type", "ev-form-incident-date", "ev-policy-period", "ev-contract-coverage"],
            clauses,
        ),
    ]
    damaged = damaged_photos(store)
    if damaged:
        photo_ids = [p.evidence_id for p in damaged]
        quote_zone = ["ev-pdf-estimate-zone"] if store.get("ev-pdf-estimate-zone") else []
        subject = "The photo shows" if len(damaged) == 1 else "The photos show"
        sides = sides_of(damaged)
        place = f" on the {names(sides)}" if sides else ""
        reasons.append(assertion(
            f"{subject} damage{place}, consistent with the declared event.",
            photo_ids + quote_zone,
            clauses,
        ))
    reasons.append(amount_reason)

    route = "human_review" if amount > PAYOUT_LIMIT_EUR else "automatic"
    return build(store, "covered", route, errors, reasons, amount)

def weak_facts(store: EvidenceStore) -> Assertion | None:
    """One assertion about the facts we are not sure about, or None when all are solid.

    It looks at every fact, so a photo that shows no damage can't be left out of the reasons.
    """
    weak = [e for e in store.evidences if e.confidence < MIN_CONFIDENCE]
    if not weak:
        return None
    statements = " ".join(dict.fromkeys(e.claim for e in weak))  # two photos often say the same
    lowest = min(e.confidence for e in weak)
    return assertion(
        f"{statements} The confidence is only {lowest:.0%}, so a person must check. "
        f"This is our fixed rule for this kind of proof, under the {MIN_CONFIDENCE:.0%} we need to pay. "
        "It is not a chance of being right.",
        [e.evidence_id for e in weak],
        ["C-03"],
    )

def eligible_amount(store: EvidenceStore, quote: float) -> tuple[float, Assertion]:
    """The quote total, never more than the amount asked, minus the deductible (clause C-05)."""
    asked = attribute(store, "ev-form-estimated-amount", "amount_eur")
    deductible = attribute(store, "ev-policy-deductible", "deductible_eur")
    repair = min(quote, asked) if asked is not None else quote
    amount = round(max(0.0, repair - deductible), 2)

    reason = f"The repair quote total is {eur(quote)}"
    evidence_ids = ["ev-pdf-estimate-amount", "ev-policy-deductible"]
    if asked is not None:
        evidence_ids.append("ev-form-estimated-amount")
        if asked < quote:
            reason += f", and the policyholder asks for {eur(asked)}"
    reason += f". Minus the {eur(deductible)} deductible, {eur(amount)} is eligible."
    if amount > PAYOUT_LIMIT_EUR:
        reason += f" Above {eur(PAYOUT_LIMIT_EUR)}, a person must approve the payment."
    return amount, assertion(reason, evidence_ids, ["C-05"])

def assertion(statement: str, evidence_ids: list[str], clauses: list[str]) -> Assertion:
    """Every clause an assertion relies on is also cited as evidence."""
    clause_facts = [f"ev-contract-{clause.lower()}" for clause in clauses]
    return Assertion(
        statement=statement,
        evidence_ids=list(dict.fromkeys([*evidence_ids, *clause_facts])),
        clause_ids=clauses,
    )

def build(
    store: EvidenceStore,
    decision: DecisionValue,
    route: Route,
    errors: list[ErrorInfo],
    reasons: list[Assertion],
    amount: float | None = None,
) -> Decision:
    cited = [store.get(i) for a in reasons for i in a.evidence_ids]
    return Decision(
        claim_id=store.claim_id,
        decision=decision,
        route=route,
        confidence=min((e.confidence for e in cited if e), default=0.5),  # as strong as its weakest fact
        eligible_amount_eur=amount,
        fraud_score=store.fraud.score,
        fraud_risk=store.fraud.risk,
        fraud_signals=store.fraud.signals,
        explanation=" ".join(a.statement for a in reasons),
        assertions=reasons,
        errors=errors,
    )

def kind(store: EvidenceStore) -> str:
    return attribute(store, "ev-form-incident-type", "incident_type").replace("_", " ")
