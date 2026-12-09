from fastapi.testclient import TestClient

from app.main import app

client = TestClient(app)


def test_health_says_healthy():
    response = client.get("/health")

    assert response.status_code == 200
    assert response.json() == {"service": "vericlaim-ai-engine", "status": "healthy"}
