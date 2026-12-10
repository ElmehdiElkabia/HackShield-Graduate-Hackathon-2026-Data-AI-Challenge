"""Where the car is damaged: finds "front left" in a text, and compares two sources.

Task T27. A place is a set of sides, for example {"front", "left"}. Front or rear and left or right are
compared apart, because front left and front right have a word in common but are not the same.
"""

import re
from typing import Literal

from app.text import CORRECTION, plain

Place = set[str]

SIDE_WORDS = {
    "avant": "front", "front": "front", "face": "front",
    "arriere": "rear", "arrieres": "rear", "rear": "rear", "back": "rear",
    "gauche": "left", "gauches": "left", "left": "left",
    "droite": "right", "droit": "right", "droites": "right", "droits": "right", "right": "right",
}
# French garages write "AVG" for "avant gauche".
SHORT = {"avg": "avant gauche", "avd": "avant droit", "arg": "arriere gauche", "ard": "arriere droit"}
OPPOSITES = [{"front", "rear"}, {"left", "right"}]
EITHER_SIDE = {"lateral", "laterale", "side", "cote"}  # these only say "left or right"

SIDE = r"(?:front|rear|back|left|right|avant|arriere|gauche|droite?)"
PART = r"(?:side|corner|end|bumper|door|wing|fender|light|cote|pare-chocs|portiere|porte|aile|phare)"
LEFT_RIGHT = r"(?:left|right|gauche|droite?)\b"

# Everyday words that look like a side of the car. Without this, "I came back to my car"
# would say "hit at the back", and an honest customer would be sent to fraud review.
NOT_A_SIDE = re.compile(
    r"\b(?:c[ao]me|coming|go|going|went|got|get) back\b|\bback (?:to|home|seat|road|street|pain)\b|\brear.?view\b"
    r"|\bin front of\b|\b(?:car|vehicle|driver) in front\b|\ben face\b|\bface a\b"
    r"|\bmarche arriere\b|\ben arriere\b"
    r"|\bright (?:of way|after|before|when|as|at|away|now|there|next|into|behind|through|where|outside)\b"
    r"|\btout droit\b|\bpriorite a (?:gauche|droite)\b"
    # the road, not the car: "turning right", "a car came from the left", "parked on the right side of the road"
    r"|\b(?:turn(?:s|ed|ing)?|swerv\w+|steer\w+|veer\w+|mov(?:ed|ing)|look(?:ed|ing)|pull(?:ed|ing)|merg\w+"
    r"|overt\w+|pass(?:ed|ing)|c[ao]m(?:e|es|ing)|arriv\w+)(?: \w+)?"
    rf"(?: (?:to|on|from|over|out))? (?:the )?{LEFT_RIGHT}(?! (?:{SIDE} )?{PART}\b)"
    rf"|\b(?:tourn|vir|braqu|rabatt|regard|doubl|depass|ven|arriv)\w+ (?:a|de|par|vers|sur) (?:la |ma )?{LEFT_RIGHT}"
    r"|\b(?:left|right)(?:-hand)? lane\b|\bvoie de (?:gauche|droite)\b"
    r"|\b(?:(?:left|right|other)(?:-hand)? )?side (?:of (?:the |a )?)?(?:road|street|motorway|car park)\b"
    rf"|\bcote (?:{LEFT_RIGHT} )?de la (?:route|rue|chaussee)\b|\ba cote (?:de|du|des|d')"
    # "the driver left", "I left the car park"
    r"|\b(?:i|he|she|they|we|who|driver|just|had|has|have|then) left\b"
    r"|\bleft (?:without|with|the|a|an|my|his|her|their|our|home|work|it|in|at|before|after)\b"
    # "avant" also means "before": "avant le feu rouge", "avant de partir"
    r"|\bavant (?:le|la|les|l'|que|qu'|un|une|mon|ma|mes|ce|cette|minuit|midi|\d|(?:de |d')\w+(?:er|ir|re)\b)"
    # the other car: "his front right bumper", "the rear of the other car", "I hit the back of a van"
    rf"|\b(?:his|her|their|the other (?:car|driver|vehicle)'s) (?:{SIDE}[ -])+"
    rf"|\b(?:{SIDE}[ -])+(?:{PART} )?(?:of (?:the other|another|his|her|their)|de (?:l'autre|sa))\b"
    rf"|\b(?:hit|struck|touched|bumped|ran into|crashed into) (?:the )?(?:{SIDE} )+(?:{PART} )?of (?!my|our)"
    r"|\b(?:heurte|percute|touche|tamponne) (?:l'|le )(?:avant|arriere) (?:de la|du|d'une?) "
    # "the right door, not the left one"
    rf"|\b(?:not|instead of|rather than|pas|plutot que) (?:on |at |sur |a )?(?:the |la |le |l'"
    rf"|celle de )?(?:{PART} )?{SIDE}\b"
)
UNDAMAGED = re.compile(
    r"(?:\bnot|n't|\bnever) (?:\w+ )?(?:damaged|hit|touched|dented|scratched|affected)\b"
    r"|\b(?:undamaged|unharmed|intacte?s?)\b|\b(?:is|are) (?:fine|ok)\b"
    r"|\bno (?:visible )?(?:damage|impact|dent|scratch)"
    r"|\bn'(?:est|etait|sont) pas (?:\w+ )?(?:abime|touche|endommage|raye|casse|enfonce)"
    r"|\bn'(?:a|ont) (?:rien|pas)\b|\b(?:aucun|sans|pas de) (?:dommage|degat|choc|impact)"
)
# Words about the car. "I left the car park on the right" has none, so we are not sure what is on the right.
ABOUT_THE_CAR = re.compile(
    r"\b(?:side|door|wing|fender|bumper|wheel|light|headl|corner|mirror|window|panel|boot|trunk|hood|bonnet"
    r"|cote|aile|portiere|porte|pare-choc|roue|phare|retroviseur|vitre|coffre|capot|carrosserie"
    r"|hit|struck|impact|collision|crash|collid|damage|dent|scratch|bump|brok|crush|smash|rear.ended"
    r"|choc|accroch|heurt|percut|touch|tamponn|embouti|endommag|degat|dommage|abime|raye|rayure|enfonc|cass|plie)"
)
FROM_BEHIND = re.compile(r"\b(?:from behind|par derriere)\b")
PART_END = re.compile(r"[.,;:!?+&]|\b(?:and|but|then|only|et|mais|puis|seulement)\b")
SENTENCE_END = re.compile(r"[.;!?]+")
CONTRAST = re.compile(
    r"\b(?:but(?! also)|however|yet|although|though|whereas|actually|in fact|mais(?! aussi)|pourtant|cependant"
    r"|alors que|en fait|en realite)\b"
)
ONLY = re.compile(r"\b(?:only|solely|seule?s?|seulement|uniquement)\b")

def places_in(text: str, only_sure: bool = False) -> list[Place]:
    """Each place a text gives. "Rear door, and left wing" has two. "My car" has none."""
    places = []
    for part in PART_END.split(after_correction(text)):
        place = place_in(part)
        if only_sure and not ABOUT_THE_CAR.search(part):
            continue
        if place and not UNDAMAGED.search(part):
            places.append(place)
    return places

def place_in(part: str) -> Place:
    words = re.findall(r"[a-z]+", part)
    place = {SIDE_WORDS[word] for word in words if word in SIDE_WORDS}
    if not place & {"left", "right"} and EITHER_SIDE.intersection(words):
        place |= {"left", "right"}
    return place

def after_correction(text: str) -> str:
    """"The left door, sorry, I mean the right door" only keeps the right door."""
    text = re.sub(rf"\b(?:{'|'.join(SHORT)})\b", lambda match: SHORT[match[0]], plain(text))
    versions = [NOT_A_SIDE.sub(" ", FROM_BEHIND.sub("rear", version)) for version in CORRECTION.split(text)]
    with_a_place = [version for version in versions if place_in(version)]
    if len(with_a_place) < 2:
        return " ".join(versions)
    return with_a_place[-1]

def contradicts_itself(text: str) -> bool:
    """"Hit on the left, but the damage is on the right", or one door that is damaged and not damaged."""
    text = after_correction(text)
    said = [places_in(part) for part in CONTRAST.split(text)]
    if any(compare(different(said[:i]), different(said[i:])) == "other" for i in range(1, len(said))):
        return True

    sentences = SENTENCE_END.split(text)
    said = [places_in(sentence) for sentence in sentences]
    for i, sentence in enumerate(sentences):
        if ONLY.search(sentence) and compare(said[i], different(said[:i] + said[i + 1:])) == "other":
            return True

    parts = [part for part in PART_END.split(text) if place_in(part)]
    fine = [exact_part(part) for part in parts if UNDAMAGED.search(part)]
    damaged = [exact_part(part) for part in parts if not UNDAMAGED.search(part)]
    return any(part in damaged for part in fine)

def different(groups: list[list[Place]]) -> list[Place]:
    """All the places, each one once."""
    return list({frozenset(place) for places in groups for place in places})

def exact_part(text: str) -> tuple[frozenset[str], str | None]:
    part = re.search(rf"\b{PART}", text)
    return frozenset(place_in(text)), part and part[0]

def clash(one: Place, two: Place) -> bool:
    """Can't these be the same place? Left and rear can: the rear left corner."""
    return any(one & sides and two & sides and not one & two & sides for sides in OPPOSITES)

def compare(ones: list[Place], twos: list[Place]) -> Literal["same", "other", "unclear"] | None:
    """Do two sources speak of the same place? None when one of them doesn't say."""
    if not ones or not twos:
        return None
    if any(one & two and not clash(one, two) for one in ones for two in twos):
        return "same"
    if all(clash(one, two) for one in ones for two in twos):
        return "other"
    return "unclear"

def names(sides: Place) -> str:
    return " and ".join(sorted(sides)) + (" side" if len(sides) == 1 else " sides")
