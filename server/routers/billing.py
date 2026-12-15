"""Stripe integration.

Flow: the browser asks for a Checkout Session -> user pays on Stripe -> Stripe calls the webhook ->
the webhook writes an Entitlement. The app grants access only from the entitlements table, never from
the redirect back from Checkout (a redirect can be faked, a signed webhook can't).
"""

import json
from typing import Literal

import stripe
from fastapi import APIRouter, Depends, Header, HTTPException, Request
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from server.auth import current_user
from server.config import get_settings
from server.db import get_session
from server.models import Entitlement, StripeEvent, User
from server.privacy_logging import log_event

router = APIRouter(prefix="/billing")

# How long a signed webhook stays valid. Protects against replaying an old captured request.
SIGNATURE_TOLERANCE_SECONDS = 300

ENTITLEMENT_KINDS: frozenset[str] = frozenset({"event_pass", "ai_credits"})


class CheckoutRequest(BaseModel):
    kind: Literal["event_pass", "ai_credits"]


class CheckoutResponse(BaseModel):
    url: str


@router.post("/checkout", response_model=CheckoutResponse)
def create_checkout(body: CheckoutRequest, user: User = Depends(current_user)) -> CheckoutResponse:
    settings = get_settings()
    if body.kind == "ai_credits":
        price = settings.stripe_price_ai_credits
        metadata = {"kind": body.kind, "quantity": str(settings.ai_credits_pack_size)}
        configured = settings.ai_credits_pack_size > 0
    else:
        price = settings.stripe_price_event_pass
        metadata = {"kind": body.kind}
        configured = True
    if not (settings.stripe_secret_key and price and configured):
        raise HTTPException(status_code=503, detail="Billing is not configured")

    app_url = settings.app_url.rstrip("/")
    try:
        checkout = stripe.checkout.Session.create(
            api_key=settings.stripe_secret_key,
            mode="payment",
            line_items=[{"price": price, "quantity": 1}],
            client_reference_id=user.id,
            metadata=metadata,
            success_url=f"{app_url}/?checkout=success",
            cancel_url=f"{app_url}/?checkout=cancel",
        )
    except stripe.StripeError as exc:
        log_event(
            "stripe.checkout.failed",
            user_id=user.id,
            status_code=exc.http_status,
            error_code=exc.code or type(exc).__name__,
        )
        raise HTTPException(status_code=502, detail="Could not start checkout") from None

    log_event("stripe.checkout.created", user_id=user.id)
    return CheckoutResponse(url=checkout.url)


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
    if not user_id or kind not in ENTITLEMENT_KINDS:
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
