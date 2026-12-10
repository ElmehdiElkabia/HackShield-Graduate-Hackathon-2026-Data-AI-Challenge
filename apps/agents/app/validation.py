"""Checks an incoming claim before any agent reads it.

Task T03. A broken claim stops here with `invalid_input`. A missing repair quote is not
a broken claim: the arbiter sends that claim to human review later (clause C-03).
"""

import mimetypes
from pathlib import Path

from pydantic import BaseModel, ValidationError

from app.data import load_policies
from app.models import Attachment, Claim, ErrorInfo, Policy

IMAGE_TYPES = {".jpg", ".jpeg", ".png", ".webp", ".svg"}
DOCUMENT_TYPES = {".pdf", ".txt"}
MAX_FILES = 6
MAX_FILE_BYTES = 10 * 1024 * 1024

class CheckedClaim(BaseModel):
    claim: Claim
    policy: Policy
    attachments: list[Attachment]

class InvalidClaim(Exception):
    def __init__(self, errors: list[ErrorInfo]):
        super().__init__("; ".join(e.message for e in errors))
        self.errors = errors

def check_claim(data: dict, files: list[Path] | None = None, names: list[str] | None = None) -> CheckedClaim:
    """Returns the checked claim, or raises InvalidClaim with every problem found.

    Without `files`, the claim's own attachments are used (the kit claims list them).
    `names` are the customer's names for the files, when we saved them under other names.
    """
    if not isinstance(data, dict):
        raise InvalidClaim([invalid("claim", "the claim must be a JSON object")])
    if files is None:
        listed = data.get("attachments")
        files = [Path(p) for p in listed if isinstance(p, str)] if isinstance(listed, list) else []

    errors = []
    claim = None
    try:
        claim = Claim.model_validate(data)
    except ValidationError as error:
        for problem in error.errors():
            field = ".".join(str(part) for part in problem["loc"])
            errors.append(invalid(field, f"{field}: {problem['msg']}"))

    policy_id = data.get("policy_id")
    policy = load_policies().get(policy_id) if isinstance(policy_id, str) else None
    if policy_id and policy is None:
        errors.append(invalid("policy_id", f"unknown policy: {policy_id}"))

    attachments, file_errors = check_files(files, names or [path.name for path in files])
    errors += file_errors

    if errors:
        raise InvalidClaim(errors)
    return CheckedClaim(claim=claim, policy=policy, attachments=attachments)

def check_files(files: list[Path], names: list[str]) -> tuple[list[Attachment], list[ErrorInfo]]:
    attachments = []
    errors = []
    if len(files) > MAX_FILES:
        errors.append(too_many_files(len(files)))

    for number, (path, name) in enumerate(zip(files, names, strict=True), start=1):
        file_id = f"f{number}"
        suffix = path.suffix.lower()
        if suffix in IMAGE_TYPES:
            kind = "image"
        elif suffix in DOCUMENT_TYPES:
            kind = "document"
        else:
            errors.append(invalid("files", f"{name}: this file type is not allowed", file_id))
            continue

        if not path.is_file():
            errors.append(invalid("files", f"{name}: file not found", file_id))
            continue

        size = path.stat().st_size
        if size > MAX_FILE_BYTES:
            errors.append(invalid("files", f"{name}: larger than 10 MB", file_id))
            continue

        attachments.append(Attachment(
            file_id=file_id,
            filename=name,
            kind=kind,
            content_type=mimetypes.guess_type(path.name)[0] or "application/octet-stream",
            size_bytes=size,
            path=path,
        ))
    return attachments, errors

def too_many_files(number: int) -> ErrorInfo:
    return invalid("files", f"{number} files sent, the limit is {MAX_FILES}")

def invalid(field: str, message: str, file_id: str | None = None) -> ErrorInfo:
    return ErrorInfo(code="invalid_input", message=message, field=field, file_id=file_id)
