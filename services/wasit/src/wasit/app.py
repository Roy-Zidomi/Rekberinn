"""HTTP application of the Wasit service."""

from typing import Literal

from fastapi import APIRouter, FastAPI
from pydantic import BaseModel

from wasit import __version__
from wasit.settings import Settings

router = APIRouter()


class HealthResponse(BaseModel):
    """Body of `GET /health`."""

    status: Literal["ok"]
    service: Literal["wasit"]
    version: str


@router.get("/health")
async def health() -> HealthResponse:
    """Liveness probe: reports that the process is up, without touching the database."""
    return HealthResponse(status="ok", service="wasit", version=__version__)


def create_app(settings: Settings | None = None) -> FastAPI:
    """Build the ASGI application.

    The environment is validated here, once, so an invalid value stops the process at start-up.
    Tests can pass their own `settings` instead.
    """
    app = FastAPI(title="Rekberin Wasit", version=__version__)
    app.state.settings = settings if settings is not None else Settings()
    app.include_router(router)
    return app


app = create_app()
