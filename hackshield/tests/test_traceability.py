"""Traceability rules from the kit: cited ids exist, the arbiter is blind."""

import builtins
import io
import pathlib

import pytest

from vericlaim.arbiter import RuleArbiter
from vericlaim.citations import check_decision
from vericlaim.models import Reason


@pytest.mark.parametrize("claim_id", ["CLM-SYN-001", "CLM-SYN-002", "CLM-SYN-003", "CLM-SYN-004"])
def test_every_citation_exists_and_every_statement_is_cited(results, claim_id):
    result = results[claim_id]
    assert check_decision(result.decision, result.store) == []
    assert all(reason.citations for reason in result.decision.reasons)


def test_validator_rejects_invented_citation(results):
    result = results["CLM-SYN-001"]
    tampered = result.decision.model_copy(deep=True)
    tampered.reasons.append(Reason(statement="An expert inspected the car.",
                                   citations=["ev-expert-report"]))
    tampered.citations.append("ev-expert-report")
    problems = check_decision(tampered, result.store)
    assert "unknown citation: ev-expert-report" in problems


def test_validator_rejects_uncited_statement(results):
    result = results["CLM-SYN-001"]
    tampered = result.decision.model_copy(deep=True)
    tampered.reasons.append(Reason(statement="Trust me.", citations=[]))
    assert any("uncited" in p for p in check_decision(tampered, result.store))


def test_arbiter_decides_with_raw_files_unavailable(results, monkeypatch):
    """The arbiter must work from the EvidenceStore alone: block every file read."""
    store = results["CLM-SYN-001"].store.model_copy(deep=True)

    def blocked(*args, **kwargs):
        raise AssertionError("the arbiter tried to read a file")

    monkeypatch.setattr(builtins, "open", blocked)
    monkeypatch.setattr(io, "open", blocked)
    monkeypatch.setattr(pathlib.Path, "open", blocked)
    monkeypatch.setattr(pathlib.Path, "read_text", blocked)
    monkeypatch.setattr(pathlib.Path, "read_bytes", blocked)

    decision = RuleArbiter().decide(store)
    assert decision.decision == "covered"
    assert decision.eligible_amount_eur == 1550


def test_arbiter_module_has_no_file_access():
    import inspect

    from vericlaim import arbiter

    source = inspect.getsource(arbiter)
    for forbidden in ("open(", "read_text", "Path(", "import os", "pipeline", "agents"):
        assert forbidden not in source
