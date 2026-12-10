"""The labelled claims, run in both ways: with their drawings trusted, and through the API."""

import pytest

from app.config import DATA_DIR
from app.data import load_kit_claims
from eval.perturbations import FRAUD_REVIEW, INVALID, PAID, PAID_BY_A_PERSON, REFUSED, REVIEW, Outcome
from eval.run_eval import CHECK_FILE, CLAIMS_FILE, Run, load_tests, report, run_test, unsafe, upload_test
from eval.upload import upload

TESTS = {test["id"]: test for path in (CLAIMS_FILE, CHECK_FILE) for test in load_tests(path)}

@pytest.mark.parametrize("path, count", [(CLAIMS_FILE, 40), (CHECK_FILE, 12)], ids=["test", "check"])
def test_trusted_drawings_regression(path, count):
    """Not our accuracy: these drawings are trusted, and a customer's are not."""
    runs = [run_test(test) for test in load_tests(path)]

    assert sum(run.right for run in runs) == count

@pytest.mark.parametrize("test", TESTS.values(), ids=TESTS)
def test_through_the_api_a_wrong_answer_is_only_a_human_review(test):
    run = upload_test(test)

    assert unsafe(run) is None
    assert run.right or run.outcome.answer == REVIEW

def test_the_api_does_not_trust_our_test_drawings():
    test = TESTS["EVAL-01"]

    assert run_test(test).outcome.answer == PAID
    assert upload_test(test).outcome.answer == REVIEW

def test_the_api_pays_the_kit_claim():
    claim = load_kit_claims()[0]
    files = {name: (DATA_DIR / "sample-claim" / name).read_bytes() for name in ("damage-left-side.svg", "repair-estimate.txt")}

    outcome = upload(claim, files)

    assert outcome.answer == PAID
    assert outcome.result.eligible_amount_eur == 1550

def test_the_api_refuses_a_claim_that_is_not_valid():
    assert upload({"claim_id": "X"}, {}).answer == INVALID

@pytest.mark.parametrize("test_id, answer, problem", [
    ("EVAL-39", PAID, "paid too much"),
    ("EVAL-01", REFUSED, "refused by mistake"),
    ("EVAL-01", FRAUD_REVIEW, "treated as suspicious by mistake"),
    ("EVAL-21", PAID_BY_A_PERSON, "accepted by mistake"),
    ("EVAL-01", "crash: KeyError", "crashed"),
    ("EVAL-01", REVIEW, None),
    ("EVAL-39", REVIEW, None),
    ("EVAL-13", REFUSED, None),
])
def test_unsafe(test_id, answer, problem):
    paid = run_test(TESTS["EVAL-01"]).result if answer == PAID else None

    assert unsafe(Run(TESTS[test_id], Outcome(answer, 0.1, paid))) == problem

def test_the_report_shows_both():
    claims = ["EVAL-01", "EVAL-31", "EVAL-21", "EVAL-14", "EVAL-39"]
    runs = [run_test(TESTS[i]) for i in claims]
    uploads = [upload_test(TESTS[i]) for i in claims]
    first = {"date": "2026-12-10", "right": 5, "claims": 5, "mistakes": []}

    text = report(runs, runs, first, uploads=uploads, check_uploads=uploads)

    assert "| Right decision, route and amount | 5 of 5 (100%) | 3 of 5 (60%) |" in text
    assert "| EVAL-01 | Paid | Human review | We don't know this drawing, so a person checks it. |" in text
    assert "mistake): **0**." in text

def test_the_report_shows_an_unsafe_answer():
    runs = [run_test(TESTS[i]) for i in ("EVAL-01", "EVAL-31", "EVAL-21", "EVAL-14")]
    uploads = [Run(TESTS["EVAL-39"], runs[0].outcome)]
    first = {"date": "2026-12-10", "right": 4, "claims": 4, "mistakes": []}

    text = report(runs, runs, first, uploads=uploads)

    assert "**Paid: paid too much**" in text
    assert "mistake): **1**." in text
