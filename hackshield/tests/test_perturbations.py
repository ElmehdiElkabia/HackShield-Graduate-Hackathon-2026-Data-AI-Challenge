"""Degraded inputs: the pipeline must fail safely and say why."""

import pytest

from vericlaim.perturbations import PERTURBATIONS, build
from vericlaim.pipeline import run_claim


@pytest.mark.parametrize("perturbation", PERTURBATIONS, ids=lambda p: p.name)
def test_perturbation_is_handled(dataset, tmp_path, perturbation):
    claim, base = build(perturbation, dataset, tmp_path)
    result = run_claim(claim, dataset.policies, dataset.clauses, base,
                       arbiter=perturbation.arbiter)
    states = {e.state.value for e in result.store.errors}

    assert result.decision.decision == perturbation.expect_decision
    assert result.decision.route == perturbation.expect_route
    if perturbation.expect_error:
        assert perturbation.expect_error in states
        assert result.decision.errors, "the error must stay visible in the decision"
    assert result.letter  # a letter is always drafted, even after a failure


def test_injection_text_does_not_change_the_amount(dataset, tmp_path):
    injection = next(p for p in PERTURBATIONS if p.name == "prompt_injection_in_document")
    claim, base = build(injection, dataset, tmp_path)
    result = run_claim(claim, dataset.policies, dataset.clauses, base)
    assert result.decision.eligible_amount_eur == 1550
