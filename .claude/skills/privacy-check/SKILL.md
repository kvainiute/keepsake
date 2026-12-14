---
name: privacy-check
description: Run before opening a PR that touches server/, logging, the agent contract or anything sent from the browser. Runs the canary tests and the privacy-reviewer subagent.
---

# Privacy check

1. Run the tests, including the canary tests:
   `source .venv/bin/activate && pytest -q`
2. Search the diff for logging that bypasses the allowlist:
   `git diff main...HEAD -- server/ | grep -nE "^\+.*(print\(|logging\.|logger\.)"`
   Anything found must be rewritten to use `log_event`.
3. If the diff adds a field to `ALLOWED_FIELDS`, confirm in the PR description why it can never
   contain personal data.
4. Run the `privacy-reviewer` subagent on the diff and fix everything it reports.
5. If the change adds a new code path that logs or sends data out of the browser, add a canary
   test for it in `tests/test_privacy_logging.py` before opening the PR.
