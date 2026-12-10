"""The API: the web app sends a claim, then asks for its job until the result is ready.

Tasks T01 and T11. It runs on 127.0.0.1 only; the web app's server calls it.
"""

import json
import re
import shutil
import tempfile
from contextlib import asynccontextmanager
from datetime import datetime
from pathlib import Path
from threading import Thread
from time import perf_counter
from typing import Literal

from fastapi import FastAPI, File, Form, Request, UploadFile
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel

from app.agents.voice import read_voice
from app.jobs import JobList
from app.models import ErrorInfo, VoiceAnswer
from app.speech import SpeechError, listen, warm_up
from app.validation import MAX_FILE_BYTES, MAX_FILES, InvalidClaim, check_claim, too_many_files

@asynccontextmanager
async def start(app: FastAPI):
    Thread(target=warm_up, daemon=True).start()
    yield

app = FastAPI(
    title="VeriClaim AI Engine",
    description="Local multimodal insurance intelligence",
    version="0.1.0",
    lifespan=start,
)
jobs = JobList()

class JobStarted(BaseModel):
    job_id: str
    claim_id: str
    status: Literal["queued"] = "queued"
    status_url: str
    created_at: datetime

@app.get("/")
def root():
    return {"message": "Welcome to VeriClaim AI Engine"}

@app.get("/health")
def health():
    return {
        "service": "vericlaim-ai-engine",
        "status": "healthy"
    }

@app.post("/claims", status_code=202, response_model=JobStarted)
def send_claim(claim: str = Form(), files: list[UploadFile] = File(default=[])):
    """Checks the claim and starts a job. `claim` is the claim form as a JSON string."""
    try:
        data = json.loads(claim)
        json.dumps(data, ensure_ascii=False).encode()  # refuses broken characters like \ud800
    except (ValueError, RecursionError):
        return error_response(422, [ErrorInfo(code="invalid_input", message="claim: not valid JSON", field="claim")])
    claim_id = None
    if isinstance(data, dict):
        claim_id = data["claim_id"] if isinstance(data.get("claim_id"), str) else None
        data.pop("attachments", None)  # only uploaded files count, never paths on this computer

    if len(files) > MAX_FILES:  # check_claim looks at this too, but only after we saved them all
        return error_response(422, [too_many_files(len(files))], claim_id)

    folder = Path(tempfile.mkdtemp(prefix="vericlaim-"))
    try:
        paths = save_files(files, folder)
        names = [original_name(file.filename) for file in files]
        check_claim(data, paths, names)
    except InvalidClaim as problem:
        shutil.rmtree(folder, ignore_errors=True)
        return error_response(422, problem.errors, claim_id)
    except Exception:
        shutil.rmtree(folder, ignore_errors=True)
        raise

    job = jobs.start(data, paths, names, folder)
    if job is None:
        shutil.rmtree(folder, ignore_errors=True)
        message = "Too many claims are waiting. Please try again in a few minutes."
        return error_response(503, [ErrorInfo(code="internal_error", message=message)], claim_id)
    return JobStarted(
        job_id=job.job_id,
        claim_id=job.claim_id,
        status_url=f"/claims/jobs/{job.job_id}",
        created_at=job.created_at,
    )

@app.post("/claims/extract-audio", response_model=VoiceAnswer)
def read_recording(audio: UploadFile = File(), language: Literal["fr", "en", "ar"] | None = Form(default=None)):
    """Turns a recording into text and finds the claim's fields in it. It saves nothing."""
    recording = audio.file.read(MAX_FILE_BYTES + 1)
    if len(recording) > MAX_FILE_BYTES:
        return error_response(413, [ErrorInfo(code="payload_too_large", message="The recording is bigger than 10 MB.", field="audio")])

    start = perf_counter()
    try:
        speech = listen(recording, language)
    except SpeechError as problem:
        return error_response(problem.status, [ErrorInfo(code=problem.code, message=problem.message, field="audio")])
    heard = perf_counter()
    claim, missing, warnings = read_voice(speech)
    end = perf_counter()
    return VoiceAnswer(
        transcript=speech.text,
        language=speech.language,
        extracted_claim=claim,
        missing_fields=missing,
        warnings=warnings,
        timings_ms={
            "transcription": round((heard - start) * 1000),
            "extraction": round((end - heard) * 1000),
            "total": round((end - start) * 1000),
        },
    )

@app.get("/claims/jobs/{job_id}")
def get_job(job_id: str):
    job = jobs.get(job_id)
    if job is None:
        return error_response(404, [ErrorInfo(code="job_not_found", message="This job is unknown or has expired.")])
    return job

@app.exception_handler(RequestValidationError)
def bad_request(request: Request, problem: RequestValidationError):
    """A request without its `claim` field gets the same error shape as a bad claim."""
    errors = []
    for error in problem.errors():
        field = str(error["loc"][-1])
        errors.append(ErrorInfo(code="invalid_input", message=f"{field}: {error['msg']}", field=field))
    return error_response(422, errors)

@app.exception_handler(Exception)
def engine_error(request: Request, problem: Exception):
    return error_response(500, [ErrorInfo(code="internal_error", message="The engine had a problem. Please try again.")])

def error_response(status: int, errors: list[ErrorInfo], claim_id: str | None = None) -> JSONResponse:
    """`error` is the first problem, as agreed with the web app. `errors` lists them all."""
    problems = [error.model_dump() for error in errors]
    body = {"status": "error", "claim_id": claim_id, "error": problems[0], "errors": problems}
    return JSONResponse(body, status_code=status)

def save_files(files: list[UploadFile], folder: Path) -> list[Path]:
    """Each file gets its own folder (f1, f2, ...), because two files can have the same name."""
    paths = []
    for number, file in enumerate(files, start=1):
        path = folder / f"f{number}" / safe_name(file.filename)
        path.parent.mkdir()
        with path.open("wb") as target:
            shutil.copyfileobj(file.file, target)
        paths.append(path)
    return paths

def original_name(filename: str | None) -> str:
    """The customer's name for the file, as the web app expects it back in the result."""
    name = (filename or "").replace("\\", "/").rsplit("/", 1)[-1]
    return re.sub(r"[\x00-\x1f\x7f-\x9f\u2028\u2029]", "", name) or "file"

def safe_name(filename: str | None) -> str:
    """The name we save the file under, without anything that could point outside its folder."""
    name = (filename or "").replace("\\", "/").rsplit("/", 1)[-1]
    name = re.sub(r"[^\w.\- ]", "_", name).lstrip(". ")
    path = Path(name or "file")
    return path.stem[:60] + path.suffix[:10]
