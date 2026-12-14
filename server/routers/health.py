from fastapi import APIRouter

from server import __version__
from server.config import get_settings

router = APIRouter()


@router.get("/health")
def health() -> dict[str, str]:
    # region comes from Vercel's VERCEL_REGION, so you can check the function really runs in fra1.
    return {"status": "ok", "version": __version__, "region": get_settings().vercel_region}
