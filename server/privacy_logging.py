"""Structured logging that can only emit allowlisted fields.

The rule for this project: logs never contain personal data. No emails, no person names,
no photo file names (photographers often put names or initials in them), no embeddings, no prompt text.

Instead of trying to scrub bad data after the fact, the formatter drops every field that is
not on the allowlist. Free-text messages are not logged at all: callers log an event name plus
structured fields, e.g. log_event("stripe.webhook.processed", event_type="checkout.session.completed").
"""

import json
import logging
import sys
from datetime import UTC, datetime

ALLOWED_FIELDS: frozenset[str] = frozenset(
    {
        "event",
        "level",
        "ts",
        "request_id",
        "user_id",  # opaque UUID, never an email
        "run_id",
        "step",
        "status_code",
        "duration_ms",
        "event_type",  # e.g. Stripe event type
        "stripe_event_id",
        "tool_name",
        "input_tokens",
        "output_tokens",
        "error_code",
    }
)

_logger = logging.getLogger("keepsake")


class AllowlistJsonFormatter(logging.Formatter):
    def format(self, record: logging.LogRecord) -> str:
        fields = getattr(record, "fields", {})
        payload = {
            "ts": datetime.now(UTC).isoformat(timespec="milliseconds"),
            "level": record.levelname.lower(),
            "event": getattr(record, "event", "unknown"),
        }
        for key, value in fields.items():
            # Only scalar values on the allowlist get through. Dicts and lists could hide anything.
            if key in ALLOWED_FIELDS and (value is None or isinstance(value, (str, int, float, bool))):
                payload[key] = value
        dropped = sorted(k for k in fields if k not in ALLOWED_FIELDS)
        if dropped:
            # Record that something was dropped, but not what it contained.
            payload["dropped_field_count"] = len(dropped)
        return json.dumps(payload, separators=(",", ":"))


class _StdoutHandler(logging.Handler):
    """Writes to whatever sys.stdout is at emit time (Vercel captures stdout; tests swap it)."""

    def emit(self, record: logging.LogRecord) -> None:
        sys.stdout.write(self.format(record) + "\n")


def configure_logging() -> None:
    if _logger.handlers:
        return
    handler = _StdoutHandler()
    handler.setFormatter(AllowlistJsonFormatter())
    _logger.addHandler(handler)
    _logger.setLevel(logging.INFO)
    _logger.propagate = False
    # Third-party debug logging (ANTHROPIC_LOG=debug, httpx) would print request bodies.
    for name in ("anthropic", "httpx", "httpcore"):
        logging.getLogger(name).disabled = True


def log_event(event: str, level: int = logging.INFO, **fields: object) -> None:
    """The only logging entry point the app should use."""
    _logger.log(level, event, extra={"event": event, "fields": fields})
