from datetime import date

import pytest

from app.agents.form import described_date, read_form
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

def test_a_policy_without_dates():
    evidence = form_evidence(kit_claim(1) | {"policy_id": "POL-SYN-001"})

    assert evidence["ev-policy-period"].attributes["incident_in_period"] is None
    assert evidence["ev-policy-period"].claim == "The policy does not say when it starts and ends."
    assert evidence["ev-policy-coverage"].claim == "The policy covers: collision_damage."

def test_no_amount_means_no_amount_fact():
    data = kit_claim(1)
    del data["estimated_amount_eur"]

    assert "ev-form-estimated-amount" not in form_evidence(data)

@pytest.mark.parametrize("description, expected", [
    ("Accident on 3 June on my way to work.", date(2026, 6, 3)),
    ("On June 3rd, a van hit me.", date(2026, 6, 3)),
    ("On the 3rd of June a car crashed into mine.", date(2026, 6, 3)),
    ("Le 14 mai, un camion m'a percuté.", date(2026, 5, 14)),
    ("C'est arrivé le 3 juin.", date(2026, 6, 3)),
    ("Collision du 3 juin 2026 sur l'autoroute.", date(2026, 6, 3)),
    ("I was parked. A car hit me on 3/6/2026.", date(2026, 6, 3)),
    ("The crash happened on 2026-06-03.", date(2026, 6, 3)),
    ("Accident on October 3, 2025.", date(2025, 10, 3)),
    ("Hit on 12 December.", date(2025, 12, 12)),  # the last 12 December, not the next one
])
def test_another_accident_date(monkeypatch, description, expected):
    monkeypatch.setattr("app.agents.form.today", lambda: date(2026, 12, 1))

    assert described_date(description, date(2026, 10, 3)) == expected

@pytest.mark.parametrize("description", [
    "",
    "Hit while parking.",
    "My last accident was on 3 March 2025.",
    "I went to the garage on 15 October after the accident.",
    "On 15 October I went to the garage after the accident.",
    "I bought the car on 2 March and someone hit me yesterday.",
    "I reported the accident on 10 October.",
    "Le 12 octobre, j'ai déclaré l'accident.",
    "Depuis le 3 juin, ma voiture est au garage.",
    "My policy started on 3 June. My car was hit while parked.",
    "A car hit me at 15 km/h.",
])
def test_dates_that_are_not_about_the_accident(description):
    assert described_date(description, date(2026, 10, 3)) is None

@pytest.mark.parametrize("description", [
    "Hit on 3 October. I called the garage on 5 June.",
    "Accident on 3 June 2025? No, on 3 October 2026.",
    "Accident on 3 June 2025? No, on 2 October 2026.",
    "Accident on 10/03/2026.",  # the American way to write 3 October
    "It happened on 2 October just before midnight.",
])
def test_the_same_accident_date(description):
    found = described_date(description, date(2026, 10, 3))

    assert abs((found - date(2026, 10, 3)).days) <= 1

def test_new_year():
    assert described_date("Accident on 31 December.", date(2027, 1, 1)) == date(2026, 12, 31)

def test_described_date_is_a_fact():
    data = kit_claim(1)
    data["incident"]["description"] = "Accident on 3 June 2026."

    fact = form_evidence(data)["ev-form-described-date"]

    assert fact.claim == "The description says the accident was on 2026-06-03."
    assert fact.attributes == {"described_date": "2026-06-03"}
