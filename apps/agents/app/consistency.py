"""Consistency check: compares the facts with each other.

Task T07. It reads only the evidence store, and each issue names the evidence IDs it compares.
A contradiction makes the store "inconsistent" (clause C-04). A doubt makes it "ambiguous".
The limits below are set by hand, not learned from data.
"""

import re
from datetime import date

from app.agents.form import eur
from app.models import Consistency, Evidence, EvidenceStore, Issue
from app.text import plain

MIN_CONFIDENCE = 0.7  # a fact below this is not sure enough to pay, or to raise the fraud score
AMOUNT_DOUBT = 0.15  # a gap above 15 % between the amount asked and the quote is a doubt
AMOUNT_CONTRADICTION = 0.50  # above 50 % it is a contradiction

SIDE_WORDS = {
    "avant": {"front"}, "front": {"front"}, "face": {"front"},
    "arriere": {"rear"}, "rear": {"rear"}, "back": {"rear"},
    "gauche": {"left"}, "left": {"left"},
    "droite": {"right"}, "droit": {"right"}, "right": {"right"},
}
EITHER_SIDE = {"lateral", "laterale", "side", "cote"}  # these only say "left or right"

# Everyday words that look like a side of the car. Without this, "I came back to my car"
# would say "hit at the back", and an honest customer would be sent to fraud review.
NOT_A_SIDE = re.compile(
    r"\b(?:c[ao]me|coming|go|going|went|got|get) back\b|\bback (?:to|home)\b"
    r"|\bin front of\b|\ben face\b|\bface a\b"
    r"|\bturn(?:s|ed|ing)? (?:to the )?(?:left|right)\b|\btourn\w+ a (?:gauche|droite)\b"
    r"|\bright (?:of way|after|before|when|as|at|away|now|there|next)\b|\btout droit\b"
    r"|\bpriorite a (?:gauche|droite)\b|\b(?:left|right)(?:-hand)? lane\b|\bvoie de (?:gauche|droite)\b"
)
SEVERE_WORDS = re.compile(r"\b(?:major|severe|heavy|serious|importante?s?|graves?|majeure?s?|total(?:e|ed)?)\b")
NOT_THE_DAMAGE = re.compile(
    r"\bheavy (?:rain|snow|fog|traffic|lorry|truck|vehicle)\b|\b(?:pluie|neige|trafic|circulation)s? importante?s?\b"
    r"|\btotal (?:amount|cost|price)\b|\bmontant total\b"
)
# A customer who says that their own car is destroyed. Not "the other car", not "almost destroyed".
DESTROYED = re.compile(
    r"\b(?:my|the|ma|mon|la|le) (?:whole |entire )?(?:car|vehicle|voiture|vehicule)"
    r"(?:'s| is| was| got| has been| est| etait| a ete)(?: (?!not\b|pas\b|almost\b|nearly\b|presque\b)\w+){0,2}"
    r" (?:destroyed|wreck(?:ed)?|written off|totall?ed|total loss|crushed|detruite?|epave|pulverisee?|broyee?)\b"
)
BODYWORK_WORDS = re.compile(
    r"\b(?:aile|portiere|porte|pare-chocs|capot|coffre|carrosserie|retroviseur|phare"
    r"|bodywork|door|bumper|fender|hood)"
)
ENGINE_WORDS = re.compile(r"\b(?:moteur|engine|boite de vitesse|embrayage|turbo|courroie|mecanique|gearbox|clutch)")
BREAKDOWN_WORDS = re.compile(ENGINE_WORDS.pattern + r"|\b(?:panne|breakdown|broke down|mechanical)\b")
NO_IMPACT = re.compile(
    r"\b(?:no|without|without an?|without any|sans|sans aucun|aucune?|pas de) (?:impact|collision|choc|accident)s?\b"
)
IMPACT_WORDS = re.compile(
    r"\b(?:impact|collision|choc|accident|hit|crash|struck|bump|collid|scratch|rear.ended|ran into|drove into"
    r"|heurt|percut|accroch|tamponn|touch|frott|embout|cogn)"
)
MECHANICAL_TYPES = {"mechanical_failure", "engine_failure"}
QUOTE_FIELDS = {"amount": "totals", "date": "dates", "zone": "zones"}
SEVERITY_RANK = {"none": 0, "minor": 1, "moderate": 2, "severe": 3}

def check_consistency(store: EvidenceStore) -> Consistency:
    issues = [issue for check in CHECKS if (issue := check(store))]
    for issue in issues:
        if not all(is_sure(store, i) for i in issue.evidence_ids):
            issue.contradiction = False  # what we are not sure about is only a doubt
    if any(issue.contradiction for issue in issues):
        status = "inconsistent"
    elif issues:
        status = "ambiguous"
    else:
        status = "consistent"
    return Consistency(status=status, issues=[f"{i.code}: {i.message}" for i in issues], details=issues)

def quote_before_incident(store: EvidenceStore) -> Issue | None:
    incident = attribute(store, "ev-form-incident-date", "incident_date")
    quoted = attribute(store, "ev-pdf-estimate-date", "estimate_date")
    if wrong_date(store):
        return None  # we don't know the real date, so the quote proves nothing
    if incident and quoted and quoted < incident:  # ISO dates (2026-11-18) sort like text
        return Issue(
            code="quote_before_incident",
            message=f"The repair quote is dated {quoted}, before the incident on {incident}.",
            evidence_ids=["ev-pdf-estimate-date", "ev-form-incident-date"],
            contradiction=True,
        )
    return None

def future_incident(store: EvidenceStore) -> Issue | None:
    if attribute(store, "ev-form-incident-date", "in_future"):
        return Issue(
            code="future_incident",
            message="The declared incident date is in the future.",
            evidence_ids=["ev-form-incident-date"],
            contradiction=False,
        )
    return None

def different_dates(store: EvidenceStore) -> Issue | None:
    declared = attribute(store, "ev-form-incident-date", "incident_date")
    described = attribute(store, "ev-form-described-date", "described_date")
    if not declared or not described:
        return None
    if abs((date.fromisoformat(described) - date.fromisoformat(declared)).days) <= 1:
        return None  # an accident around midnight
    return Issue(
        code="different_dates",
        message=f"The form says the accident was on {declared}, but the description says {described}.",
        evidence_ids=["ev-form-incident-date", "ev-form-described-date"],
        contradiction=not wrong_date(store),
    )

def amount_mismatch(store: EvidenceStore) -> Issue | None:
    asked = attribute(store, "ev-form-estimated-amount", "amount_eur")
    quoted = attribute(store, "ev-pdf-estimate-amount", "amount_eur")
    if asked is None or not quoted:
        return None
    gap = abs(asked - quoted) / quoted
    if gap <= AMOUNT_DOUBT:
        return None
    return Issue(
        code="amount_mismatch",
        message=f"The amount asked ({eur(asked)}) differs from the repair quote ({eur(quoted)}) by {gap:.0%}.",
        evidence_ids=["ev-form-estimated-amount", "ev-pdf-estimate-amount"],
        contradiction=gap > AMOUNT_CONTRADICTION,
    )

def quote_not_for_incident(store: EvidenceStore) -> Issue | None:
    incident_type = attribute(store, "ev-form-incident-type", "incident_type")
    zone = plain(attribute(store, "ev-pdf-estimate-zone", "zone") or "")
    bodywork = BODYWORK_WORDS.search(zone)
    engine = ENGINE_WORDS.search(zone)
    if incident_type in MECHANICAL_TYPES and bodywork and not engine:
        return Issue(
            code="quote_not_for_incident",
            message=f"The repair quote lists bodywork ({zone}) for a mechanical failure.",
            evidence_ids=["ev-pdf-estimate-zone", "ev-form-incident-type"],
            contradiction=True,
        )
    if incident_type == "collision" and engine and not bodywork:
        return Issue(
            code="quote_not_for_incident",
            message=f"The repair quote lists engine parts ({zone}) for a collision.",
            evidence_ids=["ev-pdf-estimate-zone", "ev-form-incident-type"],
            contradiction=False,  # a strong impact can also damage the engine
        )
    return None

def breakdown_described(store: EvidenceStore) -> Issue | None:
    incident_type = attribute(store, "ev-form-incident-type", "incident_type")
    description = plain(attribute(store, "ev-form-incident-type", "description") or "")
    impact = IMPACT_WORDS.search(NO_IMPACT.sub(" ", description))
    if incident_type == "collision" and BREAKDOWN_WORDS.search(description) and not impact:
        return Issue(
            code="breakdown_described",
            message="A collision is declared, but the description speaks of a breakdown.",
            evidence_ids=["ev-form-incident-type"],
            contradiction=False,
        )
    return None

def photo_quote_zone_mismatch(store: EvidenceStore) -> Issue | None:
    damaged = showing_a_side(damaged_photos(store))
    photo_sides = sides_of(damaged)
    quote_sides = sides_in(attribute(store, "ev-pdf-estimate-zone", "zone") or "")
    if photo_sides and quote_sides and not photo_sides & quote_sides:
        return Issue(
            code="photo_quote_zone_mismatch",
            message=(
                f"The photos show damage on the {names(photo_sides)}, "
                f"but the repair quote is for the {names(quote_sides)}."
            ),
            evidence_ids=[p.evidence_id for p in damaged] + ["ev-pdf-estimate-zone"],
            contradiction=True,
        )
    return None

def declared_side_mismatch(store: EvidenceStore) -> Issue | None:
    damaged = showing_a_side(damaged_photos(store))
    photo_sides = sides_of(damaged)
    declared = sides_in(attribute(store, "ev-form-incident-type", "description") or "")
    if photo_sides and declared and not photo_sides & declared:
        return Issue(
            code="declared_side_mismatch",
            message=(
                f"The description points to the {names(declared)}, "
                f"but the photos show damage on the {names(photo_sides)}."
            ),
            evidence_ids=["ev-form-incident-type"] + [p.evidence_id for p in damaged],
            contradiction=True,
        )
    return None

def no_visible_damage(store: EvidenceStore) -> Issue | None:
    all_photos = photos(store)
    incident_type = attribute(store, "ev-form-incident-type", "incident_type")
    if incident_type == "collision" and all_photos and not damaged_photos(store):
        return Issue(
            code="no_visible_damage",
            message="A collision is declared, but no photo shows notable damage.",
            evidence_ids=["ev-form-incident-type"] + [p.evidence_id for p in all_photos],
            contradiction=False,
        )
    return None

def severity_mismatch(store: EvidenceStore) -> Issue | None:
    all_photos = photos(store)
    description = plain(attribute(store, "ev-form-incident-type", "description") or "")
    destroyed = DESTROYED.search(description) is not None
    if not all_photos or not (destroyed or SEVERE_WORDS.search(NOT_THE_DAMAGE.sub(" ", description))):
        return None
    worst = max(all_photos, key=lambda p: SEVERITY_RANK.get(p.attributes.get("severity"), 0))
    severity = worst.attributes.get("severity")
    if SEVERITY_RANK.get(severity, 0) < SEVERITY_RANK["severe"]:
        return Issue(
            code="severity_mismatch",
            message=f"The description speaks of major damage, but the worst damage on the photos is {severity}.",
            evidence_ids=["ev-form-incident-type", worst.evidence_id],
            contradiction=destroyed and severity == "minor",
        )
    return None

def missing_quote(store: EvidenceStore) -> Issue | None:
    asked = attribute(store, "ev-form-estimated-amount", "amount_eur")
    if asked is not None and store.get("ev-pdf-estimate-amount") is None:
        return Issue(
            code="missing_evidence",
            message=f"The amount asked ({eur(asked)}) cannot be checked: there is no repair quote amount.",
            evidence_ids=["ev-form-estimated-amount"],
            contradiction=False,
        )
    return None

def incomplete_quote(store: EvidenceStore) -> Issue | None:
    """Without this, leaving the date or the zone out of a quote would skip the checks above."""
    if store.get("ev-pdf-estimate-amount") is None:
        return None
    missing = []
    if store.get("ev-pdf-estimate-date") is None:
        missing.append("no readable date")
    if store.get("ev-pdf-estimate-zone") is None:
        missing.append("no damaged zone")
    if not missing:
        return None
    return Issue(
        code="missing_evidence",
        message=f"The repair quote has {' and '.join(missing)}, so it cannot be compared with the claim.",
        evidence_ids=["ev-pdf-estimate-amount"],
        contradiction=False,
    )

def different_quotes(store: EvidenceStore) -> Issue | None:
    others = [e for e in store.evidences if e.evidence_id.startswith("ev-pdf-other-quote-")]
    if not others:
        return None
    different = {name for quote in others for name in quote.attributes["different"]}
    words = [word for name, word in QUOTE_FIELDS.items() if name in different]
    return Issue(
        code="different_quotes",
        message=f"The repair quotes don't have the same {' and '.join(words)}.",
        evidence_ids=["ev-pdf-estimate-amount", *(quote.evidence_id for quote in others)],
        contradiction=False,
    )

def missing_photo(store: EvidenceStore) -> Issue | None:
    incident_type = attribute(store, "ev-form-incident-type", "incident_type")
    if incident_type == "collision" and not photos(store):
        return Issue(
            code="missing_evidence",
            message="A collision is declared, but there is no usable photo of the damage.",
            evidence_ids=["ev-form-incident-type"],
            contradiction=False,
        )
    return None

CHECKS = [
    quote_before_incident,
    future_incident,
    different_dates,
    amount_mismatch,
    quote_not_for_incident,
    breakdown_described,
    photo_quote_zone_mismatch,
    declared_side_mismatch,
    no_visible_damage,
    severity_mismatch,
    missing_quote,
    incomplete_quote,
    different_quotes,
    missing_photo,
]

def is_sure(store: EvidenceStore, evidence_id: str) -> bool:
    evidence = store.get(evidence_id)
    return evidence is None or evidence.confidence >= MIN_CONFIDENCE

def attribute(store: EvidenceStore, evidence_id: str, key: str):
    evidence = store.get(evidence_id)
    return evidence.attributes.get(key) if evidence else None

def outside_policy(store: EvidenceStore) -> bool:
    return attribute(store, "ev-policy-period", "incident_in_period") is False and not wrong_date(store)

def wrong_date(store: EvidenceStore) -> bool:
    """The form's date is outside the policy but the described one is inside: a wrong year is easy to type."""
    described = attribute(store, "ev-form-described-date", "described_date")
    if attribute(store, "ev-policy-period", "incident_in_period") is not False or not described:
        return False
    period = store.get("ev-policy-period").attributes
    return period["effective_from"] <= described <= period["effective_to"]

def photos(store: EvidenceStore) -> list[Evidence]:
    return [e for e in store.evidences if e.source_type == "image"]

def damaged_photos(store: EvidenceStore) -> list[Evidence]:
    return [p for p in photos(store) if p.attributes.get("damage")]

def showing_a_side(photo_facts: list[Evidence]) -> list[Evidence]:
    """The photos that show which side is damaged. Only the sure ones, when there are any."""
    found = [p for p in photo_facts if p.attributes.get("sides")]
    return [p for p in found if p.confidence >= MIN_CONFIDENCE] or found

def sides_of(photo_facts: list[Evidence]) -> set[str]:
    return {side for p in photo_facts for side in p.attributes.get("sides", [])}

def sides_in(text: str) -> set[str]:
    words = re.findall(r"[a-z]+", NOT_A_SIDE.sub(" ", plain(text)))
    sides = set()
    for word in words:
        sides |= SIDE_WORDS.get(word, set())
    if not sides & {"left", "right"} and EITHER_SIDE.intersection(words):
        sides |= {"left", "right"}
    return sides

def names(sides: set[str]) -> str:
    return " and ".join(sorted(sides)) + (" side" if len(sides) == 1 else " sides")
