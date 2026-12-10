from time import perf_counter

import pytest

from app.impact import impact_in

@pytest.mark.parametrize("description", [
    "There has been no collision.",
    "No accident took place.",
    "My vehicle was never hit.",
    "I haven't hit anything.",
    "I wasn't in a collision.",
    "I never collided with anything.",
    "The damage was not caused by a collision.",
    "Nothing happened.",
    "Il n'y a jamais eu de choc.",
    "Je n'ai jamais eu d'accident ce jour-là.",
    "Je n'ai heurté personne.",
    "Mon véhicule n'a pas subi de collision.",
    "Il n'y a pas eu le moindre choc.",
])
def test_no_impact(description):
    assert impact_in(description) == "denied"

@pytest.mark.parametrize("description", [
    "There was zero collision that day.",  # a "no" we don't have a rule for
    "The supposed accident is not real.",
    "I made up the collision.",
    "The damage was already there.",
    "Aucune voiture n'est entrée en contact avec la mienne.",
    "Les rayures étaient déjà là.",
])
def test_not_clear(description):
    assert impact_in(description) == "unclear"

@pytest.mark.parametrize("description", [
    "I could not avoid the collision.",
    "Nobody was hurt in the accident.",
    "There was a collision and no witness.",
    "The airbags did not open in the crash.",
    "The collision was not my fault.",
    "It was not a big collision.",
    "Nobody saw the collision.",
    "The other driver did not have insurance when he hit me.",
    "Je n'ai pas pu éviter la collision.",
    "Personne n'a été blessé dans l'accident.",
    "Ce n'est pas un accident grave.",
    "Je ne suis pas responsable de l'accident.",
])
def test_the_no_is_about_something_else(description):
    assert impact_in(description) == "reported"

@pytest.mark.parametrize("description", ["", "My left door.", "Ma portière gauche est à changer."])
def test_says_nothing(description):
    assert impact_in(description) is None

@pytest.mark.parametrize("description, expected", [
    ("Le moteur cogne.", None),
    ("A scratching noise in the gearbox.", None),
    ("The engine stopped because a car smashed the front.", "reported"),
    ("My car fell into a ditch and the engine stopped.", "reported"),
    ("J'ai tapé un trottoir et le moteur s'est arrêté.", "reported"),
])
def test_a_breakdown_needs_clearer_words(description, expected):
    assert impact_in(description, mechanical=True) == expected

@pytest.mark.parametrize("words", [
    "n'", "no ", "pas de ", "collision not ", "no real ", "never hit ", "if ", "maybe a ", "almost ", "avoid a ", "d ", "a truck x ",
])
def test_a_strange_description_is_not_slow(words):
    start = perf_counter()
    impact_in((words * 5000)[:5000])

    assert perf_counter() - start < 1

@pytest.mark.parametrize("description, expected", [
    ("Je nie toute collision.", "denied"),
    ("La collision ne s'est jamais produite.", "denied"),
    ("There was no collision. In fact, nothing hit me.", "denied"),
    ("I'm not sure a car hit me. Actually, there was no collision.", "denied"),
    ("There was no collision. Actually, a car hit me.", "unclear"),
    ("A car hit me. Correction: it was on Monday.", "reported"),
    ("I dont think a car hit me.", "unclear"),
    ("There was no other collision. A van hit me.", "reported"),
    ("No accidents since 2010. A van hit me.", "reported"),
    ("There was no contact with the other driver after he hit me.", "reported"),
    ("Aucun contact avec l'autre conducteur.", None),
])
def test_more_impacts(description, expected):
    assert impact_in(description) == expected

@pytest.mark.parametrize("description", [
    "L'alerte collision s'est allumée, puis le moteur s'est arrêté.",
    "The anti-collision radar failed.",
    "Le système anti-collision est en panne.",
])
def test_a_part_of_the_car_is_not_an_impact(description):
    assert impact_in(description, mechanical=True) is None
