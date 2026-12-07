---
status: done
done: 2026-12-06
pr: 150
depends: [slack-listen-trusted, slack-peer-guard-answers-person]
specs:
  - specs/skills/opsbot-slack.md
---

# Plan: bring everything on maint/0.16 to develop

## Why

`maint/0.16` carries fixes for bots that are still on the 0.16 line, before the log branch.
Most of its work was cherry-picked to `develop` as it landed, but not all of it. Until
`develop` holds everything `maint/0.16` does, a fix made there can be lost at the next
release, and the maintenance branch cannot be retired.

## Scope

In: every behavior, test, doc and plan note on `maint/0.16` that is missing from `develop` or
different there, compared by content, not by commit hash.

Out: code on `maint/0.16` that exists only because 0.16 has no log branch (the working-tree
log files, `logs/intake/seen`, `post_log` read as a file, `commit_paths`,
`routines.runs_dir`, `repo_sync: pull-on-clean | never-pull`). `develop` already does each of
these through the log branch.

## Implements

- `specs/skills/opsbot-slack.md`: trusted listening, group DM threads, dropped mentions.

## Approach

1. List the commits on `maint/0.16` since its merge base with `develop`.
2. For each, check whether `develop` holds every line it adds, then read every miss by hand.
3. Cherry-pick what is missing; on a conflict keep `develop`'s log-branch wording and take
   only the new behavior.
4. Carry the plan notes that only `maint/0.16` has.

## Validation

- [x] Every commit on `maint/0.16` since the merge base is either present on `develop` by
      content or ported here.
- [x] `listen_to: "trusted"`, `trusted`, `report_dropped` and group DM threads behave on
      `develop` as on `maint/0.16`: the ported tests pass.
- [x] `bun run type-check`, `bun run check` and the slack test files pass.

## Notes

- 40 non-merge commits since the merge base. All but #147 (slack-listen-trusted) were already
  on `develop` by content; their remaining differences are log-branch wording.
- #147 was ported whole. Its one `opsbot-core check` test hid gitsheets-axi from PATH, which
  the log branch needs; it now uses `coreForScripts` like the other skill tests.
- The peer-guard plan's backport note came across from #149.

## Follow-ups
