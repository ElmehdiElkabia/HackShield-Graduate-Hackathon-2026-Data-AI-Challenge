import io
import wave
from types import SimpleNamespace

import numpy as np
import pytest
from fastapi.testclient import TestClient

from app import speech
from app.main import app
from app.speech import MAX_SECONDS, SAMPLE_RATE, Speech, SpeechError, read_sound

client = TestClient(app)

def recording(seconds=1, rate=16000):
    file = io.BytesIO()
    with wave.open(file, "wb") as sound:
        sound.setnchannels(1)
        sound.setsampwidth(2)
        sound.setframerate(rate)
        sound.writeframes(np.zeros(int(seconds * rate), dtype=np.int16).tobytes())
    return file.getvalue()

def send(content, **form):
    return client.post("/claims/extract-audio", files={"audio": ("declaration.wav", content, "audio/wav")}, data=form)

@pytest.fixture
def whisper(monkeypatch):
    """Whisper is not really used here: it gives this text."""
    asked = []

    def transcribe(sound, language):
        asked.append(language)
        return Speech(text="J'ai eu une collision le 17 novembre 2026.", language=language or "fr", sure=True)

    monkeypatch.setattr(speech, "transcribe", transcribe)
    return asked

def test_answer(whisper):
    response = send(recording())

    assert response.status_code == 200
    body = response.json()
    assert body["transcript"] == "J'ai eu une collision le 17 novembre 2026."
    assert body["language"] == "fr"
    assert body["extracted_claim"] == {
        "policy_id": None,
        "incident": {
            "date": "2026-11-17", "type": "collision", "description": "J'ai eu une collision le 17 novembre 2026.",
        },
        "estimated_amount_eur": None,
        "reported_by": None,
    }
    assert body["missing_fields"] == ["policy_id", "estimated_amount_eur", "reported_by"]
    assert body["warnings"] == []
    assert set(body["timings_ms"]) == {"transcription", "extraction", "total"}
    assert all(ms >= 0 for ms in body["timings_ms"].values())
    assert whisper == [None]

def test_language_is_passed_on(whisper):
    assert send(recording(), language="en").json()["language"] == "en"
    assert whisper == ["en"]

def test_unknown_language(whisper):
    response = send(recording(), language="klingon")

    assert response.status_code == 422
    assert response.json()["error"]["code"] == "invalid_input"

def test_no_recording():
    response = client.post("/claims/extract-audio", data={"language": "fr"})

    assert response.status_code == 422
    assert response.json()["error"]["field"] == "audio"

@pytest.mark.parametrize("content", [b"", b"this is not audio" * 100, b"\x1a\x45\xdf\xa3" + b"\0" * 600, b"OggS" + b"\0" * 600])
def test_not_audio(whisper, content):
    response = send(content)

    assert response.status_code == 422
    assert response.json()["error"]["code"] == "unsupported_audio"
    assert whisper == []

def test_too_long(whisper):
    response = send(recording(MAX_SECONDS + 10))

    assert response.status_code == 422
    assert response.json()["error"]["code"] == "audio_too_long"
    assert whisper == []

def test_two_minutes_are_fine(whisper):
    assert send(recording(MAX_SECONDS)).status_code == 200

def test_too_big(whisper):
    response = send(b"\0" * (10 * 1024 * 1024 + 1))

    assert response.status_code == 413
    assert response.json()["error"]["code"] == "payload_too_large"

@pytest.mark.parametrize("status, code", [(422, "no_speech"), (503, "internal_error")])
def test_speech_problem(monkeypatch, status, code):
    def transcribe(sound, language):
        raise SpeechError(status, code, "a problem")

    monkeypatch.setattr(speech, "transcribe", transcribe)
    response = send(recording())

    assert response.status_code == status
    assert response.json()["error"] == {"code": code, "message": "a problem", "field": "audio"}

def test_after_a_problem_the_next_recording_works(monkeypatch, whisper):
    working = speech.transcribe
    monkeypatch.setattr(speech, "transcribe", lambda *_: (_ for _ in ()).throw(SpeechError(422, "no_speech", "x")))
    assert send(recording()).status_code == 422

    monkeypatch.setattr(speech, "transcribe", working)
    assert send(recording()).status_code == 200

def test_model_not_installed(monkeypatch, tmp_path):
    monkeypatch.setattr(speech, "SPEECH_MODEL_DIR", tmp_path)
    speech.load_model.cache_clear()
    response = send(recording())

    assert response.status_code == 503
    assert response.json()["error"]["message"] == "The speech model is not installed."

@pytest.mark.parametrize("words", [[], [" "], [" POL-SYN-AUTO"], ["Numéro de police", " POL-SYN-AUTO."]])
def test_noise_is_not_speech(monkeypatch, words):
    class Whisper:
        def transcribe(self, *args, **kwargs):
            segments = [SimpleNamespace(text=word, avg_logprob=-0.2) for word in words]
            return iter(segments), SimpleNamespace(language="fr", language_probability=0.9)

    monkeypatch.setattr(speech, "load_model", Whisper)
    response = send(recording())

    assert response.status_code == 422
    assert response.json()["error"]["code"] == "no_speech"

def test_sound_is_resampled():
    assert len(read_sound(recording(2, rate=44100))) == pytest.approx(2 * SAMPLE_RATE, abs=200)
