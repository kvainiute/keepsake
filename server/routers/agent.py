"""Album planning agent: stateless, one model call per request.

The agent loop runs here, but the tools run in the user's browser, against the photo library that
only exists there. Each request carries the results of the tools the browser just ran; the server
makes one Claude call, stores the step, and returns either the next tool calls or the final plan.

    browser ── POST /runs ───────────────────────────▶ server: create run, first model call
    browser ◀── tool_calls: [search_photos(...)] ───── server
    browser runs the tools locally (pseudonymous results only: P3, photo_142, "ceremony")
    browser ── POST /runs/{id}/steps {tool_results} ─▶ server: next model call
    ... until the server returns a validated album plan.

Not implemented yet: this file pins down the contract the browser and server agree on.
"""

from typing import Any, Literal

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

router = APIRouter(prefix="/agent")


class ToolCall(BaseModel):
    id: str
    name: Literal["search_photos", "get_photo_quality", "add_to_spread", "validate_album"]
    input: dict[str, Any]


class ToolResult(BaseModel):
    tool_call_id: str
    # Must be pseudonymous. The browser maps P3 -> "Grandma" locally and never sends the name.
    content: dict[str, Any]
    is_error: bool = False


class StartRunRequest(BaseModel):
    # The user's request with people already replaced by ids, e.g. "album for P3, 40 photos, skip dancing".
    instruction: str = Field(max_length=2000)
    library_summary: dict[str, Any]  # counts per person id and scene label, no names


class StepRequest(BaseModel):
    tool_results: list[ToolResult]


class StepResponse(BaseModel):
    run_id: str
    status: Literal["needs_tools", "done", "failed"]
    tool_calls: list[ToolCall] = []
    album_plan: dict[str, Any] | None = None


@router.post("/runs", response_model=StepResponse)
def start_run(_: StartRunRequest) -> StepResponse:
    raise HTTPException(status_code=501, detail="Agent not implemented yet")


@router.post("/runs/{run_id}/steps", response_model=StepResponse)
def next_step(run_id: str, _: StepRequest) -> StepResponse:
    raise HTTPException(status_code=501, detail="Agent not implemented yet")
