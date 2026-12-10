from time import perf_counter

import pytest

from app.citations import BrokenStore
from app.config import DATA_DIR
from app.data import load_kit_claims
from app.models import Consistency, Issue
from app.pipeline import STEPS, run_claim
from app.validation import InvalidClaim

SAMPLE_DIR = DATA_DIR / "sample-claim"
PHOTO = SAMPLE_DIR / "damage-left-side.svg"
QUOTE = SAMPLE_DIR / "repair-estimate.txt"

def kit_claim(number):
    return load_kit_claims()[number - 1]

def run_and_listen(data, files=None):
    """The result, plus the last status of each step in the order the steps came."""
    events = []
    result = run_claim(data, files, lambda name, status, ms: events.append((name, status, ms)))
    return result, {name: status for name, status, _ in events}

def file_statuses(result):
    return [f.status for f in result.inputs]

def test_the_10_steps_run_in_order():
    events = []

    run_claim(kit_claim(1), listener=lambda name, status, ms: events.append((name, status)))

    expected = [(name, status) for name in STEPS for status in ("running", "done")]
    assert events == expected

def test_every_step_is_timed():
    result = run_claim(kit_claim(1))

    assert list(result.timings_ms) == ["total", *STEPS]
    steps_total = sum(ms for name, ms in result.timings_ms.items() if name != "total")
    assert result.timings_ms["total"] >= steps_total - 0.1  # each time is rounded

def test_no_photo_skips_the_image_agent():
    result, statuses = run_and_listen(kit_claim(1), [QUOTE])

    assert statuses["image_agent"] == "skipped"
    assert "image_agent" not in result.timings_ms

def test_no_document_skips_the_document_agent():
    _, statuses = run_and_listen(kit_claim(2))

    assert statuses["document_agent"] == "skipped"

def test_excluded_claim_skips_the_fraud_score():
    result, statuses = run_and_listen(kit_claim(4))

    assert statuses["fraud"] == "skipped"
    assert result.fraud_risk == "low"

def test_invalid_claim_stops_at_the_first_step():
    data = kit_claim(1)
    del data["policy_id"]
    events = []

    with pytest.raises(InvalidClaim):
        run_claim(data, listener=lambda name, status, ms: events.append((name, status)))

    assert events == [("validation", "running"), ("validation", "failed")]

def test_files_list_is_the_only_source_of_files():
    result = run_claim(kit_claim(1), [])  # the claim lists two attachments, but no file was sent

    assert result.inputs == []
    assert result.route == "human_review"

def test_each_file_points_to_its_facts():
    result = run_claim(kit_claim(1))

    photo, quote = result.inputs
    assert (photo.file_id, photo.filename, photo.kind) == ("f1", "damage-left-side.svg", "image")
    assert photo.evidence_ids == ["ev-image-left-side-damage"]
    assert quote.evidence_ids == [
        "ev-pdf-estimate-amount",
        "ev-pdf-estimate-date",
        "ev-pdf-estimate-zone",
        "ev-pdf-estimate-reference",
    ]
    assert file_statuses(result) == ["used", "used"]

def test_file_statuses(tmp_path):
    unclear = tmp_path / "unclear.svg"
    unclear.write_text("<svg><text>a car</text></svg>", encoding="utf-8")
    broken = tmp_path / "photo.jpg"
    broken.write_bytes(b"not a photo")
    second_quote = tmp_path / "second-quote.txt"
    second_quote.write_text(QUOTE.read_text(encoding="utf-8"), encoding="utf-8")

    result = run_claim(kit_claim(1), [PHOTO, unclear, broken, QUOTE, second_quote])

    assert file_statuses(result) == ["used", "low_quality", "unreadable", "used", "ignored"]
    assert [(e.code, e.file_id) for e in result.errors] == [("low_quality", "f2"), ("extraction_failed", "f3")]
    assert result.route == "human_review"

def test_the_file_path_stays_private():
    assert "path" not in run_claim(kit_claim(1)).inputs[0].model_dump()

def test_errors_leave_out_empty_fields(tmp_path):
    unclear = tmp_path / "unclear.svg"
    unclear.write_text("<svg><text>a car</text></svg>", encoding="utf-8")

    result = run_claim(kit_claim(1), [unclear, QUOTE]).model_dump(mode="json")

    assert result["errors"] == [{
        "code": "low_quality",
        "message": "unclear.svg: the labels say nothing about damage",
        "file_id": "f1",
    }]

@pytest.mark.parametrize("amount", [float("nan"), float("inf")])
def test_amount_must_be_a_real_number(amount):
    with pytest.raises(InvalidClaim):
        run_claim(kit_claim(1) | {"estimated_amount_eur": amount})

def test_the_4_cases_take_less_than_a_second():
    start = perf_counter()

    for claim in load_kit_claims():
        run_claim(claim)

    assert perf_counter() - start < 1

def test_a_fake_drawing_is_never_paid(tmp_path):
    photo = tmp_path / "photo.svg"
    photo.write_text("<svg><text>Portiere avant gauche : dommage visible</text></svg>", encoding="utf-8")

    result = run_claim(kit_claim(1), [photo, QUOTE])

    assert (result.decision, result.route) == ("undetermined", "human_review")
    assert result.eligible_amount_eur is None
    assert "A drawing we don't know" in result.explanation

def test_our_own_test_drawings_can_be_trusted(tmp_path):
    photo = tmp_path / "photo.svg"
    photo.write_text("<svg><text>Portiere avant gauche : dommage visible</text></svg>", encoding="utf-8")

    result = run_claim(kit_claim(1), [photo, QUOTE], trust_drawings=True)

    assert (result.decision, result.eligible_amount_eur) == ("covered", 1550)

def test_a_wrong_format_stops_the_claim(monkeypatch):
    monkeypatch.setattr("app.citations.schema_errors", lambda store: ["evidences: wrong"])

    with pytest.raises(BrokenStore, match="evidences: wrong"):
        run_claim(kit_claim(1))

def test_a_fake_proof_in_the_checks_stops_the_claim(monkeypatch):
    def fake(store):
        issue = Issue(code="test", message="Test.", evidence_ids=["ev-fake"], contradiction=False)
        return Consistency(status="ambiguous", details=[issue])

    monkeypatch.setattr("app.pipeline.check_consistency", fake)

    with pytest.raises(BrokenStore, match="test cites ev-fake, which is not in the evidence"):
        run_claim(kit_claim(1))

def test_a_wrong_year_in_the_form_is_not_refused():
    data = kit_claim(1)
    data["incident"] |= {"date": "2025-11-17", "description": "The accident happened on 17 November 2026."}

    result = run_claim(data)

    assert (result.decision, result.route) == ("undetermined", "human_review")
    assert {"ev-form-incident-date", "ev-form-described-date"} <= set(result.citations)
    assert "the correct date of the incident" in result.letter.text

def test_both_dates_outside_the_policy_are_refused():
    data = kit_claim(1)
    data["incident"] |= {"date": "2025-11-17", "description": "The accident happened on 12 November 2025."}

    result = run_claim(data)

    assert (result.decision, result.route) == ("not_covered", "automatic")

@pytest.mark.parametrize("label, description", [
    ("Pare-chocs arriere : dommage visible", "Lateral impact while parking."),  # the quote says front left
    ("Portiere avant gauche : dommage visible", "Hit on the right side."),
    ("Portiere avant gauche : rayures legeres", "My car is destroyed."),
])
@pytest.mark.parametrize("trust_drawings, route", [(True, "fraud_review"), (False, "human_review")])
def test_an_unsure_drawing_never_means_fraud(tmp_path, label, description, trust_drawings, route):
    photo = tmp_path / "photo.svg"
    photo.write_text(f"<svg><text>{label}</text></svg>", encoding="utf-8")
    data = kit_claim(1)
    data["incident"]["description"] = description

    result = run_claim(data, [photo, QUOTE], trust_drawings=trust_drawings)

    assert (result.decision, result.route) == ("undetermined", route)
    if not trust_drawings:
        assert result.evidence_store.consistency.status == "ambiguous"
        assert result.fraud_score < 0.30

def test_a_sure_contradiction_is_still_fraud_review(tmp_path):
    photo = tmp_path / "photo.svg"
    photo.write_text("<svg><text>Pare-chocs arriere : dommage visible</text></svg>", encoding="utf-8")
    data = kit_claim(1)
    data["incident"]["date"] = "2026-11-21"  # after the date of the quote

    assert run_claim(data, [photo, QUOTE]).route == "fraud_review"

def test_a_second_quote_we_cannot_read_is_never_paid(tmp_path):
    broken = tmp_path / "quote.pdf"
    broken.write_bytes(b"%PDF-1.4 broken")

    result = run_claim(kit_claim(1), [PHOTO, QUOTE, broken])

    assert (result.decision, result.route) == ("undetermined", "human_review")
    assert result.eligible_amount_eur is None
    assert file_statuses(result) == ["used", "used", "unreadable"]
    assert "a clearer copy of quote.pdf" in result.letter.text
