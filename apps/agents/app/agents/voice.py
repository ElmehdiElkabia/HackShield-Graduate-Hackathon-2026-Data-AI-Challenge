"""The voice agent: reads the claim's fields in what the customer said, in French or English.

It uses rules, not a language model, so it can't invent anything. A field that was not said, or not
clearly, stays empty. A person checks the fields before the claim is saved.
"""

import re
from datetime import date

from app.data import load_policies
from app.impact import IMPACT, impact_in
from app.missing import ABOUT_AN_ACCIDENT, says_nothing
from app.models import HeardClaim, HeardIncident
from app.speech import Speech
from app.text import CORRECTION, ISO_DATE, MONTHS, make_date, month_number, plain

LANGUAGES = {"fr", "en"}

DIGITS = {
    "zero": "0", "o": "0", "oh": "0", "un": "1", "one": "1", "deux": "2", "two": "2", "trois": "3", "three": "3",
    "quatre": "4", "four": "4", "cinq": "5", "five": "5", "six": "6", "sept": "7", "seven": "7",
    "huit": "8", "eight": "8", "neuf": "9", "nine": "9",
}
DIGIT = rf"(?:\d+|\b(?:{'|'.join(DIGITS)})\b)"
BETWEEN = r"(?:[\s,.:-]|\b(?:tirets?|tirez?|dash|hyphen|numero|number|double)(?![a-z]))*"
ABOUT_A_POLICY = r"\b(?:polices?|policy|pol|contrat|contract)\b"

MONTH = rf"(?:{'|'.join(name for names in MONTHS for name in names)})"
DAY_MONTH = re.compile(
    rf"\b(?P<day>\d{{1,2}}|premier)(?:er|st|nd|rd|th)?(?: of)? (?P<month>{MONTH})\b(?:,? (?:de |of |en |in )?(?P<year>\d{{4}})\b)?"
)
MONTH_DAY = re.compile(rf"\b(?P<month>{MONTH}) (?P<day>\d{{1,2}})(?:st|nd|rd|th)?\b(?:,? (?:of |in )?(?P<year>\d{{4}})\b)?")
NUMBERS_DATE = re.compile(r"\b(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})\b")
NOT_EXACT_DAY = re.compile(
    r"\b(?:hier|avant-hier|aujourd'hui|ce matin|ce soir|cette nuit|yesterday|today|tonight|last night|this morning"
    r"|(?:lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche|semaine|mois) (?:dernier|derniere|passee?)"
    r"|last (?:week|month|monday|tuesday|wednesday|thursday|friday|saturday|sunday)"
    r"|il y a \w+ (?:jours?|semaines?|mois)|\w+ (?:days?|weeks?|months?) ago)\b"
)

NUMBER = r"(?:\d{1,3}(?:[ .,]\d{3})+|\d+)(?:[.,]\d{1,2})?(?!\d)"
EURO = r"(?<![a-z])(?:euros?|eur)\b|€"
AMOUNT = re.compile(rf"(?<![\d.,])(?:(?P<before>{NUMBER}) ?(?:{EURO})|€ ?(?P<after>{NUMBER}))(?: (?:et )?(?P<cents>\d{{1,2}}) cent)?")
RANGE = re.compile(rf"{NUMBER} ?(?:{EURO})? ?(?:a|ou|et|to|or|and|-) ?{NUMBER} ?(?:{EURO})")
NOT_THE_DAMAGE = re.compile(r"\b(?:franchise|deductible|excess|prime|premium)\b")

REPORTERS = {
    "policyholder": r"\b(?:je suis|c'est moi) (?:bien )?(?:l'|le |la )?(?:assuree?|titulaire|souscript)"
    r"|\b(?:i am|i'm) the (?:policy ?holder|insured)",
    "broker": r"\bje suis (?:le |la |un |une |son |leur |votre )?courti|\b(?:i am|i'm) (?:the |a |an |his |her |their )?(?:insurance )?broker",
    "garage": r"\bje suis (?:le |la |un |une )?garagiste|\b(?:i am|i'm) (?:the |a )?(?:garage owner|mechanic)",
}

BREAKDOWN = re.compile(
    r"\b(?:panne|moteur (?:a lache|a casse|est mort|ne demarre)|break ?down|broken? down|broke down"
    r"|engine (?:failure|failed|died|stopped)|(?:mechanical|engine) (?:failure|problem|fault)|won't start)\b"
)
THEFT = re.compile(r"\b(?:on m'a vole|a ete volee?|ma (?:voiture|vehicule) volee?|vol de (?:ma|mon|la)|stolen|theft|stole)\b")
GLASS = re.compile(r"\b(?:bris de glace|pare-brise (?:est )?(?:casse|fissure|brise)|(?:cracked|broken|smashed) windscreen)")

# What is already in another field of the form, or is only polite.
NOT_THE_STORY = re.compile(
    rf"\b(?:bonjour|bonsoir|allo|hello|hi|good (?:morning|afternoon|evening)|merci|thank you|thanks|au revoir|goodbye)\b"
    rf"|{ABOUT_A_POLICY}|\b(?:je m'appelle|mon nom|my name|je suis (?:l'assure|le titulaire|la titulaire))"
    rf"|\b(?:j'appelle|je vous appelle|i am calling|i'm calling|this is about)\b"
    rf"|\b(?:i am|i'm) the (?:policy ?holder|insured)|(?:{EURO})|\b(?:devis|estimate|quote)\b|{NOT_EXACT_DAY.pattern}"
)
SPELLED_POLICY = re.compile(rf"\bsyn\W+auto(?![a-z])|\bauto(?![a-z]){BETWEEN}(?:{DIGIT}{BETWEEN})+")
LITTLE_WORDS = re.compile(
    r"\b(?:c'etait|c'est|cela s'est passe|ca s'est passe|it was|it happened|that was|alors|donc|voila|pardon|sorry|merci|non|oui)\b"
)
CLAUSE_END = re.compile(r"(?<=[,;:.!?])\s+")

def read_voice(speech: Speech) -> tuple[HeardClaim, list[str], list[str]]:
    """The fields, the names of the missing ones, and the warnings for the person who checks."""
    claim = HeardClaim(incident=HeardIncident())
    warnings = []
    if speech.language not in LANGUAGES:
        warnings.append("The fields are only read in French and English. Please fill in the form from the transcript.")
        return claim, missing_fields(claim), warnings
    if not speech.sure:
        warnings.append("The recording is hard to hear. Please check every field.")

    text = plain(speech.text)
    claim.policy_id = policy_in(text, warnings)
    claim.incident.date = date_in(text, speech.language, warnings)
    claim.incident.type = type_in(text, warnings)
    claim.incident.description = description_in(speech.text)
    claim.estimated_amount_eur = amount_in(text, warnings)
    claim.reported_by = reporter_in(text)
    return claim, missing_fields(claim), warnings

def missing_fields(claim: HeardClaim) -> list[str]:
    fields = {
        "policy_id": claim.policy_id,
        "incident.date": claim.incident.date,
        "incident.type": claim.incident.type,
        "incident.description": claim.incident.description,
        "estimated_amount_eur": claim.estimated_amount_eur,
        "reported_by": claim.reported_by,
    }
    return [name for name, value in fields.items() if value is None]

def policy_in(text: str, warnings: list[str]) -> str | None:
    """Whisper writes the letters badly ("épaule, SYN-AUTO 001"), so the last word and the number are enough.

    But the number must be the one of a policy we know.
    """
    if not re.search(rf"{ABOUT_A_POLICY}|\bsyn\b", text):
        return None
    found = set()
    said = []
    for policy_id in load_policies():
        *_, word, number = policy_id.lower().split("-")
        for match in re.finditer(rf"\b{word}(?![a-z])(?P<digits>{BETWEEN}(?:{DIGIT}{BETWEEN})+)", text):
            digits = digits_in(match["digits"], len(number))
            said.append(digits)
            if digits == number:
                found.add(policy_id)
    if len(found) == 1:
        return found.pop()
    if found:
        warnings.append("Several policy numbers were heard. Please enter the right one.")
    elif said:
        warnings.append(f"The policy number was not recognised (heard: {said[0]}). Please enter it.")
    else:
        warnings.append("A policy was mentioned, but its number was not understood. Please enter it.")
    return None

def digits_in(text: str, length: int) -> str:
    """"zéro, zéro, un" gives 001. It stops when the number is complete: a date can come just after."""
    digits = ""
    for double, digit in re.findall(rf"(\bdouble )?({DIGIT})", text):
        if len(digits) >= length:
            break
        digits += DIGITS.get(digit, digit) * (2 if double else 1)
    return digits

def date_in(text: str, language: str, warnings: list[str]) -> date | None:
    """Only a complete date: without its year, we would have to guess it."""
    text = last_version(text, DAY_MONTH, MONTH_DAY, NUMBERS_DATE, ISO_DATE)
    days = set()
    incomplete = False
    for pattern in (DAY_MONTH, MONTH_DAY):
        for match in pattern.finditer(text):
            day = "1" if match["day"] == "premier" else match["day"]
            if match["year"]:
                days.add(make_date(match["year"], month_number(match["month"]), day))
            elif pattern is DAY_MONTH or not DAY_MONTH.search(text):
                incomplete = True
    for match in ISO_DATE.finditer(text):
        days.add(make_date(*match.groups()))
    for first, second, year in NUMBERS_DATE.findall(text):
        if language == "en" and first != second and int(first) <= 12 and int(second) <= 12:
            incomplete = True  # 03/06: in March or in June?
        else:
            days.add(make_date(year, second, first))
    days.discard(None)

    if len(days) > 1:
        warnings.append("Several dates were heard. Please enter the date of the incident.")
    elif days and max(days) > date.today():
        warnings.append(f"The date heard is in the future ({max(days)}). Please enter the date of the incident.")
    elif days and not incomplete and not NOT_EXACT_DAY.search(text):
        return days.pop()
    elif days:
        warnings.append("More than one day was mentioned. Please enter the date of the incident.")
    elif incomplete:
        warnings.append("The date heard is not complete. Please enter it with its year.")
    elif NOT_EXACT_DAY.search(text):
        warnings.append("The customer gave the day in words, such as \"yesterday\". Please enter the exact date.")
    return None

def amount_in(text: str, warnings: list[str]) -> float | None:
    text = last_version(text, AMOUNT)
    amounts = set()
    for match in AMOUNT.finditer(text):
        if NOT_THE_DAMAGE.search(text[max(0, match.start() - 40):match.start()].split(".")[-1]):
            continue
        amounts.add(euros(match["before"] or match["after"]) + int(match["cents"] or 0) / 100)
    if len(amounts) > 1 or RANGE.search(text):
        warnings.append("Several amounts were heard. Please enter the right one.")
    elif amounts:
        return round(amounts.pop(), 2)
    elif re.search(EURO, NOT_THE_DAMAGE.split(text)[0]):
        warnings.append("An amount was mentioned, but not understood. Please enter it.")
    return None

def euros(number: str) -> float:
    """Reads 1 850, 1,850, 1.850, 1850,50 and 1850."""
    number = number.replace(" ", "")
    if cents := re.search(r"[.,](\d{1,2})$", number):
        return float(f"{re.sub(r'[.,]', '', number[:cents.start()])}.{cents[1]}")
    return float(re.sub(r"[.,]", "", number))

def last_version(text: str, *patterns: re.Pattern) -> str:
    """"The 17, sorry, I mean the 18" only keeps the 18."""
    parts = [part for part in CORRECTION.split(text) if any(pattern.search(part) for pattern in patterns)]
    return parts[-1] if len(parts) > 1 else text

def type_in(text: str, warnings: list[str]) -> str | None:
    breakdown = bool(BREAKDOWN.search(text))
    impact = impact_in(text, breakdown)
    types = []
    if impact == "reported":
        types.append("collision")
    if breakdown:
        types.append("mechanical_failure")
    if THEFT.search(text):
        types.append("theft")
    if GLASS.search(text):
        types.append("glass")
    if len(types) == 1 and not (types[0] == "mechanical_failure" and impact == "unclear"):
        return types[0]
    if types:
        warnings.append("It is not clear what kind of incident it was. Please choose the type.")
    return None

def description_in(words: str) -> str | None:
    """What happened, in the customer's own words, without the policy number, the date or the amount."""
    sentences = []
    spelling = False  # the policy number comes in small pieces: "POL, tiret, SYN, tiret, AUTO, zéro, zéro, un"
    for sentence in re.split(r"(?<=[.!?])\s+", words):
        story = []
        for part in CLAUSE_END.split(sentence):
            about_policy = is_about_policy(plain(part))
            spelling = about_policy or (spelling and len(part.split()) <= 2)
            if tells_the_story(plain(part)) and (not spelling or about_policy):
                story.append(part.strip(" ,;:.!?"))
        if story:
            told = ", ".join(story)
            sentences.append(told[0].upper() + told[1:] + ".")
    description = " ".join(sentences)[:2000].strip()
    return None if not description or says_nothing(description) else description

def is_about_policy(part: str) -> bool:
    return bool(re.search(ABOUT_A_POLICY, part) or SPELLED_POLICY.search(part))

def tells_the_story(part: str) -> bool:
    rest = LITTLE_WORDS.sub(" ", SPELLED_POLICY.sub(" ", part))
    for date_pattern in (DAY_MONTH, MONTH_DAY, NUMBERS_DATE, ISO_DATE):
        rest = date_pattern.sub(" ", rest)
    if not re.search(r"[a-z]{4}", rest):  # only a date, a number or a little word
        return False
    if is_about_policy(part):
        return bool(IMPACT.search(rest) or BREAKDOWN.search(rest))
    if NOT_THE_STORY.search(part):
        return bool(ABOUT_AN_ACCIDENT.search(rest))
    return True

def reporter_in(text: str) -> str | None:
    found = [name for name, pattern in REPORTERS.items() if re.search(pattern, text)]
    return found[0] if len(found) == 1 else None
