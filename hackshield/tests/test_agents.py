"""Unit tests for each specialist and for the demo claim in data/sample-claim."""

import json

import pytest

from vericlaim.agents import AgentError, contract_agent, document_agent, image_agent
from vericlaim.data import SAMPLE_DIR, classify_incident_type
from vericlaim.letter import draft_letter
from vericlaim.models import ErrorState
from vericlaim.pipeline import run_claim


@pytest.mark.parametrize("name, damage, sides", [
    ("damage-left-side.svg", True, {"left"}),
    ("damage-front-bumper.svg", False, {"front"}),
    ("damage-rear-view.svg", False, {"rear"}),
])
def test_image_agent_reads_svg_annotations(name, damage, sides):
    ev = image_agent.analyze(SAMPLE_DIR / name)
    assert ev.attributes["damage"] is damage
    assert sides <= set(ev.attributes["sides"])


def test_image_agent_rejects_unreadable_file(tmp_path):
    bad = tmp_path / "bad.svg"
    bad.write_text("<svg><oops", encoding="utf-8")
    with pytest.raises(AgentError) as err:
        image_agent.analyze(bad)
    assert err.value.state == ErrorState.LOW_QUALITY


def test_image_agent_needs_backend_for_photos(tmp_path):
    photo = tmp_path / "photo.jpg"
    photo.write_bytes(b"\xff\xd8\xff")
    with pytest.raises(AgentError) as err:
        image_agent.analyze(photo)
    assert err.value.state == ErrorState.EXTRACTION_FAILED


def test_document_agent_extracts_estimate_fields():
    evidences, errors = document_agent.analyze(SAMPLE_DIR / "repair-estimate.txt")
    by_kind = {e.kind: e for e in evidences}
    assert errors == []
    assert by_kind["estimate_amount"].value == 1850
    assert by_kind["estimate_date"].value == "2026-11-18"
    assert "portiere" in by_kind["estimate_zone"].value


@pytest.mark.parametrize("raw, value", [("1850", 1850), ("1 850,50", 1850.5),
                                        ("1.850,00", 1850.0)])
def test_amount_parsing(raw, value):
    assert document_agent._parse_amount(raw) == value


def test_document_agent_flags_empty_file(tmp_path):
    empty = tmp_path / "estimate.txt"
    empty.write_text("   ", encoding="utf-8")
    with pytest.raises(AgentError) as err:
        document_agent.analyze(empty)
    assert err.value.state == ErrorState.LOW_QUALITY


@pytest.mark.parametrize("query, top", [
    ("mechanical failure engine failure without a collision", "C-02"),
    ("deductible subtracted from the repair amount", "C-05"),
    ("missing evidence human review", "C-03"),
    ("contradictions fraud review", "C-04"),
])
def test_bm25_ranks_the_right_clause_first(dataset, query, top):
    assert contract_agent.retrieve(dataset.clauses, query, k=1)[0][0].clause_id == top


def test_incident_type_classifier():
    assert classify_incident_type("Choc lateral gauche lors d'une manoeuvre") == "collision"
    assert classify_incident_type("Engine failure without a collision.") == "mechanical_failure"


def test_sample_claim_runs_end_to_end(dataset):
    raw = json.loads((SAMPLE_DIR / "claim.json").read_text(encoding="utf-8"))
    result = run_claim(raw, dataset.policies, dataset.clauses, SAMPLE_DIR)
    assert result.decision.decision == "covered"
    assert result.decision.eligible_amount_eur == 1550
    images = result.store.of_kind("image_damage")
    assert len(images) == 3
    assert sum(e.attributes["damage"] for e in images) == 1


def test_french_letter(results):
    letter = draft_letter(results["CLM-SYN-004"].decision, lang="fr")
    assert "clause C-02" in letter
    assert "PROJET DE LETTRE" in letter
