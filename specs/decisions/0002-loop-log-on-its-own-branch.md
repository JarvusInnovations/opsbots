---
status: proposed
date: 2026-11-20
supersedes: []
superseded_by:
governs:
  - specs/behaviors/log-branch.md
  - specs/architecture.md#check
---

# 0002: The loop's log lives on a branch of its own

## Question
Where does the loop keep what it writes for itself (the cycle log, seen keys, watermark,
post logs)? This record was written after the fact from the cited sources: the *Rule* and
*What this removes* sections of `specs/behaviors/log-branch.md` and its draft on PR #121, the
*Intake state* row of the *Divergences resolved* table in `specs/architecture.md`, and the body
of PR #123.

## Constraints
- On an adopting bot, 1,731 of 1,749 commits ahead of the main branch were cycle commits, 717 of
  them "nothing new".
- State kept only in a cache directory was what an identity migration lost.
- A bot whose repo people work in had to keep cycle commits off main somehow.

## Options

### A: Per-stream seen files in a cache directory (the campaign bot's way)
- **Costs:** lost on a user or machine move; not auditable.

### B: Committed on the program branch, under `logs/` (the support-desk bot's way)
- **Buys:** survives a move; auditable.
- **Costs:** cycle commits swamp the branch people work on; a dirty log file blocks a pull.

### C: A second "live" branch, rebased and promoted onto main
- **Buys:** keeps cycle commits off main for a repo people work in.
- **Costs:** a rebase-and-promote script and a repair tool; that script failed three ways in one
  day.

### D: A branch of its own, never checked out, written through gitsheets
- **Buys:** survives a move and stays auditable, with no cycle commit on the program branch and
  nothing of the loop's in the working tree.
- **Costs:** a dependency on gitsheets-axi 2.15 or later, and every reader moves to the branch.

## Choice
D. The spec's test for which side a file belongs on: would a person ever open it to change it?
If not, it is the loop's.

- A lost because cache-only state was what the identity migration lost.
- B lost to the cycle-commit flood on the branch people read.
- C lost because its rebase-and-promote script failed three ways in one day.

## Revisit if
- A bot's records grow to need a data branch of their own (the draft spec left this as a later
  question).
