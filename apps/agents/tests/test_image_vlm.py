import base64
from io import BytesIO
from time import monotonic

import pytest
from PIL import Image, ImageFilter

from app.agents import image_vlm
from app.agents.image_vlm import load, read_photos
from app.config import DATA_DIR
from app.data import load_expected_results, load_kit_claims
from app.models import schema_errors
from app.pipeline import run_claim
from app.validation import check_claim

SAMPLE_DIR = DATA_DIR / "sample-claim"
DRAWING = SAMPLE_DIR / "damage-left-side.svg"
QUOTE = SAMPLE_DIR / "repair-estimate.txt"
DENT = {"car": True, "damage": True, "part": "door", "severity": "moderate"}

def kit_claim(number):
    return load_kit_claims()[number - 1]

def sharp_image(size=(800, 600)):
    return Image.effect_noise(size, 80).convert("RGB")

def make_photo(folder, name="photo.jpg", image=None, **options):
    path = folder / name
    (image or sharp_image()).save(path, **options)
    return path

def read(*paths):
    return read_photos(check_claim(kit_claim(1), list(paths)))

def sent_sizes(model):
    """The size of each photo sent to the model."""
    sizes = []
    for request in model.requests:
        url = request["messages"][0]["content"][0]["image_url"]["url"]
        sizes.append(Image.open(BytesIO(base64.b64decode(url.split(",")[1]))).size)
    return sizes

@pytest.mark.parametrize("name", ["photo.jpg", "photo.jpeg", "photo.png", "photo.webp"])
def test_photo_becomes_a_fact(model, tmp_path, name):
    model.answers = [DENT]

    facts, errors = read(make_photo(tmp_path, name))

    assert errors == []
    fact = facts[0]
    assert fact.evidence_id == "ev-photo-f1"
    assert fact.source_type == "image"
    assert fact.source_ref == "f1#photo"
    assert fact.claim == "The photo shows moderate damage on the door."
    assert fact.confidence == 0.6
    assert fact.attributes == {
        "zone": "door",
        "damage": True,
        "severity": "moderate",
        "sides": [],
        "method": "vision-model",
    }

@pytest.mark.parametrize("answer, statement", [
    (DENT | {"part": "front_bumper"}, "The photo shows moderate damage on the front bumper."),
    (DENT | {"part": "other"}, "The photo shows moderate damage on the vehicle."),
    (DENT | {"damage": False}, "The photo shows no notable damage on the vehicle."),
])
def test_statements(model, tmp_path, answer, statement):
    model.answers = [answer]

    assert read(make_photo(tmp_path))[0][0].claim == statement

def test_no_damage_has_no_severity(model, tmp_path):
    model.answers = [DENT | {"damage": False}]

    attributes = read(make_photo(tmp_path))[0][0].attributes

    assert attributes["severity"] == "none"
    assert attributes["zone"] is None

def test_photo_without_a_car(model, tmp_path):
    model.answers = [DENT | {"car": False}]

    facts, errors = read(make_photo(tmp_path))

    assert facts == []
    assert [(e.code, e.message) for e in errors] == [("low_quality", "photo.jpg: the photo doesn't show a car")]

@pytest.mark.parametrize("change, message", [
    (lambda image: image.point(lambda value: value // 10), "the photo is too dark"),
    (lambda image: image.filter(ImageFilter.GaussianBlur(20)), "the photo is too blurry"),
    (lambda image: Image.new("RGB", (800, 600), "white"), "the photo is too blurry"),
    (lambda image: image.resize((8, 8)), "the photo is too small"),
])
def test_poor_photo_is_not_shown_to_the_model(model, tmp_path, change, message):
    model.answers = [DENT]

    facts, errors = read(make_photo(tmp_path, image=change(sharp_image())))

    assert facts == []
    assert [(e.code, e.message) for e in errors] == [("low_quality", f"photo.jpg: {message}")]
    assert model.requests == []

@pytest.mark.parametrize("content", [b"", b"not a photo", b"%!PS-Adobe-3.0 EPSF-3.0\n%%BoundingBox: 0 0 10 10\n"])
def test_broken_photo(model, tmp_path, content):
    path = tmp_path / "photo.jpg"
    path.write_bytes(content)

    facts, errors = read(path)

    assert facts == []
    assert [(e.code, e.file_id) for e in errors] == [("extraction_failed", "f1")]

def test_other_image_formats_are_refused(model, tmp_path):
    path = tmp_path / "photo.jpg"  # really a BMP
    sharp_image().save(path, "BMP")

    assert [e.code for e in read(path)[1]] == ["extraction_failed"]
    assert model.requests == []

def test_one_poor_photo_does_not_stop_the_others(model, tmp_path):
    model.answers = [DENT]
    dark = make_photo(tmp_path, "dark.jpg", Image.new("RGB", (800, 600), "black"))
    good = make_photo(tmp_path, "good.jpg")

    facts, errors = read(dark, good)

    assert [f.evidence_id for f in facts] == ["ev-photo-f2"]
    assert [e.file_id for e in errors] == ["f1"]

def test_sideways_photo_is_turned(tmp_path):
    exif = Image.Exif()
    exif[0x0112] = 6  # a phone held upright
    path = make_photo(tmp_path, image=sharp_image((400, 200)), exif=exif)

    assert load(path, 768).size == (200, 400)

def test_big_photo_is_shrunk(model, tmp_path):
    model.answers = [DENT]

    read(make_photo(tmp_path, image=sharp_image((1600, 1200))))

    assert sent_sizes(model) == [(768, 576)]

@pytest.mark.parametrize("count, side", [(3, 768), (4, 512), (6, 512)])
def test_many_photos_are_made_smaller(model, tmp_path, count, side):
    model.answers = [DENT]
    photos = [make_photo(tmp_path, f"{i}.jpg", sharp_image((1000, 1000))) for i in range(count)]

    read(*photos)

    assert sent_sizes(model) == [(side, side)] * count

def test_kit_drawings_are_not_shown_to_the_model(model):
    assert read(DRAWING, QUOTE) == ([], [])
    assert model.requests == []

def test_slow_model_stops_at_the_time_limit(model, tmp_path, monkeypatch):
    model.answers = [DENT]
    model.seconds = 0.5
    monkeypatch.setattr(image_vlm, "LLM_TIMEOUT_S", 0.8)
    photos = [make_photo(tmp_path, f"{i}.jpg") for i in range(3)]
    start = monotonic()

    facts, errors = read(*photos)

    assert monotonic() - start < 1.5
    assert [f.evidence_id for f in facts] == ["ev-photo-f1"]
    assert [(e.code, e.message) for e in errors] == [
        ("internal_error", "1.jpg: the vision model was too slow"),
        ("internal_error", "2.jpg: there was no time left to read it"),
    ]

@pytest.mark.parametrize("number", [1, 2, 3, 4])
def test_kit_cases_work_with_the_model_off(model, number):
    expected = load_expected_results()[number - 1]

    result = run_claim(kit_claim(number))

    assert (result.decision, result.route) == (expected["coverage_decision"], expected["route"])
    assert model.requests == []

def test_claim_with_a_real_photo_goes_to_a_person(model, tmp_path):
    model.answers = [DENT]

    result = run_claim(kit_claim(1), [make_photo(tmp_path), QUOTE])

    assert (result.decision, result.route) == ("undetermined", "human_review")
    assert result.confidence == 0.6
    assert "The photo shows moderate damage on the door. The confidence is only 60%" in result.explanation
    assert result.inputs[0].status == "used"
    assert result.inputs[0].evidence_ids == ["ev-photo-f1"]
    assert schema_errors(result.evidence_store) == []

def test_several_photos_give_one_short_explanation(model, tmp_path):
    model.answers = [DENT, DENT, DENT | {"part": "hood"}]
    photos = [make_photo(tmp_path, f"{i}.jpg") for i in range(3)]

    result = run_claim(kit_claim(1), [*photos, QUOTE])

    assert result.explanation == (
        "The photo shows moderate damage on the door. The photo shows moderate damage on the hood. "
        "The confidence is only 60%, so a person must check. This is our fixed rule for this kind of proof, "
        "under the 70% we need to pay. It is not a chance of being right."
    )
    assert result.citations == ["ev-photo-f1", "ev-photo-f2", "ev-photo-f3", "ev-contract-c-03"]

def test_real_photo_does_not_change_an_excluded_claim(model, tmp_path):
    model.answers = [DENT]

    result = run_claim(kit_claim(4), [make_photo(tmp_path), QUOTE])

    assert (result.decision, result.route) == ("not_covered", "automatic")

@pytest.mark.parametrize("part", ["door", "rear_bumper", "hood", "other"])
def test_real_photo_never_contradicts_the_customer(model, tmp_path, part):
    model.answers = [DENT | {"part": part}]
    data = kit_claim(1)
    data["incident"]["description"] = "Hit on the right side."  # and the quote says front left

    result = run_claim(data, [make_photo(tmp_path), QUOTE])

    assert [i for i in result.evidence_store.consistency.details if i.contradiction] == []
    assert result.route == "human_review"

def test_drawing_and_photo_with_the_same_name(model, tmp_path):
    model.answers = [DENT]

    result = run_claim(kit_claim(1), [DRAWING, make_photo(tmp_path, "damage-left-side.jpg"), QUOTE])

    assert [f.status for f in result.inputs] == ["used", "used", "used"]

def test_model_off_is_not_the_customers_problem(tmp_path):
    result = run_claim(kit_claim(1), [make_photo(tmp_path), QUOTE])

    assert (result.decision, result.route) == ("undetermined", "human_review")
    assert [(e.code, e.message) for e in result.errors] == [
        ("internal_error", "photo.jpg: the vision model is not available"),
    ]
    assert result.inputs[0].status == "unreadable"
    assert "Please send us" not in result.letter.text
    assert "A person will look at your file" in result.letter.text

def test_model_off_still_asks_for_a_missing_quote(tmp_path):
    letter = run_claim(kit_claim(1), [make_photo(tmp_path)]).letter.text

    assert "a repair quote showing the total cost" in letter
    assert "photo" not in letter

def test_dark_photo_asks_for_a_clearer_one(tmp_path):
    dark = make_photo(tmp_path, "dark.jpg", Image.new("RGB", (800, 600), "black"))

    result = run_claim(kit_claim(1), [dark, QUOTE])

    assert result.inputs[0].status == "low_quality"
    assert "a clearer copy of dark.jpg" in result.letter.text

def test_a_photo_without_damage_is_not_hidden_by_a_drawing(model, tmp_path):
    model.answers = [DENT | {"damage": False}]

    result = run_claim(kit_claim(1), [DRAWING, make_photo(tmp_path), QUOTE])

    assert (result.decision, result.route) == ("undetermined", "human_review")
    assert "ev-photo-f2" in result.citations

def test_a_wrong_reading_never_raises_the_fraud_score(model, tmp_path):
    data = kit_claim(1) | {"estimated_amount_eur": 2220}
    scores = []
    for number, damage in enumerate([True, False]):
        model.answers = [DENT | {"damage": damage}]
        result = run_claim(data, [make_photo(tmp_path, f"{number}.jpg"), QUOTE])
        scores.append((result.fraud_score, result.route))

    assert scores[0] == scores[1]
    assert scores[0][1] == "human_review"

def test_a_smooth_clean_door_is_not_blurry(model, tmp_path):
    model.answers = [DENT | {"damage": False}]
    door = Image.linear_gradient("L").resize((800, 600)).convert("RGB")
    noise = Image.effect_noise((800, 600), 1.5).convert("RGB")  # the grain every real photo has

    facts, errors = read(make_photo(tmp_path, "door.png", Image.blend(door, noise, 0.6)))

    assert errors == []
    assert facts[0].claim == "The photo shows no notable damage on the vehicle."

def test_the_question_says_what_is_not_damage():
    for word in ("Reflections", "shadows", "dirt", "gaps"):
        assert word in image_vlm.QUESTION

def test_a_huge_image_is_not_opened(model, tmp_path):
    photo = make_photo(tmp_path, "huge.png", Image.new("1", (10_000, 5_001)))
    assert photo.stat().st_size < 100_000

    facts, errors = read(photo)

    assert facts == []
    assert [(e.code, e.message) for e in errors] == [("low_quality", "huge.png: the photo is too big")]
    assert model.requests == []
