"""Deterministic orchestrator. Code, not a language model, decides the steps.

validation -> form agent -> image + document agents (parallel) -> contract reasoner
-> consistency auditor -> fraud aggregator -> schema check -> blind arbiter
-> citation validator -> letter

Every failure becomes an explicit error state in ``store.errors`` and the run always
finishes with a decision (at worst: undetermined, human_review).
"""

from __future__ import annotations

import json
import time
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from pydantic import ValidationError

from vericlaim import consistency, fraud
from vericlaim.agents import AgentError, contract_agent, document_agent, form_agent, image_agent
from vericlaim.arbiter import Arbiter, RuleArbiter
from vericlaim.citations import check_decision, schema_errors
from vericlaim.data import normalize_claim
from vericlaim.letter import draft_letter
from vericlaim.models import (
    Claim,
    Clause,
    Decision,
    ErrorState,
    Evidence,
    EvidenceStore,
    Policy,
    StepError,
)
from vericlaim.text import slugify

IMAGE_EXT = {".svg", ".png", ".jpg", ".jpeg", ".webp"}
DOCUMENT_EXT = {".txt", ".pdf", ".md"}
AUDIO_EXT = {".wav", ".mp3", ".m4a", ".ogg"}

REQUIRED_EVIDENCE = {
    "collision": ("damage_image", "repair_estimate"),
}
DEFAULT_REQUIRED = ("repair_estimate",)
_MISSING_TEXT = {
    "damage_image": "The claim file contains no usable photo of the damage.",
    "repair_estimate": "The claim file contains no usable repair estimate.",
}


@dataclass
class RunResult:
    claim_id: str
    store: EvidenceStore
    decision: Decision
    letter: str
    timings_ms: dict[str, float] = field(default_factory=dict)

    @property
    def total_ms(self) -> float:
        return round(sum(self.timings_ms.values()), 3)

    def save(self, out_dir: Path) -> Path:
        target = out_dir / self.claim_id
        target.mkdir(parents=True, exist_ok=True)
        (target / "decision.json").write_text(
            json.dumps(self.decision.model_dump(mode="json"), indent=2, ensure_ascii=False) + "\n",
            encoding="utf-8")
        (target / "evidence-store.json").write_text(
            json.dumps(self.store.model_dump(mode="json"), indent=2, ensure_ascii=False) + "\n",
            encoding="utf-8")
        (target / "letter.md").write_text(self.letter, encoding="utf-8")
        (target / "timings.json").write_text(
            json.dumps({"total_ms": self.total_ms, "steps_ms": self.timings_ms}, indent=2) + "\n",
            encoding="utf-8")
        return target


class _Timer:
    def __init__(self):
        self.timings: dict[str, float] = {}

    def step(self, name: str):
        timer = self

        class _Ctx:
            def __enter__(self):
                self.t0 = time.perf_counter()

            def __exit__(self, *exc):
                timer.timings[name] = round((time.perf_counter() - self.t0) * 1000, 3)

        return _Ctx()


def _fallback(store: EvidenceStore, why: str) -> Decision:
    return Decision(
        claim_id=store.claim_id,
        decision="undetermined",
        route="human_review",
        fraud_score=store.fraud.score,
        fraud_risk="unknown",
        fraud_signals=store.fraud.signals,
        citations=[],
        confidence=0.0,
        needs_human_review=True,
        explanation=f"The pipeline stopped safely: {why} A handler must review the file.",
        errors=[f"{e.state.value} [{e.step}]: {e.detail}" for e in store.errors],
        produced_by="orchestrator-fallback",
    )


def _analyze_attachment(path: Path) -> tuple[str, list[Evidence], list[StepError]]:
    """Run the right specialist for one file. Returns (kind, evidences, partial errors)."""
    ext = path.suffix.lower()
    if ext in IMAGE_EXT:
        return "damage_image", [image_agent.analyze(path)], []
    if ext in DOCUMENT_EXT:
        evidences, errors = document_agent.analyze(path)
        kind = "repair_estimate" if any(e.kind == "estimate_amount" for e in evidences) else "document"
        return kind, evidences, errors
    if ext in AUDIO_EXT:
        raise AgentError(ErrorState.EXTRACTION_FAILED, "no audio backend configured")
    raise AgentError(ErrorState.INVALID_INPUT, f"unsupported file type {ext or '(none)'}")


def run_claim(
    raw: dict[str, Any],
    policies: dict[str, Policy],
    clauses: list[Clause],
    base_dir: Path,
    *,
    arbiter: Arbiter | None = None,
    lang: str = "en",
    max_arbiter_attempts: int = 2,
) -> RunResult:
    timer = _Timer()
    claim_id = str(raw.get("claim_id") or "UNKNOWN")
    store = EvidenceStore(claim_id=claim_id)

    def stop(why: str) -> RunResult:
        decision = _fallback(store, why)
        return RunResult(claim_id, store, decision, draft_letter(decision, lang), timer.timings)

    # 1. validation ---------------------------------------------------------------
    with timer.step("validation"):
        claim_dict, inline_policy = normalize_claim(raw)
        try:
            claim = Claim.model_validate(claim_dict)
        except ValidationError as exc:
            fields = "; ".join(
                f"{'.'.join(str(p) for p in e['loc'])}: {e['msg']}" for e in exc.errors())
            store.errors.append(StepError(step="validation", state=ErrorState.INVALID_INPUT,
                                          detail=fields))
            claim = None
        policy = None
        if claim is not None:
            policy = inline_policy or policies.get(claim.policy_id)
            if policy is None:
                store.errors.append(StepError(step="validation", state=ErrorState.INVALID_INPUT,
                                              detail=f"unknown policy {claim.policy_id}"))
    if claim is None or policy is None:
        return stop("the claim file is invalid (invalid_input).")

    # 2. form agent -------------------------------------------------------------------
    with timer.step("form_agent"):
        for ev in form_agent.analyze(claim):
            store.add(ev)

    # 3. image + document agents, in parallel -----------------------------------------
    with timer.step("attachment_agents"):
        paths = list(dict.fromkeys((base_dir / a) for a in claim.attachments))
        with ThreadPoolExecutor(max_workers=4) as pool:
            futures = [(p, pool.submit(_analyze_attachment, p)) for p in paths]
        found_kinds: set[str] = set()
        for path, future in futures:  # input order keeps evidence ids deterministic
            try:
                kind, evidences, errors = future.result()
            except AgentError as err:
                store.errors.append(StepError(step=f"agent:{path.suffix.lower() or 'file'}",
                                              state=err.state, detail=err.detail,
                                              source_ref=path.name))
                store.add(Evidence(
                    evidence_id=f"ev-form-unusable-{slugify(path.name)}",
                    source_type="form",
                    source_ref=f"claim#/attachments/{path.name}",
                    claim=f"Attachment {path.name} could not be used ({err.state.value}: "
                          f"{err.detail}).",
                    confidence=1.0,
                    attributes={"kind": "unusable_attachment", "value": path.name,
                                "state": err.state.value},
                ))
                continue
            found_kinds.add(kind)
            store.errors.extend(errors)
            for ev in evidences:
                store.add(ev)
        for needed in REQUIRED_EVIDENCE.get(claim.incident.type, DEFAULT_REQUIRED):
            if needed not in found_kinds:
                store.add(Evidence(
                    evidence_id=f"ev-form-missing-{needed.replace('_', '-')}",
                    source_type="form",
                    source_ref="claim#/attachments",
                    claim=_MISSING_TEXT[needed],
                    confidence=1.0,
                    attributes={"kind": "missing_attachment", "value": needed},
                ))

    # 4. contract reasoner ------------------------------------------------------------
    with timer.step("contract_reasoner"):
        for ev in contract_agent.analyze(claim, policy, clauses):
            store.add(ev)

    # 5. consistency auditor and 6. fraud aggregator (read the store only) -------------
    with timer.step("consistency_auditor"):
        store.consistency = consistency.audit(store)
    with timer.step("fraud_aggregator"):
        store.fraud = fraud.aggregate(store)

    # 7. schema check: an invalid store never reaches the arbiter ------------------------
    with timer.step("schema_check"):
        problems = schema_errors(store)
    if problems:
        store.errors.append(StepError(step="schema_check", state=ErrorState.INVALID_OUTPUT,
                                      detail="; ".join(problems[:5])))
        return stop("the EvidenceStore failed schema validation (invalid_output).")

    # 8. blind arbiter + citation validator, with retry ---------------------------------
    arbiter = arbiter or RuleArbiter()
    decision = None
    with timer.step("arbiter"):
        for attempt in range(1, max_arbiter_attempts + 1):
            candidate = arbiter.decide(store.model_copy(deep=True))
            problems = check_decision(candidate, store)
            if not problems:
                decision = candidate
                break
            store.errors.append(StepError(
                step=f"arbiter(attempt {attempt})", state=ErrorState.CITATION_INVALID,
                detail="; ".join(problems)))
    if decision is None:
        return stop("the arbiter output was rejected by the citation validator "
                    "(citation_invalid).")
    decision.errors = [f"{e.state.value} [{e.step}]: {e.detail}" for e in store.errors]

    # 9. letter -------------------------------------------------------------------------
    with timer.step("letter"):
        letter = draft_letter(decision, lang)
    return RunResult(claim_id, store, decision, letter, timer.timings)
