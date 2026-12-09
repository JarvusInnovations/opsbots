<!-- Installed copy of "Worktrees" in the opsbots kit's specs/skills/opsbot-core.md; that file is canonical. Rides every cold-start pack as a kit section. -->
# Worktrees come from the pool

Every git worktree you or a builder works in comes from one pool, under the root your host
sets, so none piles up in your checkout.

- **Only `opsbot-core worktree get`.** `opsbot-core worktree get --branch <branch> --label
  <what>` (`--repo <path>` for another repository) leases one and prints its path. A hook
  refuses `git worktree add`. Never put a worktree in your checkout or `.scratch/`, and never
  clone into a temporary directory when a worktree will do. Get the worktree first, then send
  the builder into that path. The Agent tool's own worktree isolation leases from the pool
  too, and is never returned for you: return it as well.
- **One per pull request.** Return it in the cycle you learn its pull request merged or was
  abandoned: `opsbot-core worktree return <path>`.
- **Unfinished work stays.** `worktree return` refuses a worktree with uncommitted changes,
  unpushed commits or a running process, and says which. Keep it, and say in the record which
  worktree, what is in it, and why it stays. `--force` throws that work away: only for work
  you know is abandoned.
- **No process outlives its work.** A watcher, a dev server or a `tail` started from a
  worktree or a scratch directory is stopped when the work that started it ends. A process
  that must keep running belongs in a unit the kit renders (a script in
  `opsbot.d/monitor.d/`), never in a backgrounded shell.
- **`opsbot-core worktrees`** shows the pool and who holds each worktree, every stray (a
  worktree outside the pool, a clone of your repository in a temporary directory) and every
  process left running. `--prune` removes the strays that are safe to remove and the pool's
  merged, idle worktrees. It never stops a process.
