"""Loading the starter-kit data: claims, policies, contract clauses, expected results."""

from __future__ import annotations

import json
import os
import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from vericlaim.models import Clause, Policy
from vericlaim.text import has_any, normalize

REPO_ROOT = Path(os.environ.get("VERICLAIM_ROOT", Path(__file__).resolve().parents[2]))
DATA_DIR = REPO_ROOT / "data"
SYNTHETIC_DIR = DATA_DIR / "synthetic-dataset"
SAMPLE_DIR = DATA_DIR / "sample-claim"
SCHEMA_PATH = REPO_ROOT / "contracts" / "evidence-store.schema.json"
RESULTS_DIR = REPO_ROOT / "results"

_CLAUSE_HEADER = re.compile(r"^##\s+Clause\s+(C-\d+)\s+-\s+(.+?)\s*$", re.MULTILINE)


def parse_contract(markdown: str) -> list[Clause]:
    """Split the contract into clauses on ``## Clause C-XX - Title`` headers."""
    headers = list(_CLAUSE_HEADER.finditer(markdown))
    clauses = []
    for i, match in enumerate(headers):
        end = headers[i + 1].start() if i + 1 < len(headers) else len(markdown)
        body = markdown[match.end():end].strip()
        clauses.append(Clause(clause_id=match.group(1), title=match.group(2), text=body))
    return clauses


@dataclass
class Dataset:
    claims: list[dict[str, Any]]
    policies: dict[str, Policy]
    clauses: list[Clause]
    attachments_dir: Path
    expected: dict[str, dict[str, Any]] = field(default_factory=dict)

    def claim(self, claim_id: str) -> dict[str, Any]:
        for raw in self.claims:
            if raw.get("claim_id") == claim_id:
                return raw
        known = ", ".join(c.get("claim_id", "?") for c in self.claims)
        raise KeyError(f"unknown claim {claim_id!r} (known: {known})")


def load_synthetic(root: Path = SYNTHETIC_DIR) -> Dataset:
    claims = json.loads((root / "claims.json").read_text(encoding="utf-8"))
    policies_raw = json.loads((root / "policies.json").read_text(encoding="utf-8"))
    policies = {p["policy_id"]: Policy.model_validate(p) for p in policies_raw}
    contract_md = (root / "contracts" / "auto-policy-synthetic.md").read_text(encoding="utf-8")
    expected_path = root / "expected-results.json"
    expected = {}
    if expected_path.exists():
        expected = {
            e["claim_id"]: e for e in json.loads(expected_path.read_text(encoding="utf-8"))
        }
    return Dataset(
        claims=claims,
        policies=policies,
        clauses=parse_contract(contract_md),
        attachments_dir=root,
        expected=expected,
    )


# ----------------------------------------------------- claim formats and normalisation

_COVERAGE_ALIASES = {
    "dommages collision": "collision_damage",
    "collision": "collision_damage",
    "vol": "theft",
    "bris de glace": "glass",
    "responsabilite civile": "third_party_liability",
}

_INCIDENT_KEYWORDS = (
    ("mechanical_failure", ("engine", "panne", "breakdown", "mechanical", "moteur")),
    ("theft", ("theft", "stolen", "vol", "vole")),
    ("glass", ("windshield", "windscreen", "pare brise", "glass")),
    ("collision", ("collision", "impact", "choc", "crash", "accrochage", "hit", "accident")),
)


def classify_incident_type(description: str) -> str:
    """Keyword classifier used only when the form gives no incident type."""
    norm = normalize(description)
    for incident_type, words in _INCIDENT_KEYWORDS:
        if has_any(norm, words):
            return incident_type
    return "unknown"


def normalize_claim(raw: dict[str, Any]) -> tuple[dict[str, Any], Policy | None]:
    """Accept both kit formats and return (claim dict, inline policy or None).

    * ``synthetic-dataset/claims.json``: flat format with ``policy_id`` and paths.
    * ``sample-claim/claim.json``: inline ``policy`` object and typed attachments.
    """
    claim = json.loads(json.dumps(raw))  # deep copy, JSON-safe
    inline_policy = None

    if isinstance(claim.get("policy"), dict):
        pol = claim.pop("policy")
        coverage = pol.get("coverage", [])
        if isinstance(coverage, str):
            coverage = [coverage]
        coverage = [_COVERAGE_ALIASES.get(normalize(c).strip(), c) for c in coverage]
        inline_policy = Policy(
            policy_id=pol.get("policy_id", "UNKNOWN"),
            product=pol.get("product", "inline"),
            effective_from=pol.get("effective_from"),
            effective_to=pol.get("effective_to"),
            coverage=coverage,
            deductible_eur=pol.get("deductible_eur", 0),
        )
        claim.setdefault("policy_id", inline_policy.policy_id)

    incident = claim.get("incident")
    if isinstance(incident, dict):
        if "estimated_amount_eur" in incident and "estimated_amount_eur" not in claim:
            claim["estimated_amount_eur"] = incident.pop("estimated_amount_eur")
        if not incident.get("type") and incident.get("description"):
            incident["type"] = classify_incident_type(incident["description"])
            incident["type_inferred"] = True

    attachments = claim.get("attachments") or []
    claim["attachments"] = [a["path"] if isinstance(a, dict) else a for a in attachments]
    return claim, inline_policy
