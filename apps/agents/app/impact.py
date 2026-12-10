"""Was there an impact? Reads it in the customer's own words, with rules.

Task T27. A collision is only covered if there was one (clause C-01), and a breakdown is only excluded
if no collision caused it (clause C-02). So the words must agree with the declared type.
When we find "no" or "never" near an impact and don't know what it means, we say "unclear".
"""

import re
from typing import Literal

from app.places import places_in
from app.text import plain

Impact = Literal["reported", "denied", "unclear"]

MECHANICAL_TYPES = {"mechanical_failure", "engine_failure"}

NOT = r"(?:\bnot|n't|\bnever)"
EVENT = r"(?:collisions?|impacts?|crash(?:es)?|accidents?|chocs?|accrochages?)\b"
REAL = r"(?:(?:real|actual|physical|car|road|vehicle|kind of|sort of) )*"
HIT = r"(?:hit|struck|touched|bumped|crashed|collided|rear-ended)\b"
HIT_FR = r"(?:heurte|percute|touche|tamponne|accroche)(?:e?s?)\b"
MY_CAR = r"(?:i|we|(?:my|the|our) (?:car|vehicle))"
BIG = r"(?:(?:very|too|that|tres|si|trop) )?(?:bad|big|large|major|serious|severe|violent|grave|gros|grosse|important|serieu|majeur)"

IMPACT = re.compile(
    rf"\b{EVENT}|\b(?:hit|struck|crash|collid|rear.ended|side.?swiped|smash|(?:ran|drove|slammed|bumped|fell) into|ran over)"
    r"|\b(?:bumped|scraped) (?:my|the|a|into|against|on)\b|\bj'ai (?:racle|frotte|cogne)"
    r"|\b(?:heurt|percut|accroch|tamponn|embouti(?!ll)|rentree? dedans|carambolage"
    r"|tape (?:un|une|dans|le|la|contre)\b|(?:entree?s?|came|come|been) (?:en|in|into) contact)"
)
# These also tell of a contact, but a breakdown can have them too: "the engine knocks" (cogne).
SMALL_IMPACT = re.compile(r"\b(?:bump(?!er)|scratch|scrap|touch|frott|cogn|rayure|raye)")

DENIAL = re.compile("|".join([
    rf"(?:\bno|\bnor|\bwithout|{NOT})(?: an?y?| such)? {REAL}{EVENT}",
    rf"{NOT}(?: been)? (?:(?:involved )?in|had|have|caused by|due to|from) an?y? {REAL}{EVENT}",
    rf"\b{EVENT} (?:did not|didn't|never|has not|hasn't) (?:happen|occur|take|took)\w*",
    rf"\b(?:nobody|no one|nothing|no (?:other )?(?:car|vehicle|driver)) (?:has |had |ever )?{HIT}",
    rf"\b{MY_CAR} (?:was|were|has|have|had)(?: not|n't| never)(?: been)? {HIT}",
    rf"\b{MY_CAR} (?:(?:did not|didn't) (?:hit|touch|collide with)|(?:have not|haven't|never) {HIT}(?: with)?) (?:any|a )",
    r"\bnothing happened\b(?! to)|\brien ne s'est passe\b",
    rf"\b(?:aucune?|sans|sans aucune?|ni|jamais (?:eu )?(?:de|d')|pas (?:(?:eu|subi) )?(?:de|une?|le moindre)"
    rf"|pas (?:(?:eu|subi) )?d'|pas eu) ?{EVENT}(?! {BIG})",
    rf"\bpas (?:d'une?|due?s? a une?|causee?s? par une?) {EVENT}",
    rf"\b{EVENT} n'a (?:pas|jamais) (?:eu lieu|ete)\b(?! {BIG})",
    rf"\b(?:personne|rien|aucune? \w+) n(?:e m)?'(?:a|ont) {HIT_FR}",
    rf"\bn'(?:ai|avons|a) (?:rien|pas)(?: ete)? {HIT_FR}|\bn'(?:ai|avons|a) {HIT_FR} (?:personne|rien|aucune?)\b",
]))
# "No collision with a person", "no impact on the rear": something else may have been hit.
ONLY_A_PART = re.compile(r" ?(?:with|on|to|against|from|avec|sur|contre|a l|au|du cote|dans le cote)\b")

NO = r"(?:\b(?:no|zero|not|never|nobody|nothing|neither|none|without|ne|pas|aucune?|jamais|personne|rien|ni|sans)\b|n't\b|\bn')"
NEAR_A_NO = re.compile(rf"{NO}[a-z']{{0,15}} ?(?:[a-z'-]{{1,20}} ){{0,5}}?(?:{IMPACT.pattern})|\b{EVENT}(?: [a-z'-]+){{0,2}} {NO}")
INVENTED = re.compile(
    r"\b(?:made up|invented|faked?|staged|already (?:there|damaged|dented|scratched)|invente|deja (?:la|abime|raye|casse))"
)
# A "no" about something else: "I could not avoid the collision", "nobody was hurt in the accident".
SOMETHING_ELSE = re.compile(
    rf"\b(?:avoid|evit|see|seen|saw|vu|voir|hear|stop|brak|frein|slow|react|expect|remember|souvien"
    r"|hurt|injur|bless|wound|witness|temoin|there when|police|report|constat|airbag|belt|time|fast|vite"
    r"|insurance|assurance|licen[cs]e|permis|fault|faute|responsib|responsable|caused? the|guilty|know|sais|other (?:damage|car)|until|avant (?:le|l'))"
    rf"|\b{BIG}"
)
NOT_THE_EVENT = re.compile(
    r"\b(?:no |without (?:an? )?|aucun |sans |pas de )?(?:accident|collision|crash|impact) "
    r"(?:report|statement|form|warning|alarm|alert|sensor|detection|barrier|insurance|cover|history)\w*"
    r"|\b(?:never had|not had|n't had|jamais eu) (?:an? |any |d'|un |de )?(?:accident|collision)s? (?:before|avant|in|for|since|depuis|en)\b"
    r"|\b(?:no|any|without|aucun|sans) (?:previous|prior|earlier|other|autre|precedente?|ancien) "
    r"(?:accident|collision|impact|crash|choc)s?"
    r"|\bno accidents? (?:in|for|since|before|until)\b[^.,;]*"
    r"|\bhit the (?:brakes?|gas|pedal|road|horn|clutch)\b"
)
# Someone else says it, or it isn't sure.
DOUBT = re.compile(
    r"\b(?:if|says?|said|claims?|claimed|told|tells|according|thinks?|thought|believes?|maybe|perhaps|probably"
    r"|whether|unsure|not sure|don't know|denies|denied|si|dit|disent|affirme\w*|pretend\w*|selon|peut-etre"
    r"|crois|croit|pense|doute|parait|sais pas)\b|\?"
)
NOT_THE_OTHER = "".join(rf"(?<!{word} )" for word in ("other", "his", "her", "their", "autre"))
CAR = rf"\b{NOT_THE_OTHER}(?:car|vehicle|voiture|vehicule)"
PART = rf"\b{NOT_THE_OTHER}(?:door|wing|bumper|side|portiere|porte|aile|pare-chocs|cote)"
DAMAGED = r"(?:damaged|dented|scratched|broken|endommage|abime|raye|casse)(?:e?s?)\b"
INTACT = (
    rf"(?: \w+)? (?:(?:is|was|n'est|n'etait|n'a)(?: not|n't| pas)(?: been| ete)? {DAMAGED}"
    r"|(?:is|was|est) (?:fine|ok|undamaged|intacte?)\b)"
)
NO_DAMAGE = re.compile("|".join([
    r"\b(?:no|without(?: any)?|aucun|sans(?: aucun)?|pas (?:eu )?de) (?:visible |real )?(?:damage|dommage|degat)s?\b"
    r"(?! (?:to|on|apart|except|sur|a|au|corporel))",
    rf"{CAR}{INTACT}",
    rf"\bnothing (?:is|was) {DAMAGED}|\brien n'est {DAMAGED}",
]))
PART_NOT_DAMAGED = re.compile(rf"{PART}{INTACT}")
DAMAGE = re.compile(rf"\b(?:{DAMAGED}|dents?|scratch|crush|smash|bent|enfonc|degat|dommage)")
SENTENCE_END = re.compile(r"[.!?\n]+")
PART_END = re.compile(r"[.,;:!?\n]|\b(?:and|but|because|when|while|et|mais|car|quand|lorsque)\b")

def impact_in(description: str, mechanical: bool = False) -> Impact | None:
    """None when the description says nothing about it. A breakdown needs clearer words."""
    text = NOT_THE_EVENT.sub(" ", plain(description))
    denials = list(DENIAL.finditer(text))
    rest = DENIAL.sub(" ", text)
    reported = IMPACT.search(rest) or (not mechanical and SMALL_IMPACT.search(rest))

    if any(NEAR_A_NO.search(part) and not SOMETHING_ELSE.search(part) for part in PART_END.split(rest)):
        return "unclear"
    if not mechanical and INVENTED.search(rest):
        return "unclear"
    if not denials:
        return "reported" if reported else None

    partial = [ONLY_A_PART.match(text, denial.end()) for denial in denials]
    if reported:
        return "reported" if all(partial) else "unclear"
    if any(partial) or any(DOUBT.search(s) for s in SENTENCE_END.split(text) if DENIAL.search(s)):
        return "unclear"
    return "denied"

def says_no_damage(description: str) -> bool:
    """"My car is fine." Not "my right door is fine, only the left one is dented"."""
    text = plain(description)
    rest = PART_NOT_DAMAGED.sub(" ", NO_DAMAGE.sub(" ", text))
    if DAMAGE.search(rest):
        return False
    if NO_DAMAGE.search(text):
        return True
    return bool(PART_NOT_DAMAGED.search(text)) and not places_in(description)
