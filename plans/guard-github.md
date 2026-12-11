---
status: done
done: 2026-12-11
pr: 190
depends:
  - bots-evolve-themselves
specs:
  - specs/permissions.md
  - specs/skills/opsbot-core.md
  - specs/skills/opsbot-github.md
---

# Plan: three places wait for a person, in the merge script and in the sync

## Why

`bots-evolve-themselves` narrowed the person-merged paths to `bin/` and
`.claude/settings*.json` and dropped `.github/` from the merge script's default guard. The
operators then added: "ok yeah lets guard .github/ too". `.github/` holds the checks a bot's own
merge depends on, so a bot must not be able to rewrite its own test gate. And: "the bot merge
gate should be specifically on .claude/settings.json (and settings.local.json) NOT all of
.claude/ as that prevents updating .claude/CLAUDE.md and .claude/skills/* which are routine
targets for routine self-improvement".

So the three places are exactly `bin/`, `.github/`, and the two files `.claude/settings.json`
and `.claude/settings.local.json` at any depth. The merge script refused them, but the sync, a
bot's direct-commit path, refused any `.claude/` path in `repo_sync_paths` (blocking
`.claude/CLAUDE.md` and `.claude/skills/`) and would push a `bin/` or `.github/` commit like any
other.

## Scope

In: the three places named, with the reasons, in `permissions.md`, the *Changing yourself* spec
section and its pack file (verbatim), the merge script's spec, SKILL.md and README; the
template's and installer's default `GUARD`; the sync: never push a commit of the bot's own that
touches a guarded path (one item keyed by the commit), and `repo_sync_paths` allowing
`.claude/CLAUDE.md` and `.claude/skills` but never `.claude` itself, `bin/`, `.github/` or a
settings file; the tests.

Out: bots' installed `bin/merge-pr` copies, each changed in its own repo by a person.

## Steps

1. [x] **Spec.** `permissions.md`, `opsbot-core.md` *Changing yourself*, the `repo_sync_paths`
   row and *The checkout and its remote* (*A guarded path is never pushed*), `opsbot-github.md`
   guarded-path rule.
2. [x] **Pack.** `24-changing-yourself.md`, verbatim from the spec.
3. [x] **merge-pr.** Template and `install merge-pr` default
   `GUARD=('.github/*' '.claude/settings.json' '.claude/settings.local.json'
   '*/.claude/settings.json' '*/.claude/settings.local.json')`, `GUARD_SELF=('bin/*')`.
4. [x] **Sync.** `isGuardedPath`/`guardedCommit` in `repo.ts`; `pushCommits` refuses; `sync`
   and `push` hold the commits and raise `repo-sync:guarded:<commit>`; `settings validate`'s
   `repo_sync_paths` rule.
5. [x] **Tests.** Merge: `.github/` and the settings files refused, `.claude/CLAUDE.md` and
   `.claude/skills/` merge. Sync: a `bin/`, `.github/`, root or nested settings commit is held,
   ahead or diverged, said once; `.claude/CLAUDE.md` and `.claude/skills` under
   `repo_sync_paths` are rebased and pushed; validation of the guarded prefixes.

## Validation

- [x] `bun run type-check`: clean.
- [x] `bun run check`: every built file up to date.
- [x] `tests/github-merge.test.ts`, `tests/record.test.ts`, `tests/routines.test.ts`,
  `tests/coldstart.test.ts`, `tests/repo-sync.test.ts`: pass, 0 fail; the suites with a real
  remote (log client, log branch, log ledgers, log migrate, worktrees, worktree pool): pass,
  0 fail.
