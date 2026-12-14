from collections.abc import Iterator
from functools import lru_cache

from sqlalchemy import Engine, create_engine
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker

from server.config import get_settings


class Base(DeclarativeBase):
    pass


def _normalise_url(url: str) -> str:
    # Neon and Vercel hand out postgres:// or postgresql:// URLs; SQLAlchemy needs the psycopg 3 driver name.
    for prefix in ("postgres://", "postgresql://"):
        if url.startswith(prefix):
            return "postgresql+psycopg://" + url.removeprefix(prefix)
    return url


@lru_cache
def get_engine() -> Engine:
    url = _normalise_url(get_settings().database_url)
    # Serverless functions are short-lived: keep the pool tiny and check connections before use,
    # because Neon closes idle connections when it scales to zero.
    return (
        create_engine(url, pool_size=1, max_overflow=2, pool_pre_ping=True, hide_parameters=True)
        if url.startswith("postgresql")
        else create_engine(url, connect_args={"check_same_thread": False}, hide_parameters=True)
    )


@lru_cache
def _session_factory() -> sessionmaker[Session]:
    return sessionmaker(bind=get_engine(), expire_on_commit=False)


def get_session() -> Iterator[Session]:
    """FastAPI dependency: one session per request."""
    session = _session_factory()()
    try:
        yield session
    finally:
        session.close()
