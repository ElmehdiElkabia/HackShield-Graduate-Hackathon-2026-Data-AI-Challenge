"""Citation validator and EvidenceStore schema check."""

from __future__ import annotations

import json
from functools import lru_cache

from jsonschema import Draft202012Validator

from vericlaim.data import SCHEMA_PATH
from vericlaim.models import Decision, EvidenceStore


def check_decision(decision: Decision, store: EvidenceStore) -> list[str]:
    """Return the problems with a decision's citations; an empty list means valid.

    Rules: every cited id exists in the store (evidence id or retrieved clause id),
    every statement cites at least one id, and a covered / not_covered decision cites
    at least one clause.
    """
    valid = store.ids() | store.clause_ids()
    problems: list[str] = []
    if decision.claim_id != store.claim_id:
        problems.append(f"decision is for {decision.claim_id}, store is {store.claim_id}")
    for reason in decision.reasons:
        if not reason.citations:
            problems.append(f"uncited statement: {reason.statement[:80]!r}")
        problems += [f"unknown citation: {c}" for c in reason.citations if c not in valid]
    problems += [f"unknown citation: {c}" for c in decision.citations if c not in valid]
    if decision.decision in ("covered", "not_covered"):
        if not set(decision.citations) & store.clause_ids():
            problems.append("a final decision must cite at least one contract clause")
    return list(dict.fromkeys(problems))


@lru_cache(maxsize=1)
def _validator() -> Draft202012Validator:
    return Draft202012Validator(json.loads(SCHEMA_PATH.read_text(encoding="utf-8")))


def schema_errors(store: EvidenceStore) -> list[str]:
    """Validate the store against contracts/evidence-store.schema.json."""
    payload = store.model_dump(mode="json")
    return [
        f"{'/'.join(str(p) for p in err.absolute_path) or '<root>'}: {err.message}"
        for err in _validator().iter_errors(payload)
    ]
