---
status: done
done: 2026-12-12
pr: 198
depends: [sync-gitsheets-index, routines]
specs:
  - specs/skills/opsbot-core.md
---

# Plan: a first run is not met by a due template, a confusing `git status`, or a silent nudge

## Why

Walking the README from an empty repo turned up three things that make a first run harder
than it needs to be:

- The example routine (`templates/routines/weekly-backup-check.md`) set `since = 2026-01-05`,
  so a copy was due the moment it was committed. Dropping `since` alone would not help: a
  routine with neither a run nor `since` was due at once.
- After each record write to the program branch, `git status` shows what gitsheets-axi left in
  the index as staged changes that would undo the write. `pull` and `sync` put it right, but a
  bot without `repo_sync`, or a newcomer looking before the next cycle, sees it first.
- herdr is the only runtime adapter. A session started in a plain terminal or tmux runs cycles,
  but the nudge cannot reach it, and nothing said so.

## Scope

In:

- **The template is not due on copy.** The template drops `since`, and an interval or slot
  routine with neither a run nor `since` counts from the commit that added its file to `HEAD`.
  Chosen over computing `since` at copy time because no kit command copies a routine (a person
  or the bot copies the file by hand), so there is no copy time to compute it at; the adding
  commit is that moment, recorded by git, and it also fixes any routine a bot writes without a
  `since`. A person who wants a new routine due at once sets `since` an interval back.
- **What gitsheets leaves in the index.** `cycle end` puts the stale sheet paths back after its
  log commit, whatever `repo_sync` is. `record refresh` puts them back now. `record status`
  adds a `stale` line that names the count, why, and both remedies. The kit's own record
  writes all go to the log branch, which is never checked out, so they leave nothing in the
  checkout: the stale paths come only from a bot's own `gitsheets-axi` writes to its program
  branch, whose cause is in gitsheets-axi (the upstream issue text is in the PR).
- **The runtime notice.** `start` prints a `runtime` line on stderr (a field with `--dry-run`)
  when `HERDR_ENV` is not set; `infra status` prints a `runtime` line saying whether the
  adapter finds the session. No tmux adapter. Documented in the README's requirements table and
  in `docs/troubleshooting.md`.

Out: a tmux adapter; any change in gitsheets-axi; `settings validate` and `infra install`.

## Implements

- `specs/skills/opsbot-core.md`: *Settings* (`runtime`), *Commands* (`start`, `cycle end`,
  `infra status`), *The console, and the record* (`record status`, `record refresh`), *The
  checkout and its remote* (what gitsheets leaves), *Routines* (`since`, due, keys, the
  template).

## Approach

1. `routine-store.ts`: a `Definition` carries `added` (the ISO time of the newest commit that
   added its file at `HEAD`, read only for a definition without `since`); `computeState` uses
   `since ?? added` as the anchor and slot floor; the key reads `after:added:<time>`.
2. `sync.ts`'s `resetStaleSheetPaths` runs in `cycle end` after the log commit; a new
   `record refresh` runs it alone; `record status` counts `staleSheetPaths`.
3. `start` and `infra status` add the `runtime` line; `HERDR_ENV` is stripped in the test
   helpers so the tests decide it.
4. Template, README requirements row, troubleshooting row, the routines line in the README.

## Validation

- [x] The template copied into a bot and committed is not due (`routines due`, the check's
      `routines` input), and is due one interval after that commit, keyed `after:added:`.
- [x] A slot routine without `since` has no due slot before its adding commit.
- [x] With the real gitsheets-axi: a record upsert on the program branch shows in `git status`;
      `record status` says `stale` with the count; `record refresh` puts it back and leaves
      `git status` clean with the record's file present; `cycle end` with no `repo_sync` does
      the same; a person's own edit under the sheet root is left alone.
- [x] `start --dry-run` without `HERDR_ENV` has the `runtime` field; with it, none.
- [x] `infra status` prints the `runtime` line both when the adapter finds the session and when
      it does not.
- [x] `bun run type-check`, `bun run check`, full `bun test` pass; bundle and SKILL.md rebuilt.

## Notes

- A routine with no `since` and no runs used to be due at once; it now counts from the commit
  that added it. A bot that relied on that sets `since`.
- The stale index's root cause is in gitsheets-axi; the proposed upstream issue text is in the
  PR body (not filed).
- Full suite on the rebased branch: 1098 pass, 2 skip, 0 fail. Earlier runs had two timing
  failures in Google tests this change does not touch; both passed on rerun.

## Follow-ups

- None.
