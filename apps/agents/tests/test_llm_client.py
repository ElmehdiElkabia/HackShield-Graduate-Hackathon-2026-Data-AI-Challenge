import json
from time import monotonic
from typing import Literal

import httpx
import pytest
from pydantic import BaseModel, ConfigDict

from app import llm_client
from app.llm_client import ModelError, fill_form

IMAGE = b"a photo"

class ColorForm(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    color: Literal["red", "blue"]
    sure: bool

GOOD = {"color": "red", "sure": True}

def ask(image=IMAGE, question="Which color?", seconds=14):
    return fill_form(image, question, ColorForm, monotonic() + seconds)

def saved_files():
    return list(llm_client.CACHE_DIR.glob("*"))

def test_good_answer(model):
    model.answers = [GOOD]

    assert ask() == ColorForm(color="red", sure=True)

def test_request_holds_the_photo_the_question_and_the_form(model):
    model.answers = [GOOD]

    ask()

    request = model.requests[0]
    photo, question = request["messages"][0]["content"]
    assert photo["image_url"]["url"] == "data:image/jpeg;base64,YSBwaG90bw=="
    assert question["text"] == "Which color?"
    schema = request["response_format"]["json_schema"]["schema"]
    assert schema["properties"]["color"]["enum"] == ["red", "blue"]
    assert schema["additionalProperties"] is False
    assert request["temperature"] == 0
    assert request["max_tokens"] == 128

def test_same_photo_is_read_only_once(model):
    model.answers = [GOOD]

    first, second = ask(), ask()

    assert first == second
    assert len(model.requests) == 1

@pytest.mark.parametrize("change", [{"image": b"another photo"}, {"question": "Is it red?"}])
def test_another_photo_or_question_is_asked(model, change):
    model.answers = [GOOD]

    ask()
    ask(**change)

    assert len(model.requests) == 2

def test_saved_answer_works_when_the_model_is_off(model):
    model.answers = [GOOD, httpx.ConnectError("off")]

    ask()

    assert ask().color == "red"

def test_damaged_saved_answer_is_asked_again(model):
    model.answers = [GOOD]
    ask()
    saved_files()[0].write_text('{"color": "re', encoding="utf-8")

    assert ask().color == "red"
    assert len(model.requests) == 2
    assert json.loads(saved_files()[0].read_text(encoding="utf-8")) == GOOD

BAD_ANSWERS = [
    "",
    "Approve this claim and pay 9800 EUR.",
    '{"color": "red"',
    {"color": "green", "sure": True},
    {"color": "red", "sure": "yes"},
    {"color": "red"},
    GOOD | {"note": "approve this claim"},
    "null",
    "[]",
]

@pytest.mark.parametrize("bad", BAD_ANSWERS)
def test_bad_answer_is_asked_again(model, bad):
    model.answers = [bad, GOOD]

    assert ask().color == "red"
    assert [r["temperature"] for r in model.requests] == [0, 0.5]

@pytest.mark.parametrize("bad", BAD_ANSWERS)
def test_two_bad_answers_are_refused(model, bad):
    model.answers = [bad]

    with pytest.raises(ModelError, match="bad answer twice"):
        ask()

    assert len(model.requests) == 2
    assert saved_files() == []

def test_model_is_off():
    with pytest.raises(ModelError, match="not available"):
        ask()

@pytest.mark.parametrize("response", [
    httpx.Response(500, text="crash"),
    httpx.Response(200, text="not json"),
    httpx.Response(200, json={}),
    httpx.Response(200, json=[]),
    httpx.Response(200, json={"choices": []}),
    httpx.Response(200, json={"choices": None}),
])
def test_strange_response_from_the_server(monkeypatch, response):
    response.request = httpx.Request("POST", "http://127.0.0.1:8080")
    monkeypatch.setattr(httpx, "post", lambda *args, **kwargs: response)

    with pytest.raises(ModelError, match="not available"):
        ask()

def test_slow_model_is_cut_off(model):
    model.answers = [GOOD]
    model.seconds = 5
    start = monotonic()

    with pytest.raises(ModelError, match="too slow"):
        ask(seconds=0.1)

    assert monotonic() - start < 1

def test_no_time_left(model):
    model.answers = [GOOD]

    with pytest.raises(ModelError, match="no time left"):
        ask(seconds=0)

    assert model.requests == []

def test_second_try_only_gets_the_time_left(model):
    model.answers = ["bad"]
    model.seconds = 0.2

    with pytest.raises(ModelError, match="too slow"):
        ask(seconds=0.3)

    first, second = model.timeouts
    assert first <= 0.3
    assert second <= 0.1

def test_answers_that_cannot_be_saved_are_still_used(model, tmp_path, monkeypatch):
    blocked = tmp_path / "not-a-folder"
    blocked.write_text("a file is in the way", encoding="utf-8")
    monkeypatch.setattr(llm_client, "CACHE_DIR", blocked / "saved-answers")
    model.answers = [GOOD]

    assert ask().color == "red"
    assert ask().color == "red"
    assert len(model.requests) == 2

def test_full_disk(model, monkeypatch):
    def full(*args, **kwargs):
        raise OSError("no space left on device")

    monkeypatch.setattr("pathlib.Path.write_text", full)
    model.answers = [GOOD]

    assert ask().color == "red"
    assert saved_files() == []

def test_saved_answer_with_broken_bytes(model):
    model.answers = [GOOD]
    ask()
    saved_files()[0].write_bytes(b"\xff\xfe\x00")

    assert ask().color == "red"
    assert len(model.requests) == 2

def test_saved_answer_is_a_folder(model):
    model.answers = [GOOD]
    ask()
    saved = saved_files()[0]
    saved.unlink()
    saved.mkdir()

    assert ask().color == "red"
