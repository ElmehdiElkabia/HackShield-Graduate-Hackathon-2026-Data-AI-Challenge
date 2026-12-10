"""Pipeline: runs every step in order for one claim and times each step.

Task T11. collect() turns the claim and its files into evidence. judge() then decides from
the evidence alone and never opens a file: that is what makes the arbiter blind.
"""

from collections.abc import Callable, Iterator
from contextlib import contextmanager
from functools import partial
from pathlib import Path
from time import perf_counter

from app.agents.document import read_documents
from app.agents.form import read_form
from app.agents.image_svg import read_images
from app.agents.image_vlm import read_photos
from app.arbiter import decide
from app.citations import apply_citation_check, check_store
from app.confidence import explain_confidence
from app.consistency import check_consistency
from app.contract import read_contract
from app.fraud import nothing_to_pay, score_fraud
from app.letter import write_letter
from app.models import Attachment, ClaimResult, Decision, ErrorInfo, EvidenceStore, InputFile, Letter
from app.validation import CheckedClaim, check_claim

STEPS = (
    "validation",
    "form_agent",
    "document_agent",
    "image_agent",
    "contract",
    "consistency",
    "fraud",
    "arbiter",
    "citation_check",
    "letter",
)

# Called with (step name, status, milliseconds) each time a step starts or ends.
StepListener = Callable[[str, str, float | None], None]

class Steps:
    """Times each step and tells the listener about it, for the progress bar."""

    def __init__(self, listener: StepListener | None = None):
        self.timings = {}
        self.listener = listener or (lambda name, status, ms: None)

    @contextmanager
    def run(self, name: str) -> Iterator[None]:
        self.listener(name, "running", None)
        start = perf_counter()
        try:
            yield
        except Exception:
            self.listener(name, "failed", ms_since(start))
            raise
        self.timings[name] = ms_since(start)
        self.listener(name, "done", self.timings[name])

    def skip(self, name: str) -> None:
        self.listener(name, "skipped", None)

def run_claim(
    data: dict,
    files: list[Path] | None = None,
    listener: StepListener | None = None,
    names: list[str] | None = None,
    trust_drawings: bool = False,
) -> ClaimResult:
    """Takes one claim from start to finish. Raises InvalidClaim when the claim is not valid.

    Without `files`, the claim's own attachments are read, so only use that for the kit claims.
    `trust_drawings` is for our own test claims. A customer's drawing is never trusted.
    """
    start = perf_counter()
    steps = Steps(listener)
    with steps.run("validation"):
        checked = check_claim(data, files, names)
    store, errors = collect(checked, steps, trust_drawings)
    decision, letter = judge(store, errors, steps)

    return ClaimResult(
        **dict(decision),
        inputs=[input_file(attachment, store, errors) for attachment in checked.attachments],
        evidence_store=store,
        letter=Letter(text=letter),
        timings_ms={"total": ms_since(start), **steps.timings},
    )

def collect(
    checked: CheckedClaim, steps: Steps, trust_drawings: bool = False
) -> tuple[EvidenceStore, list[ErrorInfo]]:
    """Reads the form, the files and the contract. Returns the facts, and what could not be read."""
    with steps.run("form_agent"):
        facts = read_form(checked)

    errors = []
    read_drawings = partial(read_images, trust_drawings=trust_drawings)
    kinds = {attachment.kind for attachment in checked.attachments}
    for name, kind, agents in [
        ("document_agent", "document", [read_documents]),
        ("image_agent", "image", [read_drawings, read_photos]),
    ]:
        if kind not in kinds:
            steps.skip(name)
            continue
        with steps.run(name):
            for agent in agents:
                found, problems = agent(checked)
                facts += found
                errors += problems

    with steps.run("contract"):
        facts += read_contract(checked)
    explain_confidence(facts)
    return EvidenceStore(claim_id=checked.claim.claim_id, evidences=facts), errors

def judge(store: EvidenceStore, errors: list[ErrorInfo], steps: Steps) -> tuple[Decision, str]:
    """Decides from the evidence store alone, then writes the letter."""
    with steps.run("consistency"):
        store.consistency = check_consistency(store)

    if nothing_to_pay(store):
        store.fraud = score_fraud(store)  # only notes that a refused claim is not scored
        steps.skip("fraud")
    else:
        with steps.run("fraud"):
            store.fraud = score_fraud(store)

    with steps.run("arbiter"):
        check_store(store)
        decision = decide(store, errors)
    with steps.run("citation_check"):
        decision = apply_citation_check(decision, store)
    with steps.run("letter"):
        letter = write_letter(decision, store)
    return decision, letter

def input_file(attachment: Attachment, store: EvidenceStore, errors: list[ErrorInfo]) -> InputFile:
    evidence_ids = [e.evidence_id for e in store.evidences if e.source_ref.startswith(f"{attachment.file_id}#")]
    problems = {error.code for error in errors if error.file_id == attachment.file_id}
    if evidence_ids:
        status = "used"
    elif "low_quality" in problems:
        status = "low_quality"
    elif problems:
        status = "unreadable"
    else:
        status = "ignored"
    return InputFile(**attachment.model_dump(exclude={"path"}), status=status, evidence_ids=evidence_ids)

def ms_since(start: float) -> float:
    return round((perf_counter() - start) * 1000, 2)
