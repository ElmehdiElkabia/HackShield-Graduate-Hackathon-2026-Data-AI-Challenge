"""Typed data contracts.

``EvidenceStore`` mirrors ``contracts/evidence-store.schema.json``. The schema does not
forbid extra properties, so we add a few documented ones (``fraud.risk``,
``fraud.assessed``, ``consistency.details``, ``errors``). The pipeline validates every
store against the official JSON schema before the arbiter runs.
"""

from __future__ import annotations

import datetime as dt
from enum import Enum
from typing import Any, Literal

from pydantic import BaseModel, Field


class ErrorState(str, Enum):
    INVALID_INPUT = "invalid_input"
    LOW_QUALITY = "low_quality"
    EXTRACTION_FAILED = "extraction_failed"
    CITATION_INVALID = "citation_invalid"
    NEEDS_HUMAN_REVIEW = "needs_human_review"
    INVALID_OUTPUT = "invalid_output"


# --------------------------------------------------------------------------- inputs


class Incident(BaseModel):
    date: dt.date
    type: str = Field(min_length=1)
    description: str = Field(min_length=1)
    type_inferred: bool = False


class Claim(BaseModel):
    claim_id: str = Field(min_length=1)
    policy_id: str = Field(min_length=1)
    incident: Incident
    estimated_amount_eur: float = Field(ge=0)
    attachments: list[str] = Field(default_factory=list)
    reported_by: str = "policyholder"


class Policy(BaseModel):
    policy_id: str
    product: str = "unknown"
    effective_from: dt.date | None = None
    effective_to: dt.date | None = None
    coverage: list[str]
    deductible_eur: float = Field(ge=0)


class Clause(BaseModel):
    clause_id: str  # e.g. "C-01"
    title: str
    text: str


# --------------------------------------------------------------------- EvidenceStore

SourceType = Literal["form", "image", "pdf", "audio", "contract"]


class Evidence(BaseModel):
    evidence_id: str = Field(pattern=r"^ev-[a-z0-9-]+$")
    source_type: SourceType
    source_ref: str = ""
    claim: str
    confidence: float = Field(ge=0, le=1)
    attributes: dict[str, Any] = Field(default_factory=dict)

    @property
    def kind(self) -> str | None:
        return self.attributes.get("kind")

    @property
    def value(self) -> Any:
        return self.attributes.get("value")


class Issue(BaseModel):
    code: str
    message: str
    evidence_ids: list[str] = Field(default_factory=list)
    value: float | None = None  # e.g. the relative gap for amount_mismatch


class Fraud(BaseModel):
    score: float = Field(ge=0, le=1)
    signals: list[str] = Field(default_factory=list)
    risk: Literal["low", "medium", "high", "unknown"] = "unknown"
    assessed: Literal["full", "partial", "not_applicable", "pending"] = "pending"
    signal_codes: list[str] = Field(default_factory=list)
    evidence_ids: list[str] = Field(default_factory=list)


class Consistency(BaseModel):
    status: Literal["consistent", "ambiguous", "inconsistent"] = "consistent"
    issues: list[str] = Field(default_factory=list)
    details: list[Issue] = Field(default_factory=list)


class StepError(BaseModel):
    step: str
    state: ErrorState
    detail: str
    source_ref: str = ""


class EvidenceStore(BaseModel):
    claim_id: str
    domain: Literal["auto"] = "auto"
    evidences: list[Evidence] = Field(default_factory=list)
    fraud: Fraud = Field(default_factory=lambda: Fraud(score=0.0))
    consistency: Consistency = Field(default_factory=Consistency)
    errors: list[StepError] = Field(default_factory=list)

    def add(self, evidence: Evidence) -> None:
        if evidence.evidence_id in self.ids():
            raise ValueError(f"duplicate evidence_id: {evidence.evidence_id}")
        self.evidences.append(evidence)

    def ids(self) -> set[str]:
        return {e.evidence_id for e in self.evidences}

    def get(self, evidence_id: str) -> Evidence | None:
        return next((e for e in self.evidences if e.evidence_id == evidence_id), None)

    def of_kind(self, kind: str) -> list[Evidence]:
        return [e for e in self.evidences if e.kind == kind]

    def first(self, kind: str) -> Evidence | None:
        found = self.of_kind(kind)
        return found[0] if found else None

    def clause_ids(self) -> set[str]:
        return {e.attributes["clause_id"] for e in self.of_kind("clause")}

    def clause_evidence(self, clause_id: str) -> Evidence | None:
        return next(
            (e for e in self.of_kind("clause") if e.attributes["clause_id"] == clause_id), None
        )


# --------------------------------------------------------------------------- output


class Reason(BaseModel):
    """One statement of the arbiter. Every statement must cite at least one id."""

    statement: str
    citations: list[str]


class Decision(BaseModel):
    claim_id: str
    decision: Literal["covered", "not_covered", "undetermined"]
    route: Literal["automatic", "human_review", "fraud_review"]
    fraud_score: float
    fraud_risk: str
    fraud_signals: list[str] = Field(default_factory=list)
    eligible_amount_eur: float | None = None
    citations: list[str] = Field(default_factory=list)
    confidence: float = 0.0
    needs_human_review: bool = True
    explanation: str = ""
    reasons: list[Reason] = Field(default_factory=list)
    amounts: dict[str, float] = Field(default_factory=dict)
    errors: list[str] = Field(default_factory=list)
    produced_by: str = "rule-arbiter"
