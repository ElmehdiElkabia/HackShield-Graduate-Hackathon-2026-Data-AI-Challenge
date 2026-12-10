"""Draft letter to the customer, one template per kind of decision.

Task T10. Fixed templates, not a model, so a letter can't promise anything the evidence
doesn't say. It never mentions fraud, the score or evidence IDs: a signal is not proof
(clause C-04), so the customer is never accused. A person checks each letter before it is sent.
"""

from app.agents.form import eur
from app.consistency import attribute, damaged_photos, missing_description, photos, wrong_date
from app.data import load_clauses
from app.models import Decision, EvidenceStore

# What to ask about, for each contradiction, without saying what was found.
POINTS_TO_CHECK = {
    "quote_before_incident": "the date on the repair quote",
    "amount_mismatch": "the amount requested, compared with the repair quote",
    "quote_not_for_incident": "what the repair quote covers",
    "photo_quote_zone_mismatch": "which part of the car is damaged",
    "declared_side_mismatch": "where the car was hit",
    "impact_denied": "whether there was a collision",
    "different_dates": "the date of the incident",
    "severity_mismatch": "how badly the car is damaged",
}
SOURCE_NAMES = {
    "form": "your claim form",
    "pdf": "the repair quote",
    "image": "the photos",
    "contract": "your contract",
}

def write_letter(decision: Decision, store: EvidenceStore) -> str:
    day = attribute(store, "ev-form-incident-date", "incident_date")
    if decision.decision == "covered":
        body = accepted(decision, store, day)
    elif decision.decision == "not_covered":
        body = refused(decision, store, day)
    elif decision.route == "fraud_review":
        body = points_to_check(store, day)
    else:
        body = more_information(decision, store, day)
    return "\n".join([f"Claim {decision.claim_id}", "", "Dear customer,", "", *body, "", "The claims team", ""])

def accepted(decision: Decision, store: EvidenceStore, day: str) -> list[str]:
    quote = attribute(store, "ev-pdf-estimate-amount", "amount_eur")
    asked = attribute(store, "ev-form-estimated-amount", "amount_eur")
    deductible = attribute(store, "ev-policy-deductible", "deductible_eur")

    lines = [
        f"Your claim for the incident of {day} is accepted.",
        "",
        "How we calculated the payment:",
        f"  Repair quote: {eur(quote)}",
    ]
    if asked is not None and asked < quote:
        lines.append(f"  Amount you asked for: {eur(asked)}")
    lines += [f"  Deductible: -{eur(deductible)}", f"  Amount to pay: {eur(decision.eligible_amount_eur)}"]
    if decision.route == "human_review":
        lines += ["", "A person will approve the payment."]
    return lines + reasons(decision) + clauses(decision) + automatic_notice(decision, store)

def refused(decision: Decision, store: EvidenceStore, day: str) -> list[str]:
    lines = [f"We are sorry: your claim for the incident of {day} is not covered by your contract."]
    return lines + reasons(decision) + clauses(decision) + automatic_notice(decision, store)

def points_to_check(store: EvidenceStore, day: str) -> list[str]:
    lines = [
        f"We need to check a few points before we can decide on your claim for the incident of {day}.",
        "A specialist will look at your file and contact you.",
    ]
    found = [issue.code for issue in store.consistency.details if issue.contradiction]
    points = [POINTS_TO_CHECK[code] for code in found if code in POINTS_TO_CHECK]
    if points:
        lines += ["It would help if you could tell us more about:", *bullets(points)]
    lines += ["", "This check is part of your contract (clause C-04). Nothing has been decided against you."]
    return lines

def more_information(decision: Decision, store: EvidenceStore, day: str) -> list[str]:
    lines = [f"We need a little more information before we can decide on your claim for the incident of {day}."]
    wanted = documents_to_send(decision, store)
    if wanted:
        lines += ["", "Please send us:", *bullets(wanted)]
        if "C-03" in decision.cited_clauses:
            lines += ["", "Clause C-03 of your contract asks for a description and evidence of the damage."]
    else:
        lines += ["", "A person will look at your file and contact you."]
    return lines

def documents_to_send(decision: Decision, store: EvidenceStore) -> list[str]:
    # Our own problem, like the vision model being off: a new photo would not help.
    our_problem = any(error.code == "internal_error" for error in decision.errors)
    doubts = {issue.code for issue in store.consistency.details}
    wanted = []
    if missing_description(store):
        wanted.append("a description of what happened")
    if "two_places_described" in doubts:
        wanted.append("a short note that says where the car is damaged")
    if doubts & {"impact_unclear", "other_cause_described"}:
        wanted.append("a short note that says how the car was damaged")
    if "impact_described" in doubts:
        wanted.append("a short note that says which came first, the impact or the breakdown")
    if store.get("ev-pdf-estimate-amount") is None:
        wanted.append("a repair quote showing the total cost")
    elif store.get("ev-pdf-estimate-date") is None or store.get("ev-pdf-estimate-zone") is None:
        wanted.append("a repair quote showing its date and the damaged zone")
    if attribute(store, "ev-form-incident-date", "in_future") or wrong_date(store):
        wanted.append("the correct date of the incident")
    if attribute(store, "ev-form-incident-type", "incident_type") == "collision":
        if not photos(store):
            if not our_problem:
                wanted.append("photos of the damage")
        elif not damaged_photos(store):
            wanted.append("photos where the damage is clearly visible")
    for error in decision.errors:
        if error.file_id and error.code != "internal_error":
            filename = error.message.split(":")[0]  # agent messages start with the file name
            wanted.append(f"a clearer copy of {filename}")
    return wanted

def reasons(decision: Decision) -> list[str]:
    """The arbiter's reasons, in words a customer can read. The amount has its own section."""
    lines = []
    for a in decision.assertions:
        if a.clause_ids != ["C-05"]:
            lines.append(a.statement.removesuffix(" The claim is not covered.").replace("_", " "))
    return ["", "Why:", *bullets(lines)] if lines else []

def clauses(decision: Decision) -> list[str]:
    cited = [c for c in load_clauses() if c.clause_id in decision.cited_clauses]
    if not cited:
        return []
    title = "The contract clause we applied:" if len(cited) == 1 else "The contract clauses we applied:"
    return ["", title, *bullets(f'{c.clause_id}, {c.title}: "{c.text}"' for c in cited)]

def automatic_notice(decision: Decision, store: EvidenceStore) -> list[str]:
    if decision.route != "automatic":
        return []
    used = {store.get(i).source_type for i in decision.citations if store.get(i)}
    names = [SOURCE_NAMES[source] for source in SOURCE_NAMES if source in used]
    listed = ", ".join(names[:-1]) + (" and " if len(names) > 1 else "") + names[-1]
    return ["", f"This decision was made automatically from {listed}. You can ask for a person to review it."]

def bullets(items) -> list[str]:
    return [f"- {item}" for item in items]
