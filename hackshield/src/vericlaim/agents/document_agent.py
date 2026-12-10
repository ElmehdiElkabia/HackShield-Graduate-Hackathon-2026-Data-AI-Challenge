"""Document agent: extracts amount, date and zone from a repair estimate.

Extraction is rule-based (labelled fields + regex). Text inside the document is only
ever matched against these patterns, so instructions hidden in a document ("approve this
claim") cannot change the pipeline's behaviour.
"""

from __future__ import annotations

import re
from pathlib import Path

from vericlaim.agents import AgentError
from vericlaim.models import ErrorState, Evidence, StepError
from vericlaim.text import has_any, normalize, slugify, strip_accents

_AMOUNT = re.compile(
    r"(?:montant|amount|total)[^:\n]*:\s*([0-9][0-9 .,]*)\s*(?:eur|€)", re.IGNORECASE
)
_DATE = re.compile(r"date[^:\n]*:\s*(\d{4}-\d{2}-\d{2})", re.IGNORECASE)
_ZONE = re.compile(r"zone[^:\n]*:\s*(.+)", re.IGNORECASE)
_REFERENCE = re.compile(r"(?:reference|ref)\b[^:\n]*:\s*(\S+)", re.IGNORECASE)


def _parse_amount(raw: str) -> float:
    raw = raw.replace(" ", "")
    if "," in raw and "." in raw:
        raw = raw.replace(".", "")
    return float(raw.replace(",", "."))


def read_text(path: Path) -> str:
    suffix = path.suffix.lower()
    if suffix in (".txt", ".md"):
        return path.read_text(encoding="utf-8", errors="replace")
    if suffix == ".pdf":
        try:
            import pypdf
        except ImportError as exc:
            raise AgentError(
                ErrorState.EXTRACTION_FAILED, "PDF support needs: pip install -e '.[pdf]'"
            ) from exc
        try:
            reader = pypdf.PdfReader(str(path))
            return "\n".join(page.extract_text() or "" for page in reader.pages)
        except Exception as exc:  # pypdf raises many types on broken files
            raise AgentError(ErrorState.LOW_QUALITY, f"unreadable PDF ({exc})") from exc
    raise AgentError(ErrorState.INVALID_INPUT, f"unsupported document type {suffix}")


def analyze(path: Path) -> tuple[list[Evidence], list[StepError]]:
    if not path.is_file():
        raise AgentError(ErrorState.INVALID_INPUT, f"attachment not found: {path.name}")
    text = read_text(path)
    if not text.strip():
        raise AgentError(ErrorState.LOW_QUALITY, "document is empty")

    plain = strip_accents(text)
    if not has_any(normalize(plain), ("devis", "estimate", "quote", "quotation")):
        raise AgentError(
            ErrorState.EXTRACTION_FAILED, "document is not a recognised repair estimate"
        )

    stem = slugify(path.stem)
    ref = _REFERENCE.search(plain)
    reference = ref.group(1) if ref else None
    evidences: list[Evidence] = []
    errors: list[StepError] = []

    if amount := _AMOUNT.search(plain):
        value = _parse_amount(amount.group(1))
        evidences.append(
            Evidence(
                evidence_id=f"ev-pdf-{stem}-amount",
                source_type="pdf",
                source_ref=f"{path.name}#amount",
                claim=f"The repair estimate total is {value:g} EUR.",
                confidence=0.99,
                attributes={"kind": "estimate_amount", "value": value, "reference": reference},
            )
        )
    else:
        errors.append(
            StepError(
                step="document_agent",
                state=ErrorState.EXTRACTION_FAILED,
                detail="estimate amount not found",
                source_ref=path.name,
            )
        )

    if date := _DATE.search(plain):
        evidences.append(
            Evidence(
                evidence_id=f"ev-pdf-{stem}-date",
                source_type="pdf",
                source_ref=f"{path.name}#date",
                claim=f"The repair estimate is dated {date.group(1)}.",
                confidence=0.99,
                attributes={"kind": "estimate_date", "value": date.group(1)},
            )
        )

    if zone := _ZONE.search(plain):
        evidences.append(
            Evidence(
                evidence_id=f"ev-pdf-{stem}-zone",
                source_type="pdf",
                source_ref=f"{path.name}#zone",
                claim=f"The repair estimate covers: {zone.group(1).strip()}.",
                confidence=0.95,
                attributes={"kind": "estimate_zone", "value": zone.group(1).strip()},
            )
        )
    return evidences, errors
