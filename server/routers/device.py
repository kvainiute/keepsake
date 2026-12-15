from fastapi import APIRouter, Response

router = APIRouter()


# Pages can't empty the HTTP cache, where the downloaded models live; only a response header can.
@router.post("/clear-cache", status_code=204)
def clear_cache() -> Response:
    return Response(status_code=204, headers={"Clear-Site-Data": '"cache"'})
