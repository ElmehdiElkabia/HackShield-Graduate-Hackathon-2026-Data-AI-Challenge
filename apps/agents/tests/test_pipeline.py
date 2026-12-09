from time import perf_counter

import pytest

from app.config import DATA_DIR
from app.data import load_kit_claims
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
    real_photo = tmp_path / "photo.jpg"
    real_photo.write_bytes(b"not read before task T13")
    second_quote = tmp_path / "second-quote.txt"
    second_quote.write_text(QUOTE.read_text(encoding="utf-8"), encoding="utf-8")

    result = run_claim(kit_claim(1), [PHOTO, unclear, real_photo, QUOTE, second_quote])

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
