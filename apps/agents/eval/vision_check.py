"""Photo check: how often the vision model is right about a photo of a car.

Task T14. Start the model with scripts/start_model.sh, then, from apps/agents:
    python -m eval.vision_check

The right answers are in photo_labels.json, written before the first run. The first score is
kept in results/photo-score.json, the last one in results/photo-score-latest.json. The photos
are in data/raw, which Git ignores: README.md says where to get them.

new_photo_labels.json has more close-ups, for the question we changed after the first score.
"""

import json
import sys
import tempfile
from datetime import date
from pathlib import Path
from time import monotonic
from unittest.mock import patch

import httpx
from PIL import Image

from app.agents.image_vlm import LARGE, BadPhoto, look_at
from app.config import DATA_DIR, LLM_BASE_URL, LLM_TIMEOUT_S, REPO_ROOT
from app.llm_client import ModelError

LABELS_FILE = Path(__file__).with_name("photo_labels.json")
NEW_LABELS_FILE = Path(__file__).with_name("new_photo_labels.json")
PHOTO_DIR = DATA_DIR / "raw"
SCORE_FILE = REPO_ROOT / "results" / "photo-score.json"
LATEST_FILE = REPO_ROOT / "results" / "photo-score-latest.json"

# Our photos of undamaged cars are tiny and our photos of damage are not. So the model also
# sees the damage in tiny photos, to check that it doesn't just say "no damage" to them all.
TINY = 224
GROUPS = ("damaged", "damaged, tiny", "whole car", "close-up", "new close-up", "new damage")
WITH_DAMAGE = ("damaged", "damaged, tiny", "new damage")

def load_photos() -> list[dict]:
    photos = json.loads(LABELS_FILE.read_text(encoding="utf-8"))["photos"]
    tiny = [{**photo, "group": "damaged, tiny"} for photo in photos if photo["group"] == "damaged"]
    return photos + tiny + json.loads(NEW_LABELS_FILE.read_text(encoding="utf-8"))["photos"]

def model_is_on() -> bool:
    try:
        httpx.get(f"{LLM_BASE_URL}/models", timeout=5, trust_env=False).raise_for_status()
    except httpx.HTTPError:
        return False
    return True

def check_photos(photos: list[dict]) -> list[dict]:
    """Each photo with its right answers, plus what the model said."""
    checked = []
    with tempfile.TemporaryDirectory(prefix="vericlaim-") as folder:
        with patch("app.llm_client.CACHE_DIR", Path(folder)):  # no saved answers: every photo is new
            for photo in photos:
                said = ask(prepare(photo, Path(folder)))
                checked.append({**photo, "said": said})
                print(f"{photo['group']}: {photo['photo']} {said}")
    return checked

def prepare(photo: dict, folder: Path) -> Path:
    """The photo to show: the original, or a copy when we only want a part of it or a tiny one."""
    original = PHOTO_DIR / photo["photo"]
    if "box" not in photo and photo["group"] != "damaged, tiny":
        return original
    with Image.open(original) as image:
        copy = image.crop(photo["box"]) if "box" in photo else image.resize((TINY, TINY))
        copy.save(folder / "copy.png")
    return folder / "copy.png"

def ask(path: Path) -> dict:
    try:
        form = look_at(path, LARGE, monotonic() + LLM_TIMEOUT_S)
    except (BadPhoto, ModelError) as error:
        return {"problem": str(error)}
    return {"damage": form.damage, "part": form.part, "severity": form.severity}

def count(checked: list[dict], group: str) -> dict:
    """How many photos of this group the model got right."""
    photos = [photo for photo in checked if photo["group"] == group]
    if group not in WITH_DAMAGE:
        return {"photos": len(photos), "right": sum(photo["said"].get("damage") is False for photo in photos)}

    seen = [photo for photo in photos if photo["said"].get("damage")]
    if group == "new damage":  # for these we only know that there is damage
        return {"photos": len(photos), "right": len(seen)}
    return {
        "photos": len(photos),
        "right": len(seen),
        "part": sum(photo["said"]["part"] in photo["parts"] for photo in seen),
        "severity": sum(photo["said"]["severity"] in photo["severities"] for photo in seen),
    }

def false_alarms(checked: list[dict]) -> list[dict]:
    """The undamaged photos where the model saw damage."""
    return [p for p in checked if p["group"] not in WITH_DAMAGE and p["said"].get("damage")]

def mistake(photo: dict) -> str:
    """What the model got wrong on this photo. Empty when it is all right."""
    said = photo["said"]
    if "problem" in said:
        return f"not used, {said['problem']}"
    if photo["group"] not in WITH_DAMAGE:
        wrong = f"there is no damage, the model saw {said['severity']} damage on the {said['part']}"
        return wrong.replace("_", " ") if said["damage"] else ""
    if not said["damage"]:
        return "there is damage, the model saw none"
    if photo["group"] == "new damage":
        return ""

    wrong = []
    if said["part"] not in photo["parts"]:
        wrong.append(f"the damaged part is the {' or '.join(photo['parts'])}, the model said {said['part']}")
    if said["severity"] not in photo["severities"]:
        wrong.append(f"the damage is {' or '.join(photo['severities'])}, the model said {said['severity']}")
    return "; ".join(wrong).replace("_", " ")

def main() -> int:
    photos = load_photos()
    missing = [photo["photo"] for photo in photos if not (PHOTO_DIR / photo["photo"]).is_file()]
    if missing:
        print(f"This photo is missing: {missing[0]}. README.md says where to get it.", file=sys.stderr)
        return 1
    if not model_is_on():
        print("The vision model is not running. Start it with scripts/start_model.sh", file=sys.stderr)
        return 1

    checked = check_photos(photos)
    print()
    for group in GROUPS:
        print(f"{group}: {count(checked, group)}")

    score = json.dumps({"date": date.today().isoformat(), "photos": checked}, indent=2) + "\n"
    LATEST_FILE.write_text(score, encoding="utf-8")
    print(f"\nThe score is in {LATEST_FILE}")
    if SCORE_FILE.exists():
        print(f"The first score is not changed: {SCORE_FILE}")
    else:
        SCORE_FILE.write_text(score, encoding="utf-8")
    return 0

if __name__ == "__main__":
    sys.exit(main())
