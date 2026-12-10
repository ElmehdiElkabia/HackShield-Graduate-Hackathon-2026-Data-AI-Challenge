"""Citation check: a decision may only cite facts that exist in the evidence store.

Task T09. The arbiter's rules cannot make a bad citation by design. This check is the safety
net for future changes, and for anything a model writes later. A bad citation sends the
claim to a person with the state `citation_invalid`.
"""

from app.models import Assertion, Decision, ErrorInfo, EvidenceStore, schema_errors

class BrokenStore(Exception):
    """The evidence itself is wrong, so no decision can be made from it."""

def check_store(store: EvidenceStore) -> None:
    """Raises BrokenStore when the store breaks the kit schema, or when a finding has a fake proof."""
    problems = schema_errors(store)
    known = store.ids()
    for finding in [*store.fraud.details, *store.consistency.details]:
        for evidence_id in finding.evidence_ids:
            if evidence_id not in known:
                problems.append(f"{finding.code} cites {evidence_id}, which is not in the evidence")
    if problems:
        raise BrokenStore("; ".join(problems))

def apply_citation_check(decision: Decision, store: EvidenceStore) -> Decision:
    problems = check_citations(decision, store)
    if not problems:
        return decision

    # A payment or a refusal loses all its reasons. A claim that a person will see anyway keeps the good ones.
    reasons = []
    if decision.decision == "undetermined":
        reasons = [a for a in decision.assertions if not assertion_problems(a, store)]
    route = "fraud_review" if decision.route == "fraud_review" and reasons else "human_review"
    reasons.append(review_reason(store))

    data = decision.model_dump(exclude={"needs_human_review", "citations", "cited_clauses"})
    data |= {
        "decision": "undetermined",
        "route": route,
        "confidence": min(store.get(i).confidence for a in reasons for i in a.evidence_ids),
        "eligible_amount_eur": None,
        "explanation": " ".join(a.statement for a in reasons),
        "assertions": reasons,
        "errors": decision.errors + problems,
    }
    return Decision.model_validate(data)

def check_citations(decision: Decision, store: EvidenceStore) -> list[ErrorInfo]:
    """Every cited fact must exist, and every clause an assertion names must be cited as a fact."""
    messages = [message for a in decision.assertions for message in assertion_problems(a, store)]
    return [ErrorInfo(code="citation_invalid", message=m) for m in dict.fromkeys(messages)]

def assertion_problems(assertion: Assertion, store: EvidenceStore) -> list[str]:
    known = store.ids()
    messages = [
        f"the decision cites {i}, which is not in the evidence" for i in assertion.evidence_ids if i not in known
    ]
    for clause_id in assertion.clause_ids:
        clause_fact = f"ev-contract-{clause_id.lower()}"
        if clause_fact not in assertion.evidence_ids:
            messages.append(f"an assertion names clause {clause_id} without citing it")
        elif clause_fact in known and not is_clause(store, clause_fact, clause_id):
            messages.append(f"{clause_fact} is not clause {clause_id} of the contract")
    return messages

def is_clause(store: EvidenceStore, evidence_id: str, clause_id: str) -> bool:
    fact = store.get(evidence_id)
    return fact.source_type == "contract" and fact.attributes.get("clause_id") == clause_id

def review_reason(store: EvidenceStore) -> Assertion:
    reason = Assertion(
        statement="A reason had no valid proof, so a person must check this claim.",
        evidence_ids=["ev-contract-c-03"],
        clause_ids=["C-03"],
    )
    if problems := assertion_problems(reason, store):
        raise BrokenStore("; ".join(problems))
    return reason
