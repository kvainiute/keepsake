from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse

from server import __version__
from server.privacy_logging import configure_logging, log_event
from server.routers import agent, auth, billing, device, health, me

configure_logging()

app = FastAPI(
    title="Keepsake API",
    version=__version__,
    # Interactive docs only under /api so they work behind the same Vercel rewrite.
    docs_url="/api/docs",
    openapi_url="/api/openapi.json",
)


def _safe_loc(error: dict) -> list:
    # A rejected dict key or unknown field name is client data (it can be a person's name), not schema.
    loc = list(error.get("loc", ()))
    if error.get("type") == "extra_forbidden" and loc:
        loc[-1] = "*"
    return ["*" if i + 1 < len(loc) and loc[i + 1] == "[key]" else part for i, part in enumerate(loc)]


@app.exception_handler(RequestValidationError)
async def validation_error(_: Request, exc: RequestValidationError) -> JSONResponse:
    # FastAPI's default 422 echoes the submitted values, which can be an email or a login code.
    errors = [{"loc": _safe_loc(e), "type": e.get("type")} for e in exc.errors()]
    log_event("request.invalid", status_code=422, error_code=str(errors[0]["type"]) if errors else None)
    return JSONResponse(status_code=422, content={"detail": errors})


@app.middleware("http")
async def unhandled_errors(request: Request, call_next):
    # Swallow the exception so its traceback (which may hold request data) never reaches stderr.
    try:
        return await call_next(request)
    except Exception as exc:
        log_event("server.unhandled", status_code=500, error_code=type(exc).__name__)
        return JSONResponse(status_code=500, content={"detail": "internal_error"})


for router in (health.router, auth.router, billing.router, me.router, agent.router, device.router):
    app.include_router(router, prefix="/api")
