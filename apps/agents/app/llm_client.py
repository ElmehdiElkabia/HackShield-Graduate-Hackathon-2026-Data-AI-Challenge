"""Client for the local model server (llama-server).

Task T13. The model looks at one photo and fills in a form. It can't write anything outside
the form. A bad answer is asked for again once. Good answers are saved on disk, so the model
reads the same photo only once.
"""

import base64
import hashlib
import json
import logging
from pathlib import Path
from time import monotonic

import httpx
from pydantic import BaseModel, ValidationError

from app.config import CACHE_DIR, LLM_BASE_URL, LLM_MODEL

MAX_TOKENS = 128

logger = logging.getLogger(__name__)

class ModelError(Exception):
    """The model gave no usable answer, so the claim must go on without it."""

def fill_form[Form: BaseModel](image: bytes, question: str, form: type[Form], deadline: float) -> Form:
    """Shows a JPEG to the model. `deadline` is the time.monotonic() at which we stop waiting."""
    request = build_request(image, question, form)
    # The name depends on everything we send, so a new question never gets an old answer.
    name = hashlib.sha256(json.dumps(request).encode()).hexdigest()
    path = CACHE_DIR / f"{name}.json"
    if saved := saved_answer(path, form):
        return saved

    # At temperature 0 the model would repeat the same bad answer, so the second try is higher.
    for temperature in (0, 0.5):
        text = send(request | {"temperature": temperature}, deadline)
        try:
            answer = form.model_validate_json(text)
        except ValidationError:
            logger.warning("bad answer from the model: %r", text[:200])
            continue
        save_answer(path, answer)
        return answer
    raise ModelError("the vision model gave a bad answer twice")

def saved_answer[Form: BaseModel](path: Path, form: type[Form]) -> Form | None:
    """None when there is no saved answer, or when we can't use it: the model is asked again."""
    try:
        return form.model_validate_json(path.read_bytes())
    except FileNotFoundError:
        return None
    except (OSError, ValueError):  # a file we can't open, or with a damaged answer
        logger.warning("can't use the saved answer %s, asking the model again", path.name)
        return None

def save_answer(path: Path, answer: BaseModel) -> None:
    """Saving only makes the next time faster, so a full or locked disk must not stop the claim."""
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        new = path.with_suffix(".new")
        new.write_text(answer.model_dump_json(), encoding="utf-8")
        new.replace(path)  # all at once, so nobody reads half an answer
    except OSError as error:
        logger.warning("could not save the answer: %r", error)

def build_request(image: bytes, question: str, form: type[BaseModel]) -> dict:
    url = "data:image/jpeg;base64," + base64.b64encode(image).decode()
    return {
        "model": LLM_MODEL,
        "max_tokens": MAX_TOKENS,
        "response_format": {
            "type": "json_schema",
            "json_schema": {"name": form.__name__, "strict": True, "schema": form.model_json_schema()},
        },
        "messages": [{"role": "user", "content": [
            {"type": "image_url", "image_url": {"url": url}},
            {"type": "text", "text": question},
        ]}],
    }

def send(request: dict, deadline: float) -> str:
    time_left = deadline - monotonic()
    if time_left <= 0:
        raise ModelError("there was no time left to read it")
    try:
        # trust_env=False: never through a proxy, so the photo stays on this computer.
        response = httpx.post(
            f"{LLM_BASE_URL}/chat/completions", json=request, timeout=time_left, trust_env=False,
        )
        response.raise_for_status()
        return str(response.json()["choices"][0]["message"]["content"])
    except httpx.TimeoutException:
        raise ModelError("the vision model was too slow") from None
    except (httpx.HTTPError, ValueError, KeyError, IndexError, TypeError) as error:
        logger.warning("the vision model did not answer: %r", error)
        raise ModelError("the vision model is not available") from None
