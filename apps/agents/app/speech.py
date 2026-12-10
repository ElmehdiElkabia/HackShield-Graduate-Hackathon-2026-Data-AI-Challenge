"""Turns a recording into text with Whisper, on this computer.

The model is loaded when the API starts, in the background, and then kept. It listens to one recording
at a time, because the computer has only 8 GB.
"""

import io
import logging
import re
from collections.abc import Iterator
from functools import cache
from threading import Lock
from typing import TYPE_CHECKING

import av
import numpy as np
from pydantic import BaseModel

from app.config import SPEECH_MODEL_DIR

if TYPE_CHECKING:
    from faster_whisper import WhisperModel

MAX_SECONDS = 120
EXTRA_SECONDS = 2  # a recorder that stops at two minutes can be a little late
MAX_WAIT_S = 30  # for the recording before this one
SAMPLE_RATE = 16000  # what Whisper listens to
MIN_LANGUAGE_CONFIDENCE = 0.5
MIN_CONFIDENCE = -1.0  # Whisper's own limit: under it, the text is mostly guessed

# Helps Whisper to spell our words. It has no number on purpose: they must come from the customer.
HINT = "Numéro de police, policyholder, POL-SYN-AUTO, devis, euros."

logger = logging.getLogger(__name__)
one_at_a_time = Lock()

class Speech(BaseModel):
    text: str
    language: str
    sure: bool  # False when Whisper did not hear well

class SpeechError(Exception):
    """A recording that can't be used. The code and the message go to the web app."""

    def __init__(self, status: int, code: str, message: str):
        super().__init__(message)
        self.status = status
        self.code = code
        self.message = message

def listen(recording: bytes, language: str | None = None) -> Speech:
    sound = read_sound(recording)
    if not one_at_a_time.acquire(timeout=MAX_WAIT_S):
        raise SpeechError(503, "internal_error", "Another recording is being read. Please try again in a moment.")
    try:
        return transcribe(sound, language)
    finally:
        one_at_a_time.release()

def transcribe(sound: np.ndarray, language: str | None) -> Speech:
    segments, info = load_model().transcribe(
        sound,
        language=language,
        hotwords=HINT,
        vad_filter=True,  # skips the silence, where Whisper likes to invent words
        condition_on_previous_text=False,
    )
    segments = list(segments)
    text = " ".join(segment.text.strip() for segment in segments).strip()
    if set(words_in(text)) <= set(words_in(HINT)):  # when there is only noise, Whisper can repeat the hint
        raise SpeechError(422, "no_speech", "No speech was heard in the recording. Please record again, closer to the microphone.")
    sure = all(segment.avg_logprob > MIN_CONFIDENCE for segment in segments)
    if language is None:
        sure = sure and info.language_probability >= MIN_LANGUAGE_CONFIDENCE
    return Speech(text=text, language=info.language, sure=sure)

def warm_up() -> None:
    """Loads the model, so the first customer doesn't wait for it."""
    try:
        with one_at_a_time:
            transcribe(np.zeros(SAMPLE_RATE, dtype=np.float32), None)
    except SpeechError:
        pass  # a second of silence has no speech, and a missing model is in the log

def words_in(text: str) -> list[str]:
    return re.findall(r"\w+", text.lower())

@cache
def load_model() -> "WhisperModel":
    if not (SPEECH_MODEL_DIR / "model.bin").is_file():
        logger.error("the speech model is missing: run scripts/get_speech_model.sh")
        raise SpeechError(503, "internal_error", "The speech model is not installed.")
    import onnxruntime  # slow to import, so not at the top
    from faster_whisper import WhisperModel

    onnxruntime.disable_telemetry_events()  # nothing about a recording leaves this computer
    return WhisperModel(str(SPEECH_MODEL_DIR), device="cpu", compute_type="int8", cpu_threads=4, local_files_only=True)

def read_sound(recording: bytes) -> np.ndarray:
    """The recording as numbers between -1 and 1, whatever its format (webm, ogg, m4a, mp3, wav)."""
    parts = []
    length = 0
    try:
        for part in sound_parts(recording):
            parts.append(part)
            length += len(part)
            if length > (MAX_SECONDS + EXTRA_SECONDS) * SAMPLE_RATE:
                raise SpeechError(422, "audio_too_long", "The recording is longer than 2 minutes.")
    except (av.FFmpegError, ValueError, IndexError):
        if not parts:  # the end of a recording can be damaged, but a file with no sound at all is not audio
            raise SpeechError(422, "unsupported_audio", "This file can't be read as audio.") from None
    if not parts:
        raise SpeechError(422, "no_speech", "The recording is empty.")
    return np.concatenate(parts).astype(np.float32) / 32768

def sound_parts(recording: bytes) -> Iterator[np.ndarray]:
    resampler = av.AudioResampler(format="s16", layout="mono", rate=SAMPLE_RATE)
    with av.open(io.BytesIO(recording)) as file:
        if not file.streams.audio:
            raise ValueError("no sound in this file")
        for frame in file.decode(audio=0):
            for piece in resampler.resample(frame):
                yield piece.to_ndarray().reshape(-1)
    for piece in resampler.resample(None):
        yield piece.to_ndarray().reshape(-1)
