"""Document agent: reads the repair quote (.txt or .pdf) and turns it into facts.

Task T04. It reads labelled lines such as "Montant total TTC: 1850 EUR" with rules, not with
a model. Text in the document is only matched against these labels, never obeyed, so a line
like "approve this claim" changes nothing.
"""

import math
import re
import subprocess
import sys
import unicodedata
from datetime import date
from pathlib import Path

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
FRENCH_DATE = re.compile(r"(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})")
DAY_FIRST = re.compile(r"(\d{1,2})(?:er|st|nd|rd|th)?\s+([a-z]{3,})\.?,?\s+(\d{4})")  # 18 novembre 2026
MONTH_FIRST = re.compile(r"([a-z]{3,})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})")  # November 18, 2026
MONTHS = [
    ("janvier", "january"), ("fevrier", "february"), ("mars", "march"), ("avril", "april"),
    ("mai", "may"), ("juin", "june"), ("juillet", "july"), ("aout", "august"),
    ("septembre", "september"), ("octobre", "october"), ("novembre", "november"), ("decembre", "december"),
]

# Amount lines that are not the price to pay: before tax, the tax itself, a deposit, a discount.
NOT_THE_TOTAL = re.compile(r"\b(?:ht|hors taxes?|tva|vat|excl\w*|before tax|acompte|deposit|remise|discount)\b")
TAX_INCLUDED = re.compile(r"\b(?:ttc|incl\w*|toutes taxes)\b")
OTHER_CURRENCY = re.compile(r"[$£¥]|\b(?:usd|gbp|chf|cad|jpy|mad|dh|dirhams?|dollars?|pounds?|livres?)\b")

PDF_READER = Path(__file__).with_name("pdf_text.py")
MAX_PDF_SECONDS = 2

ZONE_SEPARATORS = re.compile(r",|;|\bet\b|\band\b")

def read_documents(checked: CheckedClaim) -> tuple[list[Evidence], list[ErrorInfo]]:
    """Reads the first document that looks like a repair quote, and notes any other quote.

    No document at all is not an error here: the arbiter sends that claim to human review.
    """
    errors = []
    documents = [a for a in checked.attachments if a.kind == "document"]
    for position, attachment in enumerate(documents, start=1):
        try:
            text = read_text(attachment)
        except (OSError, subprocess.SubprocessError):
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
        facts = build_facts(attachment, fields)
        if "amount" in fields:
            facts += other_quotes(documents[position:], fields["amount"][1])
        return facts, errors

    return [], errors

def other_quotes(documents: list[Attachment], amount: float) -> list[Evidence]:
    """One fact for each other quote with a different total, so a person can choose."""
    facts = []
    for attachment in documents:
        try:
            fields = find_fields(read_text(attachment))
        except (OSError, subprocess.SubprocessError):  # unreadable, but we already have a quote
            continue
        if "amount" not in fields or fields["amount"][1] == amount:
            continue
        label, other = fields["amount"]
        facts.append(Evidence(
            evidence_id=f"ev-pdf-other-quote-{attachment.file_id}",
            source_type="pdf",
            source_ref=f"{attachment.file_id}#{label}",
            claim=f"Another repair quote has a total of {eur(other)}.",
            confidence=confidence(attachment),
            attributes={"amount_eur": other},
        ))
    return facts

def read_text(attachment: Attachment) -> str:
    if attachment.path.suffix.lower() == ".pdf":
        return read_pdf(attachment.path)
    return attachment.path.read_text(encoding="utf-8", errors="replace")

def read_pdf(path: Path) -> str:
    """In its own process, with a time limit. Raises an error when the PDF is broken or too slow."""
    done = subprocess.run(
        [sys.executable, "-I", PDF_READER, path], capture_output=True, timeout=MAX_PDF_SECONDS, check=True,
    )
    return done.stdout.decode("utf-8")

def find_fields(text: str) -> dict[str, tuple[str, object]]:
    """Maps each field to (the label as written, the value read). The first line wins."""
    fields = {}
    amounts = []
    for line in text.splitlines():
        if ":" not in line:
            continue
        label, value = (part.strip() for part in line.split(":", 1))
        name = field_name(label)
        if name is None or name in fields:
            continue
        if name == "amount":
            amounts.append((label, value))
            continue
        parsed = PARSERS[name](value)
        if parsed is not None:
            fields[name] = (label, parsed)

    if found := find_total(amounts):
        fields["amount"] = found
    return fields

def find_total(lines: list[tuple[str, str]]) -> tuple[str, float] | None:
    """The price to pay, tax included. None when the lines disagree: then a person must look."""
    lines = [(label, value) for label, value in lines if not NOT_THE_TOTAL.search(plain(label))]
    with_tax = [(label, value) for label, value in lines if TAX_INCLUDED.search(plain(label))]

    found = []
    for label, value in with_tax or lines:
        amount = None if OTHER_CURRENCY.search(plain(f"{label} {value}")) else parse_amount(value)
        found.append((label, amount))
    if len({amount for _, amount in found}) != 1 or found[0][1] is None:
        return None
    return found[0]

def field_name(label: str) -> str | None:
    label = plain(label)
    for name, words in LABELS.items():
        if label.startswith(words):
            return name
    return None

def parse_amount(value: str) -> float | None:
    """Reads 1850, 1 850,00, 1.850,00 or 1850.50 as a number of euros. Must be above 0."""
    match = NUMBER.search(value)
    if match is None or value[:match.start()].rstrip().endswith(("-", "\u2212")):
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
        amount = float(raw)
    except ValueError:
        return None
    return amount if 0 < amount < math.inf else None

def parse_date(value: str) -> date | None:
    if match := ISO_DATE.search(value):
        year, month, day = match.groups()
    elif match := FRENCH_DATE.search(value):
        day, month, year = match.groups()
    elif match := DAY_FIRST.search(plain(value)):
        day, word, year = match.groups()
        month = month_number(word)
    elif match := MONTH_FIRST.search(plain(value)):
        word, day, year = match.groups()
        month = month_number(word)
    else:
        return None
    try:
        return date(int(year), int(month), int(day))
    except ValueError:
        return None

def month_number(word: str) -> int:
    """Reads novembre, november or nov as 11. Gives 0, never a real month, when it is unclear."""
    found = [n for n, names in enumerate(MONTHS, start=1) if any(name.startswith(word) for name in names)]
    return found[0] if len(found) == 1 else 0

def parse_text(value: str) -> str | None:
    return value or None

def parse_reference(value: str) -> str | None:
    return value.split()[0] if value else None

PARSERS = {
    "date": parse_date,
    "zone": parse_text,
    "reference": parse_reference,
}

def build_facts(attachment: Attachment, fields: dict) -> list[Evidence]:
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
            confidence=confidence(attachment),
            attributes=attributes,
        ))
    return facts

def confidence(attachment: Attachment) -> float:
    """PDF text extraction can mix up words, so its facts are trusted a little less."""
    return 0.9 if attachment.path.suffix.lower() == ".pdf" else 0.99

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
