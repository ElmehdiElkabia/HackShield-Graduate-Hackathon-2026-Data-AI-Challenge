"""Claims sent through the API that must not be paid, refused or suspected by mistake."""

import json
import time

import pytest
from fastapi.testclient import TestClient

from app.config import DATA_DIR
from app.data import load_kit_claims
from app.main import app
from eval.perturbations import ACCUSING_WORDS

SAMPLE_DIR = DATA_DIR / "sample-claim"
DRAWING = SAMPLE_DIR / "damage-left-side.svg"  # shows the front left door
QUOTE = SAMPLE_DIR / "repair-estimate.txt"  # front left too, 1850 EUR

client = TestClient(app)

def analyse(number=1, files=(DRAWING, QUOTE), policy_id=None, **incident):
    """Sends a kit claim with another incident, under a new claim number, and waits for the result."""
    data = load_kit_claims()[number - 1]
    del data["attachments"]
    data["claim_id"] = "CLM-TEST-777"
    data["policy_id"] = policy_id or data["policy_id"]
    data["incident"] |= incident
    data["incident"] = {name: value for name, value in data["incident"].items() if value is not None}

    parts = [("files", (path.name, path.read_bytes())) for path in files]
    sent = client.post("/claims", data={"claim": json.dumps(data)}, files=parts)
    assert sent.status_code == 202, sent.text
    deadline = time.monotonic() + 5
    while time.monotonic() < deadline:
        job = client.get(sent.json()["status_url"]).json()
        if job["status"] in ("done", "failed"):
            assert job["status"] == "done", job
            check_proofs(job["result"])
            return job["result"]
        time.sleep(0.01)
    raise AssertionError("the job did not finish")

def check_proofs(result):
    known = {fact["evidence_id"] for fact in result["evidence_store"]["evidences"]}
    assert set(result["citations"]) <= known
    assert not any(word in result["letter"]["text"].lower() for word in ACCUSING_WORDS)

def clauses(result):
    return {clause for reason in result["assertions"] for clause in reason["clause_ids"]}

def answer(result):
    return f"{result['decision']} {result['route']}"

def assert_paid(result):
    assert (answer(result), result["eligible_amount_eur"]) == ("covered automatic", 1550)
    assert clauses(result) == {"C-01", "C-05"}

def assert_a_person_looks(result):
    assert (answer(result), result["eligible_amount_eur"]) == ("undetermined human_review", None)
    assert "C-03" in clauses(result)
    assert result["fraud_score"] < 0.30

def assert_contradiction(result):
    assert (answer(result), result["eligible_amount_eur"]) == ("undetermined fraud_review", None)
    assert "C-04" in clauses(result)

def test_the_normal_claim_is_paid():
    assert_paid(analyse())

@pytest.mark.parametrize("description", [None, "", "   ", "\n\t  ", "...", "-"])
def test_no_description_goes_to_a_person(description):
    result = analyse(description=description)

    assert_a_person_looks(result)
    assert "no description" in result["explanation"]
    assert "a description of what happened" in result["letter"]["text"]
    assert result["fraud_score"] == 0.05  # the same as a normal claim

def test_no_description_does_not_stop_a_refusal():
    assert answer(analyse(4, files=[QUOTE], description="")) == "not_covered automatic"

@pytest.mark.parametrize("description", [
    "There was no collision.",
    "There was no collision at all.",
    "No impact happened.",
    "There wasn't any crash.",
    "The collision never happened.",
    "Nothing hit my car.",
    "My car was not hit.",
    "I did not have an accident.",
    "I was not involved in a collision.",
    "It was not a collision.",
    "The damage appeared without any impact.",
    "Il n'y a eu aucun choc.",
    "The collision didn\u2019t happen.",  # the apostrophe of a phone
    "Il n'y a pas eu de collision.",
    "Je n'ai pas eu d'accident.",
    "Ce n'était pas une collision.",
    "La collision n'a jamais eu lieu.",
    "Personne ne m'a percuté.",
    "Ma voiture n'a pas été heurtée.",
    "Je n'ai rien heurté.",
    "Les dégâts sont apparus sans aucun choc.",
])
def test_a_denied_collision_is_a_contradiction(description):
    result = analyse(description=description)

    assert_contradiction(result)
    assert "no collision" in result["explanation"]
    assert {"ev-form-incident-type", "ev-form-described-impact"} <= set(result["citations"])
    assert "whether there was a collision" in result["letter"]["text"]

@pytest.mark.parametrize("description", [
    "The other driver says there was no collision.",
    "There was no collision with another car.",
    "There was no impact on the rear bumper.",
    "There was no collision, but a truck hit me.",
    "There was no collision, I just found scratches on my door.",
    "It was as if there was no impact.",
    "L'autre conducteur dit qu'il n'y a eu aucun choc.",
    "Il n'y a eu aucun choc avec une autre voiture.",
    "Ce n'était pas un accident, il m'a percuté exprès.",
    "There was no collision. The engine stopped.",  # probably the wrong type of incident
    "La boîte de vitesses a cassé, sans choc.",
])
def test_an_unclear_collision_goes_to_a_person(description):
    result = analyse(description=description)

    assert_a_person_looks(result)
    assert "C-04" not in clauses(result)
    if "engine" not in description and "vitesses" not in description:
        assert "how the car was damaged" in result["letter"]["text"]

@pytest.mark.parametrize("description", [
    "My car is not damaged.",
    "There is no damage.",
    "A car hit me. There is no damage.",
    "My front left door is fine.",
    "Nothing is broken, my car is intact.",
    "Il n'y a aucun dégât.",
    "Ma voiture n'est pas abîmée.",
    "Un choc sur un parking, sans dégâts.",
])
def test_a_customer_without_damage_goes_to_a_person(description):
    result = analyse(description=description)

    assert_a_person_looks(result)
    assert "no damage" in result["explanation"]

@pytest.mark.parametrize("description", [
    "A car hit my front left door.",
    "Un camion a percuté ma portière avant gauche.",
    "Hit by another car while turning right.",
    "Une voiture m'a heurté en tournant à droite.",
    "A van hit me. There were no injuries after the collision.",
    "Un choc sur un parking, sans blessé.",
    "A car hit me but no accident report was written.",
    "I have never had an accident before. A taxi hit me.",
    "The driver did not stop after the collision.",
    "No collision with a person, but I hit a wall.",
    "Il n'y a pas eu de constat après l'accident.",
    "My front left door and my front left wing were damaged.",
    "Ma portière et mon aile avant gauche sont abîmées après un choc.",
    "The front left door and the rear right door were damaged.",
    "A car came from the right and hit my front left door.",
    "The right side is not damaged, only the front left door.",
    "The other driver left without stopping.",
    "His front right bumper hit my front left door.",
    "Le côté droit n'a rien. Le choc est à l'avant gauche.",
    "Choc sur le côté.",  # doesn't say which side
    "A car hit me. The other car is not damaged.",
    "A car hit me. Everyone is fine.",
    "There is no damage on the right side, only on the front left door.",
    "Nothing happened to me, but my left door is dented.",
    "Une voiture m'a percuté, sans dommage corporel.",
])
def test_an_honest_description_is_paid(description):
    assert_paid(analyse(description=description))

@pytest.mark.parametrize("description", [
    "Only my front right door was damaged.",
    "The front-right wing is dented.",
    "A car hit the right side.",
    "A car hit me at the rear left.",
    "My rear right door was hit.",
    "Seule la portière avant droite a été endommagée.",
    "L'aile avant droite est enfoncée.",
    "Choc à l'arrière gauche.",
    "Les portières droites sont rayées.",
])
def test_another_place_on_the_car_is_a_contradiction(description):
    result = analyse(description=description)

    assert_contradiction(result)
    assert {"ev-form-described-place", "ev-image-left-side-damage"} <= set(result["citations"])
    assert "front and left sides" in result["explanation"]

def test_a_side_we_are_not_sure_about_goes_to_a_person():
    result = analyse(description="En sortant du parking à droite, j'ai heurté un poteau.")

    assert_a_person_looks(result)
    assert "C-04" not in clauses(result)

def changed(folder, path, *pairs):
    text = path.read_text(encoding="utf-8")
    for old, new in pairs:
        assert old in text
        text = text.replace(old, new)
    copy = folder / path.name
    copy.write_text(text, encoding="utf-8")
    return copy

@pytest.mark.parametrize("zone, expected", [
    ("aile avant gauche et portiere arriere gauche", "undetermined human_review"),  # no photo of the second one
    ("aile avant droite", "undetermined fraud_review"),
    ("portiere avant droite et aile arriere gauche", "undetermined fraud_review"),
    ("portiere gauche", "covered automatic"),
    ("pare-chocs avant", "covered automatic"),
    ("portieres", "covered automatic"),  # doesn't say which ones
])
def test_a_quote_for_another_place(tmp_path, zone, expected):
    quote = changed(tmp_path, QUOTE, ("aile avant gauche et portiere avant gauche", zone))

    assert answer(analyse(files=[DRAWING, quote])) == expected

def test_a_drawing_we_dont_know_is_only_a_doubt(tmp_path):
    drawing = changed(tmp_path, DRAWING, ("gauche", "droite"))

    result = analyse(files=[drawing, QUOTE])

    assert_a_person_looks(result)
    assert "C-04" not in clauses(result)

MECHANICAL = ["mechanical_failure", "engine_failure"]

@pytest.mark.parametrize("kind", MECHANICAL)
@pytest.mark.parametrize("description", [
    "A car hit me while parking. The impact damaged my left front door, then the engine stopped.",
    "The engine stopped after a collision with a truck.",
    "Le moteur est tombé en panne après un choc.",
    "Une voiture m'a percuté, puis le moteur s'est arrêté.",
    "The other driver says there was no collision, but the engine broke.",
])
def test_a_breakdown_after_an_impact_goes_to_a_person(kind, description):
    result = analyse(type=kind, description=description)

    assert_a_person_looks(result)
    assert "C-02" in clauses(result)
    assert "impact" in result["explanation"]
    assert "Not scored" not in str(result["fraud_signals"])
    assert "the impact or the breakdown" in result["letter"]["text"]

@pytest.mark.parametrize("kind", MECHANICAL)
@pytest.mark.parametrize("description", [
    "Engine failure without a collision.",
    "The engine stopped on the motorway. No impact.",
    "The gearbox broke. Nobody hit me.",
    "Panne de moteur sans aucun choc.",
    "Il n'y a pas eu d'accident, la courroie a cassé.",
    "The engine overheated in a traffic jam.",
    "Le moteur cogne et chauffe dans les embouteillages.",
    "The collision warning light came on, then the engine stopped.",
    "",
])
def test_a_clear_breakdown_is_still_refused(kind, description):
    result = analyse(type=kind, description=description)

    assert answer(result) == "not_covered automatic"
    assert clauses(result) == {"C-02"}
    assert (result["fraud_score"], result["fraud_risk"]) == (0.0, "low")

IMPACT = "A car hit me, then the engine stopped."

def test_an_impact_changes_nothing_without_collision_cover():
    result = analyse(4, files=[QUOTE], description=IMPACT)

    assert answer(result) == "not_covered automatic"

def test_an_impact_changes_nothing_outside_the_policy_dates():
    result = analyse(type="mechanical_failure", description=IMPACT, date="2027-01-05")

    assert answer(result) == "not_covered automatic"

def test_an_impact_does_not_hide_a_contradiction():
    result = analyse(type="mechanical_failure", description=IMPACT, date="2026-11-25")  # after the quote

    assert_contradiction(result)

def test_another_side_than_the_quote_goes_to_a_person(tmp_path):
    drawing = tmp_path / "photo.svg"
    drawing.write_text("<svg><text>Vehicule : dommage visible</text></svg>", encoding="utf-8")  # no side

    result = analyse(files=[drawing, QUOTE], description="Hit on the right side.")

    assert_a_person_looks(result)
    assert "the repair quote shows damage on the front and left sides" in result["explanation"]
    assert "ev-pdf-estimate-zone" in result["citations"]

def test_the_explanation_gives_every_reason_for_the_review(tmp_path):
    drawing = changed(tmp_path, DRAWING, ("gauche", "droite"))  # not the kit's drawing, so we don't trust it

    result = analyse(files=[drawing, QUOTE], description="")

    assert_a_person_looks(result)
    assert "There is no description" in result["explanation"]
    assert "The photos show damage on the front and right sides" in result["explanation"]
    assert "The confidence is only 60%" in result["explanation"]
    assert "not a chance of being right" in result["explanation"]

def test_every_fact_says_why_it_has_its_confidence():
    facts = {fact["evidence_id"]: fact for fact in analyse()["evidence_store"]["evidences"]}

    assert all(fact["attributes"]["confidence_reason"].startswith("Fixed at ") for fact in facts.values())
    assert facts["ev-form-incident-date"]["attributes"]["confidence_reason"] == "Fixed at 1.00: copied from the form."
    assert "drawing of the kit" in facts["ev-image-left-side-damage"]["attributes"]["confidence_reason"]

def test_the_decision_is_as_sure_as_its_weakest_proof():
    result = analyse()
    facts = {fact["evidence_id"]: fact for fact in result["evidence_store"]["evidences"]}

    assert result["confidence"] == min(facts[i]["confidence"] for i in result["citations"])

def test_kit_case_004_is_still_refused():
    result = analyse(4, files=[QUOTE])

    assert answer(result) == "not_covered automatic"
    assert (result["fraud_score"], result["fraud_risk"]) == (0.0, "low")
    assert clauses(result) == {"C-02"}

@pytest.mark.parametrize("files", [
    ["damage-left-side.svg", "repair-estimate.txt"],
    ["damage-left-side.svg", "damage-front-bumper.svg", "damage-rear-view.svg", "repair-estimate.txt"],
    ["damage-front-bumper.svg"],
    [],
])
def test_a_policy_without_dates_is_never_paid(files):
    result = analyse(1, [SAMPLE_DIR / name for name in files], policy_id="POL-SYN-001")

    assert_a_person_looks(result)
    assert "The policy has no dates" in result["explanation"]

def test_a_policy_without_dates_still_refuses_a_breakdown():
    result = analyse(1, policy_id="POL-SYN-001", type="engine_failure", description="The engine stopped on the motorway.")

    assert answer(result) == "not_covered automatic"
    assert "C-02" in clauses(result)
