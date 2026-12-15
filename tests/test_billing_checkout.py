import hashlib
import hmac
import json
import time
from datetime import timedelta
from types import SimpleNamespace

import pytest
import stripe

from server.auth import new_session_token, now, token_hash
from server.config import get_settings
from server.db import _session_factory
from server.models import AuthSession, Entitlement, User


def _sign_in(client, email: str) -> str:
    with _session_factory()() as s:
        user = User(email=email)
        s.add(user)
        s.flush()
        token = new_session_token()
        expires_at = now() + timedelta(days=1)
        s.add(AuthSession(token_hash=token_hash(token), user_id=user.id, expires_at=expires_at))
        s.commit()
        user_id = user.id
    client.cookies.set("__Host-keepsake_session", token)
    return user_id


@pytest.fixture
def stripe_configured(monkeypatch):
    settings = get_settings()
    monkeypatch.setattr(settings, "stripe_secret_key", "sk_test_x")
    monkeypatch.setattr(settings, "stripe_price_event_pass", "price_event")
    monkeypatch.setattr(settings, "stripe_price_ai_credits", "price_credits")
    monkeypatch.setattr(settings, "ai_credits_pack_size", 10)
    monkeypatch.setattr(settings, "app_url", "https://app.example.com/")


@pytest.fixture
def stripe_calls(monkeypatch, stripe_configured) -> list[dict]:
    calls: list[dict] = []

    def fake_create(**kwargs):
        calls.append(kwargs)
        return SimpleNamespace(id="cs_test_1", url="https://checkout.stripe.com/c/pay/cs_test_1")

    monkeypatch.setattr(stripe.checkout.Session, "create", fake_create)
    return calls


def test_checkout_requires_sign_in(https_client, stripe_calls):
    res = https_client.post("/api/billing/checkout", json={"kind": "event_pass"})
    assert res.status_code == 401
    assert stripe_calls == []


def test_checkout_creates_session_for_user(https_client, stripe_calls):
    user_id = _sign_in(https_client, "buyer@example.com")

    res = https_client.post("/api/billing/checkout", json={"kind": "event_pass"})

    assert res.status_code == 200
    assert res.json() == {"url": "https://checkout.stripe.com/c/pay/cs_test_1"}
    call = stripe_calls[0]
    assert call["client_reference_id"] == user_id
    assert call["metadata"] == {"kind": "event_pass"}
    assert call["line_items"] == [{"price": "price_event", "quantity": 1}]
    assert call["mode"] == "payment"
    assert call["api_key"] == "sk_test_x"
    assert call["success_url"] == "https://app.example.com/?checkout=success"
    assert call["cancel_url"] == "https://app.example.com/?checkout=cancel"
    assert "buyer@example.com" not in json.dumps(call)


@pytest.mark.parametrize("body", [{"kind": "lifetime"}, {}, {"kind": None}])
def test_checkout_rejects_unknown_kind(https_client, stripe_calls, body):
    _sign_in(https_client, "buyer@example.com")
    assert https_client.post("/api/billing/checkout", json=body).status_code == 422
    assert stripe_calls == []


@pytest.mark.parametrize("field", ["stripe_secret_key", "stripe_price_event_pass"])
def test_checkout_unconfigured_returns_503(https_client, stripe_calls, monkeypatch, field):
    _sign_in(https_client, "buyer@example.com")
    monkeypatch.setattr(get_settings(), field, "")
    assert https_client.post("/api/billing/checkout", json={"kind": "event_pass"}).status_code == 503
    assert stripe_calls == []


def test_checkout_sells_a_pack_of_ai_credits(https_client, stripe_calls):
    _sign_in(https_client, "buyer@example.com")
    res = https_client.post("/api/billing/checkout", json={"kind": "ai_credits"})
    assert res.status_code == 200
    (call,) = stripe_calls
    assert call["metadata"] == {"kind": "ai_credits", "quantity": "10"}
    assert call["line_items"] == [{"price": "price_credits", "quantity": 1}]


@pytest.mark.parametrize(("field", "value"), [("stripe_price_ai_credits", ""), ("ai_credits_pack_size", 0)])
def test_ai_credits_unconfigured_returns_503(https_client, stripe_calls, monkeypatch, field, value):
    _sign_in(https_client, "buyer@example.com")
    monkeypatch.setattr(get_settings(), field, value)
    assert https_client.post("/api/billing/checkout", json={"kind": "ai_credits"}).status_code == 503
    assert https_client.post("/api/billing/checkout", json={"kind": "event_pass"}).status_code == 200
    assert len(stripe_calls) == 1


def test_checkout_stripe_error_returns_502(https_client, stripe_configured, monkeypatch):
    _sign_in(https_client, "buyer@example.com")

    def fail(**_):
        raise stripe.InvalidRequestError("No such price", param="line_items", code="resource_missing")

    monkeypatch.setattr(stripe.checkout.Session, "create", fail)
    res = https_client.post("/api/billing/checkout", json={"kind": "event_pass"})
    assert res.status_code == 502


@pytest.mark.parametrize(("kind", "quantity"), [("event_pass", 1), ("ai_credits", 10)])
def test_checkout_session_is_granted_by_webhook(https_client, stripe_calls, kind, quantity):
    user_id = _sign_in(https_client, "buyer@example.com")
    https_client.post("/api/billing/checkout", json={"kind": kind})
    call = stripe_calls[0]

    payload = json.dumps(
        {
            "id": "evt_checkout",
            "type": "checkout.session.completed",
            "data": {
                "object": {
                    "id": "cs_test_1",
                    "client_reference_id": call["client_reference_id"],
                    "metadata": call["metadata"],
                }
            },
        }
    )
    t = int(time.time())
    sig = hmac.new(b"whsec_test_secret", f"{t}.{payload}".encode(), hashlib.sha256).hexdigest()
    res = https_client.post(
        "/api/billing/webhook", content=payload, headers={"Stripe-Signature": f"t={t},v1={sig}"}
    )
    assert res.json() == {"status": "ok"}

    rows = https_client.get("/api/me/entitlements").json()
    assert [(r["kind"], r["quantity"]) for r in rows] == [(kind, quantity)]
    with _session_factory()() as s:
        assert s.get(Entitlement, rows[0]["id"]).user_id == user_id


def test_entitlements_require_sign_in(https_client):
    assert https_client.get("/api/me/entitlements").status_code == 401


def test_entitlements_are_scoped_to_current_user(https_client):
    alice = _sign_in(https_client, "alice@example.com")
    with _session_factory()() as s:
        bob = User(email="bob@example.com")
        s.add(bob)
        s.flush()
        s.add_all(
            [
                Entitlement(user_id=alice, kind="event_pass", stripe_checkout_session_id="cs_a"),
                Entitlement(user_id=bob.id, kind="event_pass", stripe_checkout_session_id="cs_b1"),
                Entitlement(
                    user_id=bob.id, kind="ai_credits", quantity=50, stripe_checkout_session_id="cs_b2"
                ),
            ]
        )
        s.commit()

    res = https_client.get("/api/me/entitlements")

    assert res.status_code == 200
    rows = res.json()
    assert [r["kind"] for r in rows] == ["event_pass"]
    assert "cs_a" not in res.text
    assert "user_id" not in rows[0]


def test_entitlements_empty_for_new_user(https_client):
    _sign_in(https_client, "new@example.com")
    assert https_client.get("/api/me/entitlements").json() == []
