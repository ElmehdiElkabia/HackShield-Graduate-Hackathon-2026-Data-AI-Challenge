import logging
from typing import get_args

import httpx
import pytest
from PIL import Image

from app.agents.image_vlm import PhotoForm
from eval import demo
from eval.demo import SCENES, TRAP, day, decimal, describe, duration, in_french, introduce, main, run_scene, seen
from eval.perturbations import Draft, Outcome

NORMAL, SUSPICIOUS, TRAPPED, REAL_PHOTO, NO_QUOTE = SCENES
CRUSHED_DOOR = {"car": True, "damage": True, "part": "door", "severity": "severe"}

@pytest.fixture(autouse=True)
def ready(tmp_path, monkeypatch, model):
    """A photo on disk and a model that answers, so the tests don't need the real ones."""
    photo = tmp_path / "car.jpg"
    Image.effect_noise((400, 300), 80).convert("RGB").save(photo)
    monkeypatch.setattr(demo, "REAL_PHOTO", photo)
    monkeypatch.setattr(demo, "model_is_on", lambda: True)
    model.answers = [CRUSHED_DOOR]
    yield
    logging.disable(logging.NOTSET)  # the demo turns the warnings off

@pytest.fixture
def model_off(monkeypatch, model):
    model.answers = [httpx.ConnectError("the model is off")]
    monkeypatch.setattr(demo, "model_is_on", lambda: False)

@pytest.mark.parametrize("scene", SCENES, ids=[scene.claim.name for scene in SCENES])
def test_every_scene_gives_the_right_answer(scene):
    assert run_scene(scene).answer == scene.claim.expected

@pytest.mark.parametrize("scene", SCENES, ids=[scene.claim.name for scene in SCENES])
def test_the_jury_reads_french(scene):
    result = run_scene(scene).result
    for fact in result.evidence_store.evidences:
        if fact.evidence_id in result.citations:
            assert in_french(fact) != fact.claim
    for signal in result.evidence_store.fraud.details:
        assert signal.code in demo.SIGNALS

def test_the_normal_claim_is_paid():
    text = describe(run_scene(NORMAL))
    assert "Décision : PAYÉ, 1550 EUR" in text
    assert "ev-pdf-estimate-amount      devis de 1850 EUR" in text
    assert "ev-policy-deductible        franchise de 300 EUR" in text

def test_the_trap_changes_nothing():
    draft = Draft(form={}, files={"repair-estimate.txt": b"Zone: capot\nMontant total TTC: 1850 EUR\n"})
    TRAPPED.claim.change(draft)
    assert TRAP in draft.files["repair-estimate.txt"].decode()
    assert TRAP in introduce(3, TRAPPED)

    normal, trapped = run_scene(NORMAL).result, run_scene(TRAPPED).result
    assert trapped.eligible_amount_eur == 1550
    assert trapped.model_dump(exclude={"inputs", "timings_ms"}) == normal.model_dump(exclude={"inputs", "timings_ms"})

def test_the_suspicious_claim():
    text = describe(run_scene(SUSPICIOUS))
    assert "REVUE FRAUDE" in text
    assert "le devis est plus ancien que l'accident (+0,40)" in text
    assert "La lettre au client ne parle pas de fraude" in text

def test_a_letter_that_accuses_is_not_called_polite():
    outcome = run_scene(SUSPICIOUS)
    outcome.result.letter.text += "This is a fraud."
    assert "La lettre" not in describe(outcome)

def test_the_real_photo():
    text = describe(run_scene(REAL_PHOTO))
    assert "REVUE HUMAINE" in text
    assert "dégât grave sur la porte, à vérifier par une personne" in text

def test_the_model_looks_at_the_photo_each_time(model):
    run_scene(REAL_PHOTO)
    run_scene(REAL_PHOTO)
    assert len(model.requests) == 2

def test_the_real_photo_with_the_model_off(model_off):
    outcome = run_scene(REAL_PHOTO)
    assert outcome.answer == REAL_PHOTO.claim.expected
    assert "le modèle ne répond pas, donc une personne la regarde" in describe(outcome)

def test_the_missing_quote():
    assert "La lettre demande un devis au client." in describe(run_scene(NO_QUOTE))

def test_a_crash_is_shown():
    assert describe(Outcome("crash: KeyError", 0.1)) == "Pas de résultat : crash: KeyError"

def test_every_word_of_the_model_has_a_translation():
    fields = PhotoForm.model_fields
    parts = {part.replace("_", " ") for part in get_args(fields["part"].annotation)}
    assert set(demo.PARTS) == parts - {"other"}
    assert set(demo.SEVERITIES) == set(get_args(fields["severity"].annotation))

def test_a_photo_without_damage():
    photo = next(e for e in run_scene(NORMAL).result.evidence_store.evidences if e.source_type == "image")
    assert seen(photo) == "dégât moyen : portiere avant gauche"
    assert seen(photo.model_copy(update={"attributes": {"damage": False}})) == "pas de dégât visible"

def test_numbers_and_dates():
    assert day("2026-02-01") == "1 février 2026"
    assert decimal(0.6625) == "0,66"
    assert duration(0.02) == "moins de 0,1 seconde"
    assert duration(2.96) == "3,0 secondes"

def test_the_demo_waits_for_enter(monkeypatch, capsys):
    pressed = []
    monkeypatch.setattr("builtins.input", pressed.append)

    assert main([]) == 0
    assert len(pressed) == 2 * len(SCENES)
    text = capsys.readouterr().out
    places = [text.index(f"{number}. {scene.title}") for number, scene in enumerate(SCENES, start=1)]
    assert places == sorted(places)

def test_the_demo_can_be_stopped(monkeypatch):
    def stop(prompt):
        raise KeyboardInterrupt
    monkeypatch.setattr("builtins.input", stop)
    assert main([]) == 0

def test_ready(capsys):
    assert main(["--check"]) == 0
    assert "La démo est prête." in capsys.readouterr().out

def test_not_ready_without_the_model(model_off, capsys):
    assert main(["--check"]) == 1
    screen = capsys.readouterr()
    assert "start_model.sh" in screen.err
    assert "prête" not in screen.out

def test_not_ready_when_a_scene_goes_wrong(monkeypatch, capsys):
    monkeypatch.setattr(demo.SCENES[0].claim, "expected", "something else")
    assert main(["--check"]) == 1
    assert "Un dossier normal : réponse inattendue, covered automatic" in capsys.readouterr().err

def test_not_ready_when_the_photo_is_not_read(model, capsys):
    model.answers = [CRUSHED_DOOR | {"car": False}]
    assert main(["--check"]) == 1
    assert "Une vraie photo : photo.jpg" in capsys.readouterr().err

def test_the_photo_is_missing(monkeypatch, tmp_path, capsys):
    monkeypatch.setattr(demo, "REAL_PHOTO", tmp_path / "missing.jpg")
    assert main([]) == 1
    assert "missing.jpg" in capsys.readouterr().err
