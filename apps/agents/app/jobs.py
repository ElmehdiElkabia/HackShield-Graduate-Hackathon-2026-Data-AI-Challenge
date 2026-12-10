"""Jobs: runs the claims the API receives, one at a time, in the background.

Task T11. One worker only, because the vision model can read one photo at a time on 8 GB.
Jobs live in memory for 1 hour, so a restart of the API forgets them.
"""

import logging
import secrets
import shutil
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from pathlib import Path
from threading import Lock
from typing import Literal

from pydantic import BaseModel, Field, computed_field

from app.models import ClaimResult, CompactModel, ErrorInfo
from app.pipeline import STEPS, run_claim

JOB_LIFETIME = timedelta(hours=1)
MAX_WAITING = 20  # about 5 minutes of work, when every claim has photos
IMAGE_STEP_PERCENT = 55  # reading photos is the slow step; the 9 others count for 5 % each
OTHER_STEP_PERCENT = 5

logger = logging.getLogger(__name__)

class Step(CompactModel):
    name: str
    status: Literal["pending", "running", "done", "skipped", "failed"] = "pending"
    ms: float | None = None

class Progress(BaseModel):
    steps: list[Step] = Field(default_factory=lambda: [Step(name=name) for name in STEPS])

    @computed_field
    @property
    def percent(self) -> int:
        finished = [s.name for s in self.steps if s.status in ("done", "skipped")]
        return sum(IMAGE_STEP_PERCENT if name == "image_agent" else OTHER_STEP_PERCENT for name in finished)

    @computed_field
    @property
    def current_step(self) -> str | None:
        return next((s.name for s in self.steps if s.status == "running"), None)

    def update(self, name: str, status: str, ms: float | None) -> None:
        step = next(s for s in self.steps if s.name == name)
        step.status = status
        step.ms = ms

class Job(BaseModel):
    """One claim being analysed, in the shape the API sends."""

    job_id: str
    claim_id: str
    status: Literal["queued", "running", "done", "failed"] = "queued"
    progress: Progress = Field(default_factory=Progress)
    created_at: datetime
    started_at: datetime | None = None
    finished_at: datetime | None = None
    result: ClaimResult | None = None
    error: ErrorInfo | None = None

class JobList:
    def __init__(self):
        self._jobs = {}
        self._lock = Lock()  # the worker and the API read and write the jobs at the same time
        self._worker = ThreadPoolExecutor(max_workers=1)

    def start(self, data: dict, files: list[Path], names: list[str], folder: Path) -> Job | None:
        """Puts a claim in the queue, or returns None when too many are waiting.

        The `folder` with its files is deleted when the job ends.
        """
        job = Job(job_id=f"job-{secrets.token_hex(8)}", claim_id=data["claim_id"], created_at=now())
        answer = job.model_copy()  # the worker may change the job before the caller reads it
        with self._lock:
            self._forget_old_jobs()
            if sum(other.status == "queued" for other in self._jobs.values()) >= MAX_WAITING:
                return None
            self._jobs[job.job_id] = job
        self._worker.submit(self._run, job, data, files, names, folder)
        return answer

    def get(self, job_id: str) -> dict | None:
        """The job as JSON-ready data, or None when it is unknown or too old."""
        with self._lock:
            self._forget_old_jobs()
            job = self._jobs.get(job_id)
            return job.model_dump(mode="json") if job else None

    def _run(self, job: Job, data: dict, files: list[Path], names: list[str], folder: Path) -> None:
        def on_step(name: str, status: str, ms: float | None) -> None:
            with self._lock:
                job.progress.update(name, status, ms)

        with self._lock:
            job.status = "running"
            job.started_at = now()

        result = None
        try:
            result = run_claim(data, files, on_step, names)
        except Exception:
            logger.exception("%s failed", job.job_id)  # the details stay in our log
        finally:
            shutil.rmtree(folder, ignore_errors=True)

        with self._lock:
            job.finished_at = now()
            if result:
                job.status = "done"
                job.result = result
            else:
                job.status = "failed"
                job.error = ErrorInfo(code="internal_error", message="The analysis failed. Please send the claim again.")

    def _forget_old_jobs(self) -> None:
        oldest = now() - JOB_LIFETIME
        for job in list(self._jobs.values()):
            if job.finished_at and job.finished_at < oldest:
                del self._jobs[job.job_id]

def now() -> datetime:
    return datetime.now(UTC)
