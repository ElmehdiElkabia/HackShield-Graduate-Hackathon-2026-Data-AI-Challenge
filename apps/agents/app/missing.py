"""Does the description say what happened? "N/A", "unknown" or "see photos" don't (clause C-03).

We can't list every way to leave a field blank. So we look for the opposite: at least one word about a car,
a road, damage or an accident.
"""

import re

from app.impact import IMPACT, OBSTACLE, SMALL_IMPACT
from app.places import ABOUT_THE_CAR, SIDE_WORDS
from app.text import plain

ABOUT_AN_ACCIDENT = re.compile(
    rf"{IMPACT.pattern}|{SMALL_IMPACT.pattern}|{ABOUT_THE_CAR.pattern}|\b(?:{'|'.join(SIDE_WORDS)}|{OBSTACLE})\b"
    r"|\b(?:cars?|vehicles?|trucks?|lorry|vans?|bus|taxis?|motor|bikes?|scooter|cycl|driv|drove|park|road|street"
    r"|traffic"
    r"|junction|roundabout|motorway|highway|tyres?|tires?|glass|windscreen|engine|stole|theft|vandal|hail|fire|flood"
    r"|storm|accident|incident|animal|deer|skid|slid|brak|key|broke|bent"
    r"|voitures?|vehicules?|auto|camion|moto|velo|conduct|chauff|stationn|gare[es]?\b|parking|route|rue|carrefour"
    r"|rond-point|pneu|pare-brise|moteur|vole[es]?\b|vandalis|grele|incendie|inond|tempete|sinistre|cerf|sanglier"
    r"|glisse"
    r"|derap|frein|recul|manoeuvr|cle\b|ice\b|icy|snow|fog|verglas|neige)"
)
# The name of a field, or a word with nothing said about it: "description of the accident: N/A", "collision: unknown".
WHAT = r"(?:accidents?|collisions?|impacts?|incidents?|damages?|chocs?|sinistres?|degats?|dommages?)"
NO_FACT = re.compile(
    rf"\b(?:description|details?|circumstances|circonstances|date|cause|nature) (?:of |de |du |des )?(?:the |la "
    rf"|l')?{WHAT}\b"
    rf"|\b{WHAT} (?:description|details?|circumstances)\b"
    rf"|\b{WHAT}[ :-]+(?:is |are |est |sont )?(?:unknown|n/?a\b|unspecified|not (?:known|specified|given)"
    r"|inconnue?s?|non (?:precise|renseigne|connu)e?s?)"
)

def says_nothing(description: str) -> bool:
    return not ABOUT_AN_ACCIDENT.search(NO_FACT.sub(" ", plain(description)))
