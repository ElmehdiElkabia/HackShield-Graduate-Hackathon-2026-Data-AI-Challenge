"""Contract reasoner: policy facts, coverage check and clause retrieval (BM25).

Two mechanisms, kept separate on purpose:

* a rule table decides which clause governs coverage (``coverage_check``);
* BM25 retrieves supporting clauses from the contract text for the situation.

Clauses referenced by the rule table are looked up by id (like a cross-reference in a
real contract). Each clause records how it was found, so retrieval recall can be
measured on its own (see ``vericlaim eval``).
"""

from __future__ import annotations

import math
import re
from collections import Counter

from vericlaim.models import Claim, Clause, Evidence, Policy
from vericlaim.text import slugify, strip_accents

INCIDENT_TO_COVERAGE = {
    "collision": "collision_damage",
    "theft": "theft",
    "glass": "glass",
}
EXCLUSIONS = {
    "mechanical_failure": "C-02",
}
ASPECT_QUERIES = {
    "evidence": "evidence requirement missing evidence of the damage human review",
    "fraud": "material contradictions declared date repair estimate fraud review",
    "deductible": "deductible subtracted from the eligible repair amount",
}

_STOPWORDS = {
    "a", "an", "and", "are", "at", "be", "by", "for", "from", "in", "is", "it", "of", "on",
    "or", "the", "to", "when", "with", "while", "this", "that", "not", "does", "after",
}


def tokenize(text: str) -> list[str]:
    words = re.findall(r"[a-z0-9]+", strip_accents(text).lower())
    out = []
    for w in words:
        if w in _STOPWORDS:
            continue
        if len(w) > 3 and w.endswith("s"):
            w = w[:-1]
        out.append(w)
    return out


class BM25:
    def __init__(self, docs: list[list[str]], k1: float = 1.5, b: float = 0.75):
        self.docs = docs
        self.k1, self.b = k1, b
        self.avgdl = sum(len(d) for d in docs) / max(len(docs), 1)
        df = Counter(t for d in docs for t in set(d))
        n = len(docs)
        self.idf = {t: math.log(1 + (n - f + 0.5) / (f + 0.5)) for t, f in df.items()}
        self.tf = [Counter(d) for d in docs]

    def scores(self, query: list[str]) -> list[float]:
        result = []
        for tf, doc in zip(self.tf, self.docs):
            s = 0.0
            for t in query:
                if t not in tf:
                    continue
                f = tf[t]
                s += self.idf[t] * f * (self.k1 + 1) / (
                    f + self.k1 * (1 - self.b + self.b * len(doc) / self.avgdl)
                )
            result.append(s)
        return result


def retrieve(clauses: list[Clause], query: str, k: int = 3) -> list[tuple[Clause, float]]:
    index = BM25([tokenize(f"{c.title} {c.text}") for c in clauses])
    scored = sorted(
        zip(clauses, index.scores(tokenize(query))), key=lambda x: x[1], reverse=True
    )
    return [(c, s) for c, s in scored[:k] if s > 0]


def coverage_check(claim: Claim, policy: Policy) -> dict:
    inc = claim.incident
    base_conf = 0.85 if inc.type_inferred else 1.0

    if inc.type in EXCLUSIONS:
        return {
            "covered": False,
            "clause_id": EXCLUSIONS[inc.type],
            "required_coverage": None,
            "reason": f"Incident type '{inc.type}' is excluded by the contract.",
            "reason_code": "excluded",
            "confidence": base_conf,
        }
    needed = INCIDENT_TO_COVERAGE.get(inc.type)
    if needed is None:
        return {
            "covered": None,
            "clause_id": None,
            "required_coverage": None,
            "reason": f"Incident type '{inc.type}' is not mapped to any coverage.",
            "reason_code": "unmapped",
            "confidence": 0.5,
        }
    if needed not in policy.coverage:
        return {
            "covered": False,
            "clause_id": "C-01",
            "required_coverage": needed,
            "reason": f"Policy {policy.policy_id} does not include {needed} coverage.",
            "reason_code": "not_in_coverage",
            "confidence": base_conf,
        }
    if policy.effective_from and policy.effective_to:
        if not policy.effective_from <= inc.date <= policy.effective_to:
            return {
                "covered": False,
                "clause_id": "C-01",
                "required_coverage": needed,
                "reason": (
                    f"Incident date {inc.date} is outside the policy period "
                    f"{policy.effective_from} to {policy.effective_to}."
                ),
                "reason_code": "outside_period",
                "confidence": base_conf,
            }
        period_note = "the incident date is within the policy period"
        conf = base_conf
    else:
        period_note = "the claim file states the cover is active (no policy dates given)"
        conf = min(base_conf, 0.95)
    return {
        "covered": True,
        "clause_id": "C-01",
        "required_coverage": needed,
        "reason": f"{needed} is part of the policy and {period_note}.",
        "reason_code": "covered",
        "confidence": conf,
    }


def analyze(claim: Claim, policy: Policy, clauses: list[Clause]) -> list[Evidence]:
    pol_ref = f"policy:{policy.policy_id}"
    evidences = [
        Evidence(
            evidence_id="ev-policy-coverage",
            source_type="contract",
            source_ref=f"{pol_ref}#coverage",
            claim=f"Policy {policy.policy_id} covers: {', '.join(policy.coverage)}.",
            confidence=1.0,
            attributes={"kind": "policy_coverage", "value": policy.coverage},
        ),
        Evidence(
            evidence_id="ev-policy-period",
            source_type="contract",
            source_ref=f"{pol_ref}#period",
            claim=(
                f"Policy {policy.policy_id} is effective from {policy.effective_from} "
                f"to {policy.effective_to}."
                if policy.effective_from and policy.effective_to
                else f"Policy {policy.policy_id} gives no effective dates in this file."
            ),
            confidence=1.0 if policy.effective_from else 0.95,
            attributes={
                "kind": "policy_period",
                "from": policy.effective_from.isoformat() if policy.effective_from else None,
                "to": policy.effective_to.isoformat() if policy.effective_to else None,
            },
        ),
        Evidence(
            evidence_id="ev-policy-deductible",
            source_type="contract",
            source_ref=f"{pol_ref}#deductible",
            claim=f"The policy deductible is {policy.deductible_eur:g} EUR.",
            confidence=1.0,
            attributes={"kind": "policy_deductible", "value": policy.deductible_eur},
        ),
    ]

    check = coverage_check(claim, policy)
    evidences.append(
        Evidence(
            evidence_id="ev-contract-coverage-check",
            source_type="contract",
            source_ref=f"{pol_ref}#coverage-check",
            claim=check["reason"],
            confidence=check["confidence"],
            attributes={
                "kind": "coverage_check",
                "covered": check["covered"],
                "reason_code": check["reason_code"],
                "clause_id": check["clause_id"],
                "required_coverage": check["required_coverage"],
                "incident_type": claim.incident.type,
            },
        )
    )

    # Retrieval: one query for the incident itself, one per decision aspect.
    found: dict[str, dict] = {}
    queries = {"incident": (f"{claim.incident.type.replace('_', ' ')} "
                            f"{claim.incident.description}", 2)}
    queries.update({name: (q, 1) for name, q in ASPECT_QUERIES.items()})
    for name, (query, k) in queries.items():
        for clause, score in retrieve(clauses, query, k):
            entry = found.setdefault(clause.clause_id, {"clause": clause, "queries": [],
                                                        "score": 0.0})
            entry["queries"].append(name)
            entry["score"] = max(entry["score"], round(score, 3))

    by_id = {c.clause_id: c for c in clauses}
    rule_ref = check["clause_id"]
    if rule_ref and rule_ref in by_id and rule_ref not in found:
        found[rule_ref] = {"clause": by_id[rule_ref], "queries": [], "score": 0.0}

    for clause_id in sorted(found):
        entry = found[clause_id]
        clause: Clause = entry["clause"]
        found_by = (["bm25"] if entry["queries"] else []) + (
            ["rule"] if clause_id == rule_ref else []
        )
        evidences.append(
            Evidence(
                evidence_id=f"ev-contract-{slugify(clause_id)}",
                source_type="contract",
                source_ref=f"auto-policy-synthetic.md#{clause_id}",
                claim=f"Clause {clause_id} ({clause.title}): {clause.text}",
                confidence=1.0,
                attributes={
                    "kind": "clause",
                    "clause_id": clause_id,
                    "title": clause.title,
                    "found_by": found_by,
                    "queries": entry["queries"],
                    "bm25_score": entry["score"],
                },
            )
        )
    return evidences
