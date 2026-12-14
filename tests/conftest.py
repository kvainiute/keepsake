import os

import pytest

# Configure before any server module reads settings.
os.environ["DATABASE_URL"] = "sqlite:///./test-keepsake.db"
os.environ["STRIPE_WEBHOOK_SECRET"] = "whsec_test_secret"

from fastapi.testclient import TestClient  # noqa: E402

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
