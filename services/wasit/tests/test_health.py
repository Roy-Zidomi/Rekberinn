"""Smoke test: the application starts and answers on /health."""

from fastapi.testclient import TestClient

from wasit import __version__
from wasit.app import create_app


def test_health_reports_service_and_version() -> None:
    client = TestClient(create_app())

    response = client.get("/health")

    assert response.status_code == 200
    assert response.json() == {"status": "ok", "service": "wasit", "version": __version__}
