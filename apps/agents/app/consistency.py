"""Consistency check: compares the facts with each other.

Task T07. It reads only the evidence store, and each issue names the evidence IDs it compares.
A contradiction makes the store "inconsistent" (clause C-04). A doubt makes it "ambiguous".
The limits below are set by hand, not learned from data.
"""

import re
from datetime import date

from app.agents.form import eur
from app.impact import MECHANICAL_TYPES, impact_in, says_no_damage
from app.missing import says_nothing
from app.models import Consistency, Evidence, EvidenceStore, Issue
from app.places import Place, clash, compare, names, places_in
from app.text import plain

MIN_CONFIDENCE = 0.7  # a fact below this is not sure enough to pay, or to raise the fraud score
AMOUNT_DOUBT = 0.15  # a gap above 15 % between the amount asked and the quote is a doubt
AMOUNT_CONTRADICTION = 0.50  # above 50 % it is a contradiction

SEVERE = r"(?:major|severe|heavy|serious|importante?s?|graves?|majeure?s?|total(?:e|ed)?)\b"
SEVERE_WORDS = re.compile(rf"\b{SEVERE}")
NOT_THE_DAMAGE = re.compile(
    r"(?:\b(?:not|no|never|nothing|pas|rien|aucune?|sans|without)|n't)"  # "not very serious", "rien de grave"
    rf"(?: (?:an?|any|very|too|that|so|really|de|une?|tres|trop|si|vraiment|accident|choc|collision))* {SEVERE}"
    r"|\bheavy (?:rain|snow|fog|traffic|lorry|truck|vehicle)\b|\b(?:pluie|neige|trafic|circulation)s? importante?s?\b"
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
OTHER_CAUSE_WORDS = re.compile(
    r"\b(?:hail\w*|vandal\w*|keyed|stolen|theft|thie(?:f|ves)|burgl\w*|caught fire|on fire|burn(?:t|ed)|flood\w*"
    r"|lightning|rust\w*|wear and tear|grele|vole[es]?|voleurs?|vol de|incendie\w*|brulee?|inond\w*|foudre|rouille\w*"
    r"|usure)\b"
)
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
    if incident_type in MECHANICAL_TYPES and bodywork and not engine and not impact_described(store):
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
    description = attribute(store, "ev-form-incident-type", "description") or ""
    breakdown = BREAKDOWN_WORDS.search(plain(description))
    if incident_type == "collision" and breakdown and impact_in(description) != "reported":
        return Issue(
            code="breakdown_described",
            message="A collision is declared, but the description speaks of a breakdown.",
            evidence_ids=["ev-form-incident-type"],
            contradiction=False,
        )
    return None

def other_cause_described(store: EvidenceStore) -> Issue | None:
    incident_type = attribute(store, "ev-form-incident-type", "incident_type")
    description = attribute(store, "ev-form-incident-type", "description") or ""
    other_cause = OTHER_CAUSE_WORDS.search(plain(description))
    if incident_type == "collision" and other_cause and impact_in(description) != "reported":
        return Issue(
            code="other_cause_described",
            message="A collision is declared, but the description speaks of another cause, like theft or hail.",
            evidence_ids=["ev-form-incident-type"],
            contradiction=False,
        )
    return None

def missing_description(store: EvidenceStore) -> Issue | None:
    description = attribute(store, "ev-form-incident-type", "description") or ""
    if not says_nothing(description):
        return None
    blank = not any(c.isalnum() for c in description)
    problem = "There is no description of what happened" if blank else "The description doesn't say what happened"
    return Issue(
        code="missing_evidence",
        message=f"{problem}, so the claim cannot be checked.",
        evidence_ids=["ev-form-incident-type"],
        contradiction=False,
    )

def impact_denied(store: EvidenceStore) -> Issue | None:
    incident_type = attribute(store, "ev-form-incident-type", "incident_type")
    impact = attribute(store, "ev-form-described-impact", "impact")
    if incident_type != "collision" or breakdown_described(store):
        return None
    evidence_ids = ["ev-form-incident-type", "ev-form-described-impact"]
    if impact == "denied":
        return Issue(
            code="impact_denied",
            message="A collision is declared, but the description says there was no collision.",
            evidence_ids=evidence_ids,
            contradiction=True,
        )
    if impact == "unclear":
        return Issue(
            code="impact_unclear",
            message="A collision is declared, but the description is not clear about whether there was one.",
            evidence_ids=evidence_ids,
            contradiction=False,
        )
    return None

def damage_denied(store: EvidenceStore) -> Issue | None:
    incident_type = attribute(store, "ev-form-incident-type", "incident_type")
    if incident_type == "collision" and says_no_damage(attribute(store, "ev-form-incident-type", "description") or ""):
        return Issue(
            code="damage_denied",
            message="A collision is declared, but the description says there is no damage.",
            evidence_ids=["ev-form-incident-type"],
            contradiction=False,
        )
    return None

def impact_described(store: EvidenceStore) -> Issue | None:
    """The contract excludes a breakdown, but not one that an insured collision caused (clause C-02)."""
    incident_type = attribute(store, "ev-form-incident-type", "incident_type")
    impact = attribute(store, "ev-form-described-impact", "impact")
    insured = "collision_damage" in (attribute(store, "ev-policy-coverage", "coverage") or [])
    if incident_type in MECHANICAL_TYPES and insured and impact in ("reported", "unclear"):
        speaks = "speaks" if impact == "reported" else "may speak"
        return Issue(
            code="impact_described",
            message=f"A breakdown is declared, but the description {speaks} of an impact.",
            evidence_ids=["ev-form-incident-type", "ev-form-described-impact"],
            contradiction=False,
        )
    return None

def two_places_described(store: EvidenceStore) -> Issue | None:
    if attribute(store, "ev-form-described-place", "contradicts_itself"):
        return Issue(
            code="two_places_described",
            message="The description says two different things about where the car is damaged.",
            evidence_ids=["ev-form-described-place"],
            contradiction=False,
        )
    return None

def photo_quote_zone_mismatch(store: EvidenceStore) -> Issue | None:
    damaged = showing_a_side(damaged_photos(store))
    seen = photo_places(damaged)
    quoted = quote_places(store)
    result = compare(seen, quoted)
    if result in ("other", "unclear"):
        return Issue(
            code="photo_quote_zone_mismatch",
            message=(
                f"The photos show damage on the {all_names(seen)}, "
                f"but the repair quote is for the {all_names(quoted)}."
            ),
            evidence_ids=[p.evidence_id for p in damaged] + ["ev-pdf-estimate-zone"],
            contradiction=result == "other",
        )
    return None

def damage_not_on_the_photos(store: EvidenceStore) -> Issue | None:
    """The quote repairs what the photos show, and another place too."""
    damaged = showing_a_side(damaged_photos(store))
    seen = photo_places(damaged)
    quoted = quote_places(store)
    unseen = [place for place in quoted if seen and all(clash(place, other) for other in seen)]
    if unseen and compare(seen, quoted) == "same":
        return Issue(
            code="damage_not_on_the_photos",
            message=f"The repair quote also lists the {all_names(unseen)}, but no photo shows this damage.",
            evidence_ids=["ev-pdf-estimate-zone"] + [p.evidence_id for p in damaged],
            contradiction=False,
        )
    return None

def declared_side_mismatch(store: EvidenceStore) -> Issue | None:
    """Only photos can contradict the description: a garage may write the wrong side on its quote."""
    description = attribute(store, "ev-form-incident-type", "description") or ""
    described = places_in(description)
    damaged = showing_a_side(damaged_photos(store))
    seen = photo_places(damaged)
    quoted = quote_places(store)
    by_photos = compare(described, seen)
    by_quote = compare(described, quoted)

    sources = []
    shown = []
    evidence_ids = ["ev-form-described-place" if store.get("ev-form-described-place") else "ev-form-incident-type"]
    if by_photos in ("other", "unclear"):
        sources.append("the photos")
        shown += seen
        evidence_ids += [p.evidence_id for p in damaged]
    if by_quote == "other" and by_photos != "same":
        sources.append("the repair quote")
        shown += quoted
        evidence_ids.append("ev-pdf-estimate-zone")
    if not sources:
        return None
    return Issue(
        code="declared_side_mismatch",
        message=(
            f"The description points to the {all_names(described)}, "
            f"but {' and '.join(sources)} show{'s' if sources == ['the repair quote'] else ''} damage on the "
            f"{all_names(shown)}."
        ),
        evidence_ids=evidence_ids,
        contradiction=by_photos == "other" and compare(places_in(description, only_sure=True), seen) == "other",
    )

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

def missing_policy_dates(store: EvidenceStore) -> Issue | None:
    if store.get("ev-policy-period") and attribute(store, "ev-policy-period", "incident_in_period") is None:
        return Issue(
            code="missing_evidence",
            message="The policy has no dates, so we cannot tell if it was active on the day of the incident.",
            evidence_ids=["ev-policy-period"],
            contradiction=False,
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
    other_cause_described,
    missing_description,
    impact_denied,
    damage_denied,
    impact_described,
    two_places_described,
    photo_quote_zone_mismatch,
    damage_not_on_the_photos,
    declared_side_mismatch,
    no_visible_damage,
    severity_mismatch,
    missing_policy_dates,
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

def exclusion_in_doubt(store: EvidenceStore) -> bool:
    """The contract excludes this claim, unless the impact in the description is the real cause."""
    return any(issue.code == "impact_described" for issue in store.consistency.details)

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

def photo_places(photo_facts: list[Evidence]) -> list[Place]:
    places = []
    for photo in photo_facts:
        places += places_in(photo.attributes.get("zone") or "") or [set(photo.attributes["sides"])]
    return places

def quote_places(store: EvidenceStore) -> list[Place]:
    return places_in(attribute(store, "ev-pdf-estimate-zone", "zone") or "")

def all_names(places: list[Place]) -> str:
    return names(set().union(*places))
