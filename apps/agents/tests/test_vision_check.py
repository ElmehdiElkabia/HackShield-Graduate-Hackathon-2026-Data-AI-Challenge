import json
from typing import get_args

import httpx
import pytest
from PIL import Image

from app.agents.image_vlm import PhotoForm
from eval import vision_check
from eval.vision_check import ask, check_photos, count, false_alarms, load_photos, main, mistake, model_is_on, prepare

DAMAGE = {"car": True, "damage": True, "part": "door", "severity": "minor"}
NO_DAMAGE = {"car": True, "damage": False, "part": "other", "severity": "minor"}

@pytest.fixture
def photos(tmp_path, monkeypatch):
    """Two photos on disk: a damaged car and an undamaged one."""
    folder = tmp_path / "photos"
    folder.mkdir()
    for number, name in enumerate(["damaged.jpg", "fine.jpg"]):
        Image.effect_noise((400, 300), 80 + number).convert("RGB").save(folder / name)
    monkeypatch.setattr(vision_check, "PHOTO_DIR", folder)
    return [
        {"group": "damaged", "photo": "damaged.jpg", "parts": ["door"], "severities": ["minor"]},
        {"group": "whole car", "photo": "fine.jpg"},
    ]

@pytest.fixture
def score_file(tmp_path, monkeypatch, photos):
    """So that a test never touches the real score."""
    path = tmp_path / "photo-score.json"
    monkeypatch.setattr(vision_check, "SCORE_FILE", path)
    monkeypatch.setattr(vision_check, "LATEST_FILE", tmp_path / "photo-score-latest.json")
    monkeypatch.setattr(vision_check, "load_photos", lambda: photos)
    monkeypatch.setattr(vision_check, "model_is_on", lambda: True)
    return path

def damaged(**said):
    said = {"damage": True, "part": "door", "severity": "minor"} | said
    return {"group": "damaged", "photo": "1.jpg", "parts": ["door", "fender"], "severities": ["minor"], "said": said}

def undamaged(group="whole car", **said):
    return {"group": group, "photo": "2.jpg", "said": {"damage": False, "part": "rear_bumper", "severity": "minor"} | said}

def new_damage(seen):
    return {"group": "new damage", "photo": "3.jpg", "said": {"damage": seen, "part": "door", "severity": "minor"}}

def unused(photo):
    return {**photo, "said": {"problem": "the photo is too dark"}}

def test_there_are_50_photos_20_tiny_copies_and_71_new_close_ups():
    groups = [photo["group"] for photo in load_photos()]
    assert [groups.count(group) for group in vision_check.GROUPS] == [20, 20, 20, 10, 29, 42]
    assert len(groups) == 141

def test_the_new_close_ups_come_from_other_photos():
    photos = load_photos()
    new = [photo for photo in photos if photo["group"].startswith("new")]
    halves = {half: {photo["photo"] for photo in new if photo["half"] == half} for half in ("practice", "check")}
    assert not halves["practice"] & halves["check"]
    assert not {photo["photo"] for photo in new} & {photo["photo"] for photo in photos if photo not in new}

def test_the_right_answers_make_sense():
    fields = PhotoForm.model_fields
    parts, severities = (set(get_args(fields[name].annotation)) for name in ("part", "severity"))
    seen = set()
    for photo in load_photos():
        key = (photo["group"], photo["photo"], str(photo.get("box")))
        assert key not in seen
        seen.add(key)
        if photo["group"].startswith("damaged"):
            assert photo["parts"] and set(photo["parts"]) <= parts
            assert photo["severities"] and set(photo["severities"]) <= severities
        else:
            assert "parts" not in photo
        assert ("box" in photo) == (photo["group"] in ("close-up", "new close-up", "new damage"))

def test_a_normal_photo_is_shown_as_it_is(photos, tmp_path):
    assert prepare(photos[0], tmp_path) == vision_check.PHOTO_DIR / "damaged.jpg"

def test_a_close_up_is_a_part_of_the_photo(photos, tmp_path):
    path = prepare({"group": "close-up", "photo": "fine.jpg", "box": [50, 20, 150, 220]}, tmp_path)

    with Image.open(vision_check.PHOTO_DIR / "fine.jpg") as whole, Image.open(path) as part:
        assert part.size == (100, 200)
        assert part.tobytes() == whole.crop((50, 20, 150, 220)).tobytes()

def test_a_tiny_photo_has_the_size_of_the_undamaged_ones(photos, tmp_path):
    with Image.open(prepare({**photos[0], "group": "damaged, tiny"}, tmp_path)) as image:
        assert image.size == (224, 224)

def test_ask(photos, tmp_path, model):
    model.answers = [DAMAGE]
    assert ask(prepare(photos[0], tmp_path)) == {"damage": True, "part": "door", "severity": "minor"}

def test_a_photo_that_is_too_dark_is_not_used(tmp_path):
    Image.new("RGB", (400, 300)).save(tmp_path / "dark.jpg")
    assert ask(tmp_path / "dark.jpg") == {"problem": "the photo is too dark"}

def test_the_model_can_fail(photos, tmp_path):
    assert ask(prepare(photos[0], tmp_path)) == {"problem": "the vision model is not available"}

def test_check_photos_asks_the_model_every_time(photos, model):
    model.answers = [DAMAGE, NO_DAMAGE]
    checked = check_photos(photos)
    assert [photo["said"]["damage"] for photo in checked] == [True, False]
    assert checked[0]["parts"] == ["door"]

    check_photos(photos)
    assert len(model.requests) == 4  # it never uses a saved answer

def test_count_damaged_cars():
    checked = [
        damaged(),
        damaged(part="hood"),
        damaged(severity="severe"),
        damaged(damage=False),
        unused(damaged()),
        undamaged(),
    ]
    assert count(checked, "damaged") == {"photos": 5, "right": 3, "part": 2, "severity": 2}

def test_count_undamaged_cars():
    checked = [undamaged(), undamaged(damage=True), unused(undamaged()), undamaged("close-up"), damaged()]
    assert count(checked, "whole car") == {"photos": 3, "right": 1}
    assert count(checked, "close-up") == {"photos": 1, "right": 1}

def test_count_new_close_ups():
    checked = [new_damage(True), new_damage(False), undamaged("new close-up"), undamaged("new close-up", damage=True)]
    assert count(checked, "new damage") == {"photos": 2, "right": 1}
    assert count(checked, "new close-up") == {"photos": 2, "right": 1}

def test_false_alarms():
    wrong = undamaged("close-up", damage=True)
    assert false_alarms([damaged(), undamaged(), unused(undamaged()), new_damage(True), wrong]) == [wrong]

@pytest.mark.parametrize("photo, expected", [
    (damaged(), ""),
    (damaged(part="fender"), ""),
    (undamaged(), ""),
    (damaged(damage=False), "there is damage, the model saw none"),
    (damaged(part="rear_bumper"), "the damaged part is the door or fender, the model said rear bumper"),
    (damaged(severity="severe"), "the damage is minor, the model said severe"),
    (undamaged(damage=True), "there is no damage, the model saw minor damage on the rear bumper"),
    (unused(undamaged()), "not used, the photo is too dark"),
    (new_damage(True), ""),
    (new_damage(False), "there is damage, the model saw none"),
])
def test_mistake(photo, expected):
    assert mistake(photo) == expected

def test_two_mistakes_on_one_photo():
    assert mistake(damaged(part="hood", severity="severe")).count("the model said") == 2

def test_the_first_score_never_changes(score_file, model, capsys):
    model.answers = [DAMAGE, NO_DAMAGE]
    assert main() == 0
    first = score_file.read_text(encoding="utf-8")
    assert [photo["said"]["damage"] for photo in json.loads(first)["photos"]] == [True, False]
    assert "damaged: {'photos': 1, 'right': 1, 'part': 1, 'severity': 1}" in capsys.readouterr().out

    model.answers = [NO_DAMAGE]
    assert main() == 0
    assert score_file.read_text(encoding="utf-8") == first
    latest = json.loads(vision_check.LATEST_FILE.read_text(encoding="utf-8"))
    assert [photo["said"]["damage"] for photo in latest["photos"]] == [False, False]
    assert "The first score is not changed" in capsys.readouterr().out

def test_a_missing_photo_is_named(score_file, capsys):
    (vision_check.PHOTO_DIR / "fine.jpg").unlink()
    assert main() == 1
    assert "fine.jpg" in capsys.readouterr().err
    assert not score_file.exists()

def test_the_model_must_be_running(score_file, monkeypatch, capsys):
    monkeypatch.setattr(vision_check, "model_is_on", lambda: False)
    assert main() == 1
    assert "start_model.sh" in capsys.readouterr().err
    assert not score_file.exists()

@pytest.mark.parametrize("status, expected", [(200, True), (503, False)])
def test_model_is_on(monkeypatch, status, expected):
    request = httpx.Request("GET", "http://127.0.0.1")
    monkeypatch.setattr(httpx, "get", lambda *args, **options: httpx.Response(status, request=request))
    assert model_is_on() is expected
