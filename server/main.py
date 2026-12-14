from fastapi import FastAPI

from server import __version__
from server.privacy_logging import configure_logging
from server.routers import agent, billing, health

configure_logging()

app = FastAPI(
    title="Keepsake API",
    version=__version__,
    # Interactive docs only under /api so they work behind the same Vercel rewrite.
    docs_url="/api/docs",
    openapi_url="/api/openapi.json",
)

for router in (health.router, billing.router, agent.router):
    app.include_router(router, prefix="/api")
