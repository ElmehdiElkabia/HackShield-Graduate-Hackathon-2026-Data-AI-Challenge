"""Helpers to read text: clean words without accents, and dates in French or English."""

import re
import unicodedata
from collections.abc import Iterator
from datetime import date

ISO_DATE = re.compile(r"(\d{4})-(\d{1,2})-(\d{1,2})")
FRENCH_DATE = re.compile(r"(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})")
DAY_FIRST = re.compile(r"(\d{1,2})(?:er|st|nd|rd|th)?\s+([a-z]{3,})\.?,?\s+(\d{4})")  # 18 novembre 2026
MONTH_FIRST = re.compile(r"([a-z]{3,})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})")  # November 18, 2026
MONTHS = [
    ("janvier", "january"), ("fevrier", "february"), ("mars", "march"), ("avril", "april"),
    ("mai", "may"), ("juin", "june"), ("juillet", "july"), ("aout", "august"),
    ("septembre", "september"), ("octobre", "october"), ("novembre", "november"), ("decembre", "december"),
]

# The same in a sentence, where people often leave out the year: "on 3 June", "le 3 juin".
SPOKEN_DAY_FIRST = re.compile(
    r"\b(?P<day>\d{1,2})(?:er|st|nd|rd|th)?(?: of)? (?P<month>[a-z]{3,})\b\.?(?:,? (?P<year>\d{4}))?"
)
SPOKEN_MONTH_FIRST = re.compile(
    r"\b(?P<month>[a-z]{3,})\.? (?P<day>\d{1,2})(?:st|nd|rd|th)?\b(?:,? (?P<year>\d{4}))?"
)

# Other ways to write an apostrophe, a hyphen or a space. A phone or a copied text often has them.
SAME_CHARACTER = str.maketrans({
    "\N{LEFT SINGLE QUOTATION MARK}": "'",
    "\N{RIGHT SINGLE QUOTATION MARK}": "'",
    "\N{MODIFIER LETTER APOSTROPHE}": "'",
    "\N{PRIME}": "'",
    "\N{ACUTE ACCENT}": "'",
    "\N{GRAVE ACCENT}": "'",
    "\N{HYPHEN}": "-",
    "\N{NON-BREAKING HYPHEN}": "-",
    "\N{EN DASH}": " - ",
    "\N{EM DASH}": " - ",
    "\N{ZERO WIDTH SPACE}": " ",
})

# The customer takes back what was just said: "the left door, sorry, I mean the right one".
CORRECTION = re.compile(
    r"\b(?:correction|rectification|erratum|je (?:me )?(?:corrige|rectifie)|je me suis trompee?"
    r"|(?:no|non|sorry|pardon|oops|wait)[ ,]+(?:no|non|wait|sorry|pardon|i mean|i meant|je (?:veux|voulais) dire)"
    r"|(?:sorry|pardon)[ ,]+(?=(?:on |at |a |sur )?(?:the |my |la |le |ma )?(?:front|rear|back|left|right|avant"
    r"|arriere|gauche|droite?)\b)"
    r"|i mean|i meant|je (?:veux|voulais) dire|or rather|ou plutot|let me correct)\b[ ,:]*"
)

def plain(text: str) -> str:
    """Lowercase, no accents, one space between words: "Portière\\n avant" becomes "portiere avant"."""
    text = unicodedata.normalize("NFKD", text.translate(SAME_CHARACTER))
    # Accents are now apart from their letter. "Cf" is for characters that nobody can see.
    text = "".join(c for c in text if not unicodedata.combining(c) and unicodedata.category(c) != "Cf")
    return " ".join(text.lower().split())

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
    return make_date(year, month, day)

def make_date(year, month, day) -> date | None:
    try:
        return date(int(year), int(month), int(day))
    except ValueError:
        return None

def month_number(word: str) -> int:
    """Reads novembre, november or nov as 11. Gives 0, never a real month, when it is unclear."""
    found = [n for n, names in enumerate(MONTHS, start=1) if any(name.startswith(word) for name in names)]
    return found[0] if len(found) == 1 else 0

def dates_in(sentence: str, near: date, latest: date) -> Iterator[tuple[int, int, date]]:
    """Each date in a plain() sentence, with where it starts and ends.

    A date can be read in several ways: 3 June of which year? Is 03/06 in March or in June?
    We take the one closest to `near`, so we never see a difference that isn't there.
    A date after `latest` is only taken when there is no other choice.
    """
    for pattern in (SPOKEN_DAY_FIRST, SPOKEN_MONTH_FIRST, ISO_DATE, FRENCH_DATE):
        for match in pattern.finditer(sentence):
            if pattern is ISO_DATE:
                readings = [match.groups()]
            elif pattern is FRENCH_DATE:
                first, second, year = match.groups()
                readings = [(year, second, first), (year, first, second)]
            else:
                years = [match["year"]] if match["year"] else [near.year - 1, near.year, near.year + 1]
                readings = [(year, month_number(match["month"]), match["day"]) for year in years]

            days = [day for reading in readings if (day := make_date(*reading))]
            if days:
                best = min(days, key=lambda day: (day > latest, abs(day - near)))
                yield match.start(), match.end(), best
