from time import perf_counter

import pytest

from app.places import compare, contradicts_itself, places_in

LEFT, RIGHT, FRONT, REAR = {"left"}, {"right"}, {"front"}, {"rear"}

@pytest.mark.parametrize("one, two, expected", [
    ([FRONT | LEFT], [FRONT | LEFT], "same"),
    ([FRONT | LEFT], [LEFT], "same"),
    ([FRONT | LEFT], [FRONT | RIGHT], "other"),  # both are at the front, but not at the same place
    ([FRONT | LEFT], [REAR | LEFT], "other"),
    ([LEFT], [REAR], "unclear"),  # it may be the rear left corner
    ([LEFT | RIGHT], [LEFT], "same"),
    ([FRONT | LEFT, REAR | RIGHT], [REAR | RIGHT], "same"),
    ([FRONT | LEFT, FRONT | RIGHT], [REAR], "other"),
    ([], [REAR], None),
    ([LEFT], [], None),
])
def test_compare(one, two, expected):
    assert compare(one, two) == expected
    assert compare(two, one) == expected

@pytest.mark.parametrize("text, expected", [
    ("The front left door", [FRONT | LEFT]),
    ("The front-right wing", [FRONT | RIGHT]),
    ("La portière avant droite", [FRONT | RIGHT]),
    ("The front left door and the rear right door", [FRONT | LEFT, REAR | RIGHT]),
    ("Lateral impact", [LEFT | RIGHT]),
    ("Rear lateral impact", [REAR | LEFT | RIGHT]),
    ("Hit from behind", [REAR]),
    ("The passenger door on the right was hit", [RIGHT]),
    ("The right door, not the left one", [RIGHT]),
    ("The right side is fine, the left door is dented", [LEFT]),
])
def test_places(text, expected):
    assert places_in(text) == expected

@pytest.mark.parametrize("text", [
    "I left my car in the street.",
    "A car came from the right.",
    "Une voiture venait de droite.",
    "I swerved to the right.",
    "I parked on the right side of the road.",
    "His front right bumper hit me.",
    "J'ai fait marche arrière.",
    "Avant de partir, j'ai regardé à gauche.",
    "Garé à côté d'un camion.",
])
def test_not_a_place_on_the_car(text):
    assert places_in(text) == []

@pytest.mark.parametrize("text", ["I went out of the car park on the right.", "En sortant du parking à droite."])
def test_a_side_of_something_else_is_not_sure(text):
    assert places_in(text) == [RIGHT]
    assert places_in(text, only_sure=True) == []

@pytest.mark.parametrize("words", ["left ", "front-", "his front ", "turn left ", "a", "not the left ", "the left but ", "only left. "])
def test_a_strange_text_is_not_slow(words):
    start = perf_counter()
    contradicts_itself((words * 5000)[:5000])

    assert perf_counter() - start < 1

@pytest.mark.parametrize("text, expected", [
    ("Hit on the left, but the damage is on the right.", True),
    ("Choc à gauche. En réalité c'est à droite.", True),
    ("Only the left door is damaged. The right wing too.", True),
    ("My left door is dented. My left door is not damaged.", True),
    ("The left door and the right door are dented.", False),
    ("The right side is fine, but the left door is dented.", False),
    ("The left door is dented, but the left mirror is not damaged.", False),
    ("My car was hit.", False),
])
def test_a_text_that_contradicts_itself(text, expected):
    assert contradicts_itself(text) == expected

@pytest.mark.parametrize("text, expected", [
    ("The right door, sorry, I mean the left door.", [LEFT]),
    ("Portière droite, ou plutôt gauche.", [LEFT]),
    ("The left door is dented. Correction: it was on Monday.", [LEFT]),
    ("Portière AVG", [FRONT | LEFT]),
    ("Aile ARD", [REAR | RIGHT]),
])
def test_places_after_a_correction(text, expected):
    assert places_in(text) == expected
