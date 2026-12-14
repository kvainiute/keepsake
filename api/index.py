"""Vercel entrypoint. Every /api/* request is rewritten here by vercel.json."""

import sys
from pathlib import Path

# Make the repo root importable so `server` resolves the same way locally and on Vercel.
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from server.main import app  # noqa: E402

__all__ = ["app"]
