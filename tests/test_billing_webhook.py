import hashlib
import hmac
import json
import time

from sqlalchemy import func, select

from server.db import _session_factory
from server.models import Entitlement, StripeEvent, User

SECRET = "whsec_test_secret"


def _signed(payload: str, secret: str = SECRET, timestamp: int | None = None) -> dict[str, str]:
    """Build a Stripe-Signature header the same way Stripe does: HMAC-SHA256 over 't.payload'."""
    t = timestamp or int(time.time())
    sig = hmac.new(secret.encode(), f"{t}.{payload}".encode(), hashlib.sha256).hexdigest()
    return {"Stripe-Signature": f"t={t},v1={sig}", "Content-Type": "application/json"}


def _checkout_event(user_id: str, event_id: str = "evt_1") -> str:
    return json.dumps(
        {
            "id": event_id,
            "type": "checkout.session.completed",
            "data": {
                "object": {
                    "id": "cs_test_1",
                    "client_reference_id": user_id,
                    "metadata": {"kind": "event_pass"},
                }
            },
        }
    )


def _make_user() -> str:
    with _session_factory()() as s:
        user = User(email="test@example.com")
        s.add(user)
        s.commit()
        return user.id


def _count(model) -> int:
    with _session_factory()() as s:
        return s.scalar(select(func.count()).select_from(model))


def test_rejects_bad_signature(client):
    payload = _checkout_event("u1")
    res = client.post("/api/billing/webhook", content=payload, headers=_signed(payload, secret="wrong"))
    assert res.status_code == 400
    assert _count(Entitlement) == 0


def test_rejects_old_signature(client):
    payload = _checkout_event("u1")
    old = int(time.time()) - 3600
    res = client.post("/api/billing/webhook", content=payload, headers=_signed(payload, timestamp=old))
    assert res.status_code == 400


def test_checkout_completed_grants_entitlement_once(client):
    user_id = _make_user()
    payload = _checkout_event(user_id)

    first = client.post("/api/billing/webhook", content=payload, headers=_signed(payload))
    second = client.post("/api/billing/webhook", content=payload, headers=_signed(payload))

    assert first.json() == {"status": "ok"}
    assert second.json() == {"status": "duplicate"}
    assert _count(Entitlement) == 1
    assert _count(StripeEvent) == 1
