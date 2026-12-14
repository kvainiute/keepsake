from datetime import datetime

from fastapi import APIRouter, Depends
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.orm import Session

from server.auth import current_user
from server.db import get_session
from server.models import Entitlement, User

router = APIRouter(prefix="/me")


class EntitlementOut(BaseModel):
    id: str
    kind: str
    quantity: int
    created_at: datetime


@router.get("/entitlements", response_model=list[EntitlementOut])
def entitlements(
    user: User = Depends(current_user), session: Session = Depends(get_session)
) -> list[EntitlementOut]:
    rows = session.scalars(
        select(Entitlement).where(Entitlement.user_id == user.id).order_by(Entitlement.created_at)
    )
    return [EntitlementOut(id=r.id, kind=r.kind, quantity=r.quantity, created_at=r.created_at) for r in rows]
