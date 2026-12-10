import json
import logging
from copy import deepcopy
from datetime import date

import httpx
import pytest
from PIL import Image

from app.agents.document import read_pdf
from app.data import load_policies
from app.models import Assertion, ClaimResult
from eval import run_eval
from eval.perturbations import FRAUD_REVIEW, PAID, PAID_BY_A_PERSON, REFUSED, REVIEW, Outcome
from eval.run_eval import (
    ANSWERS, CHECK_FILE, FIELDS, GROUPS, Run, first_score, harm, likely_range, load_tests, main, measure_photos, missing_proofs,
    model_off, pdf, percentile, reading_mistakes, report, run_test, scores, simple_system, unproven, wrong_payment,
)

TESTS = {test["id"]: test for test in load_tests() + load_tests(CHECK_FILE)}
ANSWERS_OF_GROUP = {
    "good": {PAID, PAID_BY_A_PERSON},
    "refused": {REFUSED},
    "doubt": {REVIEW},
    "contradiction": {FRAUD_REVIEW},
}

@pytest.fixture(autouse=True)
def restore_logging():
    yield
    logging.disable(logging.NOTSET)  # the command line turns the warnings off

@pytest.fixture
def results(tmp_path, monkeypatch):
    """So that a test never touches the real results."""
    folder = tmp_path / "results"
    folder.mkdir()
    monkeypatch.setattr(run_eval, "RESULTS_DIR", folder)
    return folder

@pytest.fixture
def two_claims(monkeypatch):
    tests = [TESTS["EVAL-01"], TESTS["EVAL-31"]]
    monkeypatch.setattr(run_eval, "load_tests", lambda path=None: tests)
    monkeypatch.setattr(run_eval, "GROUPS", {"good": "Good claims", "contradiction": "Contradictions"})

@pytest.fixture
def paid():
    """A good claim, paid."""
    return run_test(TESTS["EVAL-01"])

def wrongly(test_id, answer):
    """A run with this answer, right or not."""
    return Run(TESTS[test_id], Outcome(answer, 0.1))

def test_there_are_40_claims_and_12_more():
    assert len(load_tests()) == 40
    assert len(load_tests(CHECK_FILE)) == 12
    assert len(TESTS) == 52
    assert {test["group"] for test in TESTS.values()} == set(GROUPS)

@pytest.mark.parametrize("test", TESTS.values(), ids=TESTS)
def test_the_right_answers_make_sense(test):
    assert test["answer"] in ANSWERS_OF_GROUP[test["group"]]
    assert set(test["reads"]) <= set(FIELDS)
    assert (test["pays"] is not None) == (test["group"] == "good")
    if test["group"] == "good":
        quote = test["reads"]["amount"]
        asked = test["form"].get("estimated_amount_eur", quote)
        assert test["pays"] == min(asked, quote) - load_policies()[test["form"]["policy_id"]].deductible_eur
        assert (test["answer"] == PAID_BY_A_PERSON) == (test["pays"] > 5000)

@pytest.mark.parametrize("test", TESTS.values(), ids=TESTS)
def test_no_claim_crashes_or_cites_a_fake_proof(test):
    run = run_test(test)

    assert run.outcome.answer in ANSWERS
    assert missing_proofs(run.result) == []
    assert unproven(run.result) == []

def test_a_right_answer(paid):
    assert paid.right
    assert paid.paid == 620
    assert reading_mistakes(paid) == {}

def test_the_right_decision_with_a_wrong_amount_is_a_mistake(paid):
    assert not Run(paid.test | {"pays": 900}, paid.outcome).right

def test_a_crash_is_a_mistake():
    run = wrongly("EVAL-01", "crash: KeyError")

    assert not run.right
    assert run.paid == 0
    assert harm(run) == "Wrong answer"

def test_reading_mistakes_are_noticed(paid):
    test = deepcopy(paid.test)
    test["reads"]["amount"] = 999
    test["reads"]["sides"] = ["right", "front"]

    assert reading_mistakes(Run(test, paid.outcome)) == {"amount": (999, 920), "sides": (["front", "right"], ["right"])}

def test_a_fake_proof_is_noticed(paid):
    paid.result.assertions.append(Assertion(statement="Trust me.", evidence_ids=["ev-fake"]))

    assert missing_proofs(paid.result) == ["ev-fake"]

@pytest.mark.parametrize("statement", ["The quote is 9999 EUR.", "The quote is dated 2026-01-01."])
def test_a_reason_that_its_proofs_do_not_show_is_noticed(paid, statement):
    paid.result.assertions.append(Assertion(statement=statement, evidence_ids=["ev-pdf-estimate-amount"]))

    assert len(unproven(paid.result)) == 1

def test_wrong_payments():
    assert wrong_payment(4600, TESTS["EVAL-39"]) == 4600
    assert wrong_payment(700, TESTS["EVAL-01"]) == 80  # we owed 620
    assert wrong_payment(500, TESTS["EVAL-01"]) == 0

def test_what_a_mistake_costs(paid):
    assert "620 EUR paid" in harm(Run(TESTS["EVAL-39"], paid.outcome))
    assert "honest customer" in harm(wrongly("EVAL-01", FRAUD_REVIEW))
    assert "Slower" in harm(wrongly("EVAL-01", REVIEW))

@pytest.mark.parametrize("test_id, answer, amount", [
    ("EVAL-01", PAID, 620),
    ("EVAL-04", PAID, 340),  # no amount asked, so the quote
    ("EVAL-08", PAID, 10),
    ("EVAL-13", REFUSED, 0),  # engine failure
    ("EVAL-15", REFUSED, 0),  # before the policy
    ("EVAL-16", PAID, 1900),  # it doesn't look at what the policy covers
    ("EVAL-31", PAID, 1180),  # or at the date of the quote
])
def test_simple_system(test_id, answer, amount):
    assert simple_system(TESTS[test_id]) == (answer, amount)

def test_likely_range():
    low, high = likely_range(36, 40)

    assert low == pytest.approx(0.769, abs=0.001)
    assert high == pytest.approx(0.960, abs=0.001)

def test_scores():
    rates = scores({"a", "b", "c", "d"}, {"a", "b", "x"})

    assert rates["precision"] == 0.5
    assert rates["recall"] == pytest.approx(2 / 3)
    assert rates["f1"] == pytest.approx(4 / 7)

def test_scores_with_nothing_found():
    assert scores(set(), {"a"}) == {"precision": 0, "recall": 0, "f1": 0}

def test_percentile():
    values = list(range(20, 0, -1))

    assert percentile(values, 50) == 10
    assert percentile(values, 95) == 19
    assert percentile([3.5], 95) == 3.5

def test_pdf_can_be_read(tmp_path):
    path = tmp_path / "quote.pdf"
    path.write_bytes(pdf(["Zone: portière gauche", "Total TTC: 990 EUR"]))

    assert read_pdf(path).splitlines() == ["Zone: portière gauche", "Total TTC: 990 EUR"]

def test_scan_has_no_text(tmp_path):
    path = tmp_path / "scan.pdf"
    path.write_bytes(pdf([]))

    assert read_pdf(path).strip() == ""

def test_without_the_vision_model_a_person_looks():
    assert model_off() == REVIEW

def test_the_first_score_never_changes(results, paid):
    bad = wrongly("EVAL-31", PAID_BY_A_PERSON)

    first = first_score([paid, bad])

    assert first["right"] == 1
    assert first["mistakes"] == ["EVAL-31"]
    assert first_score([paid, paid]) == first

def test_the_report_shows_the_first_score_too(paid):
    first = {"date": "2026-12-10", "right": 3, "claims": 4, "mistakes": ["EVAL-31"]}
    runs = [paid, run_test(TESTS["EVAL-31"]), run_test(TESTS["EVAL-21"]), run_test(TESTS["EVAL-14"])]

    text = report(runs, [paid], first, None)

    assert "first run | **3 of 4 (75%)**" in text
    assert "after fixing our mistakes | 4 of 4 (100%)" in text
    assert "sent to fraud review, first run | 0 of 1" in text
    assert "None left on these claims." in text
    assert "fixed since:\n\n- EVAL-31" in text
    assert "Real photos are not measured yet." in text
    assert "The answers of the vision model are not checked yet." in text

def test_the_report_lists_the_mistakes(paid):
    runs = [paid, Run(TESTS["EVAL-39"], paid.outcome), run_test(TESTS["EVAL-21"]), run_test(TESTS["EVAL-14"])]

    text = report(runs, [paid], {"date": "2026-12-10", "right": 3, "claims": 4, "mistakes": ["EVAL-39"]}, None)

    assert "after fixing our mistakes" not in text
    assert "| EVAL-39 |" in text
    assert "**620 EUR paid, it should have been stopped**" in text
    assert "Missed (false negatives): EVAL-39" in text

def test_the_report_shows_a_wrong_check_claim(paid):
    runs = [paid, run_test(TESTS["EVAL-31"]), run_test(TESTS["EVAL-21"]), run_test(TESTS["EVAL-14"])]
    wrong = Run(TESTS["CHECK-02"], paid.outcome)

    text = report(runs, [wrong], {"date": "2026-12-10", "right": 4, "claims": 4, "mistakes": []}, None)

    assert "| Fraud review | **Paid** |" in text

def test_command_line(results, two_claims, capsys):
    assert main([]) == 0

    assert "2 of 2 test claims have the right answer." in capsys.readouterr().out
    assert (results / "metrics.md").read_text(encoding="utf-8").startswith("# VeriClaim metrics")
    assert json.loads((results / "first-score.json").read_text())["right"] == 2
    example = json.loads((results / "example-decision.json").read_text(encoding="utf-8"))
    assert (example["claim_id"], example["decision"], example["eligible_amount_eur"]) == ("CLM-SYN-001", "covered", 1550)
    assert set(example) == set(ClaimResult.model_json_schema(mode="serialization")["properties"])

def test_photo_speed_is_kept_for_the_next_report(results, two_claims):
    claims = [{"photos": n, "seconds": n + 0.5, "answer": REVIEW, "no_answer": 0, "bad_photos": 0} for n in (1, 3, 5)]
    saved = {"date": "2026-12-10", "claims": claims}
    (results / "photo-speed.json").write_text(json.dumps(saved))

    main([])

    text = (results / "metrics.md").read_text(encoding="utf-8")
    assert "Slowest claim with real photos | 5.5 s" in text
    assert "Claims above it: **0**" in text

def test_the_photo_score_is_in_the_report(results, two_claims):
    damaged = {"photo": "1.jpg", "parts": ["door"], "severities": ["minor"]}
    said = {"damage": True, "part": "door", "severity": "severe"}
    photos = [
        {**damaged, "group": "damaged", "said": said},
        {**damaged, "group": "damaged, tiny", "said": said},
        {"group": "whole car", "photo": "2.jpg", "said": {**said, "damage": False}},
        {"group": "close-up", "photo": "3.jpg", "said": said},
    ]
    (results / "photo-score.json").write_text(json.dumps({"date": "2026-12-10", "photos": photos}))

    main([])

    text = (results / "metrics.md").read_text(encoding="utf-8")
    assert "We showed 3 photos" in text
    assert "| Damaged cars the vision model recognised | 1 of 1 (100%) |" in text
    assert "| Undamaged photos where it saw damage | 1 of 2 (50%) |" in text
    assert "| Name the damaged part | 1 of 1 (100%) |" in text
    assert "| Say how serious the damage is | 0 of 1 (0%) |" in text
    assert "| See that a whole car has no damage | 1 of 1 (100%) |" in text
    assert "| See that a close-up of a car has no damage | 0 of 1 (0%) |" in text
    assert text.count("`1.jpg`") == 1  # the tiny copy is not listed again
    assert "- `3.jpg` (close-up): there is no damage" in text

def test_the_report_shows_both_photo_scores(results, two_claims):
    def score(seen):
        said = {"damage": seen, "part": "door", "severity": "minor"}
        photos = [
            {"group": "close-up", "photo": "3.jpg", "said": said},
            {"group": "new close-up", "half": "check", "photo": "4.jpg", "said": said},
            {"group": "new damage", "half": "practice", "photo": "5.jpg", "said": said},
        ]
        return json.dumps({"date": "2026-12-10", "photos": photos})

    (results / "photo-score.json").write_text(score(True))
    (results / "photo-score-latest.json").write_text(score(False))

    main([])

    text = (results / "metrics.md").read_text(encoding="utf-8")
    assert "| See that a close-up of a car has no damage | 0 of 1 (0%) | 1 of 1 (100%) |" in text
    assert "| See that there is no damage | 0 of 0 | 1 of 1 (100%) |" in text
    assert "| See the damage | 0 of 1 (0%) | 0 of 0 |" in text
    assert "| Undamaged photos where it saw damage | 0 of 2 (0%) |" in text

def test_photos_need_the_vision_model(results, monkeypatch, capsys):
    def off(*args, **options):
        raise httpx.ConnectError("off")
    monkeypatch.setattr(run_eval.httpx, "get", off)

    assert main(["--photos"]) == 1
    assert "start_model.sh" in capsys.readouterr().err

def test_measure_photos(tmp_path, monkeypatch, model):
    for number in range(1, 6):
        Image.effect_noise((400, 300), 80 + number).convert("RGB").save(tmp_path / f"{number}.jpg")
    request = httpx.Request("GET", "http://127.0.0.1")
    monkeypatch.setattr(run_eval.httpx, "get", lambda *args, **options: httpx.Response(200, request=request))
    monkeypatch.setattr(run_eval, "PHOTO_DIR", tmp_path)
    monkeypatch.setattr(run_eval, "PHOTOS_PER_CLAIM", (1, 3))
    monkeypatch.setattr(run_eval, "CLAIMS_PER_SIZE", 1)
    model.answers = [{"car": True, "damage": True, "part": "door", "severity": "minor"}]

    measured = measure_photos()

    assert measured["date"] == date.today().isoformat()
    assert [claim["photos"] for claim in measured["claims"]] == [1, 3]
    assert [claim["no_answer"] for claim in measured["claims"]] == [0, 0]
    assert len(model.requests) == 5  # the warm-up photo, then 4 new ones

    measure_photos()
    assert len(model.requests) == 10  # it never uses a saved answer, which would look too fast
