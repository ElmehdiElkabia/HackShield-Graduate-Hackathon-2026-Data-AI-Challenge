"""Citation check: a decision may only cite facts that exist in the evidence store.

Task T09. The arbiter's rules cannot make a bad citation by design. This check is the safety
net for future changes, and for anything a model writes later. A bad citation sends the
claim to a person with the state `citation_invalid`.
"""

from app.models import Decision, ErrorInfo, EvidenceStore

def apply_citation_check(decision: Decision, store: EvidenceStore) -> Decision:
    problems = check_citations(decision, store)
    if not problems:
        return decision

    data = decision.model_dump(exclude={"needs_human_review", "citations", "cited_clauses"})
    data |= {
        "decision": "undetermined",
        "route": "fraud_review" if decision.route == "fraud_review" else "human_review",
        "eligible_amount_eur": None,
        "errors": decision.errors + problems,
    }
    return Decision.model_validate(data)

def check_citations(decision: Decision, store: EvidenceStore) -> list[ErrorInfo]:
    """Every cited fact must exist, and every clause an assertion names must be cited as a fact."""
    known = store.ids()
    messages = []
    for assertion in decision.assertions:
        for evidence_id in assertion.evidence_ids:
            if evidence_id not in known:
                messages.append(f"the decision cites {evidence_id}, which is not in the evidence")
        for clause_id in assertion.clause_ids:
            if f"ev-contract-{clause_id.lower()}" not in assertion.evidence_ids:
                messages.append(f"an assertion names clause {clause_id} without citing it")
    return [ErrorInfo(code="citation_invalid", message=m) for m in dict.fromkeys(messages)]
