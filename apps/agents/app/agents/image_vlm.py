"""Image agent v2: shows real photos to the local vision model (Qwen3-VL-2B).

Task T13. The model only fills in a short form, so text hidden in a photo can't reach the
decision. We never ask it for the side of the car: in our tests it guessed, and a wrong side
would look like a contradiction and send an honest customer to fraud review.
"""

from io import BytesIO
from pathlib import Path
from time import monotonic
from typing import Literal

from PIL import Image, ImageFilter, ImageOps, ImageStat
from pydantic import BaseModel, ConfigDict

from app.config import LLM_TIMEOUT_S
from app.llm_client import ModelError, fill_form
from app.models import Attachment, ErrorCode, ErrorInfo, Evidence
from app.validation import CheckedClaim

# Below the arbiter's limit of 0.7, so a person checks what the model saw. Keep it there: the
# model is sometimes wrong, and it can't know if the photo shows the customer's own car.
CONFIDENCE = 0.6

# A small file can hide a huge image, which would fill the memory. A normal phone takes 12 or 48.
MAX_MEGAPIXELS = 50

# 3 photos at 768 px or 6 at 512 px fit in the time limit. Measured in task T12.
LARGE, SMALL = 768, 512
MAX_LARGE_PHOTOS = 3

# Our darkest good photo has 42. Photos we made too blurry to use have 2.5 or less, but a clean
# and smooth car door can have 3.6, so don't set the sharpness higher.
MIN_BRIGHTNESS = 25
MIN_SHARPNESS = 2.6
EDGES = ImageFilter.Kernel((3, 3), (0, 1, 0, 1, -4, 1, 0, 1, 0), scale=1, offset=128)

# Without the second sentence, the model called reflections and shadows "minor damage".
QUESTION = """Look at this photo of a car, or of one part of a car. Reflections, shadows, dirt, water drops, \
stickers, badges and the gaps between two parts are normal. They are not damage. Many photos show no damage at all.
Answer with this JSON form only:
{"car": true or false, is there a car in the photo,
"damage": true or false, does the car show damage,
"part": the most damaged part, one of door, hood, front_bumper, rear_bumper, headlamp, fender, trunk, window, other,
"severity": "minor" for scratches, "moderate" for a dent, "severe" for a crushed or broken part}"""

class PhotoForm(BaseModel):
    """What the model may answer, and nothing else."""

    model_config = ConfigDict(extra="forbid", strict=True)

    car: bool
    damage: bool
    part: Literal[
        "door", "hood", "front_bumper", "rear_bumper", "headlamp", "fender", "trunk", "window", "other"
    ]
    severity: Literal["minor", "moderate", "severe"]

class BadPhoto(Exception):
    """A problem with the photo itself, so the customer can help by sending another one."""

    def __init__(self, code: ErrorCode, message: str):
        super().__init__(message)
        self.code = code

def read_photos(checked: CheckedClaim) -> tuple[list[Evidence], list[ErrorInfo]]:
    """One fact per photo. A photo that can't be read gives a problem instead of a fact."""
    photos = [a for a in checked.attachments if a.kind == "image" and a.path.suffix.lower() != ".svg"]
    size = LARGE if len(photos) <= MAX_LARGE_PHOTOS else SMALL
    deadline = monotonic() + LLM_TIMEOUT_S

    facts = []
    errors = []
    for photo in photos:
        try:
            answer = look_at(photo.path, size, deadline)
        except BadPhoto as error:
            errors.append(problem(photo, error.code, str(error)))
        except ModelError as error:
            errors.append(problem(photo, "internal_error", str(error)))
        else:
            facts.append(build_fact(photo, answer))
    return facts, errors

def look_at(path: Path, size: int, deadline: float) -> PhotoForm:
    image = load(path, size)
    check_quality(image)
    answer = fill_form(to_jpeg(image), QUESTION, PhotoForm, deadline)
    if not answer.car:
        raise BadPhoto("low_quality", "the photo doesn't show a car")
    return answer

def load(path: Path, size: int) -> Image.Image:
    try:
        with Image.open(path, formats=["JPEG", "PNG", "WEBP"]) as image:
            if image.width * image.height > MAX_MEGAPIXELS * 1_000_000:
                raise BadPhoto("low_quality", "the photo is too big")
            image.thumbnail((size, size))
            return ImageOps.exif_transpose(image).convert("RGB")  # turns sideways phone photos
    except BadPhoto:
        raise
    except Exception:  # Pillow raises many different errors on broken files
        raise BadPhoto("extraction_failed", "could not read the photo") from None

def check_quality(image: Image.Image) -> None:
    """Plain measurements, because the model called several clear night photos unclear."""
    gray = image.convert("L")
    gray.thumbnail((512, 512))
    if ImageStat.Stat(gray).mean[0] < MIN_BRIGHTNESS:
        raise BadPhoto("low_quality", "the photo is too dark")

    if min(gray.size) < 10:
        raise BadPhoto("low_quality", "the photo is too small")

    inside = (2, 2, gray.width - 2, gray.height - 2)  # the filter doesn't work on the border
    if ImageStat.Stat(gray.filter(EDGES).crop(inside)).stddev[0] < MIN_SHARPNESS:
        raise BadPhoto("low_quality", "the photo is too blurry")

def to_jpeg(image: Image.Image) -> bytes:
    buffer = BytesIO()
    image.save(buffer, "JPEG", quality=90)
    return buffer.getvalue()

def build_fact(photo: Attachment, answer: PhotoForm) -> Evidence:
    part = None if answer.part == "other" else answer.part.replace("_", " ")
    if answer.damage:
        statement = f"The photo shows {answer.severity} damage on the {part or 'vehicle'}."
    else:
        statement = "The photo shows no notable damage on the vehicle."

    return Evidence(
        evidence_id=f"ev-photo-{photo.file_id}",
        source_type="image",
        source_ref=f"{photo.file_id}#photo",
        claim=statement,
        confidence=CONFIDENCE,
        attributes={
            "zone": part if answer.damage else None,
            "damage": answer.damage,
            "severity": answer.severity if answer.damage else "none",
            "sides": [],
            "method": "vision-model",
        },
    )

def problem(photo: Attachment, code: ErrorCode, message: str) -> ErrorInfo:
    return ErrorInfo(code=code, message=f"{photo.filename}: {message}", file_id=photo.file_id)
