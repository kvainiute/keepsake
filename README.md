# Keepsake

Turn a big pile of photos from any event into personal albums for the people who were there.

A wedding, a birthday, a family trip, a graduation or a team offsite all end the same way:
hundreds of photos in one folder, and everyone wants a different selection. Keepsake finds the
people in your photos, lets you name them, and builds an album for each person or group from a
plain request such as *"Grandma's album: 40 photos, mostly her with the grandkids, skip the
dance floor"*. You export each album as a print-ready PDF.

**Your photos never leave your laptop.** Face grouping, search and layout run in the browser.
The server only sees your email, what you've paid for, and pseudonymous agent traces.

## How it works

1. **Open a folder.** The browser reads your photos in place. Nothing is uploaded.
2. **Name the people.** Faces are detected and grouped on your device. You name the groups that
   matter.
3. **Describe the albums.** An AI agent plans each album. It searches your library through tools
   that run in your browser and sees only ids like `P3` and `photo_142`, never names or images.
4. **Export.** Albums are laid out and exported as PDFs, also in the browser.

## Architecture

```
Browser (React)                              Vercel, fra1 (Frankfurt)
──────────────────────────────────           ─────────────────────────────────
photos, read in place                        FastAPI (Python)
face detection + grouping (ONNX)               /api/billing   Stripe Checkout + webhook
photo search (CLIP)                            /api/agent     album agent, 1 step per request
local library (IndexedDB / OPFS)    ◀─────▶                   │
agent tools run here                                          ├── Claude (pseudonymous ids only)
PDF export                                                    └── Postgres (Neon, EU)
```

The agent is stateless: each request makes one model call and returns either the next tool
calls (which the browser runs locally) or the finished album plan. Every step is stored as a
trace with tokens, cost and validation errors.

## Privacy

| Data | Where it lives |
|---|---|
| Photos, thumbnails, EXIF | Browser only |
| Faces, embeddings, people's names | Browser only |
| Agent prompts and tool results | Server, pseudonymous (`P3`, `photo_142`) |
| Email, Stripe ids, entitlements | Server (Postgres, EU) |
| Sign-in codes, with the email and IP they were requested from | Server, only as HMACs, deleted after 24 h; the code is emailed via Resend |
| Session tokens | Server, only as SHA-256 hashes, expire after 30 days |

How this is enforced:

- **Logging by allowlist.** Server logs keep only known-safe fields; everything else is dropped,
  not scrubbed.
- **Canary tests.** CI fails if a fake name ever shows up in a log.
- **Agent guardrails.** Claude Code hooks block committing images, `.env` files or raw logging,
  and a privacy-reviewer subagent checks every diff.

### Subprocessors

| Service | Purpose | Data it receives |
|---|---|---|
| Vercel (Frankfurt) | Hosting | API requests |
| Neon (EU) | Database | Emails, Stripe ids, pseudonymous traces |
| Stripe | Payments | Email and payment details (entered on Stripe) |
| Resend (EU region) | Sign-in emails | Email address and the one-time code |
| Anthropic | Album agent | Pseudonymous ids and scene labels only |

## Payments

One-time payment per event unlocks unlimited photos and PDF export; credit packs top up agent
runs. Access is granted only from an `entitlements` table, written by a Stripe webhook that
verifies the signature, rejects replays older than 5 minutes and processes each event once.

## Status

- [x] FastAPI app on Vercel, pinned to Frankfurt
- [x] Stripe webhook with signature check and idempotency
- [x] Allowlist logging and privacy canary tests
- [x] Agent API contract
- [x] Sign-in (email codes)
- [ ] On-device face grouping and photo search
- [ ] Album agent and tools
- [ ] PDF export and share links
- [ ] Evals in CI (`evals/`)
- [ ] MCP server for the photo library

## Tech stack

React, Vite, TypeScript · Python, FastAPI, SQLAlchemy, Alembic · Postgres · Stripe ·
Claude · ONNX Runtime Web · Vercel · GitHub Actions

## Local development (macOS)

```bash
# Backend
uv venv -p 3.12 && source .venv/bin/activate
uv pip install -r pyproject.toml --group dev
cp .env.example .env              # add Stripe and Anthropic test keys
alembic upgrade head              # local SQLite database
uvicorn server.main:app --reload --port 8000

# Frontend (second terminal)
npm --prefix web install
npm --prefix web run dev          # http://localhost:5173, proxies /api to :8000

# Stripe webhooks (third terminal)
stripe listen --forward-to localhost:8000/api/billing/webhook
```

Tests and lint:

```bash
pytest -q
ruff check . && ruff format --check .
npm --prefix web run lint
```

## Project structure

```
web/          React frontend
api/          Vercel entrypoint
server/       FastAPI app: routers, models, privacy logging
migrations/   Alembic migrations
tests/        pytest, including privacy canary tests
evals/        eval suites for grouping, search and the agent
.claude/      Claude Code hooks, skills and subagents
```

## Built with Claude Code

The repo is set up for AI-assisted development. `CLAUDE.md` holds the project rules, and
`.claude/` contains a hook that blocks private data and unsafe logging, a `privacy-check` skill,
an `add-eval-case` skill and a `privacy-reviewer` subagent.

## License

Keepsake is source-available under the [Functional Source License 1.1](LICENSE.md)
(FSL-1.1-ALv2). You can read, run and modify the code, and use it for anything except offering a
competing product or service. Two years after each version is released, that version is also
available under the Apache License 2.0.

The face, person and image models downloaded at runtime keep their own licences.
