---
status: in-progress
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

- [ ] With two clones of one bare remote: a fast cycle with `repo_sync_fast` pulls the other
      clone's commit and says so; without it, it does not
- [ ] A conflict under a theirs path keeps origin's content, pushes, and is one item naming the
      file and the commit, said once; the rest of the commit applies; an emptied commit is skipped
- [ ] Origin deleted / the bot changed, and origin changed / the bot deleted; the bot moved
- [ ] A conflict outside, or one inside and one outside, aborts as before and drops nothing
- [ ] A drop at `cycle end` is reported by the next `cycle begin`, also when a begin script fails
- [ ] `settings validate` refusals
- [ ] `bun run check`, type-check and the suite pass
