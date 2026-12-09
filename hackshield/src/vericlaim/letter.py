"""Letter drafter: a draft letter built from the Decision only (EN or FR).

The letter never mentions fraud to the policyholder: a fraud review is presented as an
additional verification, as clause C-04 says a signal is not proof.
"""

from __future__ import annotations

from vericlaim.models import Decision

_TEXT = {
    "en": {
        "header": "DRAFT LETTER - synthetic data, not a real insurance decision",
        "hello": "Dear policyholder,",
        "ref": "Claim reference: {claim_id}",
        "covered": (
            "We have reviewed your claim. The damage is covered under clause C-01 of your "
            "contract. The repair estimate is {estimate:g} EUR; your deductible of "
            "{deductible:g} EUR is subtracted (clause C-05). The amount we will pay is "
            "{eligible:g} EUR."
        ),
        "not_covered": (
            "We have reviewed your claim. Unfortunately it is not covered by your contract: "
            "{why}"
        ),
        "human_review": (
            "Your claim needs a review by one of our claims handlers before we can decide. "
            "{todo}They will contact you shortly."
        ),
        "fraud_review": (
            "Your claim needs additional checks before we can decide. A claims handler will "
            "contact you shortly; no action is needed from you for now."
        ),
        "missing": "Please send us: {items}. ",
        "bye": "Kind regards,\nClaims department (VeriClaim prototype)",
        "cites": "Evidence used: {cites}",
    },
    "fr": {
        "header": "PROJET DE LETTRE - donnees synthetiques, pas une decision d'assurance reelle",
        "hello": "Madame, Monsieur,",
        "ref": "Reference du dossier : {claim_id}",
        "covered": (
            "Nous avons examine votre declaration. Le dommage est couvert au titre de la "
            "clause C-01 de votre contrat. Le devis de reparation s'eleve a {estimate:g} EUR ; "
            "votre franchise de {deductible:g} EUR est deduite (clause C-05). Le montant "
            "pris en charge est de {eligible:g} EUR."
        ),
        "not_covered": (
            "Nous avons examine votre declaration. Elle n'est malheureusement pas couverte "
            "par votre contrat : {why}"
        ),
        "human_review": (
            "Votre dossier doit etre examine par un gestionnaire avant toute decision. "
            "{todo}Il vous contactera prochainement."
        ),
        "fraud_review": (
            "Votre dossier necessite des verifications complementaires avant toute decision. "
            "Un gestionnaire vous contactera prochainement ; aucune action n'est requise "
            "de votre part pour le moment."
        ),
        "missing": "Merci de nous transmettre : {items}. ",
        "bye": "Cordialement,\nService sinistres (prototype VeriClaim)",
        "cites": "Preuves utilisees : {cites}",
    },
}

_DECLINE_REASONS = {
    "en": {
        "C-01": ("clause C-01 covers collision damage only when your policy includes this "
                 "cover and the incident happens within the policy period."),
        "C-02": "clause C-02 excludes a mechanical failure without an insured collision.",
    },
    "fr": {
        "C-01": ("la clause C-01 ne couvre les dommages de collision que si la garantie est "
                 "souscrite et que le sinistre survient pendant la periode du contrat."),
        "C-02": "la clause C-02 exclut une panne mecanique sans collision assuree.",
    },
}

_MISSING_LABELS = {
    "en": {"repair_estimate": "the repair estimate", "damage_image": "photos of the damage"},
    "fr": {"repair_estimate": "le devis de reparation", "damage_image": "des photos du dommage"},
}


def draft_letter(decision: Decision, lang: str = "en") -> str:
    t = _TEXT[lang]
    if decision.decision == "covered" and decision.route == "automatic":
        body = t["covered"].format(
            estimate=decision.amounts.get("estimate_eur", 0),
            deductible=decision.amounts.get("deductible_eur", 0),
            eligible=decision.eligible_amount_eur or 0,
        )
    elif decision.decision == "not_covered":
        clause = next((c for c in decision.citations if c.startswith("C-")), None)
        why = _DECLINE_REASONS[lang].get(clause, decision.explanation)
        body = t["not_covered"].format(why=why)
    elif decision.route == "fraud_review":
        body = t["fraud_review"]
    else:
        missing = [
            _MISSING_LABELS[lang][c.removeprefix("ev-form-missing-").replace("-", "_")]
            for c in decision.citations
            if c.startswith("ev-form-missing-")
            and c.removeprefix("ev-form-missing-").replace("-", "_") in _MISSING_LABELS[lang]
        ]
        todo = t["missing"].format(items=", ".join(missing)) if missing else ""
        body = t["human_review"].format(todo=todo)

    return "\n\n".join([
        t["header"],
        t["ref"].format(claim_id=decision.claim_id),
        t["hello"],
        body,
        t["bye"],
        t["cites"].format(cites=", ".join(decision.citations) or "-"),
    ]) + "\n"
