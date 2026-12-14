import hashlib
import hmac
import secrets
from datetime import UTC, datetime

from fastapi import Cookie, Depends, HTTPException, Request
from sqlalchemy import select
from sqlalchemy.orm import Session

from server.config import get_settings
from server.db import get_session
from server.models import AuthSession, User

SESSION_COOKIE = "__Host-keepsake_session"


def now() -> datetime:
    return datetime.now(UTC)


def keyed_hash(value: str) -> str:
    return hmac.new(get_settings().auth_secret.encode(), value.encode(), hashlib.sha256).hexdigest()


def token_hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def normalise_email(email: str) -> str:
    return email.strip().lower()


def generate_code() -> str:
    return f"{secrets.randbelow(10**6):06d}"


def new_session_token() -> str:
    return secrets.token_urlsafe(32)


def client_ip(request: Request) -> str:
    # Set by Vercel's edge and not client-controllable there.
    forwarded = request.headers.get("x-vercel-forwarded-for") or request.headers.get("x-real-ip")
    if forwarded:
        return forwarded.split(",")[0].strip()
    return request.client.host if request.client else "unknown"


def current_user(
    token: str | None = Cookie(default=None, alias=SESSION_COOKIE),
    session: Session = Depends(get_session),
) -> User:
    if not token:
        raise HTTPException(status_code=401, detail="Not signed in")
    user = session.scalar(
        select(User)
        .join(AuthSession, AuthSession.user_id == User.id)
        .where(AuthSession.token_hash == token_hash(token), AuthSession.expires_at > now())
    )
    if user is None:
        raise HTTPException(status_code=401, detail="Not signed in")
    return user
