---
status: done
done: 2026-12-12
pr: 195
depends:
  - guard-github
specs:
  - specs/permissions.md
  - specs/skills/opsbot-core.md
  - specs/skills/opsbot-github.md
---

# Plan: one guarded merge command in the kit

## Why

The merge script is a template copied into each bot's `bin/`. Once copied it never updates;
every bot's copy has drifted, several bots have none, and there the rule "a person merges
`bin/`, `.github/` and the two settings files; the bot lands everything else" is held by prose.
A change to the guarded list needed one pull request per bot.

## Scope

In: `opsbot-github merge`, a bundled command in the GitHub skill; one shared module holding the
guarded places, the kit-code rule and the `merge` scope rule, imported by the merge command and
by the repo sync; the sync holding a commit that changes the kit's code or the `merge` scope;
the `merge` object in `opsbot.json`, validated by `settings validate` with the command's code;
hooks in `opsbot.d/merge.d/` that can only refuse; the self-verification; `install merge-pr`
and the template marked deprecated; the skill's SKILL.md and README, the kit README and
`docs/`; tests with the stand-in `gh`.

Out: any bot's repository (each moves by the adoption steps, one pull request a person merges);
the old template's record mode (`--record`), which the command does not carry; removing the
template.

## Steps

1. [x] **Spec.** `permissions.md`, `opsbot-github.md` (*The merge command*), `opsbot-core.md`
   (the `merge` setting, the sync's hold, *Changing yourself*), the pack section verbatim.
2. [x] **Shared guard** (`src/shared/guard.ts`): `isGuardedPath` (case-insensitive), the
   kit-code paths, the lock's kit entries, the `merge` object's canonical form, the settings
   check. `repo.ts` re-exports it; the sync holds kit-code and scope commits.
3. [x] **The command** (`src/opsbot-github/`), bundled to
   `skills/opsbot-github/scripts/opsbot-github-merge.mjs`; the shim's `merge` dispatches to it
   with a clean environment.
4. [x] **Settings.** `merge` allowed and checked by `settings validate`.
5. [x] **Deprecation.** `install merge-pr` and `status` say so; the template's header too.
6. [x] **Docs.** SKILL.md, the skill README, the kit README's capability section,
   `docs/operations.md` and `docs/troubleshooting.md`.
7. [x] **Tests.** Below.

## Validation

- [x] Every refusal in the spec, each its own test: out of scope (repo, author, closed, draft,
  fork, base), release title and head, head moved, short file list, each guarded place with
  case variants and renames, the kit's code, the `merge` scope, failing and pending checks,
  `ignore_checks`, no checks with workflows, truncated tree, not mergeable, blocked, review.
- [x] The kit-update exception: a genuine release bump merges; a tampered bundle is refused; a
  lock edited by hand to match a tampered bundle is refused; a lock on a branch, a fork, a
  missing tag commit, and a removed kit skill are refused; another vendored skill's lock change
  merges.
- [x] Self-verification: not installed under `.agents/skills/`; no release `ref`; an
  uncommitted edit; an untracked file; a local commit not on origin; bytes that differ from the
  release; each exit 3 with no pull request read.
- [x] Hooks: a refusing hook refuses with its message; a passing hook adds nothing; no hook
  runs after the command refused; a hook that cannot run refuses. (The 60-second timeout is
  not exercised by a test.)
- [x] Settings: `settings validate` refuses a bad `merge` value and an unknown key, with the
  same messages the command gives.
- [x] The sync and the command use the same matcher (the same function object), and a table of
  paths gives the same answer through both.
- [x] The sync holds a commit that changes the kit's code or the `merge` scope, and pushes one
  that changes only another vendored skill's lock entry.
- [x] A head that moves between the checks and the merge is not merged.
- [x] `bun run type-check` clean; `bun run check` up to date; the full suite passes.

## Risks / unknowns

- The release-tree comparison is against the kit's repository on GitHub; a kit tag that is
  moved or deleted refuses every bot on that release until it moves.
- What `npx skills` writes into `skills-lock.json` (`ref`, `commit`) differs by its version; an
  install with no `ref` refuses itself until reinstalled by tag.

## Notes

- The lock's `computedHash` is recomputed (both known framings of the `skills` CLI; the current
  one reproduces this repo's own lock) and reported, not a gate: the self-check compares the
  installed `scripts/` with the kit's tree at the lock's tag by git blob id.
- The sync now holds a commit that changes the kit's code or `merge` in `opsbot.json`, so kit
  updates go by pull request through the command.
- CI on the pull request: type-check clean, every bundle and generated SKILL.md up to date,
  1081 pass, 0 fail of 1094 tests across 47 files (after the rebase onto the Discord skill;
  #193, the same work before it, was 1046 of 1059 and was closed as superseded); `tests/github-merge-command.test.ts` is 71
  of them. One local full run under heavy machine load failed `tests/setup.test.ts` (start
  --continue) on its 5-second timeout; that file passes alone (15/15) and in CI.

## Follow-ups

- Deferred: the old template's `--record` mode is not carried; port it as a setting if a bot
  needs it.
- Deferred: remove `install merge-pr` and the template in a later release.
- None in this repo for adoption: each bot moves by the README's steps, one pull request a
  person merges, after a release that contains the command.
