import hmac
from datetime import timedelta

from fastapi import APIRouter, Cookie, Depends, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import delete, func, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from server import email as mailer
from server.auth import (
    SESSION_COOKIE,
    client_ip,
    current_user,
    generate_code,
    keyed_hash,
    new_session_token,
    normalise_email,
    now,
    token_hash,
)
from server.config import get_settings
from server.db import get_session
from server.models import AuthSession, LoginCode, User
from server.privacy_logging import log_event

router = APIRouter(prefix="/auth")

CODE_TTL = timedelta(minutes=10)
RATE_WINDOW = timedelta(hours=1)
MAX_CODES_PER_EMAIL = 5
MAX_CODES_PER_IP = 20
MAX_ATTEMPTS = 5
PURGE_AFTER = timedelta(hours=24)

EMAIL_PATTERN = r"^[^@\s]+@[^@\s]+\.[^@\s]+$"


class CodeRequest(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)

    email: str = Field(min_length=3, max_length=320, pattern=EMAIL_PATTERN)


class VerifyRequest(CodeRequest):
    code: str = Field(pattern=r"^\d{6}$")


class MeResponse(BaseModel):
    user_id: str
    email: str


def _reject(error_code: str) -> HTTPException:
    log_event("auth.code.rejected", error_code=error_code)
    return HTTPException(status_code=400, detail="invalid_or_expired")


@router.post("/code", status_code=202)
def request_code(
    body: CodeRequest, request: Request, session: Session = Depends(get_session)
) -> dict[str, str]:
    settings = get_settings()
    if not (settings.auth_secret and settings.resend_api_key and settings.email_sender_address):
        raise HTTPException(status_code=503, detail="Sign-in is not configured")

    email = normalise_email(body.email)
    email_hash = keyed_hash(email)
    ip_hash = keyed_hash(client_ip(request))
    current = now()

    session.execute(delete(LoginCode).where(LoginCode.created_at < current - PURGE_AFTER))

    recent = LoginCode.created_at > current - RATE_WINDOW
    per_email = session.scalar(select(func.count()).where(LoginCode.email_hash == email_hash, recent))
    per_ip = session.scalar(select(func.count()).where(LoginCode.ip_hash == ip_hash, recent))
    if per_email >= MAX_CODES_PER_EMAIL or per_ip >= MAX_CODES_PER_IP:
        session.commit()
        log_event("auth.code.rate_limited", error_code="email" if per_email >= MAX_CODES_PER_EMAIL else "ip")
        return {"status": "sent"}

    session.execute(
        update(LoginCode)
        .where(LoginCode.email_hash == email_hash, LoginCode.used_at.is_(None))
        .values(used_at=current)
    )
    code = generate_code()
    session.add(
        LoginCode(
            email_hash=email_hash,
            code_hash=keyed_hash(code),
            ip_hash=ip_hash,
            expires_at=current + CODE_TTL,
        )
    )
    session.commit()

    try:
        mailer.send_login_code(email, code)
    except mailer.EmailError as exc:
        log_event("auth.email.failed", status_code=exc.status_code)
        raise HTTPException(status_code=502, detail="Could not send the email") from None

    log_event("auth.code.requested")
    return {"status": "sent"}


@router.post("/verify")
def verify_code(body: VerifyRequest, response: Response, session: Session = Depends(get_session)) -> dict:
    settings = get_settings()
    if not settings.auth_secret:
        raise HTTPException(status_code=503, detail="Sign-in is not configured")

    email = normalise_email(body.email)
    current = now()
    row = session.scalar(
        select(LoginCode)
        .where(
            LoginCode.email_hash == keyed_hash(email),
            LoginCode.used_at.is_(None),
            LoginCode.expires_at > current,
        )
        .order_by(LoginCode.created_at.desc())
        .limit(1)
    )
    if row is None:
        raise _reject("no_active_code")

    counted = session.execute(
        update(LoginCode)
        .where(LoginCode.id == row.id, LoginCode.attempts < MAX_ATTEMPTS)
        .values(attempts=LoginCode.attempts + 1)
    )
    if counted.rowcount != 1:
        session.execute(update(LoginCode).where(LoginCode.id == row.id).values(used_at=current))
        session.commit()
        raise _reject("too_many_attempts")

    if not hmac.compare_digest(row.code_hash, keyed_hash(body.code)):
        session.commit()
        raise _reject("wrong_code")

    claimed = session.execute(
        update(LoginCode).where(LoginCode.id == row.id, LoginCode.used_at.is_(None)).values(used_at=current)
    )
    session.commit()
    if claimed.rowcount != 1:
        raise _reject("already_used")

    session.execute(delete(AuthSession).where(AuthSession.expires_at < current))
    user = _get_or_create_user(session, email)
    token = new_session_token()
    ttl = timedelta(days=settings.session_ttl_days)
    session.add(AuthSession(token_hash=token_hash(token), user_id=user.id, expires_at=current + ttl))
    session.commit()

    response.set_cookie(
        SESSION_COOKIE,
        token,
        max_age=int(ttl.total_seconds()),
        path="/",
        httponly=True,
        secure=True,
        samesite="lax",
    )
    log_event("auth.code.verified", user_id=user.id)
    return {"user_id": user.id}


def _get_or_create_user(session: Session, email: str) -> User:
    user = session.scalar(select(User).where(User.email == email))
    if user:
        return user
    user = User(email=email)
    session.add(user)
    try:
        session.commit()
    except IntegrityError:
        session.rollback()
        return session.scalars(select(User).where(User.email == email)).one()
    return user


@router.get("/me", response_model=MeResponse)
def me(user: User = Depends(current_user)) -> MeResponse:
    return MeResponse(user_id=user.id, email=user.email)


@router.post("/logout", status_code=204)
def logout(
    response: Response,
    token: str | None = Cookie(default=None, alias=SESSION_COOKIE),
    session: Session = Depends(get_session),
) -> None:
    if token:
        session.execute(delete(AuthSession).where(AuthSession.token_hash == token_hash(token)))
        session.commit()
    response.delete_cookie(SESSION_COOKIE, path="/", httponly=True, secure=True, samesite="lax")
