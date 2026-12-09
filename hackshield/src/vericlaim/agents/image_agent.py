"""Image agent: damage zone and severity for each photo.

The kit's demo images are synthetic SVG drawings that carry their meaning in <title>,
<desc> and <text>. ``SvgAnnotationBackend`` reads those annotations; it does NOT look at
pixels. Real photos (VehiDE, CarDD) need a real vision backend: implement
``VisionBackend`` and call ``register_backend(".jpg", MyBackend())``. See
docs/ARCHITECTURE.md, "Adding a real vision model".
"""

from __future__ import annotations

import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Protocol

from vericlaim.agents import AgentError
from vericlaim.models import ErrorState, Evidence
from vericlaim.text import (
    DAMAGE_WORDS,
    NO_DAMAGE_WORDS,
    detect_severity,
    detect_sides,
    has_any,
    normalize,
    slugify,
)


class VisionBackend(Protocol):
    name: str

    def analyze(self, path: Path) -> dict:
        """Return {"zone": str, "damage": bool, "severity": str, "sides": list[str],
        "confidence": float}. Raise AgentError on unusable input."""


class SvgAnnotationBackend:
    name = "svg-annotations"

    def analyze(self, path: Path) -> dict:
        try:
            root = ET.parse(path).getroot()
        except ET.ParseError as exc:
            raise AgentError(ErrorState.LOW_QUALITY, f"unreadable image ({exc})") from exc

        texts = []
        for el in root.iter():
            tag = el.tag.rsplit("}", 1)[-1]
            if tag in ("title", "desc", "text") and el.text and el.text.strip():
                texts.append(el.text.strip())
        if not texts:
            raise AgentError(ErrorState.LOW_QUALITY, "image carries no readable content")

        blob = " ".join(texts)
        norm = normalize(blob)
        if has_any(norm, NO_DAMAGE_WORDS):
            damage, severity = False, "none"
        elif has_any(norm, DAMAGE_WORDS):
            damage, severity = True, detect_severity(blob) or "moderate"
        else:
            raise AgentError(ErrorState.LOW_QUALITY, "no damage information could be read")

        zone = ""
        for text in texts:
            if ":" in text:
                left, right = (part.strip() for part in text.split(":", 1))
                zone = right if " zone " in normalize(left) else left
        zone = zone or texts[0]
        sides = detect_sides(zone) or detect_sides(blob)
        return {
            "zone": zone,
            "damage": damage,
            "severity": severity,
            "sides": sorted(sides),
            "confidence": 0.9,
        }


_BACKENDS: dict[str, VisionBackend] = {".svg": SvgAnnotationBackend()}


def register_backend(extension: str, backend: VisionBackend) -> None:
    _BACKENDS[extension.lower()] = backend


def analyze(path: Path) -> Evidence:
    if not path.is_file():
        raise AgentError(ErrorState.INVALID_INPUT, f"attachment not found: {path.name}")
    backend = _BACKENDS.get(path.suffix.lower())
    if backend is None:
        raise AgentError(
            ErrorState.EXTRACTION_FAILED,
            f"no vision backend configured for {path.suffix} files",
        )
    result = backend.analyze(path)
    zone = result["zone"]
    if result["damage"]:
        text = f"The image shows {result['severity']} damage on: {zone}."
    else:
        text = f"The image shows no notable damage on: {zone}."
    return Evidence(
        evidence_id=f"ev-image-{slugify(path.stem)}",
        source_type="image",
        source_ref=f"{path.name}#{slugify(zone)}",
        claim=text,
        confidence=result["confidence"],
        attributes={
            "kind": "image_damage",
            "zone": zone,
            "damage": result["damage"],
            "severity": result["severity"],
            "sides": result["sides"],
            "backend": backend.name,
        },
    )
