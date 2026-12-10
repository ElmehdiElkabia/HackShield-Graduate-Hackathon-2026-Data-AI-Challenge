"""Settings for the agents service, read from environment variables.

On the host they can also come from the repository's root .env, the project's only configuration
file (make setup creates it; never commit it). In Docker, Compose sets them and no file is read.
"""

import os
from pathlib import Path

from dotenv import dotenv_values

AGENTS_DIR = Path(__file__).resolve().parent.parent  # apps/agents
REPO_ROOT = AGENTS_DIR.parent.parent  # the repository root


def _root_env() -> dict[str, str]:
    """The root .env, parsed and never executed. VERICLAIM_ENV_FILE names another file; set it
    empty to read none. Only the settings below are taken from it, and none goes into os.environ:
    the database and administrator secrets in the same file never reach this service."""
    name = os.environ.get("VERICLAIM_ENV_FILE")
    path = REPO_ROOT / ".env" if name is None else Path(name) if name else None
    if path is None or not path.is_file():
        return {}
    return {key: value for key, value in dotenv_values(path, interpolate=False).items() if value}


_FILE = _root_env()


def _setting(name: str) -> str | None:
    """The environment wins over the root .env; an empty value counts as unset."""
    return os.environ.get(name) or _FILE.get(name)


# The kit data: claims, policies, contract and sample files.
DATA_DIR = Path(_setting("DATA_DIR") or REPO_ROOT / "data")

# The local vision model server (llama-server), used from Day 2.
LLM_BASE_URL = _setting("LLM_BASE_URL") or "http://127.0.0.1:8080/v1"
LLM_MODEL = _setting("LLM_MODEL") or "qwen3-vl-2b-instruct-q4_k_m"

# Seconds the model may use for one claim, so the whole claim answers within 15 s.
LLM_TIMEOUT_S = float(_setting("LLM_TIMEOUT_S") or 14)

# The model's answers about photos, so it reads each photo only once. Safe to delete.
CACHE_DIR = AGENTS_DIR / ".cache" / "photos"

# The speech model (Whisper small), which turns a recording into text.
SPEECH_MODEL_DIR = Path(_setting("SPEECH_MODEL_DIR") or AGENTS_DIR / "models" / "faster-whisper-small")
