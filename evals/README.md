# Evals

Not built yet. Planned suites:

| Suite | What it measures | Metric |
|---|---|---|
| `grouping` | Face clustering: are photos of the same person grouped together? | Pairwise precision / recall, B-cubed F1 |
| `search` | CLIP search: does "rings close-up" find the right photos? | Hit rate @ 10 |
| `agent` | Album agent: does the plan meet the user's constraints? | Validation pass rate, steps per run, cost per run |

## Data

- **Public** cases (run in CI) use images licensed for redistribution only.
- **Private** cases (run locally) go in `evals/private/`, which is git-ignored. Real personal
  photos are only ever used here.
- Every case file uses pseudonymous ids (P1, photo_001), never real names.

Results are published as a static JSON file and shown on the `/evals` page.
