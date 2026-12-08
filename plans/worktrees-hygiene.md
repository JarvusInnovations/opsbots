---
status: done
done: 2026-12-07
pr: 160
depends: [migration-findings]
specs:
  - specs/skills/opsbot-core.md
---

# Worktrees and stray processes

## Scope

Bots dispatch builder agents into git worktrees and leave them behind. The worktrees of merged
branches pile up in the live checkout, some locked, and background processes started from a
worktree or a scratch directory keep running for weeks after the directory is gone.

In: a kit pack section with the rules, an `opsbot-core worktrees` command that lists and safely
prunes, and one line on the cycle's close and in the cold-start pack. Out: stopping processes
(the command only reports them), and any change to how builders are dispatched.

## Implements

`specs/skills/opsbot-core.md`: *Worktrees and stray processes* (the pack section
`references/pack/22-worktrees.md`, the command, the one line), the `worktrees` command row, the
`.git/opsbot-worktrees-looked` state row, and the `cycle end` and `cold-start` rows.

## Approach

1. **The pack section**, `22-worktrees.md`, sorts right after `20-delegation.md` and rides every
   pack; its text is the spec's, verbatim, under a one-line comment header.
2. **`worktrees.ts`**: `listWorktrees` reads `git worktree list --porcelain`, merged (the branch
   is an ancestor of the default branch: `origin/HEAD`, else `origin/main|master|develop`, else
   the checkout's branch), gone (`%(upstream:track)` says gone), uncommitted files, commits on
   no remote branch nor the default branch, the lock and the pid its reason names, and age (the
   admin directory's `gitdir` file time). `keepReason` says why `--prune` keeps one.
   `strayProcesses` reads `/proc` for this user's processes whose working directory or an
   absolute argument is in a worktree, in `.scratch/`, or is a path of the checkout that is gone.
3. **`worktrees [--prune] [--json-out <path>]`** fetches origin with `--prune`, lists both, and
   with `--prune` removes only what `keepReason` lets through: unlock when the locking pid has
   ended, `git worktree remove` (never forced), `git branch -d` when merged. It never stops a
   process.
4. **The one line.** `cycle end` looks once a day (the bot's local date, kept in
   `.git/opsbot-worktrees-looked`) and prints a `worktrees` field when anything is stale; the
   cold-start pack's cycle-log section carries the same line every time. Neither fetches.

## Validation

- [x] `tests/worktrees.test.ts` with real worktrees and `sleep`/`tail` stub processes: the
      listing (merged, dirty, open, never pushed); `--prune` removes merged, gone and
      dead-lock worktrees and their merged branches, and keeps the dirty one, one with an
      unpushed commit, an open one and one locked by a running process; processes in a
      worktree, in `.scratch/` (by working directory and by argument), and in a removed folder
      of the checkout are listed, one elsewhere and one whose gone directory is outside the
      checkout are not, and none is stopped; lock and keep reasons; the `cycle end` line once a
      day and the pack line every time; nothing said when nothing is stale; the pack section
      verbatim and sorted after delegation.
- [x] Existing `record`, `coldstart`, `cli`, `cycle` and `loop-prompt` tests pass.
- [x] `bun run type-check` and `bun run check` clean.

## Notes

- `--json-out` takes a path, as every other `--json-out` in the kit does.
- A branch merged by squash and then deleted on origin shows its commits as on no remote
  branch, so its worktree is kept: the command cannot tell they are in the default branch.
- `cycle end` looks once a day rather than every cycle, so a quiet loop does not pay for a
  `/proc` scan and a git call per worktree at every close. A worktree that goes stale after the
  day's look is said the next day, and in every cold-start pack before then.
