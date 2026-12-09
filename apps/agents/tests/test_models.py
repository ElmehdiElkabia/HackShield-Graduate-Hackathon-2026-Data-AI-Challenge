import json

import pytest
from pydantic import ValidationError

from app.config import DATA_DIR
from app.models import Assertion, Claim, Decision, Evidence, EvidenceStore, Policy, schema_errors

def load(path):
    return json.loads(path.read_text(encoding="utf-8"))

def make_evidence(evidence_id="ev-form-incident-date", **changes):
    data = {
        "evidence_id": evidence_id,
        "source_type": "form",
        "claim": "The declared incident date is 2026-11-17.",
        "confidence": 1.0,
    }
    return Evidence(**(data | changes))

def make_decision(**changes):
    data = {
        "claim_id": "CLM-SYN-001",
        "decision": "covered",
        "route": "automatic",
        "confidence": 0.9,
        "eligible_amount_eur": 1550,
        "fraud_score": 0.0,
        "fraud_risk": "low",
        "assertions": [
            Assertion(statement="Covered collision.", evidence_ids=["ev-a", "ev-b"]),
            Assertion(statement="1850 - 300 = 1550 EUR.", evidence_ids=["ev-b", "ev-c"]),
        ],
    }
    return Decision(**(data | changes))

def test_kit_evidence_store_is_valid():
    data = load(DATA_DIR / "sample-claim" / "expected-evidence-store.json")

    store = EvidenceStore.model_validate(data)

    assert len(store.evidences) == 6
    assert schema_errors(store) == []

def test_kit_claims_and_policies_load():
    claims = [Claim.model_validate(c) for c in load(DATA_DIR / "synthetic-dataset" / "claims.json")]
    policies = [Policy.model_validate(p) for p in load(DATA_DIR / "synthetic-dataset" / "policies.json")]

    assert [c.claim_id for c in claims] == ["CLM-SYN-001", "CLM-SYN-002", "CLM-SYN-003", "CLM-SYN-004"]
    assert [p.deductible_eur for p in policies] == [300, 500, 750, 0]

@pytest.mark.parametrize("bad_id", ["EV-form-date", "ev_form_date", "evidence-1", "ev-", "ev-form date"])
def test_bad_evidence_id_is_rejected(bad_id):
    with pytest.raises(ValidationError):
        make_evidence(bad_id)

@pytest.mark.parametrize("bad_confidence", [-0.1, 1.5])
def test_confidence_must_be_between_0_and_1(bad_confidence):
    with pytest.raises(ValidationError):
        make_evidence(confidence=bad_confidence)

def test_same_evidence_cannot_be_added_twice():
    store = EvidenceStore(claim_id="CLM-SYN-001")
    store.add(make_evidence())

    with pytest.raises(ValueError):
        store.add(make_evidence())

def test_claim_without_policy_id_is_rejected():
    claim = load(DATA_DIR / "synthetic-dataset" / "claims.json")[0]
    del claim["policy_id"]

    with pytest.raises(ValidationError):
        Claim.model_validate(claim)

def test_schema_check_finds_errors_in_raw_data():
    errors = schema_errors({"claim_id": "CLM-SYN-001", "evidences": [{"evidence_id": "BAD"}]})

    assert any("domain" in e for e in errors)
    assert any("evidences/0/evidence_id" in e for e in errors)

def test_assertion_needs_at_least_one_evidence():
    with pytest.raises(ValidationError):
        Assertion(statement="Covered.", evidence_ids=[])

def test_decision_lists_each_citation_once():
    decision = make_decision()
    output = decision.model_dump()

    assert output["citations"] == ["ev-a", "ev-b", "ev-c"]
    assert output["needs_human_review"] is False

def test_amount_only_when_covered():
    with pytest.raises(ValidationError):
        make_decision(decision="not_covered", eligible_amount_eur=100)
    with pytest.raises(ValidationError):
        make_decision(eligible_amount_eur=None)

def test_undetermined_claim_never_goes_automatic():
    with pytest.raises(ValidationError):
        make_decision(decision="undetermined", eligible_amount_eur=None, route="automatic")

    decision = make_decision(decision="undetermined", eligible_amount_eur=None, route="fraud_review")
    assert decision.needs_human_review is True
