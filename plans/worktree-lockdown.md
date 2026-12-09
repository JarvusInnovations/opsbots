---
status: done
done: 2026-12-08
pr: 166
depends: [worktrees-hygiene, host-browser-session, start-idle-compaction]
specs:
  - specs/skills/opsbot-core.md
  - specs/skills/opsbot-host.md
---

# Plan: worktrees come from one pool under a configured root

## Why

Bots make up their own places for worktrees: the live checkout, `.scratch/`, temporary clones,
`.claude/worktrees/`. The operator wants one place per bot, set in its configuration, so it can
sit on a second disk, and one way to get a worktree, enforced. The v0.19.0 pack rule that put
them in `.claude/worktrees/` is replaced.

## Scope

In: the `host.worktrees.root` setting and its validation; `opsbot-host worktrees install`
(treehouse at a pinned version with checked hashes, the root and pool directory, the root in
the user config, environment.d and `.bashrc`) and its `status` rows; the docker-group rows and
root step; `opsbot-core worktree get|return|guard|create-hook|remove-hook`; `start` passing
the three hooks and the root; session drift for a session without them; `hook status` rows;
`worktrees` rebuilt on the pool, the strays and temporary clones; the rewritten pack section.

Out: killing processes (still only treehouse, on `worktree return --force`); removing temporary
clones; moving existing worktrees into the pool (they are listed as strays).

## Implements

`specs/skills/opsbot-host.md`: the root steps (docker group, a data-disk root), the settings
rows `worktrees.root` and `docker`, the `worktrees install` row, *Worktrees (treehouse)*,
*Docker*, the environment rule's exception. `specs/skills/opsbot-core.md`: the leases file
row, the `host` settings row, *Session drift*, the `start`, `worktree …`, `worktrees`, `hook`
and `cycle end` rows, *Worktrees* (pack section verbatim, the commands, the guard and its
table, Claude Code's worktree hooks, delivery, the one line, moving an existing bot).

## Approach

1. `src/opsbot-core/treehouse.ts`: the root from settings (expand `~`, validate), the pool
   directory, the treehouse runner (`--root`, no update check), status parsing, the
   `--if-clean` feature test, the lease record, the clean checks, and the Bash guard's matcher.
2. Core commands: `worktree get|return|guard|create-hook|remove-hook` in
   `commands/worktree.ts`; `worktrees` rebuilt in place (pool, strays, clones, processes);
   `start` adds the hooks and env; `drift.ts` adds the hook mark and root; `hook status` lists
   the three.
3. Host: `commands/worktrees.ts` (`install`), the pinned version and hashes, status rows for
   treehouse, the root, the pool directory, the filesystem (with the data-disk advice), the
   config, the environment and the resolved root, and the docker rows.
4. The pack section and SKILL.md prose; regenerate bundles and the command references (core and
   host only; `opsbot-slack` is untouched).

## Validation

- [x] Settings: `host.worktrees.root` absolute, `~` expanded, `$` refused, inside the checkout
      refused, volatile places refused, unknown keys refused.
- [x] Host status rows with stubbed `treehouse`, `docker` and `id`: pinned and other versions,
      missing; the group in the database but not the session; `docker info` failing; the root's
      rows; `host.docker: false` drops the docker rows; `worktrees install --dry-run` writes
      nothing and prints the root-only step for an unwritable parent.
- [x] `worktree get` and `worktree return` against the real pinned treehouse binary (v3.1.8) in
      temporary repositories: lease, record, refuse dirty, unpushed and a running process,
      `--force`, another holder refused, a stray refused; and the `--if-clean` path against a
      treehouse built from its main branch, when one is available.
- [x] The guard's table, blocked and allowed.
- [x] The create and remove hooks' contract: the path last on stdout, the lease, the branch,
      the refusal keeping the worktree.
- [x] `worktrees` lists pool slots, strays and a temporary clone; `--prune` removes a safe stray
      and runs treehouse's prune.
- [x] `start --dry-run` carries the three hooks and the env in its one `--settings`; drift.
- [x] Existing `worktrees`, `cli`, `cycle`, `coldstart`, `drift`, `memory`, `host` tests pass.
- [x] `bun run type-check` and `bun run check` clean.

## Notes

- Treehouse v3.1.8 has no `return --if-clean` (it is on treehouse's main branch, unreleased).
  The core runs the same three checks itself and then a plain conditional return, and
  delegates when the installed treehouse has the flag; both paths are tested.
- Claude Code (2.1.340) runs hooks given in `--settings` alongside those in the settings files,
  checked with a `-p` session: so `start` passes the worktree hooks and nothing is written to
  `.claude/settings.json`.
- `WorktreeRemove` never fires for a subagent's worktree; those stay leased until the bot
  returns them, and the pack says so.
- Temp clones are listed with whether they are safe to remove, never removed by `--prune`.
- A bad root makes the settings fail to load, so `start` stops with exit 1 and names
  `settings validate`, which says what is wrong.
