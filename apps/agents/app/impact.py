"""Was there an impact? Reads it in the customer's own words, with rules.

Task T27. A collision is only covered if there was one (clause C-01), and a breakdown is only excluded
if no collision caused it (clause C-02). So the words must agree with the declared type.

The answer is "reported", "denied" or "unclear". It is "unclear" when the customer is not sure, almost had
an accident, says two different things, or writes a "no" near an impact that no rule below understands.
"""

import re
from typing import Literal

from app.places import places_in
from app.text import CORRECTION, plain

Impact = Literal["reported", "denied", "unclear"]

MECHANICAL_TYPES = {"mechanical_failure", "engine_failure"}

NOT = r"(?:\bnot|n't|\bnever)"
EVENT = (
    r"(?:coll?iss?ions?|impacts?|crash(?:es)?|acc?idents?|accrochages?|carambolages?|pile-?ups?"
    r"|(?<!pare-)(?<!pare )(?<!anti-)(?<!anti )chocs?)\b"
)
DENIED_EVENT = rf"(?:{EVENT}|(?:contacts?|incidents?|sinistres?)\b)"  # these only count after a "no"
REAL = r"(?:(?:real|actual|physical|car|road|vehicle|kind of|sort of) )*"
INTO = r"(?:ran|run|drove|driven|crashed|bumped|slammed|backed|reversed|rolled|smashed) into|c[ao]me into contact"
HIT = (
    r"(?:hit|struck|touched|bumped|crashed|collided|rear-?ended|rammed|smashed|clipped|scraped|side-?swiped|shunted"
    rf"|{INTO}|in contact)\b"
)
HIT_NOW = (
    r"(?:hit(?:ting)?|strik(?:e|ing)|touch(?:ing)?|bump(?:ing)?|crash(?:ing)?|collid(?:e|ing)|ramm?(?:ing)?"
    r"|smash(?:ing)?"
    r"|scrap(?:e|ing)|(?:run(?:ning)?|driv(?:e|ing)|back(?:ing)?|revers(?:e|ing)) into|com(?:e|ing) into contact)\b"
)
HIT_FR = (
    r"(?:(?:heurt|percut|touch|tamponn|accroch|cogn|tap|renvers|fauch|defonc|accident)(?:ee?s?|er)|embouti(?:e?s?|r)"
    r"|(?:rentr|fonc)(?:ee?s?|er) (?:dedans|dans))\b"
)
ANY_HIT = rf"(?:{HIT}|{HIT_NOW}|{HIT_FR})"
MY_CAR = r"(?:i|we|(?:my|the|our) (?:car|vehicle))"
OTHER_ONE = r"(?:(?:other |single )?(?:car|vehicle|driver|truck|lorry|van|bus|person|object|animal))"
BIG = (
    r"(?:(?:very|too|that|tres|si|trop) )?(?:bad|badly|big|large|major|serious|severe|violent|violemment|grave|gros"
    r"|grosse"
    r"|important|serieu|majeur|hard\b|huge|small\b|minor|slight|leger|petite?\b|fort\b|gravite)"
)

# The little words between "not" and the impact: "not [involved in any kind of] accident".
LINK = (
    r"(?:an?|any|one|such|ever|even|been|being|be|was|were|is|are|had|has|have|having|got|there|in|into|of|at|all|kind"
    r"|sort|type|real|actual|physical|car|road|traffic|vehicle|involved|caused|due|to|from|by|because|result|suffered"
    r"|single|the slightest|the least)"
)
NOUN_LINK = r"(?:an?|any|such|single|kind|sort|type|of|real|actual|physical|car|road|traffic|vehicle)"
LINK_FR = (
    r"(?:de|une?|le moindre|la moindre|aucune?|eu|eut|ete|subi|connu|ait|y|a|en|implique|victime|causee?s?|due?s?|par"
    r"|suite"
    r"|quelconque|veritable|reel(?:le)?|seule?|collision et|ni|choc ni|accident ni)"
)

OBSTACLE = (
    r"(?:walls?|trees?|pol(?:e|es)|posts?|barriers?|ditch(?:es)?|kerbs?|curbs?|fences?|guard ?rails?|bollards?"
    r"|railings?"
    r"|hedges?|embankment|ravine|bridge|fosse|mur|muret|arbre|poteau|barriere|glissiere|trottoir|talus|ravin|rambarde"
    r"|cloture|haie|pont|rocher)"
)
SOME_WORDS = r"(?: [a-z'-]+){0,3}?"
IMPACT = re.compile("|".join([
    rf"\b{EVENT}",
    r"\b(?:hit|struck|strikes?\b|crash|collid|rear.?end|side.?swip|t-?bon(?:e|ed|ing)\b|smash|ramm(?:ed|ing)|shunt"
    r"|wreck"
    r"|overturn|flipped|roll(?:ed)? over|(?:ran|run|drove|slammed|bumped|fell) into|r[au]n (?:it |him |her "
    r"|them )?over)",
    r"\b(?:bumped|scraped|clipped) (?:my|me|the|a|into|against|on)\b|\b(?:fell|landed) on(?:to)? (?:my|the|our)\b",
    rf"\b[a-z]+ (?:into|against) (?:me|us|mine|my (?:car|vehicle|front|rear|left|right|door|bumper|bonnet)|"
    rf"(?:[a-z'-]+ ){{0,3}}?{OBSTACLE})\b",
    rf"\b(?:went|slid|skidded|rolled|ended|flew|drove|thrown|fell){SOME_WORDS} (?:through|over|in|off){SOME_WORDS}"
    r" (?:kerb|curb|ditch|fence|hedge|barrier|embankment|ravine|wall)s?\b",
    rf"\bpris (?:une?|le|la) (?:{OBSTACLE}|choc|coup)\b",
    r"\b(?!(?:push|pull|tow|roll|steer|mov|got))[a-z]+ off the road\b|\bsortie? de (?:la )?route\b|\btonneaux?\b",
    r"\bj'ai (?:racle|frotte|cogne)",
    r"\b(?:heurt|percut|accroch|tamponn|encastr|emplafonn|embouti(?!ll)|carambolage"
    r"|fauche[er]?\b|cartonn|accidentee?s?\b|renversee? (?:par|un|une|ma|mon)\b|defonce (?:ma|mon|le|la)\b|(?:rentr"
    r"|fonc)(?:ee?|er) dedans"
    r"|tape (?:un|une|dans|le|la|contre)\b|(?:entree?s?|came|come|been) (?:en|in|into) contact)",
    rf"\b(?:fini|termine|parti|alle|glisse|derape|rentre|fonce|projete|tombe|roule){SOME_WORDS} (?:dans|contre|sur)"
    rf"{SOME_WORDS} (?:{OBSTACLE}|(?:ma|mon|notre|une?) (?:voiture|vehicule|autre))\b",
]))
# These also tell of a contact, but a breakdown can have them too: "the engine knocks" (cogne).
SMALL_IMPACT = re.compile(r"\b(?:bump(?!er)|scratch|scrap|touch|frott|cogn|rayure|raye)")

# For a breakdown: "another driver [a word we don't know] my car". Maybe an impact, maybe only some help.
HELPED = (
    r"(?:tow|took|take|help|pull|push|carri|brought|recover|jump|stop|pick|saw|seen|warn|told|tell|follow|pass|overt"
    r"|let"
    r"|gave|lent|transport|deliver|escort|collect|fix|repair|check|inspect|call|contact|assist|left|sold|rescu|flash"
    r"|honk"
    r"|advis|ask|and\b|or\b|near|behind|beside|of\b|for\b|to\b|in\b|like|than|that\b|is\b|was\b|on\b|at\b|with|not\b)"
)
HELPED_FR = (
    r"(?:aid|depann|remorqu|assist|tract|emmen|ramen|pris|pouss|doubl|depass|vu|preven|averti|signal|klaxon|laiss|dit"
    r"|conseil|suivi|transport|recuper|repar|attend|demand|chang|rempla|factur|vendu|pret)"
)
OTHERS = (
    r"(?:car|vehicle|truck|lorry|van|bus|coach|taxi|motorbike|motorcycle|scooter|tractor|trailer|driver|biker|cyclist"
    r"|motorist|neighbou?r|man|woman|guy|kid|person|animal)"
)
OTHERS_FR = (
    r"(?:vehicule|voiture|camion|camionnette|poids lourd|bus|taxi|moto|scooter|tracteur|conducteur|automobiliste"
    r"|chauffard|chauffeur|voisin|type|animal|cerf|sanglier|chevreuil)"
)
MAYBE_AN_IMPACT = re.compile("|".join([
    rf"\b(?:someone|somebody|(?:an?|another|other|some) (?:[a-z]+ )?{OTHERS})(?: (?:has|had|just|then|suddenly))*"
    rf" (?!{HELPED})[a-z]+(?: (?:into|against|on|over))? (?:my|our|me|us|mine)\b",
    rf"\b(?:une?|autre) (?:autre )?{OTHERS_FR}(?: (?:m'a|m'est|nous a) (?!{HELPED_FR})[a-z]+"
    rf"| (?:a|est) (?!{HELPED_FR})[a-z]+ (?:dans |sur |contre )?(?:ma|mon|notre)\b)",
    r"\b(?:dented|crumpled|caved in|flattened)\b|\b(?:enfonc|froiss|broy)\w+ (?:le |la |mon |ma )?"
    r"(?:capot|portiere|aile|pare-chocs|carrosserie|avant|arriere)\b",
]))

DENIAL = re.compile("|".join([
    rf"\b(?:no|nor|neither|without)(?: {NOUN_LINK})* {DENIED_EVENT}",
    rf"{NOT}(?: {LINK})* {DENIED_EVENT}",
    rf"\bwithout (?:(?:being|having|getting|been) )*(?:{HIT}|{HIT_NOW}(?: (?:any|a )))",
    rf"\b{EVENT}(?: [a-z'-]+){{0,6}}? (?:did not|didn't|never|has not|hasn't)(?: ever)? (?:happen|occur|exist|take"
    rf"|took)\w*",
    rf"\bat no (?:time|point|moment)(?: [a-z'-]+){{0,6}}? (?:{DENIED_EVENT}|{ANY_HIT})",
    rf"\b(?:nobody|no one|nothing|no {OTHER_ONE}|not (?:one|a single) {OTHER_ONE})(?: (?:has|had|have|ever"
    rf"|even))* {HIT}"
    rf"(?! (?:\w+ )?(?:except|but|{BIG}))|\b{HIT} (?:no one|nobody|nothing)\b",
    rf"\b{MY_CAR} (?:was|were|has|have|had)(?: not|n't| never)(?: (?:been|ever|even|got))* {HIT}(?! {BIG})",
    rf"\b{MY_CAR} (?:(?:did not|didn't) {HIT_NOW}(?: with| into)?|(?:have not|haven't|never) {HIT}(?: with)?)"
    r"(?= any|(?: a)? [a-z]*thing| an?\b|\s*(?:[.,;!]|$))",
    r"\bnothing happened\b(?! to (?:me|us|any|the))|\brien ne s'est passe\b|\bne s'est rien passe\b",
    rf"\bnothing to do with (?:any |an? |the )?{REAL}{EVENT}|\brien a voir avec (?:une? |le |la )?{EVENT}",
    rf"\bi (?:deny|dispute)(?: (?:that|the|{LINK}))* (?:{DENIED_EVENT}|{ANY_HIT})",
    rf"\b(?:false|untrue|not true) that(?: [a-z'-]+){{0,4}}? {EVENT}|\bfaux (?:que"
    rf"|de dire)(?: [a-z'-]+){{0,6}}? {EVENT}",
    rf"\bje (?:nie|conteste)(?: (?:que|avoir|toute?|le|la|{LINK_FR}))* {EVENT}",
    rf"\b(?:pas|jamais|aucune?|nulle?|sans|ni|point|absence totale)(?: {LINK_FR})* {DENIED_EVENT}(?! {BIG})",
    rf"\b{EVENT}(?: [a-z'-]+){{0,6}}? n'a (?:pas|jamais) (?:eu lieu|existe|ete(?=\s*(?:[.,;!]|$)))",
    rf"\b{EVENT}(?: [a-z'-]+){{0,6}}? ne s'est (?:pas|jamais) produite?\b",
    rf"\b(?:personne|rien|aucune?(?: [a-z]+){{1,2}}) (?:ne |n')(?:m'|le |nous )?(?:a|ont|est"
    rf"|sont)(?: venue?s?)? {HIT_FR}",
    rf"\b(?:n'|ne (?:m'|le |nous ))(?:ai|avons|a)(?: pas| rien| jamais)+(?: ete)? {HIT_FR}(?! (?:par (?!qui|quoi"
    rf"|personne|quelqu|aucun)|{BIG}))"
    rf"|\bn'(?:ai|avons|a) {HIT_FR} (?:personne|rien|aucune?)\b",
    rf"\b(?:a aucun moment|jamais)(?: [a-z'-]+){{0,4}}? n'(?:y )?(?:ai|a|avons)(?: {LINK_FR})* (?:{DENIED_EVENT}"
    rf"|{HIT_FR})",
]))
# "No collision with a person", "no impact on the rear": something else may have been hit. Not so "with any car".
ONLY_A_PART = re.compile(
    r" ?(?:with|on|to|against|from|by|avec|sur|contre|a le|au|du cote|dans le cote)\b"
    r"(?! (?:any|qui|quoi|rien|personne|(?:my|this|our|ma|mon|cette|ce) (?:car|vehicle|voiture|vehicule)|mine|me\b|us\b"
    r"|moi\b))"
)

NO = (
    r"(?:\b(?:no|zero|not|never|nobody|nothing|neither|none|without|ne|pas|aucune?|jamais|personne|rien|ni|sans)\b"
    r"|n't\b|\bn')"
)
NEAR_A_NO = re.compile(
    rf"{NO}[a-z']{{0,15}} ?(?:[a-z'-]{{1,20}} ){{0,5}}?(?:{IMPACT.pattern}|{ANY_HIT})"
    rf"|\b{EVENT}(?: [a-z'-]+){{0,2}} {NO}"
)
INVENTED = re.compile(
    r"\b(?:made up|invented|faked?|staged|already (?:there|damaged|dented|scratched)|invente|deja (?:la|abime|raye"
    r"|casse))"
)
# A "no" about something else: "I could not avoid the collision", "nobody was hurt in the accident".
SOMETHING_ELSE = re.compile(
    rf"\b(?:avoid|evit|see|seen|saw|vu|voir|hear|stop|brak|frein|slow|react|expect|remember|souvien"
    r"|hurt|injur|bless|wound|witness|temoin|there when|police|report|constat|airbag|belt|time|fast|vite"
    rf"|(?:since|after|following|during|depuis|apres|lors de|pendant) (?:the|this|that|le|la|ce|cet|cette) {EVENT}"
    r"|insurance|assurance|licen[cs]e|permis|fault|faute|responsib|responsable|caused? the|guilty|know|sais|connai"
    r"|idea|idee|understand|compren"
    r"|apolog|excus"
    r"|other (?:damage|car)|until|avant (?:le|que)|deliberate|intention|purpose|expres|volontaire|just|simple|only"
    r"|heure|date\b|name\b|nom\b|colou?r|couleur|marque)"
    rf"|\b{BIG}"
)
NOT_THE_EVENT = re.compile("|".join([
    r"\b(?:no |without (?:an? )?|aucun |sans |pas de )?(?:accident|collision|crash|impact)[ -]"
    r"(?:report|statement|form|warning|alarm|alert|sensor|detection|barrier|insurance|cover|history|avoid|mitigat"
    r"|prevent"
    r"|assist|system)\w*",
    r"\b(?:alerte|detect\w+|systeme|radar)(?: de| anti)? ?-?(?:collision|choc)s?|\banti[ -]?(?:collision|choc)s?",
    r"\b(?:never had|not had|n't had|never been in|jamais eu) (?:an? |any |un |de )?(?:accident|collision)s? "
    r"(?:before|avant|in|for|since|until|depuis|en)\b",
    r"\b(?:no|any|without|aucun|sans) (?:previous|prior|earlier|other|autre|precedente?|ancien) "
    r"(?:accident|collision|impact|crash|choc)s?",
    r"\bno accidents? (?:in|for|since|before|until)\b[^.,;]*",
    r"\b(?:drove|pulled|rolled|turned) into (?:the|a|my|our) (?:garage|street|town|station|car park|drive|lay-?by"
    r"|yard)\w*",
    r"\bhit the (?:brakes?|gas|pedal|road|horn|clutch|floor)\b|\bhit \d[\d,. ]*(?:km|miles|degrees|rpm)",
    r"\bcontacts? (?:details|info\w*|number|with (?:the |my )?(?:other )?(?:driver|insur\w+|police|owner|garage)"
    r"|avec (?:le |la |mon )?(?:autre )?(?:conducteur|assur\w+|police|garage|temoin))",
    r"\b(?:engine|computer|software|system|gps|screen|moteur|ordinateur)(?: (?:has|just|suddenly))* crash(?:ed|es)",
    r"\b(?:pistons?|valves?|rods?|belt|chain|gears?|soupapes?|bielles?|courroie)(?: (?:has|have|a|ont))?"
    r" (?:hit|struck|touch\w*|heurt\w*|tap\w*|cogn\w*)",
    r"\b(?:moteur|embrayage|boite(?: de vitesses?)?|freins?) (?:accroch|cogn|tap|heurt|frott)\w*",
    r"\bimpacts? (?:on|sur) (?:my|our|mon|ma|notre) (?:work|job|budget|life|family|business|travail|vie|famille"
    r"|activite)",
    r"\bchocs? (?:thermique|electrique)s?|\bnon accidentee?",
]))

NOT_AVOIDED = re.compile(
    r"\b(?:could ?(?:not|n't)|can ?not|couldn't|unable|impossible|failed|not able|too late|no (?:time|way|chance)"
    r"|nothing"
    r"|pas (?:pu|reussi|su)|pas (?:eu )?le temps|trop tard|rien pu|sans pouvoir)(?: [a-z'-]+){0,5}? (?:avoid|evit"
    r"|esquiv)\w*"
    r"|(?:\bnot|n't|\bpas) (?:avoid|evit)\w*"
)
NEAR_MISS = re.compile("|".join([
    r"\b(?:almost|nearly|narrowly|practically|about to|within inches of|close to|on the verge of|presque|quasiment"
    r"|failli|manque|pres de"
    rf"|a deux doigts de|sur le point de)(?: (?:{LINK}|{LINK_FR}|me|nous|avoir|etre|faire))* ?(?:m')?(?:{EVENT}"
    rf"|{ANY_HIT})",
    r"\b(?:avoid\w*|escap\w+|evit\w+|esquiv\w+|frole\w*|dodg\w+|miss(?:ed|ing))"
    rf"(?: (?:{LINK}|{LINK_FR}|the|my|me|le|la|tout\w*|de peu|de justesse))* (?:{EVENT}|{ANY_HIT})",
    r"\b(?:missed|avoided) (?:me|us|it|mine|my (?:car|vehicle))\b|\b(?:fallu de peu|un peu plus et)(?: [a-z'-]+){0,8}"
    r"|\bde (?:justesse|peu)\b|\bin extremis\b",
    r"\bbefore (?:hitting|touching|striking|reaching) (?:me|us|it|my|the)\b|\bnear[ -](?:miss|collision|accident"
    r"|crash)\w*|\bclose (?:call|shave)\b",
]))
# Like NEAR_A_NO: "almost" or "avoided" near an impact, that we don't understand.
NEARLY = re.compile(
    r"\b(?:almost|nearly|narrowly|avoid\w*|escap\w+|presque|failli|evit\w+|esquiv\w+)"
    rf"(?: (?!(?:i|we|he|she|they|je|nous|on|ils?|elles?)\b|j'ai|j'avais)[a-z'-]+){{0,5}}? (?:{IMPACT.pattern})"
    rf"|\b{EVENT}(?: [a-z'-]+){{0,4}}? (?:avoided|averted|evitee?s?)\b"
)

# The customer is not sure. "I don't know who hit me" is sure: the word "who" stops the search.
STOP = (
    r"(?:who|whom|whose|what|when|where|why|how|which|because|while|after|before|during|since|until|also|and|but"
    r"|qui|quoi|quand|comment|pourquoi|quel\w*|dont|apres|avant (?:le|la|de|que)|pendant|lors\w*|depuis|parce|et|mais"
    r"|aussi)"
)
IF = (
    r"\b(?:if|whether|s'ils?(?! (?:vous|te) plait)"
    r"|si (?:il|elle|on|ce|une?|le|la|les|ma|mon|quelqu'une?|je|[cj]'[a-z]+))\b"
)
NOT_SURE = (
    r"\b(?:unsure|uncertain|doubtful|i doubt|doute(?:r|z)?)\b|(?:\bnot|n't|\bpas)(?: [a-z]+)? (?:sure?|certaine?)\b"
    r"|(?:\bnot|n't|\bno) (?:remember|recall|memory of|aware of)\b|\bpas (?:souvenir|me (?:souvenir|rappeler))\b"
    r"|\b(?:souviens|rappelle)(?: plus| pas)\b|\b(?:wonder|doubts|hard to say|difficult to say|me demande|j'hesite"
    r"|difficile (?:a|de) dire|pas (?:confirmer|affirmer|jurer|prouver|savoir|dire)"
    r"|(?:can ?not|can't|couldn't|could not) (?:\w+ )?(?:confirm|say|swear|prove|tell)|impossible (?:a|de) (?:dire"
    r"|savoir)|(?:aucune|sans) certitude)\b"
)
MAYBE = (
    r"\b(?:maybe|perhaps|possibly|potentially|probably|presumably|apparently|supposedly|allegedly|seemingly|likely"
    r"|impression|feeling|peut-etre|probablement|possiblement|potentiellement|eventuellement|vraisemblablement"
    r"|sans doute"
    r"|apparemment|soi-disant|parait-il|possible|probable|a chance|either|soit|i'd (?:guess|say)|i reckon|i feel like"
    r"|i (?:do not |don't )?(?:think|believe|guess|suppose|assume|suspect|imagine|thought)|thinks|believes"
    r"|je (?:crois|pense|suppose|presume|soupconne|pensais|croyais)|j'(?:imagine|ai cru)|il (?:me )?semble\w*|on dirait"
    r"|il se (?:peut|pourrait))\b"
    r"|\b(?:looks?|looked|seems?|seemed|appears?|appeared) (?:like|as|that|to)\b"
    r"|\b(?:(?:may|might|could|must|would)(?: well| also| just)? have|(?:may|might|could) be)\b|\b(?:aurait|auraient"
    r"|pourrait)\b|\ba du (?:avoir |etre )?"
)
NOT_REALLY = r"(?:\bnot|n't|\bpas) (?:really|exactly|quite|truly|vraiment|exactement|tout a fait|forcement)\b"
GAP = rf"(?:,? (?!{STOP}\b|that (?:has |had )?{HIT})[a-z'-]+){{0,8}}?"
MAYBE_AN_EVENT = (
    rf"(?: (?:an?|any|some|une?|des|aucune?|eu|de|there was) (?:[a-z-]+ )?{EVENT}| (?:[a-z-]*')?{ANY_HIT}"
    rf"| {EVENT}(?: [a-z]+)? (?:happened|occurred|took place|a eu lieu)\b)"
)
UNSURE = re.compile("|".join([
    rf"(?:{IF}|{NOT_SURE}|{MAYBE}|{NOT_REALLY}){GAP}{MAYBE_AN_EVENT}",
    rf"(?:{IF}|{NOT_SURE}){GAP} (?:damage|dents?|scratch\w*|degats?|dommages?|rayures?)(?: [a-z'-]+){{1,5}}? {EVENT}",
    rf"(?: {EVENT}|{ANY_HIT}(?: (?:me|us|it|mine|(?:my|the|ma|la|mon|le) [a-z]+))?),? (?:(?:enfin|at least|du moins"
    rf"|well|or) )?"
    rf"(?:{MAYBE}|or not|ou pas|ou non)\s*(?:[.!?]|$)",
    rf"{MAYBE_AN_EVENT}[^.!?,;]{{0,60}}\?",
]))
UNKNOWN_CAUSE = re.compile(
    r"(?:\bnot|n't|\bno idea|\bnever|\bnobody|\bunclear|\bj'ignore|\bpas|\bplus|\baucune idee)\b[a-z' ]{0,20}?"
    r" (?:what|how|ce qui|comment)\b[a-z' ]{0,20}? (?:happen|occur|caus|got|came|s'est (?:passe|produit)|c'est arrive)"
    r"|\b(?:unknown|unexplained|inconnue?|inexpliquee?) (?:cause|origin|reason)|\b(?:cause|origine?"
    r"|reason)\b[a-z' ]{0,30}?"
    r" (?:unknown|unclear|inconnue?)\b|\bunexplained damage\b|\bdegats inexpliques\b"
)
# Someone else says it, or it isn't sure.
DOUBT = re.compile(
    r"\b(?:if|says?|said|claims?|claimed|told|tells|according|thinks?|thought|believes?|maybe|perhaps|probably"
    r"|whether|unsure|not sure|don't know|denies|denied|si|dit|disent|affirme\w*|pretend\w*|selon|peut-etre"
    r"|crois|croit|pense|doute|parait|sais pas)\b|\?"
)
CHANGED_MY_MIND = re.compile(
    CORRECTION.pattern + r"|\b(?:actually|in fact|in reality|in truth|en fait|en realite|a vrai dire|en verite)\b[ ,:]*"
)
# These words change nothing, so we take them out: "no collision at all".
FILLER = re.compile(
    r",? ?\b(?:at any (?:time|point|moment)|at all|whatsoever|of any (?:kind|sort|type)|absolutely|definitely|certainly"
    r"|honestly|without (?:a |any )?doubt|no doubt|du tout|absolument|certainement|sans aucun doute|aucun doute)\b,?"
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
SENTENCE_END = re.compile(r"[.!?]+")
# In French "car" means "because", but in English it is the car.
PART_END = re.compile(
    r"[.,;:!?]|\b(?:and|but|because|when|while|et|mais|quand|lorsque|car(?= (?:il|elle|on|je|j'|le|la|les|une?|mon"
    r"|ma)\b))\b"
)

def impact_in(description: str, mechanical: bool = False) -> Impact | None:
    """None when the description says nothing about it. A breakdown needs clearer words."""
    text = easy_to_search(description)
    before, _, after = CHANGED_MY_MIND.sub("\n", text).rpartition("\n")
    first, last = read(before.replace("\n", ". "), mechanical), read(after, mechanical)
    if last == "denied":
        return "denied"
    return "unclear" if first in ("denied", "unclear") else last or first

def read(text: str, mechanical: bool) -> Impact | None:
    text = NOT_AVOIDED.sub(" ", NOT_THE_EVENT.sub(" ", text))
    denials = list(DENIAL.finditer(text))
    rest, near_misses = NEAR_MISS.subn(" ", DENIAL.sub(" ", text))
    reported = IMPACT.search(rest) or (not mechanical and SMALL_IMPACT.search(rest))

    if UNSURE.search(" " + text):
        return "unclear"
    if any(NEAR_A_NO.search(part) and not SOMETHING_ELSE.search(part) for part in PART_END.split(rest)):
        return "unclear"
    if not mechanical and (INVENTED.search(rest) or any(map(NEARLY.search, PART_END.split(rest)))):
        return "unclear"
    if not denials:
        if reported:
            return "reported"
        maybe = MAYBE_AN_IMPACT.search(rest) if mechanical else near_misses or UNKNOWN_CAUSE.search(text)
        return "unclear" if maybe else None

    partial = [ONLY_A_PART.match(text, denial.end()) for denial in denials]
    if reported:
        return "reported" if all(partial) else "unclear"
    if any(partial) or any(DOUBT.search(s) for s in SENTENCE_END.split(text) if DENIAL.search(s)):
        return "unclear"
    return "denied"

def easy_to_search(description: str) -> str:
    """One way to write each thing: "didnt" becomes "didn't", "d'accident" becomes "de accident"."""
    text = re.sub(r"(?<=[a-z])n(?: ?' ?| )t\b", "n't", plain(description))
    text = re.sub(r"\b(did|does|was|were|is|are|has|have|had|would|could|should)nt\b", r"\1n't", text)
    text = re.sub(r"\b(i|we|they|you)'ve\b", r"\1 have", text)
    text = re.sub(r"\bdont (?=know|think|remember|recall|believe|have)", "don't ", text)
    text = re.sub(r"(?<!['\w])([cdjlmnst]|qu)(?: ?' ?(?=[a-z])| (?=[aeiouyh]))", r"\1'", text)
    text = re.sub(r"(?<!['\w])(d|l|qu)'", lambda match: {"d": "de ", "l": "le ", "qu": "que "}[match[1]], text)
    return " ".join(FILLER.sub(" ", text).split())

def says_no_damage(description: str) -> bool:
    """"My car is fine." Not "my right door is fine, only the left one is dented"."""
    text = plain(description)
    rest = PART_NOT_DAMAGED.sub(" ", NO_DAMAGE.sub(" ", text))
    if DAMAGE.search(rest):
        return False
    if NO_DAMAGE.search(text):
        return True
    return bool(PART_NOT_DAMAGED.search(text)) and not places_in(description)
