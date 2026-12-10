import logging
from dataclasses import replace

import pytest

from eval import perturbations
from eval.perturbations import (
    CASES, MIXES, PAID, REFUSED, Outcome, broken_rules, is_right, random_mixes, run_case, run_changes,
)

@pytest.fixture(autouse=True)
def restore_logging():
    yield
    logging.disable(logging.NOTSET)  # the command line turns the warnings off

BY_NAME = {case.name: case for case in CASES}

def find(name):
    return BY_NAME[name]

@pytest.mark.parametrize("case", CASES, ids=list(BY_NAME))
def test_case(case):
    outcome = run_case(case)

    assert outcome.answer == case.expected
    assert broken_rules([case], outcome) == []
    if case.amount is not None:
        assert outcome.result.eligible_amount_eur == case.amount

def test_every_case_has_its_own_name():
    assert len(BY_NAME) == len(CASES)

def test_random_mixes():
    failures = []
    for cases in random_mixes():
        outcome = run_changes(cases)
        problems = broken_rules(cases, outcome)
        if problems:
            failures.append(([case.name for case in cases], outcome.answer, problems))

    assert failures == []

def test_the_mixes_are_always_the_same():
    names = [[case.name for case in cases] for cases in random_mixes()]

    assert names == [[case.name for case in cases] for cases in random_mixes()]
    assert len(names) == MIXES

def test_a_mix_never_changes_the_same_part_twice():
    for cases in random_mixes():
        parts = [case.part for case in cases]
        assert len(set(parts)) == len(parts)

def test_the_rules_notice_a_crash():
    assert broken_rules([find("no quote")], Outcome("crash: KeyError", 0.1)) == ["crash: KeyError"]

def test_the_rules_notice_a_wrong_payment():
    paid = run_case(find("nothing changed"))

    assert broken_rules([find("no quote")], paid) == ["paid a broken claim automatically"]

def test_the_rules_notice_a_wrong_refusal():
    refused = run_case(find("mechanical failure"))

    assert refused.answer == REFUSED
    assert broken_rules([find("no quote")], refused) == ["refused a claim that nothing excludes"]
    assert broken_rules([find("nothing changed")], refused) == [
        "did not pay a good claim",
        "refused a claim that nothing excludes",
    ]

def test_the_rules_notice_a_fake_proof_an_accusation_and_a_slow_answer():
    outcome = run_case(find("nothing changed"))
    outcome.result.assertions[0].evidence_ids.append("ev-invented")
    outcome.result.letter.text += "This is a fraud."
    outcome.seconds = 60

    assert outcome.answer == PAID
    assert broken_rules([find("nothing changed")], outcome) == [
        "took 60.0 s",
        "cites a proof that doesn't exist",
        "the letter accuses the customer",
    ]

def test_a_wrong_amount_is_not_right():
    case = find("nothing changed")
    outcome = run_case(case)
    assert is_right(case, outcome)

    outcome.result.eligible_amount_eur = 1

    assert not is_right(case, outcome)

@pytest.fixture
def two_cases(monkeypatch):
    """A short list, so these tests don't run everything again."""
    cases = [find("nothing changed"), find("no quote")]
    monkeypatch.setattr(perturbations, "CASES", cases)
    monkeypatch.setattr(perturbations, "random_mixes", lambda: [cases])
    monkeypatch.setattr(perturbations, "MIXES", 1)
    return cases

def test_command_line(two_cases, capsys):
    assert perturbations.main() == 0

    output = capsys.readouterr().out
    assert "2 of 2 cases are right." in output
    assert "1 of 1 random mixes follow all the rules." in output

def test_command_line_shows_a_wrong_answer(two_cases, capsys):
    two_cases[1] = replace(two_cases[1], expected=PAID)

    assert perturbations.main() == 1

    output = capsys.readouterr().out
    assert "WRONG, expected covered automatic" in output
    assert "nothing changed + no quote: did not pay a good claim" in output
