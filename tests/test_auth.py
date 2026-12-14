from datetime import timedelta

import httpx
import pytest
from sqlalchemy import func, select, update

from server import email as mailer
from server.auth import now
from server.config import get_settings
from server.db import _session_factory
from server.models import AuthSession, LoginCode, User

EMAIL = "someone@example.com"


def _request(client, email=EMAIL, ip="203.0.113.1"):
    return client.post("/api/auth/code", json={"email": email}, headers={"x-vercel-forwarded-for": ip})


def _verify(client, code, email=EMAIL):
    return client.post("/api/auth/verify", json={"email": email, "code": code})


def _wrong(code: str) -> str:
    return f"{(int(code) + 1) % 10**6:06d}"


def _count(model) -> int:
    with _session_factory()() as s:
        return s.scalar(select(func.count()).select_from(model))


def test_happy_path_sets_secure_session_cookie(https_client, outbox):
    assert _request(https_client).status_code == 202
    assert outbox[0][0] == EMAIL

    res = _verify(https_client, outbox[0][1])
    assert res.status_code == 200
    cookie = res.headers["set-cookie"].lower()
    assert "__host-keepsake_session=" in cookie
    assert "httponly" in cookie
    assert "secure" in cookie
    assert "samesite=lax" in cookie

    me = https_client.get("/api/auth/me")
    assert me.status_code == 200
    assert me.json() == {"user_id": res.json()["user_id"], "email": EMAIL}


def test_me_without_session_is_401(https_client):
    assert https_client.get("/api/auth/me").status_code == 401


def test_code_and_email_are_not_stored_in_plaintext(client, outbox):
    _request(client)
    code = outbox[0][1]
    with _session_factory()() as s:
        row = s.scalars(select(LoginCode)).one()
    stored = " ".join(str(v) for v in (row.email_hash, row.code_hash, row.ip_hash))
    assert code not in stored
    assert EMAIL not in stored
    assert "203.0.113.1" not in stored


def test_expired_code_is_rejected(client, outbox):
    _request(client)
    with _session_factory()() as s:
        s.execute(update(LoginCode).values(expires_at=now() - timedelta(seconds=1)))
        s.commit()
    assert _verify(client, outbox[0][1]).status_code == 400


def test_code_is_single_use(https_client, outbox):
    _request(https_client)
    code = outbox[0][1]
    assert _verify(https_client, code).status_code == 200
    assert _verify(https_client, code).status_code == 400
    assert _count(AuthSession) == 1


def test_new_code_invalidates_previous(client, outbox):
    _request(client)
    _request(client)
    first, second = outbox[0][1], outbox[1][1]
    if first != second:
        assert _verify(client, first).status_code == 400
    assert _verify(client, second).status_code == 200


def test_too_many_wrong_attempts_burn_the_code(client, outbox):
    _request(client)
    code = outbox[0][1]
    for _ in range(5):
        assert _verify(client, _wrong(code)).status_code == 400
    assert _verify(client, code).status_code == 400


def test_rate_limit_per_email(client, outbox):
    for i in range(6):
        assert _request(client, ip=f"203.0.113.{i}").status_code == 202
    assert len(outbox) == 5


def test_rate_limit_per_ip(client, outbox):
    for i in range(21):
        assert _request(client, email=f"user{i}@example.com").status_code == 202
    assert len(outbox) == 20


def test_email_is_normalised(https_client, outbox):
    _request(https_client, email="  SomeOne@Example.COM ")
    assert outbox[0][0] == EMAIL
    assert _verify(https_client, outbox[0][1], email="someone@EXAMPLE.com").status_code == 200
    with _session_factory()() as s:
        assert s.scalar(select(User.email)) == EMAIL


def test_existing_user_is_reused(https_client, outbox):
    for _ in range(2):
        _request(https_client)
        _verify(https_client, outbox[-1][1])
    assert _count(User) == 1


def test_logout_revokes_session(https_client, outbox):
    _request(https_client)
    res = _verify(https_client, outbox[0][1])
    token = res.cookies["__Host-keepsake_session"]

    assert https_client.post("/api/auth/logout").status_code == 204
    assert _count(AuthSession) == 0
    https_client.cookies.set("__Host-keepsake_session", token)
    assert https_client.get("/api/auth/me").status_code == 401


@pytest.mark.parametrize("field", ["auth_secret", "resend_api_key", "email_sender_address"])
def test_unconfigured_returns_503(client, outbox, monkeypatch, field):
    monkeypatch.setattr(get_settings(), field, "")
    assert _request(client).status_code == 503
    assert outbox == []


def test_provider_failure_returns_502(client, monkeypatch):
    monkeypatch.setattr(mailer.httpx, "post", lambda *a, **k: httpx.Response(400, text="bad"))
    assert _request(client).status_code == 502


def test_resend_request_shape(client, monkeypatch):
    calls = []

    def fake_post(url, json, headers, timeout):
        calls.append((url, json, headers))
        return httpx.Response(200, json={"id": "m1"})

    monkeypatch.setattr(mailer.httpx, "post", fake_post)
    assert _request(client).status_code == 202
    url, body, headers = calls[0]
    assert url == mailer.RESEND_URL
    assert headers["Authorization"] == "Bearer test-resend-key"
    assert body["to"] == [EMAIL]
    assert body["from"] == "Keepsake <sender@example.com>"
