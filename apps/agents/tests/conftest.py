import json
import time

import httpx
import pytest

from app import llm_client

class FakeModel:
    """Answers like llama-server. It is off until a test gives it answers.

    Each answer is a form (dict), any text (str) or an error to raise. The last one repeats.
    """

    def __init__(self):
        self.answers = [httpx.ConnectError("the model is off")]
        self.seconds = 0  # how long it takes to answer
        self.requests = []
        self.timeouts = []

    def post(self, url, json, timeout, trust_env):
        self.requests.append(json)
        self.timeouts.append(timeout)
        time.sleep(min(self.seconds, timeout))
        if self.seconds > timeout:
            raise httpx.ReadTimeout("too slow")

        answer = self.answers.pop(0) if len(self.answers) > 1 else self.answers[0]
        if isinstance(answer, Exception):
            raise answer
        body = {"choices": [{"message": {"content": as_text(answer)}}]}
        return httpx.Response(200, json=body, request=httpx.Request("POST", url))

def as_text(answer):
    return answer if isinstance(answer, str) else json.dumps(answer)

@pytest.fixture(autouse=True)
def model(tmp_path, monkeypatch):
    """Every test gets this fake model, so no test uses the real one, even when it is running."""
    fake = FakeModel()
    monkeypatch.setattr(llm_client.httpx, "post", fake.post)
    monkeypatch.setattr(llm_client, "CACHE_DIR", tmp_path / "saved-answers")
    return fake
