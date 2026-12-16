---
status: done
done: 2026-12-15
pr: 209
depends: [skills-and-specs]
specs:
  - specs/skills/opsbot-core.md
  - specs/skills/opsbot-slack.md
  - specs/skills/opsbot-google.md
  - specs/skills/opsbot-github.md
  - specs/skills/opsbot-discord.md
  - specs/skills/opsbot-whatsapp.md
  - specs/skills/opsbot-host.md
---

# Plan: The kit's own specs against its skills

## Scope

The audit in PR #207 compared each `specs/skills/*.md` with its skill's `SKILL.md` and README,
by the rule the kit released in v0.31.0 (*Skills and specs* in `specs/architecture.md`): a
skill is the only home of a procedure's steps; a spec holds what stays constant and links to
the skill; a spec that is the contract for code keeps that contract in full. It found copies
that already disagree, a few passages of procedure that live only in a spec, and long
restatements of contract in the skills. This plan cleans them in the audit's order.

In:

- Every disagreement the audit lists between a spec, its `SKILL.md` and its README: the right
  text found by reading the code and its tests, the wrong text fixed. Where the code itself
  looks wrong, it is reported, not changed.
- Procedure that sits only in a spec moves to the skill's `SKILL.md` or README, leaving a
  one-line pointer: core *Moving an existing bot* (worktrees) and *What a bridge hook did*;
  github *Rules (SKILL.md)* and *Adoption*; host's root steps; slack's upgrade notes.
- A link to its skill at the top of each spec.
- The contract restated in the skills: reviewed, and trimmed only where a pointer serves the
  reader as well. A bot reads `SKILL.md`, not the spec.

Out:

- Any change to code. A spec that disagrees with the code is brought to the code; code that
  looks wrong is reported in the PR.
- The pack sections quoted verbatim in `specs/skills/opsbot-core.md` (tests read them).
- A `mothership` spec (a follow-up of #207, its own change).
- The passages another change is editing at the same time: `infra install`'s `PATH` handling
  in `src/opsbot-core`, the infra rows of `specs/skills/opsbot-core.md`, `docs/troubleshooting.md`.

## Implements

- `specs/skills/opsbot-core.md`: the `monitor.d/` contract, *The live wake* and *Sleep* name
  `wake backstop`; *A fast cycle*'s `fast` field; *Recalls in code*' example, `filter` row and
  refusal; *Worktrees* and *The checkout and its remote* point at the skill.
- `specs/skills/opsbot-slack.md`, `opsbot-whatsapp.md`, `opsbot-google.md`: the listeners wake
  through `wake backstop`; `ack_timeout_minutes` is the wait for the seen key.
- `specs/skills/opsbot-slack.md`: `classify` is step 3; `post` exits 7; the seen file.
- `specs/skills/opsbot-discord.md`: `empty_content` and `content_note`; the README's place.
- `specs/skills/opsbot-github.md`, `opsbot-host.md`: procedure moved to the skill.

## Approach

1. This plan.
2. Disagreements, one commit: each spec, `SKILL.md` or README line checked against the code
   and tests and the wrong one fixed.
3. Procedure moved to the skills, one commit, with the spec's pointer.
4. The skill link at the top of each spec, one commit.
5. The restatements reviewed; what was kept and why goes in the PR body.
6. `bun run check`, `bun run type-check`, the full suite.

## Validation

- [x] Every disagreement the audit names is fixed in the text, or reported where the code is
      the wrong one, with its evidence in the PR body.
- [x] Every moved passage has a row in the PR body's coverage table (passage, from, to), and
      its old place is a one-line pointer.
- [x] Each `specs/skills/opsbot-*.md` links to its skill at the top.
- [x] The verbatim pack tests (`tests/record.test.ts`, `tests/worktrees.test.ts`) and the
      documented-allow-rule test (`tests/github-merge-command.test.ts`) pass.
- [x] `bun run check`, `bun run type-check`, `bun test` pass.

## Risks / unknowns

- **A pointer a bot cannot follow.** A bot loads `SKILL.md`; moving a rule out of it would
  hide it. So procedure only moves *into* skills here, and skill text is removed only where it
  copies a spec table that the bot has no use for at hand.

## Notes

- 2026-12-15: 20 fixes for the audit's 18 disagreements; 56 spec lines of procedure moved or
  reduced to pointers; no restatement removed from a skill (reasons in PR #209). One piece of code
  looks wrong: the slack reader's `logs/intake/seen` fallback.

## Follow-ups

- Rewrite the skills' restatements of contract around what the bot does with each, so a
  pointer can replace the copy without hiding anything from the bot.
- Drop the slack reader's `logs/intake/seen` fallback.
- A `mothership` spec.
