---
status: done
done: 2027-01-02
pr: 257
depends: [repo-sync-push, fast-wake]
specs:
  - specs/skills/opsbot-core.md
  - specs/behaviors/log-branch.md
issues: [256]
---

# Plan: a repository with a second writer: sync on fast cycles, and origin's file wins a conflict

## Scope

Issue 256. A bot's repository can have a second writer, an app with its own clone that commits
records to the same remote. A fast cycle skips the repository sync, so the cycle that app's
message starts does not see the app's commit; and a conflict with it stops the bot's records from
reaching the remote until a person sorts it out.

In: `repo_sync_fast` and `repo_sync_theirs_paths`. Out: untracked files in the way of a
fast-forward or a rebase; any change with neither setting on.

## Implements

`specs/skills/opsbot-core.md`: the two settings rows, `.git/opsbot-sync-dropped.json`, *A fast
cycle*, and in *The checkout and its remote* the bullets *On fast cycles* and *Another writer's
paths*. `specs/behaviors/log-branch.md`: the line under "What this removes".

## Approach

1. **Settings.** Both validated in `settings.ts`. The rule that each theirs prefix is under
   `repo_sync_paths` is checked there when the list is set, and in `settings validate` against
   the derived list when it is not (that one reads the sheet configs at `HEAD`).
2. **`cycle begin`.** The sync block also runs on a fast cycle when `repo_sync_fast` is on. When
   the sync moved `HEAD`, the fast decision is made again. The fast line says the sync ran.
3. **`rebaseOnto`** in `sync.ts`, with theirs prefixes: at each stop, read the unmerged paths
   (and the other side of any move the bot's commit made), refuse unless all are under the
   prefixes, set each to what `HEAD` holds (during a rebase, origin's side), commit what is left
   or skip, and go on. Anything unexpected aborts as before.
4. **The item** goes to a file in the git dir before the push; each `cycle begin` hands the file's
   items to the check and removes them once the check has run.

## Validation

- [x] With two clones of one bare remote: a fast cycle with `repo_sync_fast` pulls the other
      clone's commit and says so; without it, it does not
- [x] A conflict under a theirs path keeps origin's content, pushes, and is one item naming the
      file and the commit, said once; the rest of the commit applies; an emptied commit is skipped
- [x] Origin deleted / the bot changed, and origin changed / the bot deleted; the bot moved
- [x] A conflict outside, or one inside and one outside, aborts as before and drops nothing
- [x] A drop at `cycle end` is reported by the next `cycle begin`, also when a begin script fails
- [x] `settings validate` refusals
- [x] `bun run check`, type-check and the suite pass

## Notes

Tests: `tests/sync-second-writer.test.ts`, 27 tests. The full suite, file by file: 56 files, 1351
pass, 2 fail, 2 skipped. One failure (`tests/drift.test.ts`) happens on `develop` too when the
suite runs inside a session `start` launched, whose `OPSBOT_IDLE_COMPACTION` the harness passes
on; with a clean environment the file passes. The other (`tests/google-meet.test.ts`) failed once
under load and passed on three reruns.

Choices within the spec:
- A file is set to what the rebase's `HEAD` holds, which is origin's file plus any earlier commit
  of the bot's that merged cleanly into it. Only the conflicting commit's change is dropped, so
  the item names everything that was lost.
- A file the bot moved is settled as one change to two paths. Settling only the path git reports
  would have lost origin's file or left two copies of the record.
- The remaining change is committed with the original's message and author (`commit -C`), so a
  message line that starts with `#` survives; `rebase --continue` alone would strip it.
- `check --peek` does not read the waiting items: the closing line has already told the bot.

Found and left alone: an untracked file in the way of a fast-forward or a rebase is refused as
before, and the item quotes git's first line, which does not name the file.
