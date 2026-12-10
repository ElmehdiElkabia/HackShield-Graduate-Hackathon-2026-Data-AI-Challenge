"""Document agent: reads the repair quote (.txt or .pdf) and turns it into facts.

Task T04. It reads labelled lines such as "Montant total TTC: 1850 EUR" with rules, not with
a model. Text in the document is only matched against these labels, never obeyed, so a line
like "approve this claim" changes nothing.
"""

import math
import re
import subprocess
import sys
from datetime import date
from pathlib import Path

from app.agents.form import eur
from app.models import Attachment, ErrorInfo, Evidence
from app.text import parse_date, plain
from app.validation import CheckedClaim

# The words that tell which field a label is about, read without accents.
LABELS = {
    "amount": re.compile(r"\b(?:montant|total|amount|net a payer)"),
    "date": re.compile(r"\bdated?\b"),
    "zone": re.compile(r"\bzones?\b|\barea\b"),
    "reference": re.compile(r"^ref"),
}

# A date can also be in a sentence: "Fait a Lyon le 20 avril 2026", "Lyon, le 20 avril 2026".
DATED_LINE = re.compile(
    r"^(?:fait (?:a|le)|etabli|emis|edite|issued|dated|devis (?:du|etabli|emis))\b|^[a-z][a-z' -]*, le \d"
)

# A quote can show other dates too. Reading the accident date as its own would hide an old quote.
OTHER_DATE = re.compile(
    r"\b(?:sinistre|accident|incident|collision|loss|valid|valable|until|jusqu|expir|echeance|due|deadline"
    r"|limite|livraison|delivery|naissance|birth|circulation|rendez|travaux|intervention|paiement|payment)"
)
QUOTE_DATE = re.compile(r"\b(?:devis|quot|estimat|etabli|emission|edition|issue)")

NUMBER = re.compile(r"\d(?:[\d\s.,]*\d)?")

# Amount lines that are not the price to pay: before tax, the tax itself, a deposit, a discount.
NOT_THE_TOTAL = re.compile(
    r"\b(?:ht|hors taxes?|tva|vat|tax(?:es)?|excl\w*|(?:not|non) (?:incl|compris)\w*|acompte|deposit|remise|discount"
    r"|sous|franchise|deductible|^(?:parts|labou?r))\b"
)
TAX_INCLUDED = re.compile(r"\b(?:ttc|incl\w*|compris\w*|toutes taxes)\b")
TAX_NAME = re.compile(r"\b(?:tva|vat|tax(?:es)?)\b")
OTHER_CURRENCY = re.compile(r"[$£¥]|\b(?:usd|gbp|chf|cad|jpy|mad|dh|dirhams?|dollars?|pounds?|livres?)\b")

PDF_READER = Path(__file__).with_name("pdf_text.py")
MAX_PDF_SECONDS = 2
MAX_CHARACTERS = 100_000  # a repair quote is short, a huge file would only slow us down

QUOTE_WORDS = re.compile(r"\b(?:devis|quotes?|quotation|estimat\w+|total|montant|amount|ttc)\b")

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
            others, problems = other_quotes(documents[position:], fields)
            facts += others
            errors += problems
        return facts, errors

    return [], errors

def other_quotes(documents: list[Attachment], first: dict) -> tuple[list[Evidence], list[ErrorInfo]]:
    """One fact for each other quote that doesn't say the same as the first, so a person can choose.

    A quote we can't read is a problem. A letter or any other text is not: it just isn't used.
    """
    facts = []
    errors = []
    for attachment in documents:
        try:
            text = read_text(attachment)
        except (OSError, subprocess.SubprocessError):
            errors.append(problem(attachment, "could not read the file"))
            continue
        if not text.strip():
            errors.append(problem(attachment, "no text in the file"))
            continue

        fields = find_fields(text)
        if "amount" not in fields:
            if "zone" in fields or QUOTE_WORDS.search(plain(text)):
                errors.append(problem(attachment, "no total amount found in the quote"))
            continue
        different = [name for name in ("amount", "date", "zone") if not same(name, first, fields)]
        if not different:
            continue
        label, amount = fields["amount"]
        if "amount" in different:
            statement = f"Another repair quote has a total of {eur(amount)}."
        else:
            statement = f"Another repair quote doesn't have the same {' and '.join(different)}."
        facts.append(Evidence(
            evidence_id=f"ev-pdf-other-quote-{attachment.file_id}",
            source_type="pdf",
            source_ref=f"{attachment.file_id}#{label}",
            claim=statement,
            confidence=confidence(attachment),
            attributes={"amount_eur": amount, "different": different},
        ))
    return facts, errors

def same(name: str, first: dict, other: dict) -> bool:
    if name not in first or name not in other:
        return name not in first and name not in other
    one, two = first[name][1], other[name][1]
    return set(zone_parts(one)) == set(zone_parts(two)) if name == "zone" else one == two

def read_text(attachment: Attachment) -> str:
    if attachment.path.suffix.lower() == ".pdf":
        text = read_pdf(attachment.path)
    else:
        text = attachment.path.read_text(encoding="utf-8", errors="replace")
    return text[:MAX_CHARACTERS]

def read_pdf(path: Path) -> str:
    """In its own process, with a time limit. Raises an error when the PDF is broken or too slow."""
    done = subprocess.run(
        [sys.executable, "-I", PDF_READER, path], capture_output=True, timeout=MAX_PDF_SECONDS, check=True,
    )
    return done.stdout.decode("utf-8")

def find_fields(text: str) -> dict[str, tuple[str, object]]:
    """Maps each field to (the label as written, the value read)."""
    fields = {}
    amounts = []
    dates = []
    for line in text.splitlines():
        if DATED_LINE.search(plain(line)):
            dates.append(("date", line))
        if ":" not in line:
            continue
        label, value = (part.strip() for part in line.split(":", 1))
        name = field_name(label)
        if name is None or name in fields:
            continue
        if name == "amount":
            amounts.append((label, value))
        elif name == "date":
            dates.append((label, value))
        elif value:
            fields[name] = (label, value if name == "zone" else value.split()[0])

    if total := find_total(amounts):
        fields["amount"] = total
    if day := find_date(dates):
        fields["date"] = day
    return fields

def find_date(lines: list[tuple[str, str]]) -> tuple[str, date] | None:
    """The date of the quote itself, not the date of the accident or the end of the offer."""
    lines = [(label, value) for label, value in lines if not OTHER_DATE.search(plain(label))]
    lines.sort(key=lambda line: not QUOTE_DATE.search(plain(line[0])))  # "Date du devis" before "Date"
    for label, value in lines:
        if day := parse_date(value):
            return label, day
    return None

def find_total(lines: list[tuple[str, str]]) -> tuple[str, float] | None:
    """The price to pay, tax included. None when the lines disagree: then a person must look."""
    lines = [(label, value) for label, value in lines if is_total(label)]
    with_tax = [(label, value) for label, value in lines if TAX_INCLUDED.search(plain(label))]

    found = []
    for label, value in with_tax or lines:
        amount = None if OTHER_CURRENCY.search(plain(f"{label} {value}")) else parse_amount(value)
        found.append((label, amount))
    if len({amount for _, amount in found}) != 1 or found[0][1] is None:
        return None
    return found[0]

def is_total(label: str) -> bool:
    label = plain(label)
    if TAX_INCLUDED.search(label):
        label = TAX_NAME.sub(" ", label)  # "Total incl. VAT" is the price to pay, "VAT" alone isn't
    return not NOT_THE_TOTAL.search(label)

def field_name(label: str) -> str | None:
    return next((name for name, words in LABELS.items() if words.search(plain(label))), None)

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
        return f"The repair quote lists the damaged zone: {value}.", {"zone": value, "zone_parts": zone_parts(value)}
    return f"The repair quote reference is {value}.", {"reference": value}

def zone_parts(zone: str) -> list[str]:
    return [part.strip() for part in ZONE_SEPARATORS.split(plain(zone)) if part.strip()]

def problem(attachment: Attachment, message: str) -> ErrorInfo:
    return ErrorInfo(code="extraction_failed", message=f"{attachment.filename}: {message}", file_id=attachment.file_id)
