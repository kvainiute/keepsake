"""Canary tests: personal data must never reach the logs.

A recognisable fake value is pushed through the code paths that log. If it shows up in the output,
the test fails. Extend this as new code paths (agent runs, auth) are added.
"""

import json
import logging

from server.privacy_logging import AllowlistJsonFormatter, log_event

CANARY = "ZZ_CANARY_Jane_Doe_IMG_0001.jpg"


def _format(event: str, **fields) -> dict:
    record = logging.LogRecord("keepsake", logging.INFO, __file__, 0, event, None, None)
    record.event = event
    record.fields = fields
    return json.loads(AllowlistJsonFormatter().format(record))


def test_unknown_fields_are_dropped():
    out = _format("photo.processed", person_name=CANARY, file_name=CANARY, run_id="r1")
    assert CANARY not in json.dumps(out)
    assert out["run_id"] == "r1"
    assert out["dropped_field_count"] == 2


def test_nested_values_are_dropped_even_on_allowed_keys():
    out = _format("agent.step", run_id={"name": CANARY})
    assert CANARY not in json.dumps(out)


def test_log_event_output_has_no_canary(capsys):
    log_event("agent.step", run_id="r1", prompt=CANARY, email=CANARY)
    out = capsys.readouterr().out
    assert '"event":"agent.step"' in out  # the event itself is logged...
    assert CANARY not in out  # ...but the personal data is not


def test_bad_webhook_does_not_log_payload(client, capsys):
    client.post(
        "/api/billing/webhook",
        content=json.dumps({"id": "evt_x", "type": "x", "data": {"object": {"email": CANARY}}}),
        headers={"Stripe-Signature": "t=1,v1=bad"},
    )
    out = capsys.readouterr().out
    assert "stripe.webhook.bad_signature" in out
    assert CANARY not in out


CANARY_EMAIL = "zz.canary.jane.doe@example.com"


def test_login_flow_logs_no_email_or_code(https_client, outbox, capsys):
    https_client.post("/api/auth/code", json={"email": CANARY_EMAIL})
    code = outbox[0][1]
    wrong = f"{(int(code) + 1) % 10**6:06d}"
    https_client.post("/api/auth/verify", json={"email": CANARY_EMAIL, "code": wrong})
    https_client.post("/api/auth/verify", json={"email": CANARY_EMAIL, "code": code})
    for _ in range(5):
        https_client.post("/api/auth/code", json={"email": CANARY_EMAIL})

    captured = capsys.readouterr()
    out = captured.out + captured.err
    for event in ("requested", "rejected", "verified", "rate_limited"):
        assert f"auth.code.{event}" in out
    assert CANARY_EMAIL not in out
    assert code not in out
    assert wrong not in out


def test_email_failure_logs_no_provider_body(client, monkeypatch, capsys):
    import httpx

    from server import email as mailer

    monkeypatch.setattr(
        mailer.httpx, "post", lambda *a, **k: httpx.Response(400, text=f"invalid recipient {CANARY_EMAIL}")
    )
    res = client.post("/api/auth/code", json={"email": CANARY_EMAIL})
    captured = capsys.readouterr()
    out = captured.out + captured.err
    assert "auth.email.failed" in out
    assert CANARY_EMAIL not in out
    assert CANARY_EMAIL not in res.text


def test_validation_errors_do_not_echo_input(client, capsys):
    bad_email = client.post("/api/auth/code", json={"email": "zz.canary.jane.doe@example"})
    missing_code = client.post("/api/auth/verify", json={"email": CANARY_EMAIL})
    bad_code = client.post("/api/auth/verify", json={"email": CANARY_EMAIL, "code": "98a765"})
    captured = capsys.readouterr()
    for res in (bad_email, missing_code, bad_code):
        assert res.status_code == 422
        assert "zz.canary.jane.doe" not in res.text
        assert "98a765" not in res.text
    assert "request.invalid" in captured.out
    assert "zz.canary.jane.doe" not in captured.out + captured.err


def test_db_errors_do_not_carry_parameters():
    import pytest
    from sqlalchemy import text
    from sqlalchemy.exc import OperationalError

    from server.db import _session_factory

    with _session_factory()() as s, pytest.raises(OperationalError) as exc:
        s.execute(text("SELECT * FROM no_such_table WHERE email = :e"), {"e": CANARY_EMAIL})
    assert CANARY_EMAIL not in str(exc.value)


def _signed_in_buyer(client, monkeypatch) -> str:
    from datetime import timedelta

    from server.auth import new_session_token, now, token_hash
    from server.config import get_settings
    from server.db import _session_factory
    from server.models import AuthSession, User

    settings = get_settings()
    monkeypatch.setattr(settings, "stripe_secret_key", "sk_test_x")
    monkeypatch.setattr(settings, "stripe_price_event_pass", "price_event")
    with _session_factory()() as s:
        user = User(email=CANARY_EMAIL)
        s.add(user)
        s.flush()
        token = new_session_token()
        expires_at = now() + timedelta(days=1)
        s.add(AuthSession(token_hash=token_hash(token), user_id=user.id, expires_at=expires_at))
        s.commit()
    client.cookies.set("__Host-keepsake_session", token)
    return token


def test_checkout_logs_no_email_or_session_token(https_client, monkeypatch, capsys):
    from types import SimpleNamespace

    import stripe

    token = _signed_in_buyer(https_client, monkeypatch)
    monkeypatch.setattr(
        stripe.checkout.Session, "create", lambda **_: SimpleNamespace(url="https://checkout.stripe.com/x")
    )
    https_client.post("/api/billing/checkout", json={"kind": "event_pass"})
    captured = capsys.readouterr()
    out = captured.out + captured.err
    assert "stripe.checkout.created" in out
    assert CANARY_EMAIL not in out
    assert token not in out


def test_checkout_stripe_error_logs_no_provider_message(https_client, monkeypatch, capsys):
    import stripe

    _signed_in_buyer(https_client, monkeypatch)

    def fail(**_):
        raise stripe.InvalidRequestError(f"Invalid email {CANARY_EMAIL}", param="customer_email")

    monkeypatch.setattr(stripe.checkout.Session, "create", fail)
    res = https_client.post("/api/billing/checkout", json={"kind": "event_pass"})
    captured = capsys.readouterr()
    out = captured.out + captured.err
    assert "stripe.checkout.failed" in out
    assert CANARY_EMAIL not in out
    assert CANARY_EMAIL not in res.text


def test_unhandled_error_logs_nothing_personal(https_client, outbox, monkeypatch, capsys):
    from server.routers import auth

    def boom(session, email):
        raise RuntimeError(f"db down while handling {email}")

    monkeypatch.setattr(auth, "_get_or_create_user", boom)
    https_client.post("/api/auth/code", json={"email": CANARY_EMAIL})
    res = https_client.post("/api/auth/verify", json={"email": CANARY_EMAIL, "code": outbox[0][1]})
    captured = capsys.readouterr()
    assert res.status_code == 500
    assert "server.unhandled" in captured.out
    assert CANARY_EMAIL not in res.text
    assert CANARY_EMAIL not in captured.out + captured.err


def test_unhandled_database_error_keeps_only_sqlstate_and_schema_names():
    from sqlalchemy.exc import ProgrammingError

    from server.main import _error_code

    class Orig(Exception):
        sqlstate = "42703"

    missing = ProgrammingError("INSERT", {}, Orig('column "step_count" of relation "agent_runs" is missing'))
    assert _error_code(missing) == "ProgrammingError:42703:step_count:agent_runs"

    leaky = ProgrammingError("SELECT", {}, Orig(f'bad "{CANARY_EMAIL}" near "users" and "Zzcanary"'))
    assert _error_code(leaky) == "ProgrammingError:42703:users"
    assert _error_code(RuntimeError(CANARY_EMAIL)) == "RuntimeError"


AGENT_CANARY_NAME = "Zzcanaryjane"
AGENT_CANARY_FILE = "ZZ_CANARY_IMG_0001.jpg"


def _agent_db_dump() -> str:
    from sqlalchemy import select

    from server.db import _session_factory
    from server.models import AgentRun, AgentStep

    with _session_factory()() as s:
        rows = [*s.scalars(select(AgentStep)), *s.scalars(select(AgentRun))]
        return json.dumps(
            [{c.name: getattr(r, c.name) for c in r.__table__.columns} for r in rows], default=str
        )


def test_agent_rejects_names_and_files_without_logging_or_storing_them(https_client, monkeypatch, capsys):
    from server.routers import agent
    from tests.agent_helpers import ALBUM, SUMMARY, ScriptedModel, reply, search, sign_in

    sign_in(https_client, monkeypatch, credits=2, email=CANARY_EMAIL)
    scripted = ScriptedModel(reply(search()))
    monkeypatch.setattr(agent, "call_model", scripted)

    bad_start = [
        {"instruction": f"album for {AGENT_CANARY_NAME} and P3", "library_summary": SUMMARY, "album": ALBUM},
        {"instruction": f"start with {AGENT_CANARY_FILE}", "library_summary": SUMMARY, "album": ALBUM},
        {
            "instruction": "album for P3",
            "library_summary": {"photos": 3, "people": {AGENT_CANARY_NAME: 3}},
            "album": ALBUM,
        },
        {
            "instruction": f"{AGENT_CANARY_NAME} wants an album with P3",
            "library_summary": SUMMARY,
            "album": ALBUM,
        },
        {"instruction": f"album for P3. {AGENT_CANARY_NAME} too", "library_summary": SUMMARY, "album": ALBUM},
        {
            "instruction": "album for P3",
            "library_summary": {**SUMMARY, "parts": [{"part": 1, "photos": 3, "label": AGENT_CANARY_NAME}]},
            "album": ALBUM,
        },
        {
            "instruction": "album for P3",
            "library_summary": {
                **SUMMARY,
                "parts": [{"part": 1, "photos": 3, "scenes": {AGENT_CANARY_NAME.lower(): 3}}],
            },
            "album": ALBUM,
        },
        {
            "instruction": "album for P3",
            "library_summary": SUMMARY,
            "album": {**ALBUM, "title": f"{AGENT_CANARY_NAME}'s wedding"},
        },
    ]
    responses = [https_client.post("/api/agent/runs", json=b) for b in bad_start]

    run_id = https_client.post(
        "/api/agent/runs", json={"instruction": "album for P3", "library_summary": SUMMARY, "album": ALBUM}
    ).json()["run_id"]
    for content in (
        {"photos": [{"id": "photo_1", "name": AGENT_CANARY_NAME}]},
        {"photos": [{"id": "photo_1", "person_ids": [AGENT_CANARY_NAME.lower()]}]},
        {"photos": [{"id": "photo_1", "scenes": [AGENT_CANARY_NAME.lower()]}]},
        {"file": AGENT_CANARY_FILE},
        {"total": 1, "photos": [{"id": "photo_1", "part": 1, "label": AGENT_CANARY_NAME}]},
        {"total": 1, "photos": [{"id": "photo_1", "part": AGENT_CANARY_NAME}]},
    ):
        responses.append(
            https_client.post(
                f"/api/agent/runs/{run_id}/steps",
                json={"tool_results": [{"tool_call_id": "toolu_1", "content": content}]},
            )
        )

    captured = capsys.readouterr()
    out = captured.out + captured.err
    assert all(r.status_code == 422 for r in responses)
    assert "agent.run.started" in out and "agent.step.completed" in out
    stored = _agent_db_dump()
    sent = json.dumps(scripted.calls)
    for canary in (AGENT_CANARY_NAME, AGENT_CANARY_NAME.lower(), AGENT_CANARY_FILE, CANARY_EMAIL):
        assert canary not in out
        assert canary not in stored
        assert canary not in sent
        assert all(canary not in r.text for r in responses)


def test_agent_logs_no_instruction_or_plan(https_client, monkeypatch, capsys):
    from server.routers import agent
    from tests.agent_helpers import (
        ALBUM,
        SUMMARY,
        ScriptedModel,
        photos_result,
        reply,
        search,
        sign_in,
        submit,
    )

    sign_in(https_client, monkeypatch)
    instruction = "album for P3 zzcanaryinstruction skip dancing"
    monkeypatch.setattr(
        agent,
        "call_model",
        ScriptedModel(reply(search()), reply(submit(["photo_2"]))),
    )
    run_id = https_client.post(
        "/api/agent/runs", json={"instruction": instruction, "library_summary": SUMMARY, "album": ALBUM}
    ).json()["run_id"]
    done = https_client.post(f"/api/agent/runs/{run_id}/steps", json={"tool_results": [photos_result()]})
    assert done.json()["status"] == "done"

    out = capsys.readouterr().out
    assert "agent.run.done" in out
    for secret in ("zzcanaryinstruction", "photo_2", "ceremony", "toolu_1"):
        assert secret not in out


def test_agent_model_error_logs_no_provider_message(https_client, monkeypatch, capsys):
    import anthropic
    import httpx

    from server.routers import agent
    from tests.agent_helpers import ALBUM, SUMMARY, credits_left, sign_in

    user_id = sign_in(https_client, monkeypatch)
    sent: dict = {}

    class FakeMessages:
        def create(self, **kwargs):
            sent.update(kwargs)
            request = httpx.Request("POST", "https://api.anthropic.com/v1/messages")
            raise anthropic.BadRequestError(
                f"messages.0: could not parse {AGENT_CANARY_NAME}",
                response=httpx.Response(400, request=request),
                body={"error": {"message": AGENT_CANARY_NAME}},
            )

    class FakeClient:
        def __init__(self, **_):
            self.beta = type("Beta", (), {"messages": FakeMessages()})()

    monkeypatch.setattr(agent.anthropic, "Anthropic", FakeClient)
    res = https_client.post(
        "/api/agent/runs", json={"instruction": "album for P3", "library_summary": SUMMARY, "album": ALBUM}
    )

    captured = capsys.readouterr()
    out = captured.out + captured.err
    assert res.status_code == 502
    assert '"error_code":"BadRequestError"' in out
    assert AGENT_CANARY_NAME not in out
    assert AGENT_CANARY_NAME not in res.text
    assert credits_left(user_id) == 1
    assert sent["model"] == "claude-sonnet-5-5"
    assert sent["tools"] == agent.TOOLS
    assert sent["messages"][0]["role"] == "user"
    assert "tool_choice" not in sent


def test_sdk_loggers_cannot_print_request_bodies(capsys):
    import logging

    for name in ("anthropic", "httpx", "httpcore"):
        logging.getLogger(name).error("request body %s", CANARY)
    captured = capsys.readouterr()
    assert CANARY not in captured.out + captured.err


def test_old_agent_steps_are_purged(https_client, monkeypatch):
    from datetime import timedelta

    from sqlalchemy import select

    from server.auth import now
    from server.db import _session_factory
    from server.models import AgentRun, AgentStep
    from server.routers import agent
    from tests.agent_helpers import ALBUM, SUMMARY, ScriptedModel, reply, search, sign_in

    user_id = sign_in(https_client, monkeypatch)
    with _session_factory()() as s:
        old = AgentRun(user_id=user_id, model="m", status="done")
        s.add(old)
        s.flush()
        s.add(
            AgentStep(
                run_id=old.id,
                index=0,
                request={"instruction": "album for P3"},
                created_at=now() - timedelta(days=31),
            )
        )
        s.commit()
    monkeypatch.setattr(agent, "call_model", ScriptedModel(reply(search())))
    https_client.post(
        "/api/agent/runs", json={"instruction": "album for P3", "library_summary": SUMMARY, "album": ALBUM}
    )
    with _session_factory()() as s:
        assert [st.index for st in s.scalars(select(AgentStep))] == [0]
        assert s.scalar(select(AgentStep.run_id)) != old.id


def test_agent_quality_and_error_results_carry_nothing_else(https_client, monkeypatch, capsys):
    from server.routers import agent
    from tests.agent_helpers import ALBUM, SUMMARY, ScriptedModel, reply, sign_in, tool_use

    sign_in(https_client, monkeypatch, credits=1, email=CANARY_EMAIL)
    quality = tool_use("toolu_q", "get_photo_quality", {"photo_ids": ["photo_1"]})
    scripted = ScriptedModel(reply(quality))
    monkeypatch.setattr(agent, "call_model", scripted)
    run_id = https_client.post(
        "/api/agent/runs", json={"instruction": "album for P3", "library_summary": SUMMARY, "album": ALBUM}
    ).json()["run_id"]

    bad = [
        ({"photos": [{"id": "photo_1", "sharpness": 0.5, "file": AGENT_CANARY_FILE}]}, False),
        ({"photos": [{"id": AGENT_CANARY_FILE, "sharpness": 0.5}]}, False),
        ({"photos": [{"id": "photo_1", "sharpness": 0.5, "duplicate_group": AGENT_CANARY_NAME}]}, False),
        ({"error": "not_found", "detail": AGENT_CANARY_NAME}, True),
        ({"error": AGENT_CANARY_NAME}, True),
    ]
    responses = [
        https_client.post(
            f"/api/agent/runs/{run_id}/steps",
            json={"tool_results": [{"tool_call_id": "toolu_q", "content": c, "is_error": e}]},
        )
        for c, e in bad
    ]

    captured = capsys.readouterr()
    out = captured.out + captured.err
    assert all(r.status_code == 422 for r in responses)
    stored = _agent_db_dump()
    sent = json.dumps(scripted.calls)
    for canary in (AGENT_CANARY_NAME, AGENT_CANARY_FILE, CANARY_EMAIL):
        assert canary not in out
        assert canary not in stored
        assert canary not in sent
        assert all(canary not in r.text for r in responses)
