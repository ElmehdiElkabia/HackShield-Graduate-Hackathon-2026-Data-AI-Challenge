"""Reads the kit files: the policies and the 4 synthetic claims."""

import json
from functools import cache

from app.config import DATA_DIR
from app.models import Policy

DATASET_DIR = DATA_DIR / "synthetic-dataset"

@cache
def load_policies() -> dict[str, Policy]:
    data = json.loads((DATASET_DIR / "policies.json").read_text(encoding="utf-8"))
    return {p["policy_id"]: Policy.model_validate(p) for p in data}

def load_kit_claims() -> list[dict]:
    """The raw claims from claims.json, with full paths for their attachments.

    It reads the file each time, so a caller can change a claim without touching the others.
    """
    claims = json.loads((DATASET_DIR / "claims.json").read_text(encoding="utf-8"))
    for claim in claims:
        claim["attachments"] = [str((DATASET_DIR / p).resolve()) for p in claim.get("attachments", [])]
    return claims
