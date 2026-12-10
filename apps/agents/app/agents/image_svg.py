"""Image agent v1: reads the labels inside the kit SVG drawings.

Task T05. The kit's "photos" are SVG drawings that say what they show in their own text
(<title>, <desc>, <text>). This agent reads that text with rules and does not look at pixels.
Anybody can write "damage" in a drawing, so a drawing that is not from the kit goes to a person.
Real photos go to the vision model instead, in image_vlm.py.
"""

import re
import xml.etree.ElementTree as ET
from pathlib import Path

from app.data import fingerprint, kit_drawings
from app.models import Attachment, ErrorInfo, Evidence
from app.text import plain
from app.validation import CheckedClaim

LABEL_TAGS = {"title", "desc", "text"}
MAX_SVG_BYTES = 50_000  # the kit drawings are under 2 KB; a huge one could keep us busy for minutes
UNKNOWN_CONFIDENCE = 0.6  # a fixed rule: below the arbiter's limit of 0.7, so a person checks it

# Read on lowercase text without accents. The no-damage phrases are removed before looking
# for damage words, because "sans dommage" also contains "dommage".
NO_DAMAGE = re.compile(r"\b(?:aucun|sans|pas de) (?:dommages?|degats?)\b|\bintacte?s?\b|\bno damage\b")
DAMAGE = re.compile(
    r"\bdommages?\b|\bdegats?\b|\bzone rouge\b|(?<!pare-)(?<!pare )\bchocs?\b"
    r"|\brayures?\b|\bbosses?\b|\benfonce\w*|\bcasse\w*|\bdamaged?\b"
)
SEVERE = re.compile(r"\bimportante?s?\b|\bgraves?\b|\bmajeure?s?\b|\bsevere\b")
MINOR = re.compile(r"\blegere?s?\b|\brayures?\b|\bminor\b")
SIDES = {
    "gauche": "left", "droite": "right", "droit": "right", "avant": "front", "arriere": "rear",
    "left": "left", "right": "right", "front": "front", "rear": "rear",
}

def read_images(checked: CheckedClaim, trust_drawings: bool = False) -> tuple[list[Evidence], list[ErrorInfo]]:
    """One fact per drawing. A drawing that can't be read gives a problem instead of a fact."""
    facts = []
    errors = []
    for attachment in checked.attachments:
        if attachment.path.suffix.lower() != ".svg":
            continue

        if attachment.size_bytes > MAX_SVG_BYTES:
            errors.append(problem(attachment, "the drawing is too big"))
            continue
        try:
            labels = read_labels(attachment)
            known = trust_drawings or fingerprint(attachment.path) in kit_drawings()
        except (ET.ParseError, OSError):
            errors.append(problem(attachment, "could not read the drawing"))
            continue
        if not labels:
            errors.append(problem(attachment, "no readable labels in the drawing"))
            continue

        text = plain(" ".join(labels))
        state = damage_state(text)
        if state == "mixed":
            errors.append(problem(attachment, "the labels say both damage and no damage"))
            continue
        if state == "unknown":
            errors.append(problem(attachment, "the labels say nothing about damage"))
            continue

        used = {f.evidence_id for f in facts}
        facts.append(build_fact(attachment, labels, text, state, used, known))
    return facts, errors

def read_labels(attachment: Attachment) -> list[str]:
    labels = []
    for element in ET.parse(attachment.path).getroot().iter():
        tag = element.tag.rsplit("}", 1)[-1]  # drop the SVG namespace
        if tag not in LABEL_TAGS:
            continue
        text = " ".join("".join(element.itertext()).split())
        if text:
            labels.append(text)
    return labels

def damage_state(text: str) -> str:
    says_no_damage = NO_DAMAGE.search(text) is not None
    says_damage = DAMAGE.search(NO_DAMAGE.sub(" ", text)) is not None
    if says_damage and says_no_damage:
        return "mixed"
    if says_damage:
        return "damage"
    if says_no_damage:
        return "clear"
    return "unknown"

def build_fact(
    attachment: Attachment, labels: list[str], text: str, state: str, used: set[str], known: bool
) -> Evidence:
    damaged = state == "damage"
    severity = find_severity(NO_DAMAGE.sub(" ", text)) if damaged else "none"
    zone = find_zone(labels)
    place = zone or "vehicle"
    subject = "The photo" if known else "A drawing we don't know"
    if damaged:
        statement = f"{subject} shows {severity} damage on the {place}."
    else:
        statement = f"{subject} shows no notable damage on the {place}."

    return Evidence(
        evidence_id=evidence_id(attachment, state, used),
        source_type="image",
        source_ref=f"{attachment.file_id}#{slug(place)}",
        claim=statement,
        confidence=0.9 if known else UNKNOWN_CONFIDENCE,
        attributes={
            "zone": zone,
            "damage": damaged,
            "severity": severity,
            "sides": find_sides(zone or text),
            "method": "svg-labels" if known else "unknown-svg-labels",
        },
    )

def find_zone(labels: list[str]) -> str | None:
    """Reads lines like "Zone a analyser : portiere avant gauche" or "Pare-chocs avant : aucun dommage"."""
    for label in labels:
        if ":" in label:
            left, right = (plain(part) for part in label.split(":", 1))
            return (right if left.startswith("zone") else left) or None
    return None

def find_severity(text: str) -> str:
    if SEVERE.search(text):
        return "severe"
    if MINOR.search(text):
        return "minor"
    return "moderate"

def find_sides(text: str) -> list[str]:
    sides = []
    for word in re.findall(r"[a-z]+", text):
        side = SIDES.get(word)
        if side and side not in sides:
            sides.append(side)
    return sides

def evidence_id(attachment: Attachment, state: str, used: set[str]) -> str:
    """damage-left-side.svg becomes ev-image-left-side-damage, like in the kit."""
    name = slug(plain(Path(attachment.filename).stem).removeprefix("damage-")) or attachment.file_id
    result = f"ev-image-{name}-{state}"
    if result in used:
        result += f"-{attachment.file_id}"
    return result

def slug(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")

def problem(attachment: Attachment, message: str) -> ErrorInfo:
    return ErrorInfo(code="low_quality", message=f"{attachment.filename}: {message}", file_id=attachment.file_id)
