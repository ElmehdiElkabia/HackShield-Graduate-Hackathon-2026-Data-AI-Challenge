import pytest

from app.agents.form import read_form
from app.data import load_kit_claims
from app.models import EvidenceStore, schema_errors
from app.validation import check_claim

def form_evidence(data):
    return {e.evidence_id: e for e in read_form(check_claim(data))}

def kit_claim(number):
    return load_kit_claims()[number - 1]

def test_case_001_gives_six_facts():
    evidence = form_evidence(kit_claim(1))

    assert list(evidence) == [
        "ev-form-incident-date",
        "ev-form-incident-type",
        "ev-form-estimated-amount",
        "ev-policy-period",
        "ev-policy-coverage",
        "ev-policy-deductible",
    ]
    assert evidence["ev-form-incident-date"].attributes == {"incident_date": "2026-11-17", "in_future": False}
    assert evidence["ev-form-estimated-amount"].attributes == {"amount_eur": 1850}
    assert evidence["ev-policy-coverage"].attributes["coverage"] == ["collision_damage", "theft", "glass"]
    assert evidence["ev-policy-deductible"].claim == "The deductible is 300 EUR."

def test_facts_pass_the_kit_schema():
    checked = check_claim(kit_claim(1))
    store = EvidenceStore(claim_id=checked.claim.claim_id, evidences=read_form(checked))

    assert schema_errors(store) == []

@pytest.mark.parametrize("number", [1, 3])
def test_incident_inside_the_policy_period(number):
    period = form_evidence(kit_claim(number))["ev-policy-period"]

    assert period.attributes["incident_in_period"] is True

def test_incident_outside_the_policy_period():
    data = kit_claim(3)
    data["incident"]["date"] = "2026-05-31"  # policy POL-SYN-AUTO-003 starts on 2026-06-01

    period = form_evidence(data)["ev-policy-period"]

    assert period.attributes["incident_in_period"] is False
    assert "outside this period" in period.claim

def test_no_amount_means_no_amount_fact():
    data = kit_claim(1)
    del data["estimated_amount_eur"]

    assert "ev-form-estimated-amount" not in form_evidence(data)
