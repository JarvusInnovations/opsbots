---
status: done
done: 2026-12-07
pr: 152
depends: [kit-pack-sections, pack-references]
specs:
  - specs/writing.md
  - specs/skills/opsbot-core.md
---

# Plan: the writing section without links; a section on mentions and attention

## Why

The writing section is an installed copy of `specs/writing.md`, and that spec links to
`persona.md` and `principles.md#…`. Those links resolve in the kit's `specs/`, but not at
`references/pack/10-writing.md` in the skill, and not in the cold-start pack file a bot reads.
A bot cannot open the kit's specs at all. The section also named one running bot, which a
public kit must not.

Bots also mention people in ways that cost those people: pulled into long threads they never
followed, mentioned for an FYI, or "mentioned" with a typed `@name` that notifies nobody. A
section in every pack sets the rule.

## Scope

In: the links in `specs/writing.md` and `10-writing.md` become plain words; the named bot is
dropped from the Slack paragraph; a new `18-attention.md`, canonical in `specs/skills/opsbot-core.md`
under *Mentions and attention*; tests that the writing section is the spec verbatim, that the
attention section is the spec verbatim and sorts after references and before the mode
sections, and that no pack section holds a relative Markdown link.

Out: what `opsbot-slack post` does with a mention (its own plan, `slack-mentions`).

## Implements

- `specs/writing.md`: no links.
- `specs/skills/opsbot-core.md`: *Mentions and attention*; the `cold-start` row.

## Validation

- [x] `10-writing.md` is `specs/writing.md` under its comment header, and neither has a link.
- [x] `18-attention.md` is the spec's quoted text under its comment header, rides every pack
      (strategist, dispatcher, memory off) after the references section and before the mode
      section.
- [x] No pack section has a Markdown link that is not `http(s):` or `mailto:` outside code.
- [x] `bun run type-check`, `bun run check`, `tests/record.test.ts` and `tests/coldstart.test.ts` pass.

## Notes

- The only other link syntax in the pack is inside code spans, which shows the syntax; the
  test strips code before looking.
- The cold-start test's numbering moved: delegation is now kit section 1.6.
- 41 tests across `record.test.ts` and `coldstart.test.ts` pass.

## Follow-ups
