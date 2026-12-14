import os

import pytest

# Configure before any server module reads settings.
os.environ["DATABASE_URL"] = "sqlite:///./test-keepsake.db"
os.environ["STRIPE_WEBHOOK_SECRET"] = "whsec_test_secret"
os.environ["AUTH_SECRET"] = "test-auth-secret"
os.environ["RESEND_API_KEY"] = "test-resend-key"
os.environ["EMAIL_SENDER_ADDRESS"] = "sender@example.com"

from fastapi.testclient import TestClient  # noqa: E402

from server import email as mailer  # noqa: E402
from server.db import Base, get_engine  # noqa: E402
from server.main import app  # noqa: E402


@pytest.fixture(autouse=True)
def fresh_db():
    engine = get_engine()
    Base.metadata.drop_all(engine)
    Base.metadata.create_all(engine)
    yield
    Base.metadata.drop_all(engine)


@pytest.fixture
def client() -> TestClient:
    return TestClient(app)


@pytest.fixture
def https_client() -> TestClient:
    # httpx only sends Secure cookies over https.
    return TestClient(app, base_url="https://testserver")


@pytest.fixture
def outbox(monkeypatch) -> list[tuple[str, str]]:
    sent: list[tuple[str, str]] = []
    monkeypatch.setattr(mailer, "send_login_code", lambda to, code: sent.append((to, code)))
    return sent
