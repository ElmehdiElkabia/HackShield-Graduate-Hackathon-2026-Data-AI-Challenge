import pytest

from vericlaim.data import load_synthetic
from vericlaim.pipeline import run_claim


@pytest.fixture(scope="session")
def dataset():
    return load_synthetic()


@pytest.fixture(scope="session")
def results(dataset):
    """Run every kit case once and share the results between tests."""
    return {
        raw["claim_id"]: run_claim(raw, dataset.policies, dataset.clauses,
                                   dataset.attachments_dir)
        for raw in dataset.claims
    }
