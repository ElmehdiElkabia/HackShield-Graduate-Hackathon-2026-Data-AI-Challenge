"""Data shapes for VeriClaim: the claim, the policy, the evidence and the decision.

Task T02. EvidenceStore follows the kit schema (contracts/evidence-store.schema.json),
and schema_errors() checks a store against that file.
"""

from __future__ import annotations

import datetime as dt
import json
from functools import cache
from pathlib import Path
from typing import Annotated, Any, Literal

from jsonschema import Draft202012Validator
from pydantic import BaseModel, Field, StringConstraints, computed_field, model_serializer, model_validator

from app.config import REPO_ROOT

SCHEMA_PATH = REPO_ROOT / "contracts" / "evidence-store.schema.json"

# An evidence ID: "ev-" then lowercase letters, digits and dashes (rule from the kit schema).
EvidenceId = Annotated[str, StringConstraints(pattern=r"^ev-[a-z0-9-]+$")]

SourceType = Literal["form", "image", "pdf", "audio", "contract"]
DecisionValue = Literal["covered", "not_covered", "undetermined"]
Route = Literal["automatic", "human_review", "fraud_review"]
FraudRisk = Literal["low", "medium", "high", "unknown"]
ErrorCode = Literal[
    "invalid_input",
    "low_quality",
    "extraction_failed",
    "citation_invalid",
    "internal_error",
    "job_not_found",
    "no_speech",
    "audio_too_long",
    "unsupported_audio",
    "payload_too_large",
]

class Incident(BaseModel):
    date: dt.date
    type: str = Field(min_length=1)  # for example "collision" or "mechanical_failure"
    description: str = Field(default="", max_length=5000)  # about 2 pages

class Claim(BaseModel):
    """A claim, as the kit (claims.json) and the web app send it."""

    claim_id: str = Field(pattern=r"^[A-Za-z0-9_-]{1,50}$")  # it is printed in the letter
    policy_id: str = Field(min_length=1)
    incident: Incident
    estimated_amount_eur: float | None = Field(default=None, ge=0, allow_inf_nan=False)
    attachments: list[str] = Field(default_factory=list)
    reported_by: str = "policyholder"

class HeardIncident(BaseModel):
    date: dt.date | None = None
    type: str | None = None
    description: str | None = None

class HeardClaim(BaseModel):
    """What the voice agent found in a recording. A field that was not said stays empty."""

    policy_id: str | None = None
    incident: HeardIncident
    estimated_amount_eur: float | None = None
    reported_by: str | None = None

class VoiceAnswer(BaseModel):
    """The answer of POST /claims/extract-audio, as agreed in docs/AI_INTEGRATION.md."""

    transcript: str
    language: str
    extracted_claim: HeardClaim
    missing_fields: list[str]
    warnings: list[str]
    timings_ms: dict[str, float]
    produced_by: str = "agents-whisper-small"

class Policy(BaseModel):
    """An insurance policy, as in policies.json. The sample claim's policy has no product and no dates."""

    policy_id: str = Field(min_length=1)
    product: str | None = None
    effective_from: dt.date | None = None
    effective_to: dt.date | None = None
    coverage: list[str]  # for example ["collision_damage", "theft", "glass"]
    deductible_eur: float = Field(ge=0)

class Clause(BaseModel):
    """One contract clause, for example C-02: mechanical failure is excluded."""

    clause_id: str = Field(pattern=r"^C-\d{2}$")
    title: str
    text: str

class Attachment(BaseModel):
    """One file sent with a claim: a photo or a document such as the repair quote."""

    file_id: str  # f1, f2, ... in the order the files were sent
    filename: str
    kind: Literal["image", "document"]
    content_type: str
    size_bytes: int = Field(ge=0)
    path: Path

class Evidence(BaseModel):
    """One fact found by an agent, and where it was found.

    In the kit schema, `claim` means "the statement", not the insurance claim.
    """

    evidence_id: EvidenceId
    source_type: SourceType
    source_ref: str = ""  # the exact place, for example "repair-estimate.txt#total"
    claim: str = Field(min_length=1)
    confidence: float = Field(ge=0, le=1)
    attributes: dict[str, Any] = Field(default_factory=dict)  # raw values, for example {"amount_eur": 1850}

class Signal(BaseModel):
    """One fraud signal: why it fired, how much it weighs and the evidence behind it."""

    code: str  # for example "quote_before_incident"
    weight: float = Field(ge=0, le=1)
    message: str
    evidence_ids: list[EvidenceId] = Field(min_length=1)

class Fraud(BaseModel):
    score: float = Field(default=0.0, ge=0, le=1)  # filled by the fraud step (T08)
    signals: list[str] = Field(default_factory=list)  # the kit schema: one line per signal
    risk: FraudRisk = "unknown"
    details: list[Signal] = Field(default_factory=list)  # the same signals, with their evidence

class Issue(BaseModel):
    """One problem found when the facts are compared with each other."""

    code: str  # for example "quote_before_incident"
    message: str
    evidence_ids: list[EvidenceId] = Field(min_length=1)
    contradiction: bool  # True: a real contradiction (clause C-04). False: only a doubt.

class Consistency(BaseModel):
    status: Literal["consistent", "ambiguous", "inconsistent"] = "consistent"
    issues: list[str] = Field(default_factory=list)  # the kit schema: one line per issue
    details: list[Issue] = Field(default_factory=list)  # the same issues, with the evidence they compare

class EvidenceStore(BaseModel):
    """Every fact about one claim. The arbiter reads only this, never the raw files."""

    claim_id: str = Field(min_length=1)
    domain: Literal["auto"] = "auto"
    evidences: list[Evidence] = Field(default_factory=list)
    fraud: Fraud = Field(default_factory=Fraud)
    consistency: Consistency = Field(default_factory=Consistency)

    @model_validator(mode="after")
    def _ids_are_unique(self) -> EvidenceStore:
        ids = [e.evidence_id for e in self.evidences]
        duplicates = sorted({i for i in ids if ids.count(i) > 1})
        if duplicates:
            raise ValueError(f"duplicate evidence_id: {', '.join(duplicates)}")
        return self

    def add(self, evidence: Evidence) -> None:
        if evidence.evidence_id in self.ids():
            raise ValueError(f"duplicate evidence_id: {evidence.evidence_id}")
        self.evidences.append(evidence)

    def ids(self) -> set[str]:
        return {e.evidence_id for e in self.evidences}

    def get(self, evidence_id: str) -> Evidence | None:
        return next((e for e in self.evidences if e.evidence_id == evidence_id), None)

class CompactModel(BaseModel):
    """Leaves its empty fields out of the JSON."""

    @model_serializer(mode="wrap")
    def _drop_empty(self, handler):
        return {name: value for name, value in handler(self).items() if value is not None}

class ErrorInfo(CompactModel):
    """A problem, for example a blurry photo. Same shape as in the API."""

    code: ErrorCode
    message: str
    field: str | None = None
    file_id: str | None = None

class Assertion(BaseModel):
    """One statement behind a decision, with the evidence that proves it."""

    statement: str = Field(min_length=1)
    evidence_ids: list[EvidenceId] = Field(min_length=1)
    clause_ids: list[str] = Field(default_factory=list)

class Decision(BaseModel):
    """What the arbiter decides for one claim."""

    claim_id: str = Field(min_length=1)
    decision: DecisionValue
    route: Route
    confidence: float = Field(ge=0, le=1)
    eligible_amount_eur: float | None = Field(default=None, ge=0)
    fraud_score: float = Field(ge=0, le=1)
    fraud_risk: FraudRisk
    fraud_signals: list[str] = Field(default_factory=list)
    explanation: str = ""
    assertions: list[Assertion] = Field(default_factory=list)
    errors: list[ErrorInfo] = Field(default_factory=list)
    produced_by: str = "rule-arbiter"

    @computed_field
    @property
    def needs_human_review(self) -> bool:
        return self.route != "automatic"

    @computed_field
    @property
    def citations(self) -> list[str]:
        """Every evidence ID the assertions use, once each, in order."""
        return list(dict.fromkeys(i for a in self.assertions for i in a.evidence_ids))

    @computed_field
    @property
    def cited_clauses(self) -> list[str]:
        """Every contract clause the assertions rely on, once each, in order."""
        return list(dict.fromkeys(c for a in self.assertions for c in a.clause_ids))

    @model_validator(mode="after")
    def _rules(self) -> Decision:
        if (self.decision == "covered") != (self.eligible_amount_eur is not None):
            raise ValueError("eligible_amount_eur is a number when covered, and null otherwise")
        if self.decision == "undetermined" and self.route == "automatic":
            raise ValueError("an undetermined claim must go to a human, not the automatic route")
        return self

class InputFile(BaseModel):
    """What happened to one file sent with the claim."""

    file_id: str
    filename: str
    kind: Literal["image", "document"]
    content_type: str
    size_bytes: int
    status: Literal["used", "low_quality", "unreadable", "ignored"]
    evidence_ids: list[EvidenceId] = Field(default_factory=list)

class Letter(BaseModel):
    language: Literal["en", "fr"] = "en"
    text: str
    needs_human_check: bool = True

class ClaimResult(Decision):
    """The full answer for one claim, in the shape the API sends."""

    inputs: list[InputFile]
    evidence_store: EvidenceStore
    letter: Letter
    timings_ms: dict[str, float]  # "total", then one entry per step that ran

@cache
def _schema_validator() -> Draft202012Validator:
    schema = json.loads(SCHEMA_PATH.read_text(encoding="utf-8"))
    return Draft202012Validator(schema)

def schema_errors(store: EvidenceStore | dict) -> list[str]:
    """Checks a store against the kit's JSON schema. An empty list means it is valid."""
    data = store.model_dump(mode="json") if isinstance(store, EvidenceStore) else store
    return [
        f"{'/'.join(str(p) for p in error.absolute_path) or '(root)'}: {error.message}"
        for error in _schema_validator().iter_errors(data)
    ]
