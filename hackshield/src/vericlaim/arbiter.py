"""Blind arbiter: decides from the EvidenceStore only.

This module never opens a file and never receives the raw claim. Its only input is an
EvidenceStore (a deep copy, given by the orchestrator). Every statement it makes is a
``Reason`` that cites evidence ids or clause ids; the citation validator rejects the
decision if any id does not exist (see ``citations.py``).

Decision order (first match wins):
1. coverage unknown                 -> undetermined, human_review
2. contract excludes / not covered  -> not_covered, automatic
3. fraud score >= REVIEW_THRESHOLD  -> undetermined, fraud_review
4. missing or unusable evidence     -> undetermined, human_review   (C-03)
5. medium risk or inconsistencies   -> undetermined, human_review   (C-04)
6. otherwise                        -> covered, automatic (estimate - deductible, C-05)
   ... unless confidence < MIN_AUTO_CONFIDENCE, then a handler confirms it.
"""

from __future__ import annotations

from typing import Protocol

from vericlaim.consistency import CONTRADICTIONS
from vericlaim.fraud import REVIEW_THRESHOLD
from vericlaim.models import Decision, EvidenceStore, Reason

MIN_AUTO_CONFIDENCE = 0.80


class Arbiter(Protocol):
    name: str

    def decide(self, store: EvidenceStore) -> Decision: ...


class RuleArbiter:
    name = "rule-arbiter"

    # ------------------------------------------------------------------ helpers
    def _decision(self, store, decision, route, reasons, eligible=None, amounts=None):
        citations = list(dict.fromkeys(c for r in reasons for c in r.citations))
        confidences = []
        for cid in citations:
            ev = store.get(cid) or store.clause_evidence(cid)
            if ev is not None:
                confidences.append(ev.confidence)
        return Decision(
            claim_id=store.claim_id,
            decision=decision,
            route=route,
            fraud_score=store.fraud.score,
            fraud_risk=store.fraud.risk,
            fraud_signals=store.fraud.signals,
            eligible_amount_eur=eligible,
            citations=citations,
            confidence=round(min(confidences), 2) if confidences else 0.0,
            needs_human_review=route != "automatic",
            explanation=" ".join(r.statement for r in reasons),
            reasons=reasons,
            amounts=amounts or {},
            produced_by=self.name,
        )

    @staticmethod
    def _clauses(store: EvidenceStore, *wanted: str) -> list[str]:
        have = store.clause_ids()
        return [c for c in wanted if c in have]

    # ------------------------------------------------------------------- decide
    def decide(self, store: EvidenceStore) -> Decision:
        inc_type = store.first("incident_type")
        cov = store.first("coverage_check")
        fraud = store.fraud
        contradictions = [i for i in store.consistency.details if i.code in CONTRADICTIONS]

        # 1. coverage unknown
        if cov is None or cov.attributes.get("covered") is None:
            cites = [e.evidence_id for e in (inc_type, cov) if e is not None]
            return self._decision(store, "undetermined", "human_review", [
                Reason(statement="Coverage could not be determined from the evidence; "
                                 "a handler must review the file.", citations=cites),
            ])

        # 2. not covered by the contract
        if cov.attributes["covered"] is False:
            clause = cov.attributes["clause_id"]
            if clause not in store.clause_ids():
                return self._decision(store, "undetermined", "human_review", [
                    Reason(statement=f"Clause {clause} needed to decline is not in the "
                                     "EvidenceStore; a handler must confirm.",
                           citations=[cov.evidence_id]),
                ])
            reasons = [Reason(statement=inc_type.claim, citations=[inc_type.evidence_id])]
            if cov.attributes.get("reason_code") == "outside_period":
                inc_date, period = store.first("incident_date"), store.first("policy_period")
                reasons.append(Reason(statement=period.claim, citations=[
                    inc_date.evidence_id, period.evidence_id]))
            else:
                pol = store.first("policy_coverage")
                reasons.append(Reason(statement=pol.claim, citations=[pol.evidence_id]))
            reasons.append(Reason(statement=f"{cov.claim} Clause {clause} applies.",
                                  citations=[cov.evidence_id, clause]))
            if contradictions:
                codes = ", ".join(sorted({i.code for i in contradictions}))
                reasons.append(Reason(
                    statement=(f"Audit note: {len(contradictions)} consistency issue(s) "
                               f"logged ({codes}); not scored because no payment is due."),
                    citations=sorted({e for i in contradictions for e in i.evidence_ids}),
                ))
            return self._decision(store, "not_covered", "automatic", reasons)

        # 3. fraud review
        if fraud.score >= REVIEW_THRESHOLD:
            reasons = [Reason(
                statement=f"{cov.claim} Cover may apply, but the decision is suspended.",
                citations=[cov.evidence_id, *self._clauses(store, "C-01")],
            )]
            reasons += [Reason(statement=i.message, citations=i.evidence_ids)
                        for i in contradictions]
            reasons.append(Reason(
                statement=(f"Fraud risk score {fraud.score:.2f} is at or above "
                           f"{REVIEW_THRESHOLD:.2f}: the file goes to a fraud review. "
                           "These signals are not proof of fraud."),
                citations=self._clauses(store, "C-04") or fraud.evidence_ids,
            ))
            return self._decision(store, "undetermined", "fraud_review", reasons)

        # 4. missing or unusable evidence
        gaps = store.of_kind("missing_attachment") + store.of_kind("unusable_attachment")
        if gaps:
            reasons = [Reason(statement=g.claim, citations=[g.evidence_id]) for g in gaps]
            reasons += [Reason(statement=f"Note for the handler: {i.message}",
                               citations=i.evidence_ids) for i in contradictions]
            reasons.append(Reason(
                statement=("Missing evidence does not prove fraud; the file needs a human "
                           "review before any decision."),
                citations=self._clauses(store, "C-03") or [g.evidence_id for g in gaps],
            ))
            return self._decision(store, "undetermined", "human_review", reasons)

        # 5. medium risk or inconsistent evidence
        if fraud.risk != "low" or store.consistency.status != "consistent":
            reasons = [Reason(statement=i.message, citations=i.evidence_ids)
                       for i in store.consistency.details]
            reasons.append(Reason(
                statement=(f"Fraud risk score {fraud.score:.2f} ({fraud.risk}): a handler "
                           "must confirm before any payment."),
                citations=self._clauses(store, "C-04") or fraud.evidence_ids
                or [cov.evidence_id],
            ))
            return self._decision(store, "undetermined", "human_review", reasons)

        # 6. covered
        inc_date = store.first("incident_date")
        period = store.first("policy_period")
        est = store.first("estimate_amount")
        ded = store.first("policy_deductible")
        needed = {"C-01", "C-05"} - store.clause_ids()
        if est is None or ded is None or needed:
            return self._decision(store, "undetermined", "human_review", [
                Reason(statement="The estimate, the deductible or a required clause is "
                                 "missing from the EvidenceStore.",
                       citations=[cov.evidence_id, *self._clauses(store, "C-03")]),
            ])
        eligible = max(0.0, float(est.value) - float(ded.value))
        reasons = [Reason(statement=f"{cov.claim} Clause C-01 applies.", citations=[
            inc_date.evidence_id, period.evidence_id, cov.evidence_id, "C-01"])]
        damaged = [e for e in store.of_kind("image_damage") if e.attributes["damage"]]
        if damaged:
            zones = "; ".join(e.attributes["zone"] for e in damaged)
            reasons.append(Reason(
                statement=f"Damage seen on the images is consistent with the declaration ({zones}).",
                citations=[e.evidence_id for e in damaged]))
        reasons.append(Reason(statement=est.claim, citations=[est.evidence_id]))
        reasons.append(Reason(
            statement=(f"The deductible of {ded.value:g} EUR is subtracted (clause C-05): "
                       f"{est.value:g} - {ded.value:g} = {eligible:g} EUR eligible."),
            citations=[ded.evidence_id, "C-05"]))
        decision = self._decision(
            store, "covered", "automatic", reasons, eligible=eligible,
            amounts={"estimate_eur": float(est.value), "deductible_eur": float(ded.value)},
        )
        if decision.confidence < MIN_AUTO_CONFIDENCE:
            decision.route = "human_review"
            decision.needs_human_review = True
            decision.explanation += (f" Confidence {decision.confidence:.2f} is below "
                                     f"{MIN_AUTO_CONFIDENCE:.2f}: a handler confirms this proposal.")
        return decision
