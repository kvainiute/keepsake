# Keepsake

Personal photo albums from any event (weddings, birthdays, trips, offsites), one per person or
group. Face grouping, photo search and layout run in the user's browser; the server only
handles accounts, Stripe payments and a pseudonymous album planning agent. Hosted on Vercel,
functions pinned to `fra1` (Frankfurt), Postgres on Neon (EU).

## Layout

- `web/`: React + Vite + TypeScript frontend
- `api/index.py`: Vercel entrypoint, imports the FastAPI app
- `server/`: FastAPI app (`main.py`, `routers/`, `models.py`, `privacy_logging.py`)
- `migrations/`: Alembic migrations (read `DATABASE_URL` through `server.config`)
- `tests/`: pytest, including privacy canary tests
- `evals/`: eval suites (grouping, search, agent); private data in `evals/private/` (git-ignored)

## Commands

- Backend: `source .venv/bin/activate && uvicorn server.main:app --reload --port 8000`
- Frontend: `npm --prefix web run dev` (proxies `/api` to :8000)
- Tests: `pytest -q`
- Lint: `ruff check . && ruff format --check .` and `npm --prefix web run lint`
- New migration: `alembic revision --autogenerate -m "..."`, then review the file by hand

## Privacy rules (non-negotiable)

1. Photos, faces, embeddings and people's names never leave the browser. Anything sent to the
   server or the model uses pseudonymous ids (P3, photo_142) and scene labels only.
2. Server code logs only through `server.privacy_logging.log_event`. No `print()`, no `logging`
   calls. A hook blocks these edits.
3. The server stores only: user email, Stripe ids, entitlements, agent traces with pseudonymous
   payloads (`agent_steps`, purged after 30 days: the instruction text after the browser's id
   mapping, screened by heuristics; schema-checked library counts and tool results; the model's
   reply blocks; plan check errors), login codes (code, email and IP only as HMACs keyed with `AUTH_SECRET`, purged after
   24 h) and sessions (token only as a SHA-256 hash).
4. Never commit images or `.env` files. A hook blocks these too.
5. Any new code path that logs or sends data gets a canary test in `tests/test_privacy_logging.py`.

## Payments

Access is granted only from the `entitlements` table, written by the signature-verified,
idempotent Stripe webhook. Never trust the Checkout redirect or a client-side flag.

## Agent

Stateless: one Claude call per request, tools run in the browser. The contract is in
`server/routers/agent.py`; change it there first, then the frontend.

## Before a PR

Run the `privacy-check` skill. Use the `add-eval-case` skill when a bug should become a
regression check.
