"""Consistency check: compares the facts with each other.

Task T07. It reads only the evidence store, and each issue names the evidence IDs it compares.
A contradiction makes the store "inconsistent" (clause C-04). A doubt makes it "ambiguous".
The limits below are set by hand, not learned from data.
"""

import re

from app.agents.document import plain
from app.agents.form import eur
from app.models import Consistency, Evidence, EvidenceStore, Issue

AMOUNT_DOUBT = 0.15  # a gap above 15 % between the amount asked and the quote is a doubt
AMOUNT_CONTRADICTION = 0.50  # above 50 % it is a contradiction

SIDE_WORDS = {
    "avant": {"front"}, "front": {"front"}, "face": {"front"},
    "arriere": {"rear"}, "rear": {"rear"}, "back": {"rear"},
    "gauche": {"left"}, "left": {"left"},
    "droite": {"right"}, "right": {"right"},
    "lateral": {"left", "right"}, "laterale": {"left", "right"}, "side": {"left", "right"}, "cote": {"left", "right"},
}
SEVERE_WORDS = re.compile(r"\b(?:major|severe|heavy|serious|importante?s?|graves?|majeure?s?|total(?:e|ed)?)\b")
BODYWORK_WORDS = re.compile(
    r"\b(?:aile|portiere|porte|pare-chocs|capot|coffre|carrosserie|retroviseur|phare"
    r"|bodywork|door|bumper|fender|hood)"
)
ENGINE_WORDS = re.compile(r"\b(?:moteur|engine|boite|embrayage|turbo|courroie|mecanique|gearbox|clutch)")
MECHANICAL_TYPES = {"mechanical_failure", "engine_failure"}
SEVERITY_RANK = {"none": 0, "minor": 1, "moderate": 2, "severe": 3}

def check_consistency(store: EvidenceStore) -> Consistency:
    issues = [issue for check in CHECKS if (issue := check(store))]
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
    if incident and quoted and quoted < incident:  # ISO dates (2026-11-18) sort like text
        return Issue(
            code="quote_before_incident",
            message=f"The repair quote is dated {quoted}, before the incident on {incident}.",
            evidence_ids=["ev-pdf-estimate-date", "ev-form-incident-date"],
            contradiction=True,
        )
    return None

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
    if incident_type not in MECHANICAL_TYPES or not zone:
        return None
    if BODYWORK_WORDS.search(zone) and not ENGINE_WORDS.search(zone):
        return Issue(
            code="quote_not_for_incident",
            message=f"The repair quote lists bodywork ({zone}) for a mechanical failure.",
            evidence_ids=["ev-pdf-estimate-zone", "ev-form-incident-type"],
            contradiction=True,
        )
    return None

def photo_quote_zone_mismatch(store: EvidenceStore) -> Issue | None:
    damaged = damaged_photos(store)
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
    damaged = damaged_photos(store)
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
    if not all_photos or not SEVERE_WORDS.search(description):
        return None
    worst = max(all_photos, key=lambda p: SEVERITY_RANK.get(p.attributes.get("severity"), 0))
    severity = worst.attributes.get("severity")
    if SEVERITY_RANK.get(severity, 0) < SEVERITY_RANK["severe"]:
        return Issue(
            code="severity_mismatch",
            message=f"The description speaks of major damage, but the worst damage on the photos is {severity}.",
            evidence_ids=["ev-form-incident-type", worst.evidence_id],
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
    amount_mismatch,
    quote_not_for_incident,
    photo_quote_zone_mismatch,
    declared_side_mismatch,
    no_visible_damage,
    severity_mismatch,
    missing_quote,
    missing_photo,
]

def attribute(store: EvidenceStore, evidence_id: str, key: str):
    evidence = store.get(evidence_id)
    return evidence.attributes.get(key) if evidence else None

def photos(store: EvidenceStore) -> list[Evidence]:
    return [e for e in store.evidences if e.source_type == "image"]

def damaged_photos(store: EvidenceStore) -> list[Evidence]:
    return [p for p in photos(store) if p.attributes.get("damage")]

def sides_of(photo_facts: list[Evidence]) -> set[str]:
    return {side for p in photo_facts for side in p.attributes.get("sides", [])}

def sides_in(text: str) -> set[str]:
    sides = set()
    for word in re.findall(r"[a-z]+", plain(text)):
        sides |= SIDE_WORDS.get(word, set())
    return sides

def names(sides: set[str]) -> str:
    return " and ".join(sorted(sides)) + (" side" if len(sides) == 1 else " sides")
