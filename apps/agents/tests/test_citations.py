import pytest

from app.agents.document import read_documents
from app.agents.form import read_form
from app.agents.image_svg import read_images
from app.arbiter import decide
from app.citations import apply_citation_check, check_citations
from app.consistency import check_consistency
from app.contract import read_contract
from app.data import load_kit_claims
from app.fraud import score_fraud
from app.models import Assertion, EvidenceStore
from app.validation import check_claim

def decided(number):
    checked = check_claim(load_kit_claims()[number - 1])
    facts = read_form(checked) + read_documents(checked)[0] + read_images(checked)[0] + read_contract(checked)
    store = EvidenceStore(claim_id=checked.claim.claim_id, evidences=facts)
    store.consistency = check_consistency(store)
    store.fraud = score_fraud(store)
    return decide(store), store

def with_assertion(decision, evidence_ids, clause_ids=()):
    bad = Assertion(statement="Test.", evidence_ids=evidence_ids, clause_ids=list(clause_ids))
    return decision.model_copy(update={"assertions": [*decision.assertions, bad]})

@pytest.mark.parametrize("number", [1, 2, 3, 4])
def test_the_arbiter_only_cites_facts_that_exist(number):
    decision, store = decided(number)

    assert check_citations(decision, store) == []
    assert apply_citation_check(decision, store) is decision

def test_unknown_evidence_is_rejected():
    decision, store = decided(1)

    result = apply_citation_check(with_assertion(decision, ["ev-does-not-exist"]), store)

    assert (result.decision, result.route) == ("undetermined", "human_review")
    assert result.eligible_amount_eur is None
    assert [e.code for e in result.errors] == ["citation_invalid"]
    assert "ev-does-not-exist" in result.errors[0].message

def test_unknown_clause_is_rejected():
    decision, store = decided(1)

    problems = check_citations(with_assertion(decision, ["ev-contract-c-09"], ["C-09"]), store)

    assert [p.message for p in problems] == ["the decision cites ev-contract-c-09, which is not in the evidence"]

def test_a_clause_must_be_cited_as_evidence():
    decision, store = decided(1)

    problems = check_citations(with_assertion(decision, ["ev-form-incident-type"], ["C-01"]), store)

    assert [p.message for p in problems] == ["an assertion names clause C-01 without citing it"]

def test_a_fraud_review_stays_a_fraud_review():
    decision, store = decided(3)

    result = apply_citation_check(with_assertion(decision, ["ev-does-not-exist"]), store)

    assert (result.decision, result.route) == ("undetermined", "fraud_review")
