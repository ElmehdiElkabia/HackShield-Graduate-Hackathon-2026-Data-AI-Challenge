"""Small text helpers shared by the agents (accent-insensitive, FR + EN keywords)."""

from __future__ import annotations

import re
import unicodedata
from collections.abc import Iterable


def strip_accents(text: str) -> str:
    return "".join(
        c for c in unicodedata.normalize("NFKD", text) if not unicodedata.combining(c)
    )


def normalize(text: str) -> str:
    """Lowercase, no accents, words joined by single spaces, padded with spaces.

    The padding lets ``has_any`` match whole words and phrases with `` word ``.
    """
    words = re.findall(r"[a-z0-9]+", strip_accents(text).lower())
    return " " + " ".join(words) + " "


def has_any(normalized: str, phrases: Iterable[str]) -> bool:
    return any(f" {p} " in normalized for p in phrases)


def slugify(text: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", strip_accents(text).lower()).strip("-")
    return slug or "x"


SIDE_WORDS = {
    "left": ("left", "gauche"),
    "right": ("right", "droit", "droite"),
    "front": ("front", "avant"),
    "rear": ("rear", "back", "arriere"),
}
LATERAL_WORDS = ("lateral", "laterale", "side", "cote")

SEVERE_WORDS = (
    "major", "severe", "heavy", "total loss", "majeur", "majeurs", "grave", "graves",
    "important", "importants", "lourd", "lourds",
)
MINOR_WORDS = ("minor", "light", "scratch", "small", "leger", "legers", "rayure", "mineur")
NO_DAMAGE_WORDS = (
    "aucun dommage", "sans dommage", "no damage", "no notable damage", "intact", "intacte",
    "undamaged",
)
DAMAGE_WORDS = (
    "dommage", "dommages", "damage", "damaged", "zone rouge", "choc", "dent", "bosse",
    "rayure", "scratch", "impact",
)
BODYWORK_WORDS = (
    "aile", "portiere", "pare chocs", "carrosserie", "capot", "door", "bumper", "fender",
    "panel", "wing", "hood",
)
ENGINE_WORDS = ("moteur", "engine", "boite", "gearbox", "transmission", "embrayage", "clutch")

SEVERITY_RANK = {"none": 0, "minor": 1, "moderate": 2, "severe": 3}


def detect_sides(text: str) -> set[str]:
    norm = normalize(text)
    sides = {side for side, words in SIDE_WORDS.items() if has_any(norm, words)}
    if has_any(norm, LATERAL_WORDS) and not sides & {"left", "right"}:
        sides |= {"left", "right"}
    return sides


def detect_severity(text: str) -> str | None:
    norm = normalize(text)
    if has_any(norm, SEVERE_WORDS):
        return "severe"
    if has_any(norm, MINOR_WORDS):
        return "minor"
    return None
