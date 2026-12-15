import pytest
from sqlalchemy import select

from server.album_plan import AlbumSpec, check_plan
from server.db import _session_factory
from server.models import AgentRun, AgentStep
from server.routers import agent
from tests.agent_helpers import (
    ALBUM,
    SUMMARY,
    ScriptedModel,
    credits_left,
    photos_result,
    reply,
    search,
    sign_in,
    submit,
)

START = {"instruction": "album for P3, 40 photos, skip dancing", "library_summary": SUMMARY, "album": ALBUM}


@pytest.fixture
def model(monkeypatch):
    def install(*replies):
        scripted = ScriptedModel(*replies)
        monkeypatch.setattr(agent, "call_model", scripted)
        return scripted

    return install


def _steps(run_id: str) -> list[AgentStep]:
    with _session_factory()() as s:
        return list(s.scalars(select(AgentStep).where(AgentStep.run_id == run_id).order_by(AgentStep.index)))


def _run(run_id: str) -> AgentRun:
    with _session_factory()() as s:
        return s.get(AgentRun, run_id)


def test_full_run_returns_validated_plan(https_client, monkeypatch, model):
    user_id = sign_in(https_client, monkeypatch, credits=3)
    scripted = model(reply(search()), reply(submit(["photo_1", "photo_2"], ["photo_3"])))

    first = https_client.post("/api/agent/runs", json=START)
    assert first.status_code == 200
    body = first.json()
    assert body["status"] == "needs_tools"
    assert body["tool_calls"] == [{k: v for k, v in search().items() if k != "type"}]
    assert credits_left(user_id) == 2

    second = https_client.post(
        f"/api/agent/runs/{body['run_id']}/steps", json={"tool_results": [photos_result()]}
    )
    done = second.json()
    assert done["status"] == "done"
    assert done["album_plan"] == {
        "pages": [
            {"photo_ids": ["photo_1", "photo_2"]},
            {"photo_ids": ["photo_3"]},
        ]
    }
    assert credits_left(user_id) == 2  # one credit per run, not per step

    # The second call replays the first exchange unchanged, then the browser's tool results.
    messages = scripted.calls[1]
    assert [m["role"] for m in messages] == ["user", "assistant", "user"]
    assert messages[1]["content"] == [search()]
    assert messages[2]["content"][0]["tool_use_id"] == "toolu_1"
    assert '"photo_1"' in messages[2]["content"][0]["content"]

    steps = _steps(body["run_id"])
    assert [s.index for s in steps] == [0, 1]
    assert steps[0].request == START
    assert steps[1].request["tool_results"][0]["tool_call_id"] == "toolu_1"
    run = _run(body["run_id"])
    assert (run.status, run.step_count, run.input_tokens) == ("done", 2, 200)


def test_rejected_plan_goes_back_to_the_model(https_client, monkeypatch, model):
    sign_in(https_client, monkeypatch)
    scripted = model(
        reply(search()),
        reply(submit(["photo_1", "photo_1"], ["photo_2", "photo_99", "photo_3"])),
        reply(submit(["photo_1", "photo_2"], call_id="toolu_s2")),
    )
    run_id = https_client.post("/api/agent/runs", json=START).json()["run_id"]
    rejected = https_client.post(
        f"/api/agent/runs/{run_id}/steps", json={"tool_results": [photos_result()]}
    ).json()
    assert rejected["status"] == "needs_tools"
    assert rejected["tool_calls"] == []
    errors = rejected["validation_errors"]
    assert any("photo_1 is already used" in e for e in errors)
    assert any("photo_99 was not returned" in e for e in errors)
    assert any("at most 2 photos fit a page, got 3" in e for e in errors)

    done = https_client.post(f"/api/agent/runs/{run_id}/steps", json={"tool_results": []}).json()
    assert done["status"] == "done"
    feedback = scripted.calls[2][-1]["content"][0]
    assert feedback["tool_use_id"] == "toolu_s"
    assert feedback["is_error"] is True
    assert "photo_99 was not returned" in feedback["content"]


def test_ids_quoted_in_errors_do_not_become_known(https_client, monkeypatch, model):
    sign_in(https_client, monkeypatch)
    model(
        reply(search()),
        reply(submit(["photo_99"])),
        reply(submit(["photo_99"], call_id="toolu_s2")),
    )
    run_id = https_client.post("/api/agent/runs", json=START).json()["run_id"]
    https_client.post(f"/api/agent/runs/{run_id}/steps", json={"tool_results": [photos_result()]})
    again = https_client.post(f"/api/agent/runs/{run_id}/steps", json={"tool_results": []}).json()
    assert again["status"] == "needs_tools"
    assert any("photo_99 was not returned" in e for e in again["validation_errors"])


def test_reply_without_tool_call_gets_a_reminder(https_client, monkeypatch, model):
    sign_in(https_client, monkeypatch)
    scripted = model(
        reply({"type": "text", "text": "Let me think."}, stop_reason="end_turn"), reply(search())
    )
    run = https_client.post("/api/agent/runs", json=START).json()
    assert (run["status"], run["tool_calls"], run["validation_errors"]) == ("needs_tools", [], [])
    nxt = https_client.post(f"/api/agent/runs/{run['run_id']}/steps", json={"tool_results": []}).json()
    assert nxt["tool_calls"][0]["name"] == "search_photos"
    assert scripted.calls[1][-1]["content"][-1]["type"] == "text"


def test_no_credits_means_no_run(https_client, monkeypatch, model):
    sign_in(https_client, monkeypatch, credits=None)
    scripted = model()
    res = https_client.post("/api/agent/runs", json=START)
    assert res.status_code == 402
    assert scripted.calls == []
    with _session_factory()() as s:
        assert s.scalar(select(AgentRun.id)) is None


def test_last_credit_is_spent_once(https_client, monkeypatch, model):
    user_id = sign_in(https_client, monkeypatch, credits=1)
    model(reply(search()))
    assert https_client.post("/api/agent/runs", json=START).status_code == 200
    assert https_client.post("/api/agent/runs", json=START).status_code == 402
    assert credits_left(user_id) == 0


def test_credit_spend_is_guarded_against_a_lost_race(monkeypatch):
    """Two requests both read the same row with quantity 1; only one UPDATE may succeed."""
    from server.models import Entitlement, User

    with _session_factory()() as s:
        user = User(email="race@example.com")
        s.add(user)
        s.flush()
        s.add(Entitlement(user_id=user.id, kind="ai_credits", quantity=1))
        s.commit()
        user_id = user.id

    with _session_factory()() as a, _session_factory()() as b:
        assert agent._take_credit(a, user_id) is not None
        a.commit()
        assert agent._take_credit(b, user_id) is None
    assert credits_left(user_id) == 0


def test_model_failure_on_start_refunds_the_credit(https_client, monkeypatch, model):
    user_id = sign_in(https_client, monkeypatch)
    model(agent.ModelUnavailable("RateLimitError", 429))
    res = https_client.post("/api/agent/runs", json=START)
    assert res.status_code == 502
    assert credits_left(user_id) == 1
    with _session_factory()() as s:
        assert s.scalar(select(AgentRun.status)) == "failed"


def test_model_failure_on_step_can_be_retried(https_client, monkeypatch, model):
    sign_in(https_client, monkeypatch)
    model(reply(search()), agent.ModelUnavailable("APIConnectionError"), reply(submit(["photo_1"])))
    run_id = https_client.post("/api/agent/runs", json=START).json()["run_id"]
    step = {"tool_results": [photos_result()]}
    assert https_client.post(f"/api/agent/runs/{run_id}/steps", json=step).status_code == 502
    assert https_client.post(f"/api/agent/runs/{run_id}/steps", json=step).json()["status"] == "done"


def test_step_must_answer_exactly_the_pending_calls(https_client, monkeypatch, model):
    sign_in(https_client, monkeypatch)
    model(reply(search()))
    run_id = https_client.post("/api/agent/runs", json=START).json()["run_id"]
    for results in ([], [photos_result("toolu_other")], [photos_result(), photos_result()]):
        res = https_client.post(f"/api/agent/runs/{run_id}/steps", json={"tool_results": results})
        assert res.status_code == 422


def test_runs_are_private(https_client, monkeypatch, model):
    sign_in(https_client, monkeypatch)
    model(reply(search()))
    run_id = https_client.post("/api/agent/runs", json=START).json()["run_id"]

    sign_in(https_client, monkeypatch, email="other@example.com")
    step = {"tool_results": [photos_result()]}
    assert https_client.post(f"/api/agent/runs/{run_id}/steps", json=step).status_code == 404
    assert https_client.post("/api/agent/runs/nope/steps", json={"tool_results": []}).status_code == 404


def test_refusal_fails_the_run(https_client, monkeypatch, model):
    sign_in(https_client, monkeypatch)
    model(reply({"type": "text", "text": ""}, stop_reason="refusal"))
    res = https_client.post("/api/agent/runs", json=START).json()
    assert res["status"] == "failed"
    assert (
        https_client.post(f"/api/agent/runs/{res['run_id']}/steps", json={"tool_results": []}).status_code
        == 409
    )


def test_step_limit_fails_the_run(https_client, monkeypatch, model):
    sign_in(https_client, monkeypatch)
    model(*[reply(search(f"toolu_{i}")) for i in range(agent.MAX_STEPS)])
    run_id = https_client.post("/api/agent/runs", json=START).json()["run_id"]
    status = "needs_tools"
    for i in range(agent.MAX_STEPS - 1):
        body = https_client.post(
            f"/api/agent/runs/{run_id}/steps", json={"tool_results": [photos_result(f"toolu_{i}")]}
        ).json()
        status = body["status"]
    assert status == "failed"
    assert len(_steps(run_id)) == agent.MAX_STEPS


def test_unconfigured_agent_spends_nothing(https_client, monkeypatch, model):
    from server.config import get_settings

    user_id = sign_in(https_client, monkeypatch)
    monkeypatch.setattr(get_settings(), "anthropic_api_key", "")
    assert https_client.post("/api/agent/runs", json=START).status_code == 503
    assert credits_left(user_id) == 1


def test_requires_sign_in(client):
    assert client.post("/api/agent/runs", json=START).status_code == 401


@pytest.mark.parametrize(
    "instruction",
    [
        "album for Grandma and P3",
        "album with IMG_0042.JPG first",
        "use photo DSC01234.heic",
        "send it to jane@example.com",
        "start with /Users/jane/Pictures/wedding",
        "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD",
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk",
        "Anna wants an album with P3",
        "Mark. album for P3",
        "album for P3. Mark too",
        "album for Ąžuolas",
        "album for Émile",
        "call +370 612 34567 about P3",
    ],
)
def test_instruction_that_is_not_pseudonymous_is_rejected(https_client, monkeypatch, model, instruction):
    sign_in(https_client, monkeypatch)
    scripted = model()
    res = https_client.post("/api/agent/runs", json={**START, "instruction": instruction})
    assert res.status_code == 422
    assert scripted.calls == []


@pytest.mark.parametrize(
    "instruction",
    [
        "album for P3, 40 photos, skip dancing",
        "ceremony first. then P3 and P7 with friends, from 2024-06-01",
        "albumas P12, be šokių, 30 nuotraukų",
    ],
)
def test_pseudonymous_instruction_is_accepted(https_client, monkeypatch, model, instruction):
    sign_in(https_client, monkeypatch)
    model(reply(search()))
    assert https_client.post("/api/agent/runs", json={**START, "instruction": instruction}).status_code == 200


@pytest.mark.parametrize(
    "summary",
    [
        {"photos": 3, "people": {"Grandma": 12}},
        {"photos": 3, "people": {"anna": 12}},
        {"photos": 3, "people": {"P3": "Jane Doe"}},
        {"photos": 3, "scenes": {"anna smith": 3}},
        {"photos": 3, "files": ["IMG_0001.jpg"]},
        {"photos": 3, "thumb": "data:image/png;base64,AAAA"},
        {"people": {"P3": 3}},
        {"photos": 3, "parts": [{"part": 1, "photos": 3, "label": "Anna getting ready"}]},
        {"photos": 3, "parts": [{"part": 0, "photos": 3}]},
        {"photos": 3, "parts": [{"part": 1, "photos": 3, "scenes": {"anna smith": 3}}]},
    ],
)
def test_library_summary_that_is_not_pseudonymous_is_rejected(https_client, monkeypatch, model, summary):
    sign_in(https_client, monkeypatch)
    model()
    assert https_client.post("/api/agent/runs", json={**START, "library_summary": summary}).status_code == 422


@pytest.mark.parametrize(
    "content",
    [
        ({"photos": [{"id": "photo_1", "name": "Jane Doe"}]}, False),
        ({"photos": [{"id": "photo_1", "file": "img_0001.jpg"}]}, False),
        ({"photos": [{"id": "anna_wedding_014"}]}, False),
        ({"photos": [{"id": "photo_1", "person_ids": ["anna"]}]}, False),
        ({"photos": [{"id": "photo_1", "scenes": ["anna smith"]}]}, False),
        ({"photos": [{"id": "photo_1", "embedding": [0.123] * 512}]}, False),
        ({"photos": [{"id": "photo_1"}], "faces": [{"embedding": [0.1] * 128}]}, False),
        ({"error": "could not read IMG_0001.JPG"}, True),
        ({"photos": [{"id": "photo_1", "sharpness": 0.9}]}, True),
        ({"photos": [{"id": "photo_1", "order": 0}]}, False),
        ({"total": 1, "photos": [{"id": "photo_1", "order": "2026-06-14T15:02"}]}, False),
        ({"total": 1, "photos": [{"id": "photo_1", "part": "Getting ready"}]}, False),
    ],
)
def test_tool_result_that_is_not_pseudonymous_is_rejected(https_client, monkeypatch, model, content):
    sign_in(https_client, monkeypatch)
    scripted = model(reply(search()))
    run_id = https_client.post("/api/agent/runs", json=START).json()["run_id"]
    body, is_error = content
    res = https_client.post(
        f"/api/agent/runs/{run_id}/steps",
        json={"tool_results": [{"tool_call_id": "toolu_1", "content": body, "is_error": is_error}]},
    )
    assert res.status_code == 422
    assert len(scripted.calls) == 1
    assert len(_steps(run_id)) == 1


def test_tool_error_result_is_accepted(https_client, monkeypatch, model):
    sign_in(https_client, monkeypatch)
    scripted = model(reply(search()), reply(search("toolu_2")))
    run_id = https_client.post("/api/agent/runs", json=START).json()["run_id"]
    error = {"tool_call_id": "toolu_1", "content": {"error": "tool_failed"}, "is_error": True}
    assert (
        https_client.post(f"/api/agent/runs/{run_id}/steps", json={"tool_results": [error]}).status_code
        == 200
    )
    assert scripted.calls[1][-1]["content"][0]["is_error"] is True


def test_plan_checks():
    known = {f"photo_{i}" for i in range(1, 400)}
    album = AlbumSpec(pages=3, photos_per_page=4)
    one = AlbumSpec(pages=1, photos_per_page=4)
    three = [{"photo_ids": ["photo_1", "photo_2"]}, {"photo_ids": ["photo_3"]}, {"photo_ids": ["photo_4"]}]
    ok, errors = check_plan({"pages": three}, known, album)
    assert ok is not None and errors == []

    _, errors = check_plan({"pages": three[:1]}, known, album)
    assert errors == [
        "pages: the album has 3 pages, got 1; fill every page, searching for more photos if needed"
    ]
    ok, errors = check_plan({"pages": three[:1]}, {"photo_1", "photo_2"}, album)
    assert ok is not None and errors == []

    _, errors = check_plan({"pages": []}, known, album)
    assert errors == ["pages: the album needs at least one page"]

    many = [{"photo_ids": [f"photo_{i}"]} for i in range(1, 5)]
    _, errors = check_plan({"pages": many}, known, album)
    assert errors == ["pages: the album has 3 pages, got 4"]

    full = [f"photo_{i}" for i in range(1, 6)]
    pages = [{"photo_ids": full}, {"photo_ids": []}, {"photo_ids": ["photo_9"]}]
    _, errors = check_plan({"pages": pages}, known, album)
    assert errors == [
        "pages.0: at most 4 photos fit a page, got 5",
        "pages.1: a page needs at least one photo",
    ]

    _, errors = check_plan({"pages": [{"photo_ids": ["Jane.jpg"]}]}, known, one)
    assert errors == ["pages.0.photo_ids.0: not a photo id (expected photo_<number>)"]
    assert "Jane" not in errors[0]

    plan, errors = check_plan({"pages": [{"photo_ids": "photo_1"}], "title": "x"}, known, one)
    assert plan is None
    assert {e.split(":")[0] for e in errors} == {"pages.0.photo_ids", "plan"}

    _, errors = check_plan({"pages": [{"photo_ids": ["photo_1"], "Jane": 1}]}, known, one)
    assert errors == ["pages.0: unexpected field"]


@pytest.mark.parametrize(
    "album",
    [
        None,
        {"pages": 0, "photos_per_page": 2},
        {"pages": 201, "photos_per_page": 2},
        {"pages": 20, "photos_per_page": 41},
        {"pages": "20", "photos_per_page": 2},
        {"pages": 20, "photos_per_page": 2, "title": "Our wedding"},
    ],
)
def test_album_details_must_be_page_counts_only(https_client, monkeypatch, model, album):
    sign_in(https_client, monkeypatch)
    model()
    body = (
        {**START, "album": album} if album is not None else {k: v for k, v in START.items() if k != "album"}
    )
    assert https_client.post("/api/agent/runs", json=body).status_code == 422
