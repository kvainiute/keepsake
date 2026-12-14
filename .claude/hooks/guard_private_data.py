#!/usr/bin/env python3
"""PreToolUse hook for Write/Edit: stops the coding agent from adding private data or unsafe logging.

Blocks (exit code 2, reason goes back to the agent):
  - writing image files into the repo (real photos must never be committed)
  - writing .env files (secrets)
  - print() or direct logging calls in server/ code (all logging goes through log_event's allowlist)
"""

import json
import re
import sys

IMAGE_EXT = re.compile(r"\.(jpe?g|png|heic|webp|gif|tiff?)$", re.IGNORECASE)
RAW_LOGGING = re.compile(
    r"^\s*(print\(|logging\.(info|debug|warning|error|exception)\(|logger\.)", re.MULTILINE
)


def block(reason: str) -> None:
    print(reason, file=sys.stderr)
    sys.exit(2)


def main() -> None:
    data = json.load(sys.stdin)
    tool_input = data.get("tool_input", {})
    path: str = tool_input.get("file_path", "")
    text: str = tool_input.get("content") or tool_input.get("new_string") or ""

    if IMAGE_EXT.search(path) and "/web/public/" not in path:
        block(
            "Blocked: image files must not be added to the repo. "
            "Eval photos live outside it (evals/README.md)."
        )

    name = path.rsplit("/", 1)[-1]
    if name.startswith(".env") and name != ".env.example":
        block("Blocked: .env files hold secrets. Edit .env.example and set real values in Vercel instead.")

    if "/server/" in path and not path.endswith("privacy_logging.py") and RAW_LOGGING.search(text):
        block(
            "Blocked: server code must log through "
            "server.privacy_logging.log_event(event, **allowlisted_fields), "
            "never print() or the logging module directly. Add new fields to ALLOWED_FIELDS only if they can "
            "never contain personal data."
        )


if __name__ == "__main__":
    main()
