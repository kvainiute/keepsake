from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, ValidationError

from server.pseudonymous import PHOTO_ID

LAYOUT_SLOTS: dict[str, int] = {"full": 1, "pair": 2, "trio": 3, "grid": 4}
MAX_SPREADS = 40


class Spread(BaseModel):
    model_config = ConfigDict(extra="forbid")

    layout: Literal["full", "pair", "trio", "grid"]
    photo_ids: list[str]


class AlbumPlan(BaseModel):
    model_config = ConfigDict(extra="forbid")

    spreads: list[Spread]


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


def check_plan(raw: Any, known_ids: set[str]) -> tuple[AlbumPlan | None, list[str]]:
    """Returns the parsed plan and every problem found. Errors are written for the model to act on."""
    try:
        plan = AlbumPlan.model_validate(raw)
    except ValidationError as exc:
        return None, [_schema_error(e) for e in exc.errors(include_input=False)]

    errors: list[str] = []
    if not plan.spreads:
        errors.append("spreads: the album needs at least one spread")
    if len(plan.spreads) > MAX_SPREADS:
        errors.append(f"spreads: at most {MAX_SPREADS} spreads, got {len(plan.spreads)}")

    seen: dict[str, int] = {}
    for i, spread in enumerate(plan.spreads):
        slots = LAYOUT_SLOTS[spread.layout]
        if len(spread.photo_ids) != slots:
            got = len(spread.photo_ids)
            errors.append(f"spreads.{i}: layout '{spread.layout}' has {slots} slot(s), got {got} photos")
        for j, photo_id in enumerate(spread.photo_ids):
            if not PHOTO_ID.match(photo_id):
                errors.append(f"spreads.{i}.photo_ids.{j}: not a photo id (expected photo_<number>)")
            elif photo_id not in known_ids:
                errors.append(f"spreads.{i}: {photo_id} was not returned by any tool in this run")
            elif photo_id in seen:
                errors.append(f"spreads.{i}: {photo_id} is already used in spread {seen[photo_id]}")
            else:
                seen[photo_id] = i
    return plan, errors
