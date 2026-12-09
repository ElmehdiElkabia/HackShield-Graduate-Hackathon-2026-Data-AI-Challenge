from app.config import DATA_DIR, LLM_TIMEOUT_S


def test_kit_data_is_found():
    assert (DATA_DIR / "synthetic-dataset" / "claims.json").is_file()


def test_model_budget_fits_in_15_seconds():
    assert LLM_TIMEOUT_S < 15
