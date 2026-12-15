from typing import Annotated, Any

from pydantic import BaseModel, ConfigDict, Field, ValidationError

from server.pseudonymous import PHOTO_ID

MAX_PAGES = 200
MAX_PER_PAGE = 40


class AlbumSpec(BaseModel):
    """What the user's physical album holds: page count and how many prints fit a page."""

    model_config = ConfigDict(extra="forbid", strict=True)

    pages: Annotated[int, Field(ge=1, le=MAX_PAGES)]
    photos_per_page: Annotated[int, Field(ge=1, le=MAX_PER_PAGE)]


class Page(BaseModel):
    model_config = ConfigDict(extra="forbid")

    photo_ids: list[str]


class AlbumPlan(BaseModel):
    model_config = ConfigDict(extra="forbid")

    pages: list[Page]


def _schema_error(error: Any) -> str:
    loc = list(error["loc"])
    # The last loc item of an unexpected field is the key the model made up: keep it out.
    if error["type"] == "extra_forbidden":
        return f"{'.'.join(str(p) for p in loc[:-1]) or 'plan'}: unexpected field"
    return f"{'.'.join(str(p) for p in loc) or 'plan'}: {error['msg']}"


def known_photo_ids(payloads: list[Any]) -> set[str]:
    found: set[str] = set()

    def walk(v: Any) -> None:
        if isinstance(v, str) and PHOTO_ID.match(v):
            found.add(v)
        elif isinstance(v, list):
            for item in v:
                walk(item)
        elif isinstance(v, dict):
            for key, item in v.items():
                walk(key)
                walk(item)

    for payload in payloads:
        walk(payload)
    return found


def check_plan(raw: Any, known_ids: set[str], album: AlbumSpec) -> tuple[AlbumPlan | None, list[str]]:
    """Returns the parsed plan and every problem found. Errors are written for the model to act on."""
    try:
        plan = AlbumPlan.model_validate(raw)
    except ValidationError as exc:
        return None, [_schema_error(e) for e in exc.errors(include_input=False)]

    errors: list[str] = []
    if not plan.pages:
        errors.append("pages: the album needs at least one page")
    if len(plan.pages) > album.pages:
        errors.append(f"pages: the album has {album.pages} pages, got {len(plan.pages)}")
    elif plan.pages and len(plan.pages) < album.pages <= len(known_ids):
        errors.append(
            f"pages: the album has {album.pages} pages, got {len(plan.pages)}; fill every page, "
            "searching for more photos if needed"
        )

    seen: dict[str, int] = {}
    for i, page in enumerate(plan.pages):
        if not page.photo_ids:
            errors.append(f"pages.{i}: a page needs at least one photo")
        if len(page.photo_ids) > album.photos_per_page:
            got = len(page.photo_ids)
            errors.append(f"pages.{i}: at most {album.photos_per_page} photos fit a page, got {got}")
        for j, photo_id in enumerate(page.photo_ids):
            if not PHOTO_ID.match(photo_id):
                errors.append(f"pages.{i}.photo_ids.{j}: not a photo id (expected photo_<number>)")
            elif photo_id not in known_ids:
                errors.append(f"pages.{i}: {photo_id} was not returned by any tool in this run")
            elif photo_id in seen:
                errors.append(f"pages.{i}: {photo_id} is already used on page {seen[photo_id]}")
            else:
                seen[photo_id] = i
    return plan, errors
