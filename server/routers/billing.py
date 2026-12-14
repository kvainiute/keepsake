"""Stripe integration.

Flow: the browser asks for a Checkout Session -> user pays on Stripe -> Stripe calls the webhook ->
the webhook writes an Entitlement. The app grants access only from the entitlements table, never from
the redirect back from Checkout (a redirect can be faked, a signed webhook can't).
"""

import json

import stripe
from fastapi import APIRouter, Depends, Header, HTTPException, Request
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from server.config import get_settings
from server.db import get_session
from server.models import Entitlement, StripeEvent
from server.privacy_logging import log_event

router = APIRouter(prefix="/billing")

# How long a signed webhook stays valid. Protects against replaying an old captured request.
SIGNATURE_TOLERANCE_SECONDS = 300


@router.post("/webhook")
async def stripe_webhook(
    request: Request,
    stripe_signature: str = Header(alias="Stripe-Signature"),
    session: Session = Depends(get_session),
) -> dict[str, str]:
    secret = get_settings().stripe_webhook_secret
    if not secret:
        raise HTTPException(status_code=503, detail="Billing is not configured")

    # The signature is computed over the exact raw bytes, so read the body before any JSON parsing.
    payload = (await request.body()).decode("utf-8")
    try:
        stripe.WebhookSignature.verify_header(
            payload, stripe_signature, secret, tolerance=SIGNATURE_TOLERANCE_SECONDS
        )
    except stripe.SignatureVerificationError:
        log_event("stripe.webhook.bad_signature", status_code=400)
        raise HTTPException(status_code=400, detail="Invalid signature") from None

    event = json.loads(payload)
    event_id, event_type = event["id"], event["type"]

    # Idempotency: Stripe retries until it gets a 2xx, so the same event can arrive more than once.
    if session.scalar(select(StripeEvent.id).where(StripeEvent.id == event_id)):
        log_event("stripe.webhook.duplicate", stripe_event_id=event_id, event_type=event_type)
        return {"status": "duplicate"}

    if event_type == "checkout.session.completed":
        _grant_entitlement(session, event["data"]["object"])

    session.add(StripeEvent(id=event_id, type=event_type))
    try:
        # Entitlement and event id are committed together, so a crash can't grant access twice
        # or mark an event as handled without granting access.
        session.commit()
    except IntegrityError:
        # A parallel delivery of the same event won the race. Nothing to do.
        session.rollback()
        return {"status": "duplicate"}

    log_event("stripe.webhook.processed", stripe_event_id=event_id, event_type=event_type)
    return {"status": "ok"}


def _grant_entitlement(session: Session, checkout_session: dict) -> None:
    user_id = checkout_session.get("client_reference_id")
    kind = (checkout_session.get("metadata") or {}).get("kind")
    if not user_id or kind not in {"event_pass", "ai_credits"}:
        log_event("stripe.webhook.unmatched_checkout", error_code="missing_user_or_kind")
        return
    quantity = int((checkout_session.get("metadata") or {}).get("quantity", 1))
    session.add(
        Entitlement(
            user_id=user_id,
            kind=kind,
            quantity=quantity,
            stripe_checkout_session_id=checkout_session["id"],
        )
    )
