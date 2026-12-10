"""Reads the kit files: the policies, the 4 synthetic claims, the drawings and the contract clauses."""

import hashlib
import json
import re
from functools import cache
from pathlib import Path

from app.config import DATA_DIR
from app.models import Clause, Policy

DATASET_DIR = DATA_DIR / "synthetic-dataset"
CONTRACT_PATH = DATASET_DIR / "contracts" / "auto-policy-synthetic.md"
SAMPLE_CLAIM = DATA_DIR / "sample-claim" / "claim.json"
COVERAGE_NAMES = {"dommages collision": "collision_damage"}  # the sample claim is in French
CLAUSE_HEADING = re.compile(r"^##\s+Clause\s+(C-\d{2})\s+-\s+(.+?)\s*$")

@cache
def load_policies() -> dict[str, Policy]:
    data = json.loads((DATASET_DIR / "policies.json").read_text(encoding="utf-8"))
    return {p["policy_id"]: Policy.model_validate(p) for p in [*data, sample_policy()]}

def sample_policy() -> dict:
    """The policy of the sample claim, POL-SYN-001. It is not in policies.json."""
    policy = json.loads(SAMPLE_CLAIM.read_text(encoding="utf-8"))["policy"]
    return policy | {"coverage": [COVERAGE_NAMES.get(policy["coverage"], policy["coverage"])]}

def load_kit_claims() -> list[dict]:
    """The raw claims from claims.json, with full paths for their attachments.

    It reads the file each time, so a caller can change a claim without touching the others.
    """
    claims = json.loads((DATASET_DIR / "claims.json").read_text(encoding="utf-8"))
    for claim in claims:
        claim["attachments"] = [str((DATASET_DIR / p).resolve()) for p in claim.get("attachments", [])]
    return claims

def load_expected_results() -> list[dict]:
    """The right answer for each kit claim, in the same order as the claims."""
    return json.loads((DATASET_DIR / "expected-results.json").read_text(encoding="utf-8"))

@cache
def kit_drawings() -> frozenset[str]:
    """The fingerprints of the kit's drawings, the only drawings we trust."""
    return frozenset(fingerprint(path) for path in (DATA_DIR / "sample-claim").glob("*.svg"))

def fingerprint(path: Path) -> str:
    """Different as soon as the file is different. Windows line endings don't count."""
    return hashlib.sha256(path.read_bytes().replace(b"\r\n", b"\n")).hexdigest()

@cache
def load_clauses() -> tuple[Clause, ...]:
    """The clauses from the "## Clause C-01 - Title" sections of the kit contract."""
    sections = []
    current = None
    for line in CONTRACT_PATH.read_text(encoding="utf-8").splitlines():
        if heading := CLAUSE_HEADING.match(line):
            current = (heading[1], heading[2], [])
            sections.append(current)
        elif line.startswith("#"):
            current = None
        elif current and line.strip():
            current[2].append(line.strip().replace("`", ""))

    if not sections:
        raise RuntimeError(f"no clauses found in {CONTRACT_PATH}")
    return tuple(Clause(clause_id=i, title=title, text=" ".join(lines)) for i, title, lines in sections)
