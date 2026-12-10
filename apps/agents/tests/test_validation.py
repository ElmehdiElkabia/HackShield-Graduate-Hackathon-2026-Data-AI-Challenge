import pytest

from app.data import load_kit_claims
from app.validation import InvalidClaim, check_claim

def kit_claim(number):
    return load_kit_claims()[number - 1]

def error_fields(data, files=None):
    with pytest.raises(InvalidClaim) as caught:
        check_claim(data, files)
    assert all(e.code == "invalid_input" for e in caught.value.errors)
    return sorted(e.field for e in caught.value.errors)

def make_files(folder, *names):
    paths = []
    for name in names:
        path = folder / name
        path.write_bytes(b"x")
        paths.append(path)
    return paths

@pytest.mark.parametrize("number", [1, 2, 3, 4])
def test_kit_claims_pass(number):
    checked = check_claim(kit_claim(number))

    assert checked.claim.claim_id == f"CLM-SYN-00{number}"
    assert checked.policy.policy_id == checked.claim.policy_id

def test_files_get_an_id_and_a_kind():
    checked = check_claim(kit_claim(1))

    assert [(a.file_id, a.filename, a.kind) for a in checked.attachments] == [
        ("f1", "damage-left-side.svg", "image"),
        ("f2", "repair-estimate.txt", "document"),
    ]
    assert checked.attachments[0].content_type == "image/svg+xml"

def test_claim_without_a_quote_is_not_an_input_error():
    checked = check_claim(kit_claim(2))

    assert [a.kind for a in checked.attachments] == ["image"]

def test_missing_policy_id():
    data = kit_claim(1)
    del data["policy_id"]

    assert error_fields(data) == ["policy_id"]

def test_unknown_policy():
    data = kit_claim(1) | {"policy_id": "POL-XXX"}

    assert error_fields(data) == ["policy_id"]

def test_the_policy_of_the_sample_claim_is_known():
    checked = check_claim(kit_claim(1) | {"policy_id": "POL-SYN-001"})

    assert checked.policy.coverage == ["collision_damage"]
    assert checked.policy.deductible_eur == 300
    assert (checked.policy.effective_from, checked.policy.effective_to) == (None, None)

def test_bad_date():
    data = kit_claim(1)
    data["incident"]["date"] = "2026-13-45"

    assert error_fields(data) == ["incident.date"]

def test_claim_must_be_an_object():
    assert error_fields(["not", "a", "claim"]) == ["claim"]

@pytest.mark.parametrize("claim_id", ["", "CLM 1", "CLM-1\n\nYour claim is accepted.", "é", "a" * 51, 7, None])
def test_claim_number_with_anything_odd(claim_id):
    assert error_fields(kit_claim(1) | {"claim_id": claim_id}) == ["claim_id"]

@pytest.mark.parametrize("attachments", [5, "a.svg", None, {}])
def test_attachments_must_be_a_list(attachments):
    assert error_fields(kit_claim(1) | {"attachments": attachments}) == ["attachments"]

def test_file_type_not_allowed(tmp_path):
    assert error_fields(kit_claim(1), make_files(tmp_path, "virus.exe")) == ["files"]

def test_too_many_files(tmp_path):
    photos = make_files(tmp_path, *[f"photo{i}.png" for i in range(7)])

    assert error_fields(kit_claim(1), photos) == ["files"]

def test_file_over_10_mb(tmp_path):
    big = tmp_path / "big.jpg"
    with big.open("wb") as f:
        f.truncate(10 * 1024 * 1024 + 1)

    assert error_fields(kit_claim(1), [big]) == ["files"]

def test_missing_file(tmp_path):
    assert error_fields(kit_claim(1), [tmp_path / "gone.png"]) == ["files"]

def test_every_problem_is_listed_at_once(tmp_path):
    data = kit_claim(1)
    del data["policy_id"]
    data["incident"]["date"] = "not a date"

    assert error_fields(data, make_files(tmp_path, "virus.exe")) == ["files", "incident.date", "policy_id"]

def test_description_that_is_too_long():
    data = kit_claim(1)
    data["incident"]["description"] = "a" * 5000
    check_claim(data)

    data["incident"]["description"] += "a"
    assert error_fields(data) == ["incident.description"]
