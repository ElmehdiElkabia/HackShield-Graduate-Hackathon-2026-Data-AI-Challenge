"""Form agent: turns the structured claim form into evidence."""

from __future__ import annotations

from vericlaim.models import Claim, Evidence
from vericlaim.text import detect_severity, detect_sides


def analyze(claim: Claim) -> list[Evidence]:
    inc = claim.incident
    sides = sorted(detect_sides(inc.description))
    severity = detect_severity(inc.description)
    type_conf = 0.85 if inc.type_inferred else 1.0
    type_note = " (inferred from the description)" if inc.type_inferred else ""

    return [
        Evidence(
            evidence_id="ev-form-incident-date",
            source_type="form",
            source_ref="claim#/incident/date",
            claim=f"The declared incident date is {inc.date.isoformat()}.",
            confidence=1.0,
            attributes={"kind": "incident_date", "value": inc.date.isoformat()},
        ),
        Evidence(
            evidence_id="ev-form-incident-type",
            source_type="form",
            source_ref="claim#/incident/type",
            claim=f"The declared incident type is {inc.type}{type_note}.",
            confidence=type_conf,
            attributes={"kind": "incident_type", "value": inc.type, "inferred": inc.type_inferred},
        ),
        Evidence(
            evidence_id="ev-form-incident-description",
            source_type="form",
            source_ref="claim#/incident/description",
            claim=f"The policyholder describes: \"{inc.description}\"",
            confidence=1.0,
            attributes={
                "kind": "incident_description",
                "value": inc.description,
                "sides": sides,
                "declared_severity": severity,
            },
        ),
        Evidence(
            evidence_id="ev-form-declared-amount",
            source_type="form",
            source_ref="claim#/estimated_amount_eur",
            claim=f"The declared estimated amount is {claim.estimated_amount_eur:g} EUR.",
            confidence=1.0,
            attributes={"kind": "declared_amount", "value": claim.estimated_amount_eur},
        ),
    ]
