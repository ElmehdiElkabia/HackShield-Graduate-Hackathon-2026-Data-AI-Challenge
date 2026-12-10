"""Settings for the agents service, read from environment variables.

Copy .env.example to .env to change them. Never commit .env.
"""

import os
from pathlib import Path

from dotenv import load_dotenv

AGENTS_DIR = Path(__file__).resolve().parent.parent  # apps/agents
REPO_ROOT = AGENTS_DIR.parent.parent  # the repository root

load_dotenv(AGENTS_DIR / ".env")

# The kit data: claims, policies, contract and sample files.
DATA_DIR = Path(os.getenv("DATA_DIR") or REPO_ROOT / "data")

# The local vision model server (llama-server), used from Day 2.
LLM_BASE_URL = os.getenv("LLM_BASE_URL") or "http://127.0.0.1:8080/v1"
LLM_MODEL = os.getenv("LLM_MODEL") or "qwen3-vl-2b-instruct-q4_k_m"

# Seconds the model may use for one claim, so the whole claim answers within 15 s.
LLM_TIMEOUT_S = float(os.getenv("LLM_TIMEOUT_S") or 14)

# The model's answers about photos, so it reads each photo only once. Safe to delete.
CACHE_DIR = AGENTS_DIR / ".cache" / "photos"
