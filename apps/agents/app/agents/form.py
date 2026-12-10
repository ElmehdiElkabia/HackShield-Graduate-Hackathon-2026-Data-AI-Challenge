"""Form agent: turns the claim form and the policy into evidence.

Task T03. It only writes facts. Whether the claim is covered is decided later, by the arbiter.
"""

from datetime import date

from app.models import Evidence
from app.validation import CheckedClaim

def read_form(checked: CheckedClaim) -> list[Evidence]:
    claim, policy = checked.claim, checked.policy
    incident = claim.incident
    in_period = policy.effective_from <= incident.date <= policy.effective_to

    evidence = [
        Evidence(
            evidence_id="ev-form-incident-date",
            source_type="form",
            source_ref="claim#/incident/date",
            claim=f"The declared incident date is {incident.date}.",
            confidence=1.0,
            attributes={"incident_date": incident.date.isoformat(), "in_future": incident.date > today()},
        ),
        Evidence(
            evidence_id="ev-form-incident-type",
            source_type="form",
            source_ref="claim#/incident/type",
            claim=f"The declared incident type is {incident.type}.",
            confidence=1.0,
            attributes={"incident_type": incident.type, "description": incident.description},
        ),
    ]

    if claim.estimated_amount_eur is not None:
        evidence.append(Evidence(
            evidence_id="ev-form-estimated-amount",
            source_type="form",
            source_ref="claim#/estimated_amount_eur",
            claim=f"The policyholder asks for {eur(claim.estimated_amount_eur)}.",
            confidence=1.0,
            attributes={"amount_eur": claim.estimated_amount_eur},
        ))

    where = "inside" if in_period else "outside"
    evidence += [
        Evidence(
            evidence_id="ev-policy-period",
            source_type="contract",
            source_ref=f"{policy.policy_id}#period",
            claim=(
                f"The policy runs from {policy.effective_from} to {policy.effective_to}; "
                f"the incident date is {where} this period."
            ),
            confidence=1.0,
            attributes={
                "effective_from": policy.effective_from.isoformat(),
                "effective_to": policy.effective_to.isoformat(),
                "incident_in_period": in_period,
            },
        ),
        Evidence(
            evidence_id="ev-policy-coverage",
            source_type="contract",
            source_ref=f"{policy.policy_id}#coverage",
            claim=f"The policy ({policy.product}) covers: {', '.join(policy.coverage)}.",
            confidence=1.0,
            attributes={"product": policy.product, "coverage": policy.coverage},
        ),
        Evidence(
            evidence_id="ev-policy-deductible",
            source_type="contract",
            source_ref=f"{policy.policy_id}#deductible",
            claim=f"The deductible is {eur(policy.deductible_eur)}.",
            confidence=1.0,
            attributes={"deductible_eur": policy.deductible_eur},
        ),
    ]
    return evidence

def today() -> date:
    return date.today()

def eur(amount: float) -> str:
    return f"{amount:.2f}".rstrip("0").rstrip(".") + " EUR"
