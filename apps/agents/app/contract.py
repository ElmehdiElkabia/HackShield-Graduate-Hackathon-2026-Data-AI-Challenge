"""Contract step: the clauses C-01 to C-05, a coverage fact and a keyword search (BM25).

Task T06. Two parts, kept apart on purpose. Rules find the clause that decides coverage by
its ID, from the incident type only. The search ranks the clauses for this claim but never
decides anything, so the free-text description cannot move a clause out of reach.
"""

import math
import re
from collections import Counter
from functools import cache

from app.agents.document import plain
from app.data import CONTRACT_PATH, load_clauses
from app.models import Clause, Evidence, Policy
from app.validation import CheckedClaim

# Incident type: (the guarantee it needs, the clause that covers it, if the contract has one).
GUARANTEES = {
    "collision": ("collision_damage", "C-01"),
    "theft": ("theft", None),
    "glass": ("glass", None),
}

# Incident types the contract excludes, and the clause that says so.
EXCLUSIONS = {"mechanical_failure": "C-02", "engine_failure": "C-02"}

STOPWORDS = {
    "a", "an", "and", "are", "at", "be", "by", "does", "for", "from", "in", "is", "it", "its",
    "not", "of", "on", "or", "that", "the", "this", "to", "was", "when", "while", "with",
}

def read_contract(checked: CheckedClaim) -> list[Evidence]:
    """The coverage fact, then every clause, so the arbiter can always cite the one it needs."""
    incident = checked.claim.incident
    question = f"{incident.type.replace('_', ' ')}. {incident.description}"
    ranks = {}
    for rank, (clause, score) in enumerate(rank_clauses(question), start=1):
        ranks[clause.clause_id] = (rank if score > 0 else None, score)

    facts = [coverage_fact(incident.type, checked.policy)]
    for clause in load_clauses():
        rank, score = ranks[clause.clause_id]
        facts.append(clause_fact(clause, rank, score))
    return facts

def coverage_fact(incident_type: str, policy: Policy) -> Evidence:
    kind = incident_type.replace("_", " ")
    article = "An" if kind[0] in "aeiou" else "A"
    guarantee, clause_id = GUARANTEES.get(incident_type, (None, None))
    excluded_by = EXCLUSIONS.get(incident_type)
    in_policy = guarantee in policy.coverage if guarantee else False

    if excluded_by:
        clause_id = excluded_by
        statement = f"{article} {kind} is excluded by clause {excluded_by}."
    elif guarantee is None:
        statement = f"No guarantee of the contract matches the incident type '{incident_type}'."
    else:
        source = f" (clause {clause_id})" if clause_id else ""
        includes = "includes" if in_policy else "does not include"
        statement = f"{article} {kind} falls under {guarantee}{source}, which this policy {includes}."

    return Evidence(
        evidence_id="ev-contract-coverage",
        source_type="contract",
        source_ref=f"{CONTRACT_PATH.name}#{clause_id}" if clause_id else f"{policy.policy_id}#coverage",
        claim=statement,
        confidence=1.0,
        attributes={
            "incident_type": incident_type,
            "guarantee": guarantee,
            "in_policy": in_policy,
            "excluded_by": excluded_by,
            "clause_id": clause_id,
        },
    )

def clause_fact(clause: Clause, rank: int | None, score: float) -> Evidence:
    return Evidence(
        evidence_id=f"ev-contract-{clause.clause_id.lower()}",
        source_type="contract",
        source_ref=f"{CONTRACT_PATH.name}#{clause.clause_id}",
        claim=f"Clause {clause.clause_id} ({clause.title}): {clause.text}",
        confidence=1.0,
        attributes={"clause_id": clause.clause_id, "title": clause.title, "rank": rank, "score": round(score, 3)},
    )

def search(question: str, k: int = 3) -> list[tuple[Clause, float]]:
    """The k clauses that best match the question, with their scores. Clauses scoring 0 are left out."""
    return [(clause, score) for clause, score in rank_clauses(question) if score > 0][:k]

def rank_clauses(question: str) -> list[tuple[Clause, float]]:
    """Every clause with its score for the question, best first."""
    scores = clause_index().scores(question)
    return sorted(zip(load_clauses(), scores), key=lambda pair: -pair[1])

@cache
def clause_index() -> "Bm25":
    return Bm25([f"{c.title} {c.text}" for c in load_clauses()])

class Bm25:
    """Classic keyword search: a text scores higher when it shares rare words with the question."""

    def __init__(self, texts: list[str], k1: float = 1.5, b: float = 0.75):
        self.k1, self.b = k1, b
        self.docs = [Counter(tokens(text)) for text in texts]
        self.lengths = [sum(doc.values()) for doc in self.docs]
        self.average_length = sum(self.lengths) / len(self.docs)
        found_in = Counter(word for doc in self.docs for word in doc)
        count = len(self.docs)
        self.idf = {word: math.log(1 + (count - n + 0.5) / (n + 0.5)) for word, n in found_in.items()}

    def scores(self, question: str) -> list[float]:
        words = tokens(question)
        result = []
        for doc, length in zip(self.docs, self.lengths):
            score = 0.0
            for word in words:
                found = doc[word]
                if found:
                    norm = self.k1 * (1 - self.b + self.b * length / self.average_length)
                    score += self.idf[word] * found * (self.k1 + 1) / (found + norm)
            result.append(score)
        return result

def tokens(text: str) -> list[str]:
    # Underscores are kept, so a guarantee name like collision_damage stays one word.
    words = re.findall(r"[a-z0-9_]+", plain(text))
    return [singular(w) for w in words if w not in STOPWORDS]

def singular(word: str) -> str:
    """A rough plural rule: dates becomes date, but class stays class."""
    if len(word) > 3 and word.endswith("s") and not word.endswith("ss"):
        return word[:-1]
    return word
