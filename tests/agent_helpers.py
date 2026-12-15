from datetime import timedelta
from typing import Any

from server.auth import new_session_token, now, token_hash
from server.config import get_settings
from server.db import _session_factory
from server.models import AuthSession, Entitlement, User
from server.routers import agent

SUMMARY = {
    "photos": 160,
    "people": {"P3": 120, "P7": 40},
    "scenes": {"ceremony": 50, "dancing": 30},
    "parts": [
        {"part": 1, "photos": 60, "scenes": {"ceremony": 40}},
        {"part": 2, "photos": 100, "scenes": {}},
    ],
}


def sign_in(client, monkeypatch, credits: int | None = 1, email: str = "agent@example.com") -> str:
    monkeypatch.setattr(get_settings(), "anthropic_api_key", "sk-ant-test")
    with _session_factory()() as s:
        user = User(email=email)
        s.add(user)
        s.flush()
        token = new_session_token()
        s.add(
            AuthSession(token_hash=token_hash(token), user_id=user.id, expires_at=now() + timedelta(days=1))
        )
        if credits is not None:
            s.add(Entitlement(user_id=user.id, kind="ai_credits", quantity=credits))
        s.commit()
        user_id = user.id
    client.cookies.set("__Host-keepsake_session", token)
    return user_id


def credits_left(user_id: str) -> int:
    with _session_factory()() as s:
        rows = s.query(Entitlement).filter_by(user_id=user_id, kind="ai_credits").all()
        return sum(r.quantity for r in rows)


def tool_use(call_id: str, name: str, payload: dict[str, Any]) -> dict[str, Any]:
    return {"type": "tool_use", "id": call_id, "name": name, "input": payload}


def reply(*blocks: dict[str, Any], stop_reason: str = "tool_use") -> agent.ModelReply:
    return agent.ModelReply(content=list(blocks), stop_reason=stop_reason, input_tokens=100, output_tokens=20)


class ScriptedModel:
    """Stands in for call_model: returns the scripted replies in order and records every request."""

    def __init__(self, *replies: agent.ModelReply | Exception):
        self.replies = list(replies)
        self.calls: list[list[dict[str, Any]]] = []

    def __call__(self, messages: list[dict[str, Any]]) -> agent.ModelReply:
        self.calls.append(messages)
        nxt = self.replies.pop(0)
        if isinstance(nxt, Exception):
            raise nxt
        return nxt


def search(call_id: str = "toolu_1") -> dict[str, Any]:
    return tool_use(
        call_id, "search_photos", {"part": 1, "scene": "ceremony", "person_ids": ["P3"], "limit": 50}
    )


def submit(*spreads: tuple[str, list[str]], call_id: str = "toolu_s") -> dict[str, Any]:
    return tool_use(
        call_id, "submit_album_plan", {"spreads": [{"layout": lay, "photo_ids": ids} for lay, ids in spreads]}
    )


def photos_result(call_id: str = "toolu_1", ids: tuple[str, ...] = ("photo_1", "photo_2", "photo_3")) -> dict:
    return {
        "tool_call_id": call_id,
        "content": {
            "total": len(ids),
            "photos": [
                {"id": i, "order": n, "person_ids": ["P3"], "scenes": ["ceremony"]} for n, i in enumerate(ids)
            ],
        },
    }
