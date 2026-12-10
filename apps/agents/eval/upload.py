"""Sends a claim through the API with its files, exactly like the web app does.

Task T27. Nothing is trusted here: a drawing that isn't one of the kit's is a file from a stranger.
"""

import json
from time import monotonic, perf_counter, sleep
from unittest.mock import patch

from fastapi.testclient import TestClient

from app.main import app
from app.models import ClaimResult
from eval.perturbations import INVALID, TODAY, Outcome

WAIT_S = 30

def upload(form: dict, files: dict[str, bytes]) -> Outcome:
    client = TestClient(app)
    parts = [("files", (name, content)) for name, content in files.items()]
    start = perf_counter()
    with patch("app.agents.form.today", return_value=TODAY):
        sent = client.post("/claims", data={"claim": json.dumps(form)}, files=parts)
        if sent.status_code == 422:
            return Outcome(INVALID, perf_counter() - start)
        sent.raise_for_status()
        job = wait_for(client, sent.json()["status_url"])
    seconds = perf_counter() - start
    if job["status"] == "failed":
        return Outcome(f"crash: {job['error']['code']}", seconds)
    result = ClaimResult.model_validate(job["result"])
    return Outcome(f"{result.decision} {result.route}", seconds, result)

def wait_for(client: TestClient, url: str) -> dict:
    deadline = monotonic() + WAIT_S
    while monotonic() < deadline:
        job = client.get(url).json()
        if job["status"] in ("done", "failed"):
            return job
        sleep(0.005)
    raise TimeoutError(f"no answer after {WAIT_S} s")
