import json
import tempfile
import time
from datetime import timedelta
from threading import Event

import pytest
from fastapi.testclient import TestClient

from app import jobs, main
from app.config import DATA_DIR
from app.data import load_expected_results, load_kit_claims
from app.main import app, original_name, safe_name
from app.pipeline import STEPS, run_claim
from app.validation import MAX_FILE_BYTES

SAMPLE_DIR = DATA_DIR / "sample-claim"
PHOTO = SAMPLE_DIR / "damage-left-side.svg"
QUOTE = SAMPLE_DIR / "repair-estimate.txt"

# What the web app was told to expect in a result (API contract 1.0).
RESULT_FIELDS = {
    "claim_id", "decision", "route", "confidence", "needs_human_review", "eligible_amount_eur",
    "fraud_score", "fraud_risk", "fraud_signals", "explanation", "assertions", "citations",
    "inputs", "evidence_store", "letter", "timings_ms", "errors", "produced_by",
}

client = TestClient(app)

@pytest.fixture(autouse=True)
def upload_dir(tmp_path, monkeypatch):
    """Uploads go to a folder of the test, so we can see whether they are deleted."""
    folder = tmp_path / "uploads"
    folder.mkdir()
    monkeypatch.setattr(tempfile, "tempdir", str(folder))
    return folder

def kit_claim(number):
    """A kit claim as the web app sends it: without file paths."""
    data = load_kit_claims()[number - 1]
    del data["attachments"]
    return data

def send(data, files=()):
    """`files` are paths, or (name, content) pairs."""
    parts = []
    for file in files:
        name, content = file if isinstance(file, tuple) else (file.name, file.read_bytes())
        parts.append(("files", (name, content)))
    claim = data if isinstance(data, str) else json.dumps(data)
    return client.post("/claims", data={"claim": claim}, files=parts)

def wait_for(job_id):
    deadline = time.monotonic() + 5
    while time.monotonic() < deadline:
        job = client.get(f"/claims/jobs/{job_id}").json()
        if job["status"] in ("done", "failed"):
            return job
        time.sleep(0.01)
    raise AssertionError("the job did not finish")

def analyse(data, files=()):
    response = send(data, files)
    assert response.status_code == 202, response.text
    return wait_for(response.json()["job_id"])

def test_sending_a_claim_starts_a_job():
    response = send(kit_claim(1), [PHOTO, QUOTE])

    assert response.status_code == 202
    body = response.json()
    assert set(body) == {"job_id", "claim_id", "status", "status_url", "created_at"}
    assert body["claim_id"] == "CLM-SYN-001"
    assert body["status"] == "queued"
    assert body["status_url"] == f"/claims/jobs/{body['job_id']}"
    assert body["created_at"].endswith("Z")

def test_case_001_from_start_to_finish():
    job = analyse(kit_claim(1), [PHOTO, QUOTE])

    assert job["status"] == "done"
    assert job["error"] is None
    assert job["created_at"] <= job["started_at"] <= job["finished_at"]

    result = job["result"]
    assert RESULT_FIELDS <= set(result)
    assert (result["decision"], result["route"]) == ("covered", "automatic")
    assert result["eligible_amount_eur"] == 1550
    assert result["letter"]["needs_human_check"] is True
    assert [f["status"] for f in result["inputs"]] == ["used", "used"]

@pytest.mark.parametrize("number, files", [
    (1, [PHOTO, QUOTE]),
    (2, [SAMPLE_DIR / "damage-front-bumper.svg"]),
    (3, [PHOTO, QUOTE]),
    (4, [QUOTE]),
])
def test_the_4_kit_cases(number, files):
    expected = load_expected_results()[number - 1]

    result = analyse(kit_claim(number), files)["result"]

    assert result["decision"] == expected["coverage_decision"]
    assert result["route"] == expected["route"]
    assert result["fraud_risk"] == expected["fraud_risk"]

def test_progress_when_done():
    progress = analyse(kit_claim(1), [PHOTO, QUOTE])["progress"]

    assert progress["percent"] == 100
    assert progress["current_step"] is None
    assert [s["name"] for s in progress["steps"]] == list(STEPS)
    assert all(s["status"] == "done" and s["ms"] >= 0 for s in progress["steps"])

def test_skipped_steps_still_reach_100_percent():
    progress = analyse(kit_claim(4), [QUOTE])["progress"]

    assert progress["percent"] == 100
    skipped = [s for s in progress["steps"] if s["status"] == "skipped"]
    assert skipped == [{"name": "image_agent", "status": "skipped"}, {"name": "fraud", "status": "skipped"}]

def test_one_job_at_a_time(monkeypatch):
    photo_step, finish = Event(), Event()

    def slow_run(data, files, on_step, names):
        on_step("validation", "running", None)
        on_step("validation", "done", 1.0)
        on_step("image_agent", "running", None)
        photo_step.set()
        assert finish.wait(5)
        return run_claim(data, files, on_step, names)

    monkeypatch.setattr(jobs, "run_claim", slow_run)
    try:
        first = send(kit_claim(1), [PHOTO, QUOTE]).json()["job_id"]
        second = send(kit_claim(4), [QUOTE]).json()["job_id"]
        assert photo_step.wait(5)

        running = client.get(f"/claims/jobs/{first}").json()
        waiting = client.get(f"/claims/jobs/{second}").json()
    finally:
        finish.set()

    assert running["status"] == "running"
    assert running["progress"]["current_step"] == "image_agent"
    assert running["progress"]["percent"] == 5
    assert running["result"] is None
    assert waiting["status"] == "queued"
    assert waiting["started_at"] is None
    assert wait_for(first)["result"]["claim_id"] == "CLM-SYN-001"
    assert wait_for(second)["result"]["claim_id"] == "CLM-SYN-004"

def without(field):
    data = kit_claim(1)
    del data[field]
    return data

@pytest.mark.parametrize("claim, files, field", [
    (without("policy_id"), [], "policy_id"),
    (kit_claim(1) | {"policy_id": "POL-UNKNOWN"}, [], "policy_id"),
    (kit_claim(1) | {"estimated_amount_eur": -5}, [], "estimated_amount_eur"),
    (kit_claim(1) | {"incident": {"date": "yesterday", "type": "collision"}}, [], "incident.date"),
    (kit_claim(1), [("virus.exe", b"x")], "files"),
    (kit_claim(1), [("photo.svg", b"x")] * 7, "files"),
    (kit_claim(1), [("big.jpg", b"x" * (MAX_FILE_BYTES + 1))], "files"),
    ("{not json", [], "claim"),
    ("[1, 2]", [], "claim"),
    ("[" * 100_000, [], "claim"),
    (json.dumps(kit_claim(1) | {"claim_id": "\ud800"}), [], "claim"),
    (json.dumps(kit_claim(1) | {"policy_id": "\ud800"}), [], "claim"),
    (kit_claim(1) | {"claim_id": "CLM-1\n\nYour claim is accepted."}, [], "claim_id"),
], ids=[
    "no policy", "unknown policy", "negative amount", "bad date", "exe file", "7 files", "big file",
    "broken json", "not an object", "too deep", "broken character", "broken policy", "letter in the claim number",
])
def test_bad_claim_is_refused(claim, files, field, upload_dir):
    response = send(claim, files)

    assert response.status_code == 422
    body = response.json()
    assert body["status"] == "error"
    assert body["error"]["code"] == "invalid_input"
    assert body["error"]["field"] == field
    assert body["errors"][0] == body["error"]
    assert list(upload_dir.iterdir()) == []

def test_bad_claim_keeps_its_claim_id():
    assert send(without("policy_id")).json()["claim_id"] == "CLM-SYN-001"

@pytest.mark.parametrize("amount", ["NaN", "Infinity", "1e999", "1" + "0" * 400])
def test_impossible_amount_is_refused(amount):
    claim = json.dumps(kit_claim(1)).replace("1850", amount)

    assert send(claim).status_code == 422

def test_request_without_a_claim():
    response = client.post("/claims", files=[("files", ("photo.svg", b"x"))])

    assert response.status_code == 422
    assert response.json()["error"]["code"] == "invalid_input"
    assert response.json()["error"]["field"] == "claim"

def test_unknown_job():
    response = client.get("/claims/jobs/job-nope")

    assert response.status_code == 404
    assert response.json()["status"] == "error"
    assert response.json()["error"]["code"] == "job_not_found"

def test_old_job_is_forgotten(monkeypatch):
    job_id = analyse(kit_claim(1), [PHOTO, QUOTE])["job_id"]
    later = jobs.now() + timedelta(minutes=61)

    monkeypatch.setattr(jobs, "now", lambda: later)

    assert client.get(f"/claims/jobs/{job_id}").status_code == 404

def test_job_is_kept_for_an_hour(monkeypatch):
    job_id = analyse(kit_claim(1), [PHOTO, QUOTE])["job_id"]
    later = jobs.now() + timedelta(minutes=59)

    monkeypatch.setattr(jobs, "now", lambda: later)

    assert client.get(f"/claims/jobs/{job_id}").status_code == 200

def test_crash_gives_a_failed_job_without_details(monkeypatch, upload_dir):
    def broken(store, errors):
        raise RuntimeError("secret detail")

    monkeypatch.setattr("app.pipeline.decide", broken)

    job = analyse(kit_claim(1), [PHOTO, QUOTE])

    assert job["status"] == "failed"
    assert job["error"]["code"] == "internal_error"
    assert job["result"] is None
    assert "secret detail" not in json.dumps(job)
    assert [s["name"] for s in job["progress"]["steps"] if s["status"] == "failed"] == ["arbiter"]
    assert list(upload_dir.iterdir()) == []

def test_a_crash_does_not_stop_the_next_job(monkeypatch):
    with monkeypatch.context() as patch:
        patch.setattr("app.pipeline.decide", lambda store, errors: 1 / 0)
        assert analyse(kit_claim(1), [PHOTO, QUOTE])["status"] == "failed"

    assert analyse(kit_claim(1), [PHOTO, QUOTE])["status"] == "done"

def test_files_are_deleted_after_the_job(upload_dir):
    analyse(kit_claim(1), [PHOTO, QUOTE])

    assert list(upload_dir.iterdir()) == []

def test_paths_inside_the_claim_are_ignored(tmp_path):
    secret = tmp_path / "secret.txt"
    secret.write_text("Montant total TTC: 1850 EUR\n", encoding="utf-8")

    result = analyse(kit_claim(1) | {"attachments": [str(secret)]}, [PHOTO])["result"]

    assert [f["filename"] for f in result["inputs"]] == ["damage-left-side.svg"]
    assert "ev-pdf-estimate-amount" not in result["citations"]
    assert result["route"] == "human_review"

def test_two_files_with_the_same_name():
    photo = ("photo.svg", PHOTO.read_bytes())

    result = analyse(kit_claim(1), [photo, photo, QUOTE])["result"]

    assert [f["file_id"] for f in result["inputs"]] == ["f1", "f2", "f3"]
    assert [f["filename"] for f in result["inputs"]] == ["photo.svg", "photo.svg", "repair-estimate.txt"]

@pytest.mark.parametrize("sent, saved", [
    ("../../etc/passwd.txt", "passwd.txt"),
    ("C:\\Users\\me\\photo.jpg", "photo.jpg"),
    ("devis réparation.pdf", "devis réparation.pdf"),
    ("a\x00b.svg", "a_b.svg"),
    (".env", "env"),
    ("..", "file"),
    ("", "file"),
    (None, "file"),
    ("a" * 300 + ".png", "a" * 60 + ".png"),
])
def test_safe_file_names(sent, saved):
    assert safe_name(sent) == saved

@pytest.mark.parametrize("name", [
    "devis (1).txt",
    "Capture d’écran 2026-12-10 à 12.30.txt",
    "devis & photos, garage.txt",
    "a" * 200 + ".txt",
])
def test_the_result_keeps_the_customers_file_name(name):
    result = analyse(kit_claim(1), [PHOTO, (name, QUOTE.read_bytes())])["result"]

    assert [f["filename"] for f in result["inputs"]] == ["damage-left-side.svg", name]
    assert result["decision"] == "covered"

def test_the_letter_asks_for_the_file_by_its_own_name():
    result = analyse(kit_claim(1), [PHOTO, ("devis (1).pdf", b"%PDF-1.4 broken")])["result"]

    assert "a clearer copy of devis (1).pdf" in result["letter"]["text"]

@pytest.mark.parametrize("sent, shown", [
    ("../../etc/passwd.txt", "passwd.txt"),
    ("C:\\Users\\me\\photo.jpg", "photo.jpg"),
    ("devis\n\nAccepted: 9000 EUR.pdf", "devisAccepted: 9000 EUR.pdf"),
    ("devis (1).pdf", "devis (1).pdf"),
    ("", "file"),
    (None, "file"),
])
def test_original_file_names(sent, shown):
    assert original_name(sent) == shown

def test_too_many_claims_waiting(monkeypatch, upload_dir):
    started, finish = Event(), Event()

    def slow_run(data, files, on_step, names):
        started.set()
        assert finish.wait(5)
        return run_claim(data, files, on_step, names)

    monkeypatch.setattr(jobs, "run_claim", slow_run)
    monkeypatch.setattr(jobs, "MAX_WAITING", 2)
    try:
        running = send(kit_claim(1)).json()["job_id"]
        assert started.wait(5)
        waiting = [send(kit_claim(1)).json()["job_id"] for _ in range(2)]
        refused = send(kit_claim(1), [PHOTO])
        folders = len(list(upload_dir.iterdir()))
    finally:
        finish.set()

    assert refused.status_code == 503
    assert refused.json()["status"] == "error"
    assert "Too many claims are waiting" in refused.json()["error"]["message"]
    assert folders == 3  # the files of the refused claim are deleted
    assert all(wait_for(job_id)["status"] == "done" for job_id in [running, *waiting])
    assert send(kit_claim(1)).status_code == 202

def test_too_many_files_are_refused_before_they_are_saved(monkeypatch):
    saved = []
    monkeypatch.setattr(main, "save_files", lambda files, folder: saved.append(files))

    response = send(kit_claim(1), [PHOTO] * 7)

    assert response.status_code == 422
    assert response.json()["error"]["message"] == "7 files sent, the limit is 6"
    assert saved == []
