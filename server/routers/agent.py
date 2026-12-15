"""Album planning agent: stateless, one model call per request.

The agent loop runs here, but the tools run in the user's browser, against the photo library that
only exists there. Each request carries the results of the tools the browser just ran; the server
makes one Claude call, stores the step, and returns either the next tool calls or the final plan.

    browser ── POST /runs ───────────────────────────▶ server: take 1 ai_credit, first model call
    browser ◀── tool_calls: [search_photos(...)] ───── server
    browser runs the tools locally (pseudonymous results only: P3, photo_142, "ceremony")
    browser ── POST /runs/{id}/steps {tool_results} ─▶ server: next model call
    ... until the model submits an album plan that passes the server's checks.

The model finishes by calling `submit_album_plan`, which the server handles itself. A plan that fails
the checks goes back to the model as an error tool result on the next step, so the browser sees
`needs_tools` (possibly with no tool calls) and simply posts the next step.

Every payload from the browser must be pseudonymous: person ids (P3), photo ids (photo_142),
lowercase scene labels and numbers. Anything else is rejected with a 422 before it is stored or sent.
"""

import json
from dataclasses import dataclass
from datetime import timedelta
from typing import Annotated, Any, Literal

import anthropic
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field, StringConstraints, ValidationError, field_validator
from sqlalchemy import delete, select, update
from sqlalchemy.orm import Session

from server.album_plan import AlbumPlan, AlbumSpec, check_plan, known_photo_ids
from server.auth import current_user, now
from server.config import get_settings
from server.db import get_session
from server.models import AgentRun, AgentStep, Entitlement, User
from server.privacy_logging import log_event
from server.pseudonymous import SCENE_LABELS, check_instruction

router = APIRouter(prefix="/agent")

BrowserTool = Literal["search_photos", "get_photo_quality"]
BROWSER_TOOLS: frozenset[str] = frozenset({"search_photos", "get_photo_quality"})
SUBMIT_TOOL = "submit_album_plan"
MAX_STEPS = 16
STEP_RETENTION = timedelta(days=30)
MAX_PARTS = 100

PersonId = Annotated[str, StringConstraints(pattern=r"^P\d{1,6}$")]
PhotoId = Annotated[str, StringConstraints(pattern=r"^photo_\d{1,9}$")]
SceneLabel = Literal[SCENE_LABELS]  # type: ignore[valid-type]
Count = Annotated[int, Field(ge=0, le=10_000_000)]


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


PartNumber = Annotated[int, Field(ge=1, le=MAX_PARTS)]


class DayPartSummary(_Strict):
    part: PartNumber
    photos: Count
    scenes: dict[SceneLabel, Count] = Field(default_factory=dict, max_length=3)


class LibrarySummary(_Strict):
    photos: Count
    people: dict[PersonId, Count] = Field(default_factory=dict, max_length=1000)
    scenes: dict[SceneLabel, Count] = Field(default_factory=dict)
    parts: list[DayPartSummary] = Field(default_factory=list, max_length=MAX_PARTS)


class PhotoHit(_Strict):
    id: PhotoId
    order: Count | None = None
    part: PartNumber | None = None
    person_ids: list[PersonId] = Field(default_factory=list, max_length=50)
    scenes: list[SceneLabel] = Field(default_factory=list, max_length=10)


class SearchPhotosResult(_Strict):
    total: Count
    photos: list[PhotoHit] = Field(max_length=500)


class PhotoQuality(_Strict):
    id: PhotoId
    sharpness: float = Field(ge=0, le=1)
    eyes_open: bool | None = None
    duplicate_group: Count | None = None


class PhotoQualityResult(_Strict):
    photos: list[PhotoQuality] = Field(max_length=100)


class ToolErrorResult(_Strict):
    error: Literal["tool_failed", "not_found", "bad_input"]


RESULT_SCHEMAS: dict[str, type[BaseModel]] = {
    "search_photos": SearchPhotosResult,
    "get_photo_quality": PhotoQualityResult,
}


class ToolCall(BaseModel):
    id: str
    name: BrowserTool
    input: dict[str, Any]


class ToolResult(BaseModel):
    tool_call_id: str = Field(max_length=64)
    # Checked against the schema of the tool that was called (RESULT_SCHEMAS), or ToolErrorResult
    # when is_error. Ids, known scene labels and bounded numbers only: no names, files or embeddings.
    content: dict[str, Any]
    is_error: bool = False


class StartRunRequest(BaseModel):
    # People replaced by ids and the rest lowercased, e.g. "album for P3, 40 photos, skip dancing".
    instruction: str = Field(min_length=1, max_length=2000)
    library_summary: LibrarySummary
    album: AlbumSpec

    @field_validator("instruction")
    @classmethod
    def _instruction(cls, v: str) -> str:
        check_instruction(v)
        return v


class StepRequest(BaseModel):
    tool_results: list[ToolResult] = Field(max_length=32)


class StepResponse(BaseModel):
    run_id: str
    status: Literal["needs_tools", "done", "failed"]
    tool_calls: list[ToolCall] = []
    # Problems the server found in a submitted plan; the model sees them on the next step.
    validation_errors: list[str] = []
    album_plan: AlbumPlan | None = None


SYSTEM_PROMPT = f"""You plan personal photo albums. You never see photos or names: people are ids \
like P3, photos are ids like photo_142, and scenes are lowercase labels like "ceremony".

Tools run in the user's browser against their local library:
- search_photos finds photos by part of the day, scene label and/or person ids.
- get_photo_quality scores photos so you can drop blurry shots and near-duplicates.

The library summary lists the parts of the day in order (part 1, part 2, ...), each with its photo \
count and most common scenes. The user arranged these parts; they are what happened and in what \
order. Unless the user leaves something out, give every part photos in proportion to its size, \
searching each part (with the requested people where that still finds photos) rather than relying \
on scene labels, which are approximate hints. Without parts, cover every scene with a meaningful \
count instead. When a search's total is larger than what it returned, narrow it by part, scene or \
person rather than assuming you saw everything.

The request gives the user's physical album: how many pages it has and how many prints fit on a page. \
Fill every page, using up to that many photos per page, unless the library or the user's instruction \
calls for fewer photos; when you have fewer photos than pages, search for more. Arrange pages by part, \
then by order (the photo's position in the day by camera time); a page may hold photos from \
neighbouring parts. When the user's instruction gives the order of events and it differs from the \
order of the parts, follow the user's order of parts. Photos without an order have no reliable \
time: keep them within their part.

When the album is ready, call {SUBMIT_TOOL}. Rules for the plan:
- Use only photo ids that a tool returned in this conversation, each at most once.
- Pages in the order they appear, exactly the album's page count once the tools have returned that \
  many photos, each with 1 to photos_per_page photos.
If the server rejects a plan it tells you why; fix those problems and submit again.

Follow the user's instruction about who, how many photos, and what to leave out. Every reply must \
call at least one tool."""

TOOLS: list[dict[str, Any]] = [
    {
        "name": "search_photos",
        "description": (
            "Search the user's library. Returns total (matches before the limit) and photos with their "
            "part of the day, order in the day when the camera time is known, person ids and scene "
            "labels. Without a scene, photos come in day order; with one, best match first."
        ),
        "strict": True,
        "input_schema": {
            "type": "object",
            "properties": {
                "part": {
                    "type": "integer",
                    "description": "Part of the day from the library summary, or 0 for any part.",
                },
                "scene": {
                    "type": "string",
                    "enum": ["", *SCENE_LABELS],
                    "description": 'Scene label, or "" for any scene.',
                },
                "person_ids": {
                    "type": "array",
                    "items": {"type": "string"},
                    "description": 'Person ids that must all appear, e.g. ["P3"]. Empty for anyone.',
                },
                "limit": {"type": "integer", "description": "Maximum photos to return, 1 to 200."},
            },
            "required": ["part", "scene", "person_ids", "limit"],
            "additionalProperties": False,
        },
    },
    {
        "name": "get_photo_quality",
        "description": "Quality scores for up to 100 photos: sharpness, eyes open, near-duplicate groups.",
        "strict": True,
        "input_schema": {
            "type": "object",
            "properties": {"photo_ids": {"type": "array", "items": {"type": "string"}}},
            "required": ["photo_ids"],
            "additionalProperties": False,
        },
    },
    {
        "name": SUBMIT_TOOL,
        "description": "Submit the finished album plan. The server checks it and reports any problems.",
        "strict": True,
        "input_schema": {
            "type": "object",
            "properties": {
                "pages": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "properties": {"photo_ids": {"type": "array", "items": {"type": "string"}}},
                        "required": ["photo_ids"],
                        "additionalProperties": False,
                    },
                }
            },
            "required": ["pages"],
            "additionalProperties": False,
        },
    },
]


@dataclass
class ModelReply:
    content: list[dict[str, Any]]
    stop_reason: str | None
    input_tokens: int
    output_tokens: int


class ModelUnavailable(Exception):
    def __init__(self, error_code: str, status_code: int | None = None):
        self.error_code = error_code
        self.status_code = status_code


def call_model(messages: list[dict[str, Any]]) -> ModelReply:
    """The only place the server talks to Anthropic. Tests replace this function."""
    settings = get_settings()
    client = anthropic.Anthropic(api_key=settings.anthropic_api_key, timeout=120.0, max_retries=2)
    try:
        response = client.beta.messages.create(
            model=settings.anthropic_model,
            max_tokens=16000,
            system=SYSTEM_PROMPT,
            tools=TOOLS,
            messages=messages,
            output_config={"effort": "medium"},
            betas=["server-side-fallback-2026-07-01"],
            fallbacks="default",
        )
    except anthropic.APIStatusError as exc:
        # The provider's message can quote the request, so only the class and status are kept.
        raise ModelUnavailable(type(exc).__name__, exc.status_code) from None
    except anthropic.APIError as exc:
        raise ModelUnavailable(type(exc).__name__) from None
    return ModelReply(
        content=[block.model_dump(mode="json", exclude_none=True) for block in response.content],
        stop_reason=response.stop_reason,
        input_tokens=response.usage.input_tokens,
        output_tokens=response.usage.output_tokens,
    )


def _first_user_turn(request: dict[str, Any]) -> list[dict[str, Any]]:
    summary = json.dumps(request["library_summary"], sort_keys=True, separators=(",", ":"))
    album = json.dumps(request["album"], sort_keys=True, separators=(",", ":"))
    text = (
        f"<instruction>{request['instruction']}</instruction>\n<library_summary>{summary}</library_summary>"
        f"\n<album>{album}</album>"
    )
    return [{"type": "text", "text": text}]


def _tool_results_turn(request: dict[str, Any]) -> list[dict[str, Any]]:
    blocks: list[dict[str, Any]] = [
        {
            "type": "tool_result",
            "tool_use_id": r["tool_call_id"],
            "content": json.dumps(r["content"], sort_keys=True, separators=(",", ":")),
            "is_error": r["is_error"],
        }
        for r in request["tool_results"]
    ]
    if request.get("reminder"):
        blocks.append({"type": "text", "text": request["reminder"]})
    return blocks


def _messages(steps: list[AgentStep], new_request: dict[str, Any]) -> list[dict[str, Any]]:
    requests = [s.request for s in steps] + [new_request]
    messages: list[dict[str, Any]] = []
    for i, request in enumerate(requests):
        content = _first_user_turn(request) if i == 0 else _tool_results_turn(request)
        messages.append({"role": "user", "content": content})
        if i < len(steps):
            messages.append({"role": "assistant", "content": steps[i].response})
    return messages


def _tool_uses(content: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return [
        {"id": b["id"], "name": b["name"], "input": b.get("input") or {}}
        for b in content
        if b.get("type") == "tool_use"
    ]


def _take_credit(session: Session, user_id: str) -> str | None:
    """Decrement one ai_credits entitlement row. The guarded UPDATE is atomic, so two parallel runs
    can't both spend the last credit; a lost race retries on the next row with credits left."""
    for _ in range(5):
        entitlement_id = session.scalar(
            select(Entitlement.id)
            .where(
                Entitlement.user_id == user_id,
                Entitlement.kind == "ai_credits",
                Entitlement.quantity > 0,
            )
            .order_by(Entitlement.created_at, Entitlement.id)
            .limit(1)
        )
        if entitlement_id is None:
            return None
        result = session.execute(
            update(Entitlement)
            .where(Entitlement.id == entitlement_id, Entitlement.quantity > 0)
            .values(quantity=Entitlement.quantity - 1)
        )
        if result.rowcount == 1:
            return entitlement_id
    return None


def _refund_credit(session: Session, entitlement_id: str) -> None:
    session.execute(
        update(Entitlement).where(Entitlement.id == entitlement_id).values(quantity=Entitlement.quantity + 1)
    )


def _claim_step(session: Session, run_id: str, index: int) -> bool:
    result = session.execute(
        update(AgentRun)
        .where(AgentRun.id == run_id, AgentRun.status == "running", AgentRun.step_count == index)
        .values(step_count=index + 1)
    )
    session.commit()
    return result.rowcount == 1


def _release_step(session: Session, run_id: str, index: int) -> None:
    session.execute(
        update(AgentRun)
        .where(AgentRun.id == run_id, AgentRun.step_count == index + 1)
        .values(step_count=index)
    )
    session.commit()


def _record_step(
    session: Session,
    run: AgentRun,
    index: int,
    request: dict[str, Any],
    reply: ModelReply,
    known_ids: set[str],
    album: AlbumSpec,
) -> StepResponse:
    tool_uses = _tool_uses(reply.content)
    browser_calls = [t for t in tool_uses if t["name"] in BROWSER_TOOLS]
    submits = [t for t in tool_uses if t["name"] == SUBMIT_TOOL]
    validation_errors: list[str] = []
    plan: AlbumPlan | None = None
    status: Literal["needs_tools", "done", "failed"] = "needs_tools"
    error_code: str | None = None

    if reply.stop_reason in ("refusal", "max_tokens"):
        status, error_code = "failed", reply.stop_reason
    elif any(t["name"] not in BROWSER_TOOLS and t["name"] != SUBMIT_TOOL for t in tool_uses):
        status, error_code = "failed", "unknown_tool"
    elif submits:
        plan, validation_errors = check_plan(submits[-1]["input"], known_ids, album)
        if len(submits) > 1:
            validation_errors.insert(0, f"submit {SUBMIT_TOOL} once per reply")
        if not validation_errors:
            status = "done"
    elif not tool_uses:
        validation_errors = ["no_tool_call"]

    if status == "needs_tools" and index + 1 >= MAX_STEPS:
        status, error_code = "failed", "step_limit"

    session.add(
        AgentStep(
            run_id=run.id,
            index=index,
            request=request,
            response=reply.content,
            stop_reason=reply.stop_reason,
            tool_calls=tool_uses,
            validation_errors=validation_errors,
            input_tokens=reply.input_tokens,
            output_tokens=reply.output_tokens,
        )
    )
    run.input_tokens += reply.input_tokens
    run.output_tokens += reply.output_tokens
    if status != "needs_tools":
        run.status = status
    session.commit()

    log_event(
        "agent.step.completed",
        user_id=run.user_id,
        run_id=run.id,
        step=index,
        input_tokens=reply.input_tokens,
        output_tokens=reply.output_tokens,
    )
    if validation_errors:
        log_event("agent.plan.rejected", run_id=run.id, step=index, error_code="plan_invalid")
    if status == "done":
        log_event("agent.run.done", user_id=run.user_id, run_id=run.id, step=index)
    elif status == "failed":
        log_event("agent.run.failed", user_id=run.user_id, run_id=run.id, step=index, error_code=error_code)

    return StepResponse(
        run_id=run.id,
        status=status,
        tool_calls=[ToolCall(**c) for c in browser_calls] if status == "needs_tools" else [],
        validation_errors=[e for e in validation_errors if e != "no_tool_call"],
        album_plan=plan if status == "done" else None,
    )


def _require_model_configured() -> None:
    if not get_settings().anthropic_api_key:
        raise HTTPException(status_code=503, detail="Agent is not configured")


@router.post("/runs", response_model=StepResponse)
def start_run(
    body: StartRunRequest,
    user: User = Depends(current_user),
    session: Session = Depends(get_session),
) -> StepResponse:
    _require_model_configured()
    entitlement_id = _take_credit(session, user.id)
    if entitlement_id is None:
        session.rollback()
        log_event("agent.run.no_credits", user_id=user.id, status_code=402)
        raise HTTPException(status_code=402, detail="No AI credits left")

    session.execute(delete(AgentStep).where(AgentStep.created_at < now() - STEP_RETENTION))
    run = AgentRun(user_id=user.id, model=get_settings().anthropic_model, step_count=1)
    session.add(run)
    session.commit()
    log_event("agent.run.started", user_id=user.id, run_id=run.id)

    request = {
        "instruction": body.instruction,
        "library_summary": body.library_summary.model_dump(),
        "album": body.album.model_dump(),
    }
    try:
        reply = call_model(_messages([], request))
    except ModelUnavailable as exc:
        _refund_credit(session, entitlement_id)
        run.status = "failed"
        session.commit()
        log_event(
            "agent.model.failed",
            run_id=run.id,
            step=0,
            error_code=exc.error_code,
            status_code=exc.status_code,
        )
        raise HTTPException(status_code=502, detail="Agent is unavailable, no credit was used") from None
    try:
        return _record_step(session, run, 0, request, reply, set(), body.album)
    except Exception:
        session.rollback()
        _refund_credit(session, entitlement_id)
        session.execute(update(AgentRun).where(AgentRun.id == run.id).values(status="failed"))
        session.commit()
        raise


@router.post("/runs/{run_id}/steps", response_model=StepResponse)
def next_step(
    run_id: str,
    body: StepRequest,
    user: User = Depends(current_user),
    session: Session = Depends(get_session),
) -> StepResponse:
    _require_model_configured()
    run = session.scalar(select(AgentRun).where(AgentRun.id == run_id, AgentRun.user_id == user.id))
    if run is None:
        raise HTTPException(status_code=404, detail="Run not found")
    if run.status != "running":
        raise HTTPException(status_code=409, detail="Run has finished")

    steps = list(
        session.scalars(select(AgentStep).where(AgentStep.run_id == run.id).order_by(AgentStep.index))
    )
    if not steps or "album" not in steps[0].request:
        raise HTTPException(status_code=409, detail="Run has no steps or predates album details")
    previous = steps[-1]
    pending = [c["id"] for c in previous.tool_calls if c["name"] in BROWSER_TOOLS]
    posted = [r.tool_call_id for r in body.tool_results]
    if sorted(posted) != sorted(pending):
        raise HTTPException(status_code=422, detail="tool_results must answer exactly the pending tool calls")

    by_id = {r.tool_call_id: r for r in body.tool_results}
    results: list[dict[str, Any]] = []
    for call in previous.tool_calls:
        if call["name"] in BROWSER_TOOLS:
            r = by_id[call["id"]]
            schema = ToolErrorResult if r.is_error else RESULT_SCHEMAS[call["name"]]
            try:
                content = schema.model_validate(r.content).model_dump(exclude_none=True)
            except ValidationError:
                log_event(
                    "agent.tool_result.rejected", run_id=run.id, tool_name=call["name"], status_code=422
                )
                raise HTTPException(
                    status_code=422, detail=f"Result for {call['name']} does not match its schema"
                ) from None
            results.append({"tool_call_id": r.tool_call_id, "content": content, "is_error": r.is_error})
        else:
            results.append(
                {
                    "tool_call_id": call["id"],
                    "content": {"errors": previous.validation_errors},
                    "is_error": True,
                    "from_server": True,
                }
            )
    request: dict[str, Any] = {"tool_results": results}
    if not previous.tool_calls:
        request["reminder"] = "Call a tool: search or check photos, or submit the album plan."

    index = len(steps)
    if not _claim_step(session, run.id, index):
        raise HTTPException(status_code=409, detail="This step was already submitted")

    try:
        reply = call_model(_messages(steps, request))
    except ModelUnavailable as exc:
        _release_step(session, run.id, index)
        log_event(
            "agent.model.failed",
            run_id=run.id,
            step=index,
            error_code=exc.error_code,
            status_code=exc.status_code,
        )
        raise HTTPException(status_code=502, detail="Agent is unavailable, retry this step") from None

    browser_results = [
        r["content"]
        for req in [s.request for s in steps[1:]] + [request]
        for r in req["tool_results"]
        if not r.get("from_server")
    ]
    known_ids = known_photo_ids(browser_results)
    try:
        return _record_step(
            session, run, index, request, reply, known_ids, AlbumSpec(**steps[0].request["album"])
        )
    except Exception:
        session.rollback()
        _release_step(session, run.id, index)
        raise
