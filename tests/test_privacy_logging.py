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
