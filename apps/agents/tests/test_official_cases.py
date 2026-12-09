import shutil
from pathlib import Path

import pytest

from app.cli import main, matches
from app.data import load_expected_results, load_kit_claims
from app.models import schema_errors
from app.pipeline import Steps, collect, judge, run_claim
from app.validation import check_claim

CASES = list(zip(load_kit_claims(), load_expected_results()))
IDS = [expected["claim_id"] for _, expected in CASES]

@pytest.mark.parametrize("claim, expected", CASES, ids=IDS)
def test_official_case(claim, expected):
    result = run_claim(claim)

    assert result.claim_id == expected["claim_id"]
    assert result.decision == expected["coverage_decision"]
    assert result.route == expected["route"]
    assert result.fraud_risk == expected["fraud_risk"]
    assert result.cited_clauses == expected["required_citations"]
    assert result.errors == []

@pytest.mark.parametrize("claim, expected", CASES, ids=IDS)
def test_every_citation_exists_and_the_store_fits_the_kit_schema(claim, expected):
    result = run_claim(claim)

    assert set(result.citations) <= result.evidence_store.ids()
    assert schema_errors(result.evidence_store) == []

@pytest.mark.parametrize("claim, expected", CASES, ids=IDS)
def test_the_arbiter_is_blind(claim, expected, tmp_path):
    copies = [Path(shutil.copy(path, tmp_path)) for path in claim["attachments"]]
    normal = run_claim(claim)

    store, errors = collect(check_claim(claim, copies), Steps())
    for path in copies:
        path.unlink()
    decision, letter = judge(store, errors, Steps())

    assert decision.model_dump() == normal.model_dump(include=set(decision.model_dump()))
    assert letter == normal.letter.text

def test_the_answer_does_not_depend_on_the_claim_id():
    claim, expected = CASES[0]

    result = run_claim(claim | {"claim_id": "CLM-SYN-003"})

    assert (result.decision, result.route, result.eligible_amount_eur) == ("covered", "automatic", 1550)

def test_command_line_shows_4_of_4(capsys):
    assert main([]) == 0
    assert "4 of 4 kit cases match the expected results." in capsys.readouterr().out

def test_command_line_shows_one_case(capsys):
    assert main(["3"]) == 0

    output = capsys.readouterr().out
    assert "Route:      fraud_review" in output
    assert "Dear customer," in output

def test_command_line_json(capsys):
    assert main(["1", "--json"]) == 0
    assert '"eligible_amount_eur": 1550.0' in capsys.readouterr().out

def test_command_line_rejects_an_unknown_case():
    with pytest.raises(SystemExit):
        main(["9"])

def test_a_wrong_answer_is_not_counted_as_correct():
    (claim, _), (_, other) = CASES[0], CASES[1]

    assert not matches(run_claim(claim), other)
