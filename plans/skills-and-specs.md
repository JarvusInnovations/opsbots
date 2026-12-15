---
status: done
done: 2026-12-15
pr: 207
depends: []
specs:
  - specs/architecture.md
  - specs/principles.md
  - specs/skills/opsbot-core.md
---

# Plan: How skills and specs divide the work

## Scope

The operators settled, for the fleet, how a bot's skills and specs divide the work: one
concise skill per recurring workflow, the only home of its steps and gates; a spec about a
skill holds only what stays constant and links to it; `SKILL.md` tells the workflow end to end
and loads each reference at the step that needs it; gates stay in `SKILL.md`; a project's own
repo describes the project, the bot's skill says how the bot works on it; "not defined" where
the rules run out. Bots kept workflow steps in routine bodies, memory notes and specs at once,
and the kit taught part of that: its routine template put the steps in the body, and its memory
pack section sent a standing instruction to "the rule card or a protocol".

In:

- The rules in `specs/architecture.md` (*Skills and specs*, next to *The composition*, the
  home for what a bot's repo holds), the ring table in `principles.md` pointing at them.
- Their short form as the first bullet of the pack's *Changing yourself* section, verbatim in
  `specs/skills/opsbot-core.md`.
- Routines: a definition names its skill and holds no steps. The spec's *Routines*, the
  routines pack section, the example template, `SKILL.md`, the `opsbot.json` template comment
  and the `routines view` help.
- Memory: a standing rule about a workflow folds into that workflow's skill (pack section and
  `references/memory-review.md`).
- `init`: the `CLAUDE.md` it writes gains a *Skills and specs* section (two or three lines),
  and an existing `CLAUDE.md` without it is named in the skip. A short skill template
  (`templates/skill/`) and a matching spec template (`templates/specs/skill.md`), documented
  in `docs/`.

Out:

- Cleaning the kit's own `specs/skills/*.md` of repeated steps. This PR reports where they
  repeat their skills, and in what order to clean them, in its body; each cleanup is its own
  change.
- Changing any running bot's repo: each bot is cleaned up in its own mothership, by the steps
  the PR body gives.
- A guard in code for "a routine names a skill". The rule rides the pack and the template;
  `routines validate` does not parse prose.

## Implements

- `specs/architecture.md`: *Skills and specs*; the routine line in *Cold start and compaction*.
- `specs/principles.md`: rings 2 and 4 point at the rules.
- `specs/skills/opsbot-core.md`: *Installs* (the new templates), the bot's-files table row for
  `routines/`, *Scaffolding a bot* (the `CLAUDE.md` row and *A bot's own skills and specs*),
  *Auto memory* (fold a workflow rule into its skill), *Changing yourself* (the new bullet),
  *Routines* (the body names the skill; changes to how the work is done go in the skill).

## Approach

1. Spec commit, then this plan.
2. Pack: `24-changing-yourself.md` gains the bullet, verbatim from the spec (the existing test
   holds it); `45-routines.md` says to load the skill the definition names; `50-memory.md` and
   `references/memory-review.md` fold a workflow rule into its skill.
3. Routine template rewritten to name a skill; skill and spec templates added; CLAUDE.md
   template added and written by `init` after *Routine operations*.
4. `SKILL.md` prose and the generated help; rebuilt bundle and `SKILL.md` as their own commit.
5. Docs: `capabilities.md`, `getting-started.md`, `governance.md`.
6. Tests: `init` writes and names the new section; the templates have the parts the spec
   lists; the routine template names a skill and holds no step list.

## Validation

- [x] `24-changing-yourself.md` matches the spec's quoted block (existing verbatim test).
- [x] `init` writes `## Skills and specs` into a new `CLAUDE.md`; an existing one without it is
      named with the template's path.
- [x] The skill template has frontmatter with `name` and `description`, a step that says when to
      load its reference, a *Gates* section and a *Not defined* section; the spec template links
      to the skill and has no steps section.
- [x] The routine template validates, is not due on arrival, names a skill and lists no steps.
- [x] The kit's pack sections grow by the new bullet and a few words only; the byte counts
      before and after are in the PR. (No ceiling test: the spec sets no budget for kit
      sections, and a number in a test that the spec does not hold would be drift.)
- [x] `bun run check`, `bun run type-check`, `bun test` pass.

## Risks / unknowns

- **Pack size.** Every kit section is whole and outside the wake budget, so each byte rides
  every start. The bullet extends an existing section rather than adding one, and the routines
  and memory sections change by a few words.

## Notes

- 2026-12-15: the kit sections went from 31 488 to 32 313 bytes (+825, almost all the new
  bullet).
- The rebuilt host, discord and github merge bundles changed only in their version stamp and
  were left out, as in earlier build commits.
- The kit's own specs were audited against its skills; the findings and cleanup order are in
  the PR body, not fixed here.

## Follow-ups

- Clean the kit's own `specs/skills/*.md` in the order the PR gives: first the stale wake
  lines, then the two core examples that contradict code, then the github and host
  duplicates. Last, the SKILL restatements of contract.
- A `mothership` spec.
