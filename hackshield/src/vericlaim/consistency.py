"""Consistency auditor: cross-checks evidence from different modalities.

Reads only the EvidenceStore. Each issue names the evidence ids it compares.
"""

from __future__ import annotations

from vericlaim.models import Consistency, EvidenceStore, Issue
from vericlaim.text import (
    BODYWORK_WORDS,
    ENGINE_WORDS,
    SEVERITY_RANK,
    has_any,
    normalize,
)

AMOUNT_TOLERANCE = 0.15  # relative gap between declared amount and estimate

CONTRADICTIONS = {
    "estimate_before_incident",
    "amount_mismatch",
    "severity_mismatch",
    "zone_mismatch",
    "estimate_incident_mismatch",
}


def audit(store: EvidenceStore) -> Consistency:
    issues: list[Issue] = []
    inc_date = store.first("incident_date")
    inc_type = store.first("incident_type")
    desc = store.first("incident_description")
    declared = store.first("declared_amount")
    est_amount = store.first("estimate_amount")
    est_date = store.first("estimate_date")
    est_zone = store.first("estimate_zone")
    images = store.of_kind("image_damage")

    if inc_date and est_date and est_date.value < inc_date.value:
        issues.append(Issue(
            code="estimate_before_incident",
            message=(f"The repair estimate is dated {est_date.value}, before the declared "
                     f"incident date {inc_date.value}."),
            evidence_ids=[est_date.evidence_id, inc_date.evidence_id],
        ))

    if declared and est_amount and est_amount.value > 0:
        gap = abs(declared.value - est_amount.value) / est_amount.value
        if gap > AMOUNT_TOLERANCE:
            issues.append(Issue(
                code="amount_mismatch",
                message=(f"Declared amount {declared.value:g} EUR differs from the estimate "
                         f"{est_amount.value:g} EUR ({gap:.0%} gap)."),
                evidence_ids=[declared.evidence_id, est_amount.evidence_id],
                value=round(gap, 4),
            ))

    if desc and images:
        declared_sev = desc.attributes.get("declared_severity")
        worst = max(images, key=lambda e: SEVERITY_RANK.get(e.attributes["severity"], 0))
        worst_rank = SEVERITY_RANK.get(worst.attributes["severity"], 0)
        if declared_sev == "severe" and worst_rank < SEVERITY_RANK["severe"]:
            issues.append(Issue(
                code="severity_mismatch",
                message=(f"The declaration describes severe damage, but the worst damage seen "
                         f"on the images is {worst.attributes['severity']}."),
                evidence_ids=[desc.evidence_id, worst.evidence_id],
            ))
        elif declared_sev == "minor" and worst_rank == SEVERITY_RANK["severe"]:
            issues.append(Issue(
                code="severity_mismatch",
                message="The declaration describes minor damage, but an image shows severe damage.",
                evidence_ids=[desc.evidence_id, worst.evidence_id],
            ))

        declared_sides = set(desc.attributes.get("sides") or [])
        damaged = [e for e in images if e.attributes["damage"]]
        clear = [e for e in images if not e.attributes["damage"]]
        damaged_sides = {s for e in damaged for s in e.attributes["sides"]}
        if declared_sides and not declared_sides & damaged_sides:
            clear_same_side = [e for e in clear if declared_sides & set(e.attributes["sides"])]
            if clear_same_side:
                issues.append(Issue(
                    code="zone_mismatch",
                    message=(f"The declared impact side ({', '.join(sorted(declared_sides))}) "
                             f"shows no notable damage on the images."),
                    evidence_ids=[desc.evidence_id] + [e.evidence_id for e in clear_same_side],
                ))
            elif damaged:
                issues.append(Issue(
                    code="zone_mismatch",
                    message=(f"Damage is visible on {', '.join(sorted(damaged_sides))}, not on "
                             f"the declared side ({', '.join(sorted(declared_sides))})."),
                    evidence_ids=[desc.evidence_id] + [e.evidence_id for e in damaged],
                ))

    if inc_type and est_zone and inc_type.value == "mechanical_failure":
        zone = normalize(str(est_zone.value))
        if has_any(zone, BODYWORK_WORDS) and not has_any(zone, ENGINE_WORDS):
            issues.append(Issue(
                code="estimate_incident_mismatch",
                message=("The repair estimate lists bodywork parts while the declared "
                         "incident is a mechanical failure."),
                evidence_ids=[est_zone.evidence_id, inc_type.evidence_id],
            ))

    for missing in store.of_kind("missing_attachment"):
        issues.append(Issue(
            code="missing_evidence",
            message=missing.claim,
            evidence_ids=[missing.evidence_id],
        ))
    for unusable in store.of_kind("unusable_attachment"):
        issues.append(Issue(
            code="unusable_attachment",
            message=unusable.claim,
            evidence_ids=[unusable.evidence_id],
        ))

    if any(i.code in CONTRADICTIONS for i in issues):
        status = "inconsistent"
    elif issues:
        status = "ambiguous"
    else:
        status = "consistent"
    return Consistency(
        status=status,
        issues=[f"{i.code}: {i.message}" for i in issues],
        details=issues,
    )
