"""Says why each fact has its confidence, so that nobody reads it as a chance of being right.

Task T27. Three numbers are easy to mix up:
- the confidence of a fact: how much we trust this kind of proof. A rule we wrote, not a measure.
- the confidence of a decision: the lowest one among the facts it cites.
- the fraud score: how many facts don't fit together. Its weights are ours too.
"""

from app.models import Evidence

METHODS = {
    "vision-model": "the vision model can be wrong, and can't know if this is the customer's car",
    "unknown-svg-labels": "anybody can write what they want in a drawing",
    "svg-labels": "a drawing of the kit, read with rules",
}

def explain_confidence(facts: list[Evidence]) -> None:
    for fact in facts:
        fact.attributes["confidence_reason"] = f"Fixed at {fact.confidence:.2f}: {reason(fact)}."

def reason(fact: Evidence) -> str:
    if method := METHODS.get(fact.attributes.get("method")):
        return method
    if fact.source_type == "pdf":
        return "read in a text file" if fact.confidence > 0.9 else "read in a PDF, where words can get mixed up"
    if fact.source_type == "form":
        return "copied from the form" if fact.confidence == 1 else "read in the customer's own words, with rules"
    return "copied from the contract or the policy"
