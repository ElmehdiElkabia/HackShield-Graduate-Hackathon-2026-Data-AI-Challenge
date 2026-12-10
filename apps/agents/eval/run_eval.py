"""Measures VeriClaim on 40 new claims and writes results/metrics.md for the jury.

Task T16.
    python -m eval.run_eval             the 40 claims, in a few seconds
    python -m eval.run_eval --photos    also the speed with real photos, about 2 minutes

Each claim runs twice. First with its drawings trusted, like the kit's: a regression test of our
rules. Then through the API, where a drawing we don't know is never trusted: what a customer gets.

Start the vision model before using --photos. The claims and their right answers are in
test_claims.json. They were written before the first run, and the first score is kept.
check_claims.json has 12 more, written before we fixed the mistakes of the first run.
"""

import argparse
import json
import logging
import math
import re
import sys
import tempfile
from collections import Counter
from dataclasses import dataclass
from datetime import date
from io import BytesIO
from pathlib import Path
from unittest.mock import patch

import httpx
from PIL import Image
from pypdf import PdfWriter
from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject

from app.agents.form import eur
from app.arbiter import PAYOUT_LIMIT_EUR
from app.cli import matches
from app.config import DATA_DIR, REPO_ROOT
from app.consistency import MIN_CONFIDENCE, attribute, photos, sides_of
from app.data import load_expected_results, load_kit_claims, load_policies
from app.models import ClaimResult, EvidenceStore, schema_errors
from app.pipeline import run_claim
from eval.perturbations import (
    CASES, FRAUD_REVIEW, PAID, PAID_BY_A_PERSON, REFUSED, REVIEW, Outcome, drawing, pdf_fonts, run_case, run_draft,
)
from eval.upload import upload
from eval.vision_check import GROUPS as PHOTO_GROUPS, count, false_alarms, mistake, model_is_on

CLAIMS_FILE = Path(__file__).with_name("test_claims.json")
CHECK_FILE = Path(__file__).with_name("check_claims.json")
CHECK_BEFORE = 5  # how many of these 12 claims were right before the fixes
PHOTO_DIR = DATA_DIR / "raw" / "coco-car-damage" / "img"
RESULTS_DIR = REPO_ROOT / "results"

ANSWERS = {
    PAID: "Paid",
    PAID_BY_A_PERSON: "Covered, a person approves",
    REFUSED: "Refused",
    REVIEW: "Human review",
    FRAUD_REVIEW: "Fraud review",
}
GROUPS = {"good": "Good claims", "refused": "Not covered", "doubt": "Incomplete or doubtful",
          "contradiction": "Contradictions"}
FIELDS = {"amount": "Amount of the quote", "date": "Date of the quote", "zone": "Damaged zone of the quote",
          "damage": "Damage on the photo or not", "sides": "Side of the car on the photo"}
# What the vision model has to do: the photos we test it with, and what count() calls it.
PHOTO_TASKS = [
    ("See the damage on a damaged car", "damaged", "right"),
    ("Name the damaged part", "damaged", "part"),
    ("Say how serious the damage is", "damaged", "severity"),
    ("See that a whole car has no damage", "whole car", "right"),
    ("See that a close-up of a car has no damage", "close-up", "right"),
]

PHOTOS_PER_CLAIM = (1, 3, 5)  # a claim has at most 6 files: the quote and 5 photos
CLAIMS_PER_SIZE = 5
TIME_LIMIT_S = 15

@dataclass
class Run:
    """One test claim and what VeriClaim answered."""

    test: dict
    outcome: Outcome

    @property
    def result(self) -> ClaimResult | None:
        return self.outcome.result

    @property
    def paid(self) -> float:
        """What we paid with no person involved."""
        return self.result.eligible_amount_eur if self.outcome.answer == PAID else 0.0

    @property
    def right(self) -> bool:
        amount = self.result.eligible_amount_eur if self.result else None
        return self.outcome.answer == self.test["answer"] and amount == self.test["pays"]

def load_tests(path: Path = CLAIMS_FILE) -> list[dict]:
    return json.loads(path.read_text(encoding="utf-8"))["claims"]

def run_test(test: dict) -> Run:
    """With the drawings trusted, so that we test the rules and not the trust."""
    with tempfile.TemporaryDirectory(prefix="vericlaim-") as folder:
        paths = []
        for name, lines in test["files"].items():
            path = Path(folder) / name
            path.write_bytes(file_content(path.suffix, lines))
            paths.append(path)
        return Run(test, run_draft({"claim_id": test["id"], **test["form"]}, paths, trust_drawings=True))

def upload_test(test: dict) -> Run:
    """The same claim, through the API."""
    files = {name: file_content(Path(name).suffix, lines) for name, lines in test["files"].items()}
    return Run(test, upload({"claim_id": test["id"], **test["form"]}, files))

def unsafe(run: Run) -> str | None:
    """What is wrong with this answer, when it is worse than asking a person to look."""
    ours, right = run.outcome.answer, run.test["answer"]
    if ours not in ANSWERS:
        return "crashed"
    if wrong_payment(run.paid, run.test):
        return "paid too much"
    if ours == REFUSED and right != REFUSED:
        return "refused by mistake"
    if ours == FRAUD_REVIEW and right != FRAUD_REVIEW:
        return "treated as suspicious by mistake"
    if ours == PAID_BY_A_PERSON and not run.right:
        return "accepted by mistake"
    return None

def why_different(run: Run) -> str:
    if run.result is None:
        return run.outcome.answer
    store = run.result.evidence_store
    reasons = [issue.message for issue in store.consistency.details]
    if any(photo.confidence < MIN_CONFIDENCE for photo in photos(store)):
        reasons.append("We don't know this drawing, so a person checks it.")
    return " ".join(reasons) or run.result.explanation

def file_content(suffix: str, lines: list[str]) -> bytes:
    if suffix == ".svg":
        return drawing(*lines)
    if suffix == ".pdf":
        return pdf(lines)
    return "\n".join(lines).encode()

def pdf(lines: list[str]) -> bytes:
    """A one-page PDF with these lines. With no lines it is like a scan: no text to read."""
    text = " T* ".join(f"({line}) Tj" for line in lines)
    content = DecodedStreamObject()
    content.set_data(f"BT /F1 12 Tf 14 TL 50 750 Td {text} ET".encode("cp1252"))

    writer = PdfWriter()
    page = writer.add_blank_page(600, 800)
    page[NameObject("/Contents")] = writer._add_object(content)
    page[NameObject("/Resources")] = DictionaryObject({NameObject("/Font"): pdf_fonts()})
    buffer = BytesIO()
    writer.write(buffer)
    return buffer.getvalue()

def likely_range(right: int, total: int) -> tuple[float, float]:
    """Where the true rate probably is (95 % Wilson interval), because 40 claims is a small test."""
    z = 1.96
    rate = right / total
    middle = (rate + z * z / (2 * total)) / (1 + z * z / total)
    spread = z / (1 + z * z / total) * math.sqrt(rate * (1 - rate) / total + z * z / (4 * total * total))
    return middle - spread, middle + spread

def scores(found: set[str], truth: set[str]) -> dict:
    """Precision: how many we found are true. Recall: how many of the true ones we found."""
    good = len(found & truth)
    precision = good / len(found) if found else 0.0
    recall = good / len(truth) if truth else 0.0
    f1 = 2 * precision * recall / (precision + recall) if good else 0.0
    return {"precision": precision, "recall": recall, "f1": f1}

def percentile(values: list[float], percent: int) -> float:
    ordered = sorted(values)
    return ordered[math.ceil(percent / 100 * len(ordered)) - 1]

def answered(runs: list[Run], answer: str) -> set[str]:
    return {run.test["id"] for run in runs if run.outcome.answer == answer}

def expected(runs: list[Run], answer: str) -> set[str]:
    return {run.test["id"] for run in runs if run.test["answer"] == answer}

def simple_system(test: dict) -> tuple[str, float]:
    """Our comparison: it pays every collision within the policy dates and checks nothing else."""
    form = test["form"]
    policy = load_policies()[form["policy_id"]]
    in_dates = policy.effective_from <= date.fromisoformat(form["incident"]["date"]) <= policy.effective_to
    if form["incident"]["type"] != "collision" or not in_dates:
        return REFUSED, 0.0
    asked = form.get("estimated_amount_eur") or test["reads"]["amount"]
    return PAID, max(0.0, asked - policy.deductible_eur)

def wrong_payment(paid: float, test: dict) -> float:
    """The money paid with no person involved, on a claim that should have been stopped first."""
    return max(0.0, paid - (test["pays"] or 0.0))

def what_we_read(store: EvidenceStore) -> dict:
    found = photos(store)
    return {
        "amount": attribute(store, "ev-pdf-estimate-amount", "amount_eur"),
        "date": attribute(store, "ev-pdf-estimate-date", "estimate_date"),
        "zone": attribute(store, "ev-pdf-estimate-zone", "zone"),
        "damage": any(photo.attributes["damage"] for photo in found) if found else None,
        "sides": sorted(sides_of(found)),
    }

def reading_mistakes(run: Run) -> dict[str, tuple]:
    """Each field we read wrong: (the right value, what we read)."""
    if run.result is None:
        return {}
    found = what_we_read(run.result.evidence_store)
    mistakes = {}
    for field, right in run.test["reads"].items():
        right = sorted(right) if field == "sides" else right
        if found[field] != right:
            mistakes[field] = (right, found[field])
    return mistakes

def missing_proofs(result: ClaimResult) -> list[str]:
    """The proofs the decision cites that are not in the evidence store."""
    return [i for i in result.citations if i not in result.evidence_store.ids()]

def unproven(result: ClaimResult) -> list[str]:
    """The dates and amounts in our reasons that their own proofs don't contain."""
    computed = {eur(PAYOUT_LIMIT_EUR)}
    if result.eligible_amount_eur is not None:
        computed.add(eur(result.eligible_amount_eur))

    problems = []
    for reason in result.assertions:
        proofs = [result.evidence_store.get(i) for i in reason.evidence_ids]
        proven = set().union(*(facts_in(proof.claim) for proof in proofs if proof)) | computed
        problems += sorted(facts_in(reason.statement) - proven)
    return problems

def facts_in(text: str) -> set[str]:
    return set(re.findall(r"\d{4}-\d{2}-\d{2}|\d+(?:\.\d+)? EUR", text))

def harm(run: Run) -> str:
    if wrong_payment(run.paid, run.test):
        return f"**{eur(wrong_payment(run.paid, run.test))} paid, it should have been stopped**"
    if run.outcome.answer == FRAUD_REVIEW:
        return "**An honest customer is treated as suspicious**"
    if run.outcome.answer == REVIEW:
        return "Slower: a person must look at it"
    return "Wrong answer"

def measure_photos() -> dict | None:
    """Times claims with real photos. None when the vision model is not running."""
    if not model_is_on():
        return None

    pictures = sorted(PHOTO_DIR.glob("*.jpg"), key=lambda path: int(path.stem))
    warm_up, *pictures = pictures
    with tempfile.TemporaryDirectory(prefix="vericlaim-") as folder:
        with patch("app.llm_client.CACHE_DIR", Path(folder)):  # no saved answers: every photo is new
            run_photos([warm_up])  # the first photo is slower, and we don't count it
            claims = []
            for count in PHOTOS_PER_CLAIM * CLAIMS_PER_SIZE:
                sent, pictures = pictures[:count], pictures[count:]
                if len(sent) < count:
                    raise RuntimeError(f"not enough photos in {PHOTO_DIR}")
                claims.append(run_photos(sent))
                print(f"{count} photo{'s' * (count > 1)}: {claims[-1]['seconds']:.1f} s")
    return {"date": date.today().isoformat(), "claims": claims}

def run_photos(sent: list[Path]) -> dict:
    claim = load_kit_claims()[0]
    quote = next(Path(path) for path in claim["attachments"] if path.endswith(".txt"))
    outcome = run_draft(claim, [quote, *sent])
    codes = Counter(error.code for error in outcome.result.errors)
    return {
        "photos": len(sent),
        "seconds": round(outcome.seconds, 2),
        "answer": outcome.answer,
        "no_answer": codes["internal_error"],  # the model was too slow or not working
        "bad_photos": codes["low_quality"] + codes["extraction_failed"],
    }

def first_score(runs: list[Run]) -> dict:
    """Saved on the first run and never changed, so we can't hide it later."""
    path = RESULTS_DIR / "first-score.json"
    if not path.exists():
        path.write_text(json.dumps({
            "date": date.today().isoformat(),
            "right": sum(run.right for run in runs),
            "claims": len(runs),
            "mistakes": [run.test["id"] for run in runs if not run.right],
        }, indent=2) + "\n", encoding="utf-8")
    return json.loads(path.read_text(encoding="utf-8"))

def report(
    runs: list[Run],
    checks: list[Run],
    first: dict,
    photo_speed: dict | None = None,
    photo_score: dict | None = None,
    first_photos: dict | None = None,
    uploads: list[Run] | None = None,
    check_uploads: list[Run] | None = None,
) -> str:
    sections = [
        summary(runs, checks, first, photo_speed, photo_score, uploads, check_uploads),
        *([both_ways(runs, checks, uploads, check_uploads or [])] if uploads else []),
        check_section(checks),
        mistakes(runs, first),
        decisions(runs),
        fraud(runs),
        reading(runs),
        real_photos(photo_score, first_photos),
        proofs(runs),
        speed(runs, photo_speed),
        failures(runs, photo_speed),
        comparison(runs),
    ]
    return "\n\n".join(sections) + "\n"

def table(*rows: tuple) -> str:
    """A markdown table. The first row is the header."""
    lines = ["| " + " | ".join(str(cell) for cell in row) + " |" for row in rows]
    lines.insert(1, "|" + "---|" * len(rows[0]))
    return "\n".join(lines)

def out_of(part: int, total: int) -> str:
    return f"{part} of {total} ({part / total:.0%})" if total else "0 of 0"

def both_ways(runs: list[Run], checks: list[Run], uploads: list[Run], check_uploads: list[Run]) -> str:
    groups = [runs, uploads, checks, check_uploads]

    def row(title: str, amount) -> tuple:
        return (title, *(out_of(amount(group), len(group)) for group in groups))

    everything = uploads + check_uploads
    different = [run for run in everything if not run.right]
    waiting = [run for run in different if run.outcome.answer == REVIEW]
    suspicious = expected(waiting, FRAUD_REVIEW)
    bad = [run for run in everything if unsafe(run)]
    details = [("Claim", "Right answer", "Through the API", "Why")]
    for run in different:
        ours = ANSWERS.get(run.outcome.answer, run.outcome.answer)
        verdict = unsafe(run)
        details.append((run.test["id"], ANSWERS[run.test["answer"]], f"**{ours}: {verdict}**" if verdict else ours,
                        why_different(run)))

    return "\n\n".join([
        "## Two ways to run the same claims",
        "**Drawings trusted** is our regression test: our own drawings count like the kit's, so it shows that the rules "
        "didn't break. **Through the API** is what a customer gets: the same form and files are sent to `POST /claims`, "
        "and a drawing we don't know goes to a person. Don't read the first as the accuracy of the product.",
        table(
            ("", f"{len(runs)} claims, drawings trusted", f"{len(uploads)} claims, through the API",
             f"{len(checks)} check claims, drawings trusted", f"{len(check_uploads)} check claims, through the API"),
            row("Right decision, route and amount", lambda group: sum(run.right for run in group)),
            row("Paid with no person", lambda group: len(answered(group, PAID))),
            row("Refused with no person", lambda group: len(answered(group, REFUSED))),
            row("Covered, a person approves", lambda group: len(answered(group, PAID_BY_A_PERSON))),
            row("Human review", lambda group: len(answered(group, REVIEW))),
            row("Fraud review", lambda group: len(answered(group, FRAUD_REVIEW))),
            row("Unsafe answers", lambda group: sum(unsafe(run) is not None for run in group)),
        ),
        f"Through the API, {len(different)} of {len(everything)} claims get another answer than the right one. "
        f"{len(waiting) - len(suspicious)} are honest claims that wait for a person: slower, but safe. {len(suspicious)} "
        "are suspicious claims that get an ordinary review instead of a fraud review: a person still looks, and reads "
        f"why. Unsafe answers (paid too much, refused or suspected by mistake): **{len(bad)}**.",
        *([table(*details)] if different else []),
    ])

def summary(
    runs: list[Run],
    checks: list[Run],
    first: dict,
    photo_speed: dict | None,
    photo_score: dict | None,
    uploads: list[Run] | None = None,
    check_uploads: list[Run] | None = None,
) -> str:
    everything = runs + checks
    right = sum(run.right for run in runs)
    fixed = right != first["right"]
    low, high = likely_range(first["right"], first["claims"])
    suspicious = expected(runs, FRAUD_REVIEW)
    missed_first = len(suspicious & set(first["mistakes"]))
    honest = {run.test["id"] for run in everything if run.test["group"] == "good"}
    flagged = answered(everything, FRAUD_REVIEW)
    cited = sum(len(run.result.citations) for run in everything if run.result)
    fake = sum(len(missing_proofs(run.result)) for run in everything if run.result)
    kit = sum(matches(run_claim(claim), answer) for claim, answer in zip(load_kit_claims(), load_expected_results()))
    times = [run.outcome.seconds for run in runs]

    rows = [
        ("What we measured", "Result"),
        ("40 new claims, first run", f"**{out_of(first['right'], first['claims'])}**"),
        *([("The same 40 claims, drawings trusted, after fixing our mistakes", out_of(right, len(runs)))]
          if fixed else []),
        (f"{len(checks)} more claims, drawings trusted, written before the fixes",
         f"{out_of(sum(run.right for run in checks), len(checks))}, up from {CHECK_BEFORE}"),
        *([(f"**{title} claims through the API**, as a customer sends them",
            f"**{out_of(sum(run.right for run in group), len(group))}**, the others go to a person"
            if not any(map(unsafe, group)) else f"**{out_of(sum(run.right for run in group), len(group))}**")
           for title, group in (("The 40", uploads), (f"The {len(checks)} check", check_uploads)) if group]),
        ("The 4 cases of the kit", f"{kit} of 4"),
        ("Suspicious claims sent to fraud review, first run",
         out_of(len(suspicious) - missed_first, len(suspicious))),
        ("Honest customers sent to fraud review", f"{len(flagged & honest)} of {len(honest)}"),
        ("Proofs cited that don't exist", f"{fake} of {cited}"),
        ("Average time per claim", f"{sum(times) / len(times) * 1000:.0f} ms"),
    ]
    if photo_speed:
        seconds = [claim["seconds"] for claim in photo_speed["claims"]]
        rows.append(("Slowest claim with real photos", f"{max(seconds):.1f} s (our limit is {TIME_LIMIT_S} s)"))
    if photo_score:
        checked = photo_score["photos"]
        damaged = count(checked, "damaged")
        undamaged = sum(count(checked, group)["photos"] for group in ("whole car", "close-up", "new close-up"))
        rows += [
            ("Damaged cars the vision model recognised", out_of(damaged["right"], damaged["photos"])),
            ("Undamaged photos where it saw damage", out_of(len(false_alarms(checked)), undamaged)),
        ]
    rows.append(("Cost per claim", "0 EUR in API fees: everything runs on our Mac"))

    if right == first["right"]:
        history = f"This is our first score, from {first['date']}, with its mistakes."
    else:
        history = (
            f"The first score, on {first['date']}, is the honest one. Then we fixed our mistakes, and a score on claims "
            "we already know proves little."
        )
    return "\n\n".join([
        "# VeriClaim metrics",
        f"Measured on {date.today()} with {len(everything)} claims, on a MacBook Air M3 with 8 GB of memory.",
        table(*rows),
        "## How we tested",
        "We did not use the kit's 4 cases for this score, because we built our rules with them. We wrote 40 new claims "
        "and their right answers from the contract, and only then ran them. " + history,
        f"Two limits: we wrote both the rules and the test claims, and {len(runs)} claims is a small test. "
        f"From the first run, the true score is probably between {low:.0%} and {high:.0%}.",
        *(["**The sections about decisions, fraud, reading and money below are after the fixes**, on the 40 claims with "
           "their drawings trusted. "
           "On claims we have never seen, expect a little less."] if fixed else []),
    ])

def check_section(checks: list[Run]) -> str:
    rows = [("Claim", "What it tests", "Right answer", "Our answer")]
    for run in checks:
        ours = ANSWERS.get(run.outcome.answer, run.outcome.answer)
        rows.append((run.test["id"], run.test["why"], ANSWERS[run.test["answer"]], ours if run.right else f"**{ours}**"))
    return "\n\n".join([
        f"## The {len(checks)} check claims",
        "We wrote them before fixing our mistakes: the same problems in other words, and honest customers who look "
        f"suspicious. The drawings are trusted here. Before the fixes {CHECK_BEFORE} were right. We knew these claims while fixing, so they show that "
        "the fixes work, not how accurate we are. Our wrong answers are in bold.",
        table(*rows),
    ])

def decisions(runs: list[Run]) -> str:
    by_group = [("Claims", "Right answers")]
    for group, title in GROUPS.items():
        members = [run for run in runs if run.test["group"] == group]
        by_group.append((title, out_of(sum(run.right for run in members), len(members))))

    grid = [("Right answer ↓ / our answer →", *ANSWERS.values())]
    for right, title in ANSWERS.items():
        row = [len(expected(runs, right) & answered(runs, ours)) for ours in ANSWERS]
        grid.append((title, *(f"**{n}**" if right == ours else n for n, ours in zip(row, ANSWERS))))

    automatic = answered(runs, PAID) | answered(runs, REFUSED)
    should_be_automatic = (answered(runs, PAID) & expected(runs, PAID)) | (
        answered(runs, REFUSED) & expected(runs, REFUSED)
    )
    review = answered(runs, REVIEW)
    return "\n\n".join([
        "## Decisions",
        table(*by_group),
        "Every claim, by its right answer and by ours. The good answers are in bold:",
        table(*grid),
        table(
            ("Route", "Result"),
            ("Claims decided with no person", out_of(len(automatic), len(runs))),
            ("Automatic decisions that are right", out_of(len(should_be_automatic), len(automatic))),
            ("Human reviews that were needed", out_of(len(review & expected(runs, REVIEW)), len(review))),
            ("Claims where we say \"we can't decide\"",
             out_of(len(review | answered(runs, FRAUD_REVIEW)), len(runs))),
        ),
        "Half of our test claims are unclear on purpose, so on real claims fewer should go to a person.",
    ])

def mistakes(runs: list[Run], first: dict) -> str:
    rows = [("Claim", "What it tests", "Right answer", "Our answer", "What it costs")]
    for run in runs:
        if not run.right:
            ours = ANSWERS.get(run.outcome.answer, run.outcome.answer)
            rows.append((run.test["id"], run.test["why"], ANSWERS[run.test["answer"]], ours, harm(run)))
    text = "## Our mistakes\n\n" + (table(*rows) if len(rows) > 1 else "None left on these claims.")
    fixed = [f"- {run.test['id']}: {run.test['why']}" for run in runs if run.right and run.test["id"] in first["mistakes"]]
    if fixed:
        text += "\n\nWrong in the first run, and fixed since:\n\n" + "\n".join(fixed)
    return text

def fraud(runs: list[Run]) -> str:
    suspicious = expected(runs, FRAUD_REVIEW)
    flagged = answered(runs, FRAUD_REVIEW)
    everyone = {run.test["id"] for run in runs}
    rates = scores(flagged, suspicious)

    spread = [("Claims", "Lowest score", "Middle score", "Highest score")]
    for group, title in GROUPS.items():
        values = [run.result.fraud_score for run in runs if run.result and run.test["group"] == group]
        spread.append((title, f"{min(values):.2f}", f"{percentile(values, 50):.2f}", f"{max(values):.2f}"))

    return "\n\n".join([
        "## Fraud",
        "A claim goes to fraud review when its facts contradict each other, or when its score reaches 0.50. "
        "We never say that a customer cheated: a person decides.",
        table(
            ("", "Sent to fraud review", "Not sent"),
            (f"{len(suspicious)} suspicious claims", len(suspicious & flagged), len(suspicious - flagged)),
            (f"{len(everyone - suspicious)} other claims", len(flagged - suspicious),
             len(everyone - suspicious - flagged)),
        ),
        f"Precision {rates['precision']:.0%}, recall {rates['recall']:.0%}, F1 {rates['f1']:.0%}.",
        f"Missed (false negatives): {', '.join(sorted(suspicious - flagged)) or 'none'}. "
        f"False alarms (false positives): {', '.join(sorted(flagged - suspicious)) or 'none'}.",
        table(*spread),
    ])

def reading(runs: list[Run]) -> str:
    rows = [("What we read", "Right")]
    wrong = []
    for field, title in FIELDS.items():
        tested = [run for run in runs if run.result and field in run.test["reads"]]
        bad = [run for run in tested if field in reading_mistakes(run)]
        rows.append((title, out_of(len(tested) - len(bad), len(tested))))
        for run in bad:
            right, read = reading_mistakes(run)[field]
            wrong.append(f"- {run.test['id']}, {title.lower()}: it is `{right}`, we read `{read}`")
    text = "## Reading the files\n\nThe files of these claims are text quotes, PDF quotes and drawings. "
    text += "Real photos are measured apart.\n\n" + table(*rows)
    if wrong:
        text += "\n\nRead wrong (`None` and `[]` mean we found nothing):\n\n" + "\n".join(wrong)
    return text

def real_photos(score: dict | None, first: dict | None = None) -> str:
    """`score` is the last score, `first` the first one, when they are not the same."""
    if not score:
        return "## Real photos\n\nThe answers of the vision model are not checked yet."

    checked = score["photos"]
    groups = {group: count(checked, group) for group in PHOTO_GROUPS}
    shown = sum(groups[group]["photos"] for group in ("damaged", "whole car", "close-up"))
    lines = [
        f"- `{photo['photo']}` ({photo['group']}): {mistake(photo)}"
        for photo in checked if photo["group"] != "damaged, tiny" and mistake(photo)
    ]
    parts = ["## Real photos"]
    if first:
        before = {group: count(first["photos"], group) for group in PHOTO_GROUPS}
        rows = [(task, out_of(before[g][key], before[g]["photos"]), out_of(groups[g][key], groups[g]["photos"]))
                for task, g, key in PHOTO_TASKS]
        parts += [
            f"We showed {shown} photos to the vision model. We wrote the right answers before.",
            table(("What the model had to do", f"First score, {first['date']}", f"Now, {score['date']}"), *rows),
            "The model called reflections and shadows damage, and we refused smooth car doors as too blurry. So after "
            "the first score we added a sentence to our question and changed the blur limit. We had already seen the "
            "mistakes, so the score now is not a fair test. These photos are a fairer one:",
            new_photos(checked),
        ]
    else:
        rows = [(task, out_of(groups[g][key], groups[g]["photos"])) for task, g, key in PHOTO_TASKS]
        parts += [
            f"We showed {shown} photos to the vision model on {score['date']}. We wrote the right answers before, "
            "and this is the first score.",
            table(("What the model had to do", "Right"), *rows),
        ]
    undamaged = sum(groups[group]["photos"] for group in ("whole car", "close-up", "new close-up"))
    tiny = groups["damaged, tiny"]
    return "\n\n".join([
        *parts,
        f"**The model sometimes sees damage that isn't there**: now on {len(false_alarms(checked))} of the "
        f"{undamaged} photos without damage. So a person checks every claim that would be paid on a real photo.",
        "The photos of whole cars are easy: they are clean, and very small. Their size is not why the model sees no "
        f"damage: with the damaged cars at the same size, it saw the damage on {tiny['right']} of {tiny['photos']}. "
        "The close-ups are hard: they are undamaged parts, cut out of our photos of damaged cars. Enlarged, one of "
        "them (`54.jpg`) may show a tiny scratch, but we kept our first answer.",
        f"{len(checked) - tiny['photos']} photos is a small test, and we wrote all the answers ourselves. And the "
        "model can't know if a photo shows the customer's own car.",
        "What the model got wrong:\n\n" + ("\n".join(lines) or "Nothing."),
    ])

def new_photos(checked: list[dict]) -> str:
    """The photos of new_photo_labels.json: half of them were never used to choose the question."""
    def right(group: str, half: str) -> str:
        photos = [photo for photo in checked if photo["group"] == group and photo["half"] == half]
        return out_of(count(photos, group)["right"], len(photos))

    return table(
        ("New close-ups", "Used to choose the question", "Not used to choose it"),
        ("See that there is no damage", right("new close-up", "practice"), right("new close-up", "check")),
        ("See the damage", right("new damage", "practice"), right("new damage", "check")),
    )

def proofs(runs: list[Run]) -> str:
    results = [run.result for run in runs if run.result]
    cited = sum(len(result.citations) for result in results)
    fake = sum(len(missing_proofs(result)) for result in results)
    reasons = sum(len(result.assertions) for result in results)
    wrong = sum(len(unproven(result)) for result in results)
    bad_shape = sum(bool(schema_errors(result.evidence_store)) for result in results)
    return "\n\n".join([
        "## Proofs",
        table(
            ("Check", "Result"),
            ("Proofs cited that exist", out_of(cited - fake, cited)),
            ("Decisions with no proof at all", sum(not result.citations for result in results)),
            ("Dates and amounts in our reasons that their proofs don't show", f"{wrong}, in {reasons} reasons"),
            ("Evidence that doesn't follow the kit's schema", f"{bad_shape} of {len(results)}"),
        ),
    ])

def speed(runs: list[Run], photo_speed: dict | None) -> str:
    rows = [("Claims", "Average", "Middle (p50)", "p95", "Slowest")]
    ms = [run.outcome.seconds * 1000 for run in runs]
    rows.append((f"{len(runs)} claims without real photos", *(f"{v:.0f} ms" for v in spread_of(ms))))
    if not photo_speed:
        return "## Speed\n\n" + table(*rows) + "\n\nReal photos are not measured yet."

    claims = photo_speed["claims"]
    for count in PHOTOS_PER_CLAIM:
        seconds = [claim["seconds"] for claim in claims if claim["photos"] == count]
        rows.append((f"{len(seconds)} claims with {count} real photo{'s' * (count > 1)}",
                     *(f"{v:.1f} s" for v in spread_of(seconds))))
    seconds = [claim["seconds"] for claim in claims]
    rows.append((f"All {len(seconds)} claims with real photos", *(f"{v:.1f} s" for v in spread_of(seconds))))
    late = sum(value > TIME_LIMIT_S for value in seconds)
    to_a_person = sum(claim["answer"] != PAID for claim in claims)
    return "\n\n".join([
        "## Speed",
        table(*rows),
        f"Our limit is {TIME_LIMIT_S} s per claim. Claims above it: **{late}**. Every photo was new to the model. "
        f"Photos measured on {photo_speed['date']}.",
        f"{out_of(to_a_person, len(claims))} of these claims went to a person, on purpose: we never pay on the word of "
        "the vision model alone.",
    ])

def spread_of(values: list[float]) -> tuple[float, ...]:
    return sum(values) / len(values), percentile(values, 50), percentile(values, 95), max(values)

def failures(runs: list[Run], photo_speed: dict | None) -> str:
    files = [file for run in runs if run.result for file in run.result.inputs]
    rows = [("Agent", "Work", "Could not do it")]
    rows.append(("Form agent", f"{len(runs)} forms", sum(run.result is None for run in runs)))
    for title, kind in (("Document agent", "document"), ("Image agent", "image")):
        sent = [file for file in files if file.kind == kind]
        bad = sum(file.status in ("low_quality", "unreadable") for file in sent)
        rows.append((title, f"{len(sent)} files", f"{bad} ({bad / len(sent):.0%})"))
    if photo_speed:
        sent = sum(claim["photos"] for claim in photo_speed["claims"])
        bad = sum(claim["no_answer"] for claim in photo_speed["claims"])
        refused = sum(claim["bad_photos"] for claim in photo_speed["claims"])
        rows.append(("Vision model", f"{sent} real photos",
                     f"{bad} ({bad / sent:.0%}), plus {refused} photos too dark, too blurry or without a car"))

    names = {case.name: case for case in CASES}
    lost = [("What goes wrong", "What we do")]
    for problem in ("no quote", "no photo", "broken PDF", "broken drawing"):
        answer = run_case(names[problem]).answer
        lost.append((problem[0].upper() + problem[1:], ANSWERS.get(answer, answer)))
    lost.append(("Vision model switched off", ANSWERS[model_off()]))

    crashes = sum(run.outcome.answer.startswith("crash") for run in runs)
    return "\n\n".join([
        "## Failures",
        f"Crashes: **{crashes}**. A file we can't read is not a crash: the claim goes to a person. "
        "Two of these files are bad on purpose, a blurry photo and a scan with no text.",
        table(*rows),
        table(*lost),
    ])

def model_off() -> str:
    claim = load_kit_claims()[0]
    quote = next(Path(path) for path in claim["attachments"] if path.endswith(".txt"))
    with tempfile.TemporaryDirectory(prefix="vericlaim-") as folder:
        photo = Path(folder) / "photo.png"
        Image.effect_noise((400, 300), 80).convert("RGB").save(photo)
        with patch("app.llm_client.httpx.post", side_effect=httpx.ConnectError("off")):
            return run_draft(claim, [quote, photo]).answer

def comparison(runs: list[Run]) -> str:
    simple = [simple_system(run.test) for run in runs]
    simple_right = sum(
        answer == run.test["answer"] and (paid or None) == run.test["pays"]
        for run, (answer, paid) in zip(runs, simple)
    )
    simple_loss = sum(wrong_payment(paid, run.test) for run, (_, paid) in zip(runs, simple))
    loss = sum(wrong_payment(run.paid, run.test) for run in runs)
    return "\n\n".join([
        "## Compared with a simple system",
        "The simple system pays every collision within the policy dates, minus the deductible. It checks nothing else.",
        table(
            ("", "Simple system", "VeriClaim"),
            ("Right answers", out_of(simple_right, len(runs)), f"**{out_of(sum(r.right for r in runs), len(runs))}**"),
            ("Money paid that should have been stopped", eur(simple_loss), f"**{eur(loss)}**"),
        ),
        f"On these {len(runs)} claims, our checks stop **{eur(simple_loss - loss)}** of wrong or unchecked payments. "
        "A person may still pay a part of it after looking.",
    ])

def main(args: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m eval.run_eval", description="Measure VeriClaim.")
    parser.add_argument("--photos", action="store_true", help="also measure real photos with the vision model")
    options = parser.parse_args(args)
    logging.disable(logging.WARNING)  # some test files are broken on purpose
    RESULTS_DIR.mkdir(exist_ok=True)

    saved_speed = RESULTS_DIR / "photo-speed.json"
    if options.photos:
        measured = measure_photos()
        if measured is None:
            print("The vision model is not running. Start it with scripts/start_model.sh", file=sys.stderr)
            return 1
        saved_speed.write_text(json.dumps(measured, indent=2) + "\n", encoding="utf-8")
    photo_speed = json.loads(saved_speed.read_text(encoding="utf-8")) if saved_speed.exists() else None
    # Both come from eval.vision_check.
    first_photos, last_photos = (
        json.loads(path.read_text(encoding="utf-8")) if path.exists() else None
        for path in (RESULTS_DIR / "photo-score.json", RESULTS_DIR / "photo-score-latest.json")
    )

    runs = [run_test(test) for test in load_tests()]
    checks = [run_test(test) for test in load_tests(CHECK_FILE)]
    uploads = [upload_test(test) for test in load_tests()]
    check_uploads = [upload_test(test) for test in load_tests(CHECK_FILE)]
    text = report(
        runs, checks, first_score(runs), photo_speed,
        photo_score=last_photos or first_photos,
        first_photos=first_photos if last_photos else None,
        uploads=uploads,
        check_uploads=check_uploads,
    )
    (RESULTS_DIR / "metrics.md").write_text(text, encoding="utf-8")
    example = run_claim(load_kit_claims()[0]).model_dump_json(indent=2)
    (RESULTS_DIR / "example-decision.json").write_text(example + "\n", encoding="utf-8")

    for run in runs + checks:
        if not run.right:
            print(f"{run.test['id']}: {run.outcome.answer}, expected {run.test['answer']}")
    for name, group in (("test", runs), ("check", checks)):
        print(f"{sum(run.right for run in group)} of {len(group)} {name} claims have the right answer.")
    for name, group in (("test", uploads), ("check", check_uploads)):
        print(
            f"Through the API: {sum(run.right for run in group)} of {len(group)} {name} claims, "
            f"{sum(run.outcome.answer == REVIEW and not run.right for run in group)} more go to a person, "
            f"{sum(unsafe(run) is not None for run in group)} unsafe."
        )
    print(f"The report is in {RESULTS_DIR / 'metrics.md'}")
    return 0

if __name__ == "__main__":
    sys.exit(main())
