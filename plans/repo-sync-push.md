---
status: done
done: 2026-12-07
pr: 158
depends: [log-branch-migrate]
specs:
  - specs/skills/opsbot-core.md
  - specs/behaviors/log-branch.md
---

# The program branch reaches origin: `repo_sync: sync`

## Scope

Since the log moved to its own branch, `cycle end` pushes the log branch and, when a memory
file changed, the program branch. Nothing pushes the bot's other commits on its program
branch: the records it writes through gitsheets. Before, the cycle's own commit and push
carried them. Three bots moving to the log branch each had to write the same hook to push them.

In: a third `repo_sync` value, `sync`, and a `repo_sync_paths` setting. Out: any change to
`pull` or `never`.

## Implements

`specs/skills/opsbot-core.md`: the `repo_sync` and `repo_sync_paths` settings rows, the
`cycle begin` and `cycle end` rows, and *The checkout and its remote*.
`specs/behaviors/log-branch.md`: the line under "What this removes" that points there.

## Approach

1. **Settings.** `repo_sync` takes `sync`; `repo_sync_paths` is a list of repo-relative path
   prefixes, each checked by the rule `memory.dir` follows. Unset, the allowlist is derived in
   `sync.ts` (`syncPaths`): `memory.dir` unless memory is off, plus the `[gitsheet]` `root` of
   each sheet a `record.recall` entry names, read at `HEAD`. A sheet with no root or the repo
   itself as root adds nothing.
2. **`repoSyncPush`** in `sync.ts`: fetch; fast-forward when behind (as `pull`); a plain push
   when ahead; when both moved, refuse a dirty tracked tree, a merge commit, or any commit that
   changes a path outside the allowlist, else `git rebase --no-autostash` onto origin (aborted
   on any failure, `HEAD` checked back in place) and push, never forced. A refusal is one item
   keyed `repo-sync:<origin's head>`, the key `pull` already uses.
3. **`cycle begin`.** A full cycle runs it before the check (in place of `pull`'s
   `repoSync`). After a quiet check it runs again when the check committed memory files, or on
   a fast cycle when the checkout has commits its remote-tracking branch lacks, so a quiet
   cycle with no `cycle end` still pushes.
4. **`cycle end`.** Runs it when the checkout has commits its remote-tracking branch lacks,
   in place of the memory-only push.
5. **The closing line** says `records pushed` or `records not pushed: <why>`, only when there
   was something to push.

## Validation

- [x] `tests/repo-sync.test.ts` with real repos (a bare remote, the bot, a person's clone):
      ahead (a quiet begin pushes), behind (fast-forward, nothing said), diverged and clean
      (rebased, order kept, pushed by a quiet cycle), diverged with a commit outside the
      allowlist (nothing changed, one item, repeated only when origin moves), an explicit
      `repo_sync_paths`, a rebase conflict (aborted, `HEAD` and tree as before), a dirty
      tree, `cycle end` pushing a record committed during the cycle, `pull` unchanged, the
      derived allowlist, and `settings validate`.
- [x] The existing `repo_sync` tests in `tests/log-migrate.test.ts` and the cycle, memory,
      log-branch, setup and CLI tests pass unchanged.
- [x] `bun run type-check` and `bun run check` clean; bundle and SKILL.md rebuilt.

## Notes

- Ahead-only pushes are not filtered by the allowlist: a plain push rewrites nothing, and the
  memory push before this did the same. The allowlist guards the one step that rewrites
  commits, the rebase.
- `cycle end` does not fetch when the checkout has nothing its remote-tracking branch lacks,
  so a cycle with nothing to push costs no network call.
- A bot that wrote its own push hook deletes it and sets `"repo_sync": "sync"`.
