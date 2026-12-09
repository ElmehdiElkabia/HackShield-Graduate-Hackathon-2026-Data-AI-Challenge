"""Document agent: reads the repair quote (.txt or .pdf) and turns it into facts.

Task T04. It reads labelled lines such as "Montant total TTC: 1850 EUR" with rules, not with
a model. Text in the document is only matched against these labels, never obeyed, so a line
like "approve this claim" changes nothing.
"""

import re
import unicodedata
from datetime import date

from pypdf import PdfReader

from app.agents.form import eur
from app.models import Attachment, ErrorInfo, Evidence
from app.validation import CheckedClaim

# A line belongs to a field when its label starts with one of these words.
LABELS = {
    "amount": ("montant", "total", "amount"),
    "date": ("date",),
    "zone": ("zone",),
    "reference": ("reference", "ref"),
}

NUMBER = re.compile(r"\d(?:[\d\s.,]*\d)?")
ISO_DATE = re.compile(r"(\d{4})-(\d{1,2})-(\d{1,2})")
FRENCH_DATE = re.compile(r"(\d{1,2})/(\d{1,2})/(\d{4})")
ZONE_SEPARATORS = re.compile(r",|;|\bet\b|\band\b")

def read_documents(checked: CheckedClaim) -> tuple[list[Evidence], list[ErrorInfo]]:
    """Reads the first document that looks like a repair quote.

    No document at all is not an error here: the arbiter sends that claim to human review.
    """
    errors = []
    for attachment in checked.attachments:
        if attachment.kind != "document":
            continue

        try:
            text = read_text(attachment)
        except Exception:  # pypdf raises many different errors on broken files
            errors.append(problem(attachment, "could not read the file"))
            continue
        if not text.strip():
            errors.append(problem(attachment, "no text in the file"))
            continue

        fields = find_fields(text)
        if not fields:
            errors.append(problem(attachment, "no quote fields found (amount, date, zone)"))
            continue
        if "amount" not in fields:
            errors.append(problem(attachment, "no total amount found in the quote"))
        return build_facts(attachment, fields), errors

    return [], errors

def read_text(attachment: Attachment) -> str:
    if attachment.path.suffix.lower() == ".pdf":
        reader = PdfReader(attachment.path)
        return "\n".join(page.extract_text() or "" for page in reader.pages)
    return attachment.path.read_text(encoding="utf-8", errors="replace")

def find_fields(text: str) -> dict[str, tuple[str, object]]:
    """Maps each field to (the label as written, the value read). The first line wins."""
    fields = {}
    for line in text.splitlines():
        if ":" not in line:
            continue
        label, value = (part.strip() for part in line.split(":", 1))
        name = field_name(label)
        if name is None or name in fields:
            continue
        parsed = PARSERS[name](value)
        if parsed is not None:
            fields[name] = (label, parsed)
    return fields

def field_name(label: str) -> str | None:
    label = plain(label)
    for name, words in LABELS.items():
        if label.startswith(words):
            return name
    return None

def parse_amount(value: str) -> float | None:
    """Reads 1850, 1 850,00, 1.850,00 or 1850.50 as a number of euros."""
    match = NUMBER.search(value)
    if match is None:
        return None
    raw = re.sub(r"\s", "", match.group())
    if "," in raw and "." in raw:
        decimal = "," if raw.rfind(",") > raw.rfind(".") else "."
        thousands = "." if decimal == "," else ","
        raw = raw.replace(thousands, "").replace(decimal, ".")
    elif "," in raw or "." in raw:
        separator = "," if "," in raw else "."
        whole, _, last = raw.rpartition(separator)
        if len(last) == 3:  # 1.850 or 1,850: a thousands separator
            raw = raw.replace(separator, "")
        else:
            raw = whole.replace(separator, "") + "." + last
    try:
        return float(raw)
    except ValueError:
        return None

def parse_date(value: str) -> date | None:
    if match := ISO_DATE.search(value):
        year, month, day = match.groups()
    elif match := FRENCH_DATE.search(value):
        day, month, year = match.groups()
    else:
        return None
    try:
        return date(int(year), int(month), int(day))
    except ValueError:
        return None

def parse_text(value: str) -> str | None:
    return value or None

def parse_reference(value: str) -> str | None:
    return value.split()[0] if value else None

PARSERS = {
    "amount": parse_amount,
    "date": parse_date,
    "zone": parse_text,
    "reference": parse_reference,
}

def build_facts(attachment: Attachment, fields: dict) -> list[Evidence]:
    # PDF text extraction can mix up words, so its facts are trusted a little less.
    confidence = 0.9 if attachment.path.suffix.lower() == ".pdf" else 0.99
    facts = []
    for name in LABELS:
        if name not in fields:
            continue
        label, value = fields[name]
        statement, attributes = describe(name, value)
        facts.append(Evidence(
            evidence_id=f"ev-pdf-estimate-{name}",
            source_type="pdf",
            source_ref=f"{attachment.file_id}#{label}",
            claim=statement,
            confidence=confidence,
            attributes=attributes,
        ))
    return facts

def describe(name: str, value) -> tuple[str, dict]:
    if name == "amount":
        return f"The repair quote total is {eur(value)}.", {"amount_eur": value}
    if name == "date":
        return f"The repair quote is dated {value}.", {"estimate_date": value.isoformat()}
    if name == "zone":
        parts = [p.strip() for p in ZONE_SEPARATORS.split(plain(value)) if p.strip()]
        return f"The repair quote lists the damaged zone: {value}.", {"zone": value, "zone_parts": parts}
    return f"The repair quote reference is {value}.", {"reference": value}

def plain(text: str) -> str:
    """Lowercase, without accents: "Portière" becomes "portiere"."""
    text = unicodedata.normalize("NFKD", text)
    return "".join(c for c in text if not unicodedata.combining(c)).lower().strip()

def problem(attachment: Attachment, message: str) -> ErrorInfo:
    return ErrorInfo(code="extraction_failed", message=f"{attachment.filename}: {message}", file_id=attachment.file_id)
