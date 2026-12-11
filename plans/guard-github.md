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

# Plan: `.github/` waits for a person too

## Why

`bots-evolve-themselves` narrowed the person-merged paths to `bin/` and
`.claude/settings*.json` and dropped `.github/` from the merge script's default guard. The
operators then added: "ok yeah lets guard .github/ too". `.github/` holds the checks a bot's own
merge depends on, so a bot must not be able to rewrite its own test gate.

## Scope

In: `.github/` named as the third person-merged path in `permissions.md`, the *Changing
yourself* spec section and its pack file (verbatim), the merge script's spec, SKILL.md and
README; the template's and installer's default `GUARD` refusing `.github/*` in every repo again;
the tests.

Out: bots' installed `bin/merge-pr` copies, each changed in its own repo by a person.

## Steps

1. [x] **Spec.** `permissions.md`, `opsbot-core.md` *Changing yourself*, `opsbot-github.md`
   guarded-path rule: three paths, with the reason.
2. [x] **Pack.** `24-changing-yourself.md`, verbatim from the spec.
3. [x] **merge-pr.** Template and `install merge-pr` default
   `GUARD=('.github/*' '.claude/settings*.json' '*/.claude/settings*.json')`, `GUARD_SELF=('bin/*')`.
4. [x] **Tests.** A `.github/` change is refused; the happy path no longer carries a workflow
   file; the installed scope and the pack text match.

## Validation

- [x] `bun run type-check`: clean.
- [x] `bun run check`: every built file up to date.
- [x] `tests/github-merge.test.ts`, `tests/record.test.ts`, `tests/routines.test.ts`,
  `tests/coldstart.test.ts`: 95 pass, 0 fail.
