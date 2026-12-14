---
name: add-eval-case
description: Add a labeled case to the eval sets (face grouping, photo search or album agent). Use when a bug or a weak result should become a permanent regression check.
---

# Add an eval case

Eval sets live in `evals/`. Read `evals/README.md` first for the current layout and metrics.

1. Decide which suite the case belongs to: `grouping`, `search` or `agent`.
2. Public cases use only images that are licensed for redistribution (see `evals/README.md`).
   Never add real personal photos. Private cases go in `evals/private/`, which is git-ignored.
3. Write the expected result as data, not prose: expected person groups, expected top photo ids
   for a query, or the constraints an album plan must satisfy.
4. Use pseudonymous ids (P1, photo_001) in every case file, never real names.
5. Run the suite and record the before/after score in the PR description.
