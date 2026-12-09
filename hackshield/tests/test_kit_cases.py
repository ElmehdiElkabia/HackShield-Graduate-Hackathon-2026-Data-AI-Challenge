"""The four cases of data/synthetic-dataset, checked against expected-results.json."""

import pytest

from vericlaim.citations import schema_errors

CASES = ["CLM-SYN-001", "CLM-SYN-002", "CLM-SYN-003", "CLM-SYN-004"]


@pytest.mark.parametrize("claim_id", CASES)
def test_decision_route_and_risk_match_expected(dataset, results, claim_id):
    expected = dataset.expected[claim_id]
    decision = results[claim_id].decision
    assert decision.decision == expected["coverage_decision"]
    assert decision.route == expected["route"]
    assert decision.fraud_risk == expected["fraud_risk"]


@pytest.mark.parametrize("claim_id", CASES)
def test_required_clauses_are_cited(dataset, results, claim_id):
    required = set(dataset.expected[claim_id]["required_citations"])
    assert required <= set(results[claim_id].decision.citations)


@pytest.mark.parametrize("claim_id", CASES)
def test_store_matches_official_schema(results, claim_id):
    assert schema_errors(results[claim_id].store) == []


def test_covered_case_applies_deductible(results):
    decision = results["CLM-SYN-001"].decision
    assert decision.eligible_amount_eur == 1850 - 300
    assert decision.needs_human_review is False


def test_missing_evidence_is_not_called_fraud(results):
    decision = results["CLM-SYN-002"].decision
    assert "ev-form-missing-repair-estimate" in decision.citations
    assert decision.route == "human_review"  # not fraud_review: C-03


def test_fraud_case_lists_contradictions_without_accusing(results):
    decision = results["CLM-SYN-003"].decision
    codes = set(results["CLM-SYN-003"].store.fraud.signal_codes)
    assert {"estimate_before_incident", "amount_mismatch", "severity_mismatch"} <= codes
    assert "not proof" in decision.explanation
    letter = results["CLM-SYN-003"].letter.lower()
    assert "fraud" not in letter  # the policyholder letter never mentions fraud


def test_excluded_case_is_declined_on_contract_grounds(results):
    result = results["CLM-SYN-004"]
    assert result.decision.decision == "not_covered"
    assert "C-02" in result.decision.citations
    assert result.store.fraud.assessed == "not_applicable"
