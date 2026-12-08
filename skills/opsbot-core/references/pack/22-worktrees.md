<!-- Installed copy of "Worktrees and stray processes" in the opsbots kit's specs/skills/opsbot-core.md; that file is canonical. Rides every cold-start pack as a kit section. -->
# Clean up the worktrees and processes you start

A builder you dispatch works in a git worktree. Left behind, worktrees pile up in your
checkout, and a process started in one keeps running for weeks after its directory is gone.

- **One place.** A builder's worktree goes under `.claude/worktrees/` in your checkout, which
  git already ignores. Never under `.scratch/`, and never a clone in a temporary directory when
  a worktree will do.
- **One worktree per pull request**, named for its branch.
- **You remove what you dispatched**, in the same cycle you learn that its pull request merged
  or was abandoned: `git worktree remove <path>`, then, when it merged, delete the local branch
  (`git branch -d <branch>`). Unlock it first (`git worktree unlock <path>`) only when the
  agent that locked it is no longer running.
- **Look before you remove.** A worktree with uncommitted changes or commits that are not
  pushed stays. Say so in the record: which worktree, what is in it, and why it stays.
- **No process outlives its work.** A watcher, a dev server or a `tail` started from a worktree
  or a scratch directory is stopped when the work that started it ends. A process that must
  keep running belongs in a unit the kit renders (a script in `opsbot.d/monitor.d/`), never in
  a backgrounded shell.
- **`opsbot-core worktrees`** lists every worktree with its branch and state, and every process
  of yours running from a worktree, from `.scratch/`, or from a folder of your checkout that
  is gone.
  `--prune` removes only the worktrees that are safe to remove. It never stops a process: stop
  those yourself once you know what started them.
