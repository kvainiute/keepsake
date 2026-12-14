"""Canary tests: personal data must never reach the logs.

A recognisable fake value is pushed through the code paths that log. If it shows up in the output,
the test fails. Extend this as new code paths (agent runs, auth) are added.
"""

import json
import logging

from server.privacy_logging import AllowlistJsonFormatter, log_event

CANARY = "ZZ_CANARY_Jane_Doe_IMG_0001.jpg"


def _format(event: str, **fields) -> dict:
    record = logging.LogRecord("keepsake", logging.INFO, __file__, 0, event, None, None)
    record.event = event
    record.fields = fields
    return json.loads(AllowlistJsonFormatter().format(record))


def test_unknown_fields_are_dropped():
    out = _format("photo.processed", person_name=CANARY, file_name=CANARY, run_id="r1")
    assert CANARY not in json.dumps(out)
    assert out["run_id"] == "r1"
    assert out["dropped_field_count"] == 2


def test_nested_values_are_dropped_even_on_allowed_keys():
    out = _format("agent.step", run_id={"name": CANARY})
    assert CANARY not in json.dumps(out)


def test_log_event_output_has_no_canary(capsys):
    log_event("agent.step", run_id="r1", prompt=CANARY, email=CANARY)
    out = capsys.readouterr().out
    assert '"event":"agent.step"' in out  # the event itself is logged...
    assert CANARY not in out  # ...but the personal data is not


def test_bad_webhook_does_not_log_payload(client, capsys):
    client.post(
        "/api/billing/webhook",
        content=json.dumps({"id": "evt_x", "type": "x", "data": {"object": {"email": CANARY}}}),
        headers={"Stripe-Signature": "t=1,v1=bad"},
    )
    out = capsys.readouterr().out
    assert "stripe.webhook.bad_signature" in out
    assert CANARY not in out
