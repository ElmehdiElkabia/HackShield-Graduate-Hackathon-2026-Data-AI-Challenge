from datetime import date

import pytest

from app.agents.voice import read_voice
from app.speech import Speech

def heard(text, language="fr", sure=True):
    return read_voice(Speech(text=text, language=language, sure=sure))

# What Whisper really wrote for test recordings, with its spelling mistakes.
FRENCH = (
    "Bonjour, mon numéro de police épaule, SYN-AUTO 001, le 17 novembre 2026, j'ai eu une collision en me garant. "
    "La portière avant gauche est abîmée, le devis du garage est de 1850 euros, je suis l'assuré."
)
ENGLISH = (
    "Hello, my policy number is POL-SYN-AUTO 001 On November 17, 2026, I hit a post while parking. "
    "The front left door is damaged. The garage estimate is €1,850. I am the policy holder."
)

@pytest.mark.parametrize("text, language, description", [
    (FRENCH, "fr", "J'ai eu une collision en me garant. La portière avant gauche est abîmée."),
    (ENGLISH, "en", "I hit a post while parking. The front left door is damaged."),
])
def test_a_complete_call_fills_every_field(text, language, description):
    claim, missing, warnings = heard(text, language)

    assert claim.model_dump() == {
        "policy_id": "POL-SYN-AUTO-001",
        "incident": {"date": date(2026, 11, 17), "type": "collision", "description": description},
        "estimated_amount_eur": 1850,
        "reported_by": "policyholder",
    }
    assert missing == []
    assert warnings == []

def test_nothing_said_means_nothing_filled():
    claim, missing, warnings = heard("Bonjour, je voudrais parler à quelqu'un.")

    assert missing == [
        "policy_id", "incident.date", "incident.type", "incident.description", "estimated_amount_eur", "reported_by",
    ]
    assert claim.policy_id is claim.estimated_amount_eur is claim.incident.date is None
    assert warnings == []

@pytest.mark.parametrize("text, policy", [
    ("Ma police c'est POL-SYN-AUTO-003.", "POL-SYN-AUTO-003"),
    ("Ma police d'assurance, c'est Paul Saint-Auto 003.", "POL-SYN-AUTO-003"),
    ("Numéro de police pole, tiré, saint, tiré, auto, tiré, zéro, zéro, deux.", "POL-SYN-AUTO-002"),
    ("Ma police est la POL SYN AUTO double zéro quatre.", "POL-SYN-AUTO-004"),
    ("Police SYN AUTO 001 17 novembre 2026.", "POL-SYN-AUTO-001"),
    ("Mon numéro de police est Paul-SYN-AUTO-TIRÉ001.", "POL-SYN-AUTO-001"),
    ("Mon numéro de police est POL-SYN-AUTO, tirez, 001.", "POL-SYN-AUTO-001"),
    ("This is about policy polls in Auto003.", "POL-SYN-AUTO-003"),
])
def test_policy_number(text, policy):
    assert heard(text)[0].policy_id == policy

@pytest.mark.parametrize("text", [
    "Ma police est la POL-SYN-AUTO-009.",  # not one of ours
    "Ma police est la POL-SYN-AUTO-001, ou POL-SYN-AUTO-002.",
    "J'ai perdu mon numéro de police.",
])
def test_unclear_policy_number_stays_empty(text):
    claim, missing, warnings = heard(text)

    assert claim.policy_id is None
    assert "policy_id" in missing
    assert len(warnings) == 1

def test_a_number_without_a_policy_is_not_a_policy():
    assert heard("Mon auto 001 est cassée.")[0].policy_id is None

@pytest.mark.parametrize("text, language, day", [
    ("C'était le 28 novembre 2026.", "fr", date(2026, 11, 28)),
    ("C'était le 28 novembre de 2026.", "fr", date(2026, 11, 28)),
    ("C'était le 1er décembre 2026.", "fr", date(2026, 12, 1)),
    ("C'était le premier décembre 2026.", "fr", date(2026, 12, 1)),
    ("C'était le 03/06/2026.", "fr", date(2026, 6, 3)),
    ("Le 17 novembre 2026, non pardon, le 18 novembre 2026.", "fr", date(2026, 11, 18)),
    ("It was on November 28th, 2026.", "en", date(2026, 11, 28)),
    ("It was on the 28th of November 2026.", "en", date(2026, 11, 28)),
])
def test_date(text, language, day):
    assert heard(text, language)[0].incident.date == day

@pytest.mark.parametrize("text, language", [
    ("C'était le 17 novembre.", "fr"),
    ("It was on November 17.", "en"),
    ("C'était hier.", "fr"),
    ("It was yesterday.", "en"),
    ("It was on 03/06/2026.", "en"),  # in March or in June?
    ("C'était le 17 novembre 2026. Ma police date du 3 janvier 2026.", "fr"),
    ("C'était le 17 novembre 2099.", "fr"),
    ("Ma police date du 3 janvier 2026. J'ai eu un accident hier.", "fr"),
    ("Ma police date du 3 janvier 2026. L'accident était le 17 novembre.", "fr"),
])
def test_unclear_date_stays_empty(text, language):
    claim, missing, warnings = heard(text, language)

    assert claim.incident.date is None
    assert "incident.date" in missing
    assert warnings

@pytest.mark.parametrize("text, amount", [
    ("Le devis est de 1850 euros.", 1850),
    ("Le devis est de 1 850 euros.", 1850),
    ("Le devis est de 1.850 €.", 1850),
    ("Le devis est de 1850,50 euros.", 1850.50),
    ("Le devis est de 1850 euros et 50 centimes.", 1850.50),
    ("The quote is €1,850.", 1850),
    ("The quote is €1,850.75.", 1850.75),
    ("Le devis est de 1200 euros, ma franchise est de 300 euros.", 1200),
    ("En 2026 850 euros.", 850),
])
def test_amount(text, amount):
    assert heard(text)[0].estimated_amount_eur == amount

@pytest.mark.parametrize("text, warned", [
    ("Entre 1000 et 2000 euros.", True),
    ("C'est 1000 euros ou 1500 euros.", True),
    ("Quelques milliers d'euros.", True),
    ("Ma franchise est de 300 euros.", False),
    ("Mon moteur est en panne depuis 2 jours.", False),
])
def test_unclear_amount_stays_empty(text, warned):
    claim, _, warnings = heard(text)

    assert claim.estimated_amount_eur is None
    assert any("amount" in warning for warning in warnings) == warned

@pytest.mark.parametrize("text, kind", [
    ("Une autre voiture m'a percuté.", "collision"),
    ("On m'a rentré dedans.", "collision"),
    ("Mon moteur est tombé en panne, il n'y a pas eu de collision.", "mechanical_failure"),
    ("My car was stolen.", "theft"),
    ("Bris de glace sur ma voiture.", "glass"),
    ("Ma voiture a un problème.", None),
    ("Je suis tombé en panne puis une voiture m'a percuté.", None),
    ("Il n'y a pas eu de collision.", None),
])
def test_incident_type(text, kind):
    assert heard(text)[0].incident.type == kind

@pytest.mark.parametrize("text, who", [
    ("Je suis l'assuré.", "policyholder"),
    ("Je suis la titulaire du contrat.", "policyholder"),
    ("I'm the policyholder.", "policyholder"),
    ("Je suis le courtier de la cliente.", "broker"),
    ("Je ne suis pas l'assuré.", None),
    ("Je suis Karim.", None),
])
def test_reporter(text, who):
    assert heard(text)[0].reported_by == who

def test_the_description_does_not_repeat_the_other_fields():
    claim, _, _ = heard(
        "Bonjour, numéro de police pole, tiré, sain, tiré, auto, tiré, zéro, zéro, deux. Hier, mon moteur est tombé "
        "en panne sur l'autoroute, il n'y a pas eu de collision."
    )

    assert claim.incident.description == (
        "Mon moteur est tombé en panne sur l'autoroute, il n'y a pas eu de collision."
    )

def test_the_description_leaves_out_a_corrected_date():
    claim, _, _ = heard(
        "C'était le 17 novembre, non pardon, le 18 novembre 2026. On m'a rentré dedans au feu rouge."
    )

    assert claim.incident.date == date(2026, 11, 18)
    assert claim.incident.description == "On m'a rentré dedans au feu rouge."

def test_a_denied_accident_is_never_left_out():
    claim, _, _ = heard("Le garage demande 1200 euros mais il n'y a pas eu de collision.")

    assert "pas eu de collision" in claim.incident.description

def test_other_languages_give_no_field():
    claim, missing, warnings = heard("POL-SYN-AUTO-001 17 novembre 2026 1850 euros", language="ar")

    assert len(missing) == 6
    assert claim.policy_id is None
    assert "French and English" in warnings[0]

def test_a_bad_recording_has_a_warning():
    assert "hard to hear" in heard(FRENCH, sure=False)[2][0]
