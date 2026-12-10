import pytest

from app.agents.document import read_documents
from app.agents.form import read_form
from app.agents.image_svg import read_images
from app.consistency import check_consistency
from app.contract import read_contract
from app.data import load_kit_claims
from app.fraud import risk_band, score_fraud
from app.models import Consistency, EvidenceStore, Issue, schema_errors
from app.validation import check_claim

def kit_claim(number):
    return load_kit_claims()[number - 1]

def build_store(data):
    """The store as the pipeline will build it, with the consistency check done."""
    checked = check_claim(data)
    facts = read_form(checked) + read_documents(checked)[0] + read_images(checked)[0] + read_contract(checked)
    store = EvidenceStore(claim_id=checked.claim.claim_id, evidences=facts)
    store.consistency = check_consistency(store)
    return store

def store_with_issues(*codes, contradiction=True):
    """A store holding only these consistency issues, to test the math on its own."""
    issues = [
        Issue(code=code, message=f"{code} found.", evidence_ids=["ev-test"], contradiction=contradiction)
        for code in codes
    ]
    return EvidenceStore(claim_id="CLM-TEST", consistency=Consistency(details=issues))

def signal_codes(fraud):
    return [s.code for s in fraud.details]

@pytest.mark.parametrize("number, score, risk, codes", [
    (1, 0.05, "low", []),
    (2, 0.193, "unknown", ["no_visible_damage"]),
    (3, 0.661, "high", ["quote_before_incident", "amount_mismatch", "severity_mismatch"]),
    (4, 0.0, "low", []),
])
def test_kit_cases(number, score, risk, codes):
    fraud = score_fraud(build_store(kit_claim(number)))

    assert fraud.score == pytest.approx(score, abs=0.001)
    assert fraud.risk == risk
    assert signal_codes(fraud) == codes

def test_excluded_claim_is_not_scored_but_keeps_its_issues():
    store = build_store(kit_claim(4))

    fraud = score_fraud(store)

    assert fraud.signals[0].startswith("Not scored: the contract excludes this claim (C-02)")
    assert store.consistency.status == "inconsistent"

@pytest.mark.parametrize("number", [2, 3])
def test_every_signal_says_it_is_not_proof(number):
    store = build_store(kit_claim(number))

    fraud = score_fraud(store)

    assert all(line.endswith("This is a signal, not proof of fraud.") for line in fraud.signals)
    for signal in fraud.details:
        assert set(signal.evidence_ids) <= store.ids()

def test_two_signals_do_not_simply_add_up():
    fraud = score_fraud(store_with_issues("amount_mismatch", "amount_mismatch"))

    assert fraud.score == pytest.approx(1 - 0.95 * 0.70 * 0.70, abs=0.001)  # 0.53, not 0.65

def test_small_amount_gap_weighs_less():
    fraud = score_fraud(store_with_issues("amount_mismatch", contradiction=False))

    assert fraud.details[0].weight == 0.15

def test_missing_evidence_is_never_a_signal():
    fraud = score_fraud(store_with_issues("missing_evidence", contradiction=False))

    assert fraud.details == []
    assert fraud.score == 0.05
    assert fraud.risk == "unknown"

@pytest.mark.parametrize("code", ["declared_side_mismatch", "photo_quote_zone_mismatch", "quote_not_for_incident"])
def test_a_contradiction_is_never_a_low_risk(code):
    fraud = score_fraud(store_with_issues(code))

    assert fraud.score == 0.30
    assert fraud.risk == "medium"

def test_a_doubt_alone_is_still_a_low_risk():
    fraud = score_fraud(store_with_issues("quote_not_for_incident", contradiction=False))

    assert fraud.risk == "low"

def test_missing_evidence_does_not_hide_a_contradiction():
    store = store_with_issues("declared_side_mismatch")
    store.consistency.details += store_with_issues("missing_evidence", contradiction=False).consistency.details

    assert score_fraud(store).risk == "medium"

@pytest.mark.parametrize("change, reason", [
    ({"policy_id": "POL-SYN-AUTO-004"}, "the policy does not include collision_damage"),
    ({"incident": {"date": "2027-01-05", "type": "collision"}}, "the incident is outside the policy dates"),
])
def test_refused_claim_is_not_scored(change, reason):
    fraud = score_fraud(build_store(kit_claim(1) | change))

    assert (fraud.score, fraud.risk) == (0.0, "low")
    assert fraud.signals[0].startswith(f"Not scored: {reason}")

def test_missing_evidence_does_not_hide_a_high_score():
    store = store_with_issues("quote_before_incident", "amount_mismatch", "quote_not_for_incident", "missing_evidence")

    fraud = score_fraud(store)

    assert fraud.score >= 0.50
    assert fraud.risk == "high"

@pytest.mark.parametrize("score, risk", [
    (0.0, "low"),
    (0.29, "low"),
    (0.30, "medium"),
    (0.49, "medium"),
    (0.50, "high"),
    (1.0, "high"),
])
def test_risk_bands(score, risk):
    assert risk_band(score) == risk

def test_early_claim():
    data = kit_claim(3)
    data["incident"]["date"] = "2026-06-10"  # policy POL-SYN-AUTO-003 starts on 2026-06-01

    fraud = score_fraud(build_store(data))

    early = [s for s in fraud.details if s.code == "early_claim"]
    assert len(early) == 1
    assert early[0].message == "The incident happened 9 days after the policy started."

def test_store_with_fraud_passes_the_kit_schema():
    store = build_store(kit_claim(3))
    store.fraud = score_fraud(store)

    assert schema_errors(store) == []
