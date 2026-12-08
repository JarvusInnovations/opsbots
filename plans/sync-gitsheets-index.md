---
status: done
done: 2026-12-08
pr: 163
depends: [repo-sync-push, worktrees-hygiene]
specs:
  - specs/skills/opsbot-core.md
---

# Plan: `pull` and `sync` are not stopped by what gitsheets leaves in the index

## Why

`gitsheets-axi` (2.15 and 2.16) commits a record through git plumbing and leaves the
checkout's index and working tree as they were. `git status` then shows the record it just
wrote as a staged change that would undo it. `sync` refuses to fast-forward or rebase over a
dirty tree, so a bot that writes records and then meets a moved origin says
`records not pushed: N files have uncommitted changes` at every cycle. One bot kept its own hook
to reset this state; it belongs in the kit.

## Scope

In: before `pull` and `sync` judge the tree, put back to `HEAD` the paths under a sheet root
whose index and working tree hold a state the path had at an earlier commit; the `worktrees`
count of the checkout's uncommitted files leaves those paths out. Spec and SKILL.md.

Out: any change in gitsheets-axi itself. The memory commit (`git commit --only`) and `cycle end`
need nothing of their own: the first names its files, so the stale entries never reach it, and
the second syncs through the same function.

## Implements

- `specs/skills/opsbot-core.md`, *The checkout and its remote*: what gitsheets leaves in the
  index, the rule, the one case that cannot be told apart; the bridge-hook line. *Worktrees and
  stray processes*: the checkout's count.

## Approach

1. `sync.ts`: `sheetRoots` reads the `root` of every `.gitsheets/*.toml` at `HEAD`.
   `staleSheetPaths` takes the `status` entries under those roots and keeps a path only when
   the index has one plain entry (or none), the working tree holds the same blob (or no file),
   that differs from `HEAD`, and equals a state in the path's last 200 first-parent changes
   (`git log --first-parent --raw`, "no file" counting as a state).
   `resetStaleSheetPaths` runs `git reset HEAD --` on them, writes back the ones `HEAD` has
   with `checkout-index`, and removes the rest and any directory left empty below the root.
2. `repoSync` (`pull`) and `repoSyncPush` (`sync`) call it once the fetch has succeeded, before
   anything is compared, so the index is brought level every full cycle and the history window
   stays small.
3. `worktrees.ts`: the checkout itself counts `status --no-renames` entries less the stale
   paths. Other worktrees are unchanged, since `git worktree remove` would still refuse them.

## Validation

- [x] Reproduced with the real gitsheets-axi 2.16.0 in a throwaway repo: an upsert shows
      `D `, a patch `M `, a move between buckets `R  new -> old` (or `D new` plus `A old`), a
      delete `A ` of the file it removed.
- [x] `tests/repo-sync.test.ts`, with the real gitsheets-axi: each of the four write kinds then
      a diverged origin ends `records pushed` with a clean tree and the right files; several
      writes pushed while the index stayed behind, then only origin moving, fast-forward; `pull`
      the same; a hand edit to a record gitsheets wrote is refused and kept; a hand edit to
      another record, unstaged or staged, is refused and kept while the stale path beside it is
      put back; an edit outside the sheet roots is refused, kept and named alone; what is put
      back is a committed state; `worktrees` counts only the person's file.
- [x] `tests/worktrees.test.ts`, `tests/log-migrate.test.ts`, `tests/cycle.test.ts`,
      `tests/memory.test.ts`, `tests/log-branch.test.ts`, `tests/sleep.test.ts` pass unchanged.
- [x] `bun run type-check` and `bun run check` clean; bundle and SKILL.md rebuilt.

## Notes

- A record a recent commit created, removed by hand with `git rm` and not committed, looks
  exactly like a gitsheets upsert with the index behind, and comes back. Nothing is lost: the
  file is `HEAD`'s.
- The window is 200 changes per path; since the reset runs every full cycle, a path rarely
  gathers more than a few between resets.
- A bot that kept its own hook to reset the index after gitsheets' writes deletes it.

## Follow-ups
