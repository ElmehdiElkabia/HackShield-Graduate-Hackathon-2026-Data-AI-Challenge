"""Form agent: turns the claim form and the policy into evidence.

Task T03. It only writes facts. Whether the claim is covered is decided later, by the arbiter.
"""

import re
from datetime import date

from app.impact import MECHANICAL_TYPES, impact_in
from app.models import Evidence, Incident, Policy
from app.places import contradicts_itself, names, places_in
from app.text import dates_in, plain
from app.validation import CheckedClaim

ACCIDENT_WORDS = re.compile(
    r"\b(?:accident|collision|crash\w*|hit|struck|rear.ended|happened|occurred|took place|choc|percut\w*|heurt\w*"
    r"|accroch\w*|tampon\w*|c.est (?:arrive|passe|produit)|a eu lieu|survenu\w*)\b"
)
# "I went to the garage on 15 October", "my last accident": that date is not the one we look for.
OTHER_EVENT = re.compile(
    r"\b(?:after|since|before|until|apres|depuis|avant|jusqu|garage|police|expert|photo|quote|devis|report|declar"
    r"|call|appel|went|bought|ach[ae]t|repar|last|previous|first|earlier|dernier|premier|precedent|ancien)"
)
DATE_FIRST = re.compile(r"(?:on|le|in the night of|dans la nuit du)?(?: the)?")
CLAUSE_END = re.compile(r"[,:]|\b(?:and|then|but|et|puis|mais)\b")

def read_form(checked: CheckedClaim) -> list[Evidence]:
    claim, policy = checked.claim, checked.policy
    incident = claim.incident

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

    described = described_date(incident.description, incident.date)
    if described is not None:
        evidence.append(Evidence(
            evidence_id="ev-form-described-date",
            source_type="form",
            source_ref="claim#/incident/description",
            claim=f"The description says the accident was on {described}.",
            confidence=0.9,
            attributes={"described_date": described.isoformat()},
        ))
    evidence += described_facts(incident)

    product = f" ({policy.product})" if policy.product else ""
    evidence += [
        policy_period(policy, incident.date),
        Evidence(
            evidence_id="ev-policy-coverage",
            source_type="contract",
            source_ref=f"{policy.policy_id}#coverage",
            claim=f"The policy{product} covers: {', '.join(policy.coverage)}.",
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

def policy_period(policy: Policy, day: date) -> Evidence:
    start, end = policy.effective_from, policy.effective_to
    if start and end:
        in_period = start <= day <= end
        where = "inside" if in_period else "outside"
        statement = f"The policy runs from {start} to {end}; the incident date is {where} this period."
    else:
        in_period = None  # we don't know, which is not the same as "outside"
        statement = "The policy does not say when it starts and ends."

    return Evidence(
        evidence_id="ev-policy-period",
        source_type="contract",
        source_ref=f"{policy.policy_id}#period",
        claim=statement,
        confidence=1.0,
        attributes={
            "effective_from": start.isoformat() if start else None,
            "effective_to": end.isoformat() if end else None,
            "incident_in_period": in_period,
        },
    )

def described_facts(incident: Incident) -> list[Evidence]:
    """What the description says about the impact and the damaged place."""
    found = []
    mechanical = incident.type in MECHANICAL_TYPES
    impact = impact_in(incident.description, mechanical)
    # An impact in a collision is normal, so it doesn't need a fact.
    if impact in ("denied", "unclear") or (impact == "reported" and mechanical):
        statement = {
            "reported": "The description speaks of an impact.",
            "denied": "The description says there was no collision.",
            "unclear": "The description is not clear about whether there was a collision.",
        }[impact]
        found.append(("ev-form-described-impact", statement, {"impact": impact}))

    places = [place for place in places_in(incident.description) if place != {"left", "right"}]
    if places:
        statement = f"The description points to the {names(set().union(*places))} of the car."
        facts = {"places": [sorted(place) for place in places]}
        if contradicts_itself(incident.description):
            facts["contradicts_itself"] = True
        found.append(("ev-form-described-place", statement, facts))

    return [
        Evidence(
            evidence_id=evidence_id,
            source_type="form",
            source_ref="claim#/incident/description",
            claim=statement,
            confidence=0.9,
            attributes=attributes,
        )
        for evidence_id, statement, attributes in found
    ]

def described_date(description: str, declared: date) -> date | None:
    """The date of the accident in the customer's own words, or None when it isn't clear."""
    found = []
    for sentence in map(plain, re.split(r"[.!?;]\s+|\n", description)):
        for start, end, day in dates_in(sentence, declared, today()):
            if abs((day - declared).days) <= 1:
                return day  # the form is right, so the other dates are about something else
            if is_accident_date(sentence[:start], sentence[end:]):
                found.append(day)
    return found[0] if found else None

def is_accident_date(before: str, after: str) -> bool:
    """Is the date between these words the date of the accident? Says no when in doubt."""
    words = CLAUSE_END.split(before)[-1]  # "the accident on ..."
    if DATE_FIRST.fullmatch(before.strip()):
        words = after  # "On ..., a car hit me"
    return bool(ACCIDENT_WORDS.search(words)) and not OTHER_EVENT.search(words)

def today() -> date:
    return date.today()

def eur(amount: float) -> str:
    return f"{amount:.2f}".rstrip("0").rstrip(".") + " EUR"
