---
status: done
done: 2026-12-08
pr: 162
depends: [pack-attention]
specs:
  - specs/skills/opsbot-core.md
---

# Plan: a pack section on promised times

## Why

A bot that tells a person its work will be done "by 5 p.m." has guessed at its own duration,
and an agent's guess at that is nearly always far too long. The person plans around the time,
or waits for nothing. The writing section already says not to estimate; a bot still does it
when it answers a request, because nothing in the pack says what to say instead or when a time
is fair to give.

## Scope

In: a new kit section, `19-promised-times.md`, canonical in `specs/skills/opsbot-core.md` under
*Promised times*, riding every cold-start pack right after the attention section; the
`cold-start` row, the command summary and the SKILL.md list of sections name it; the
`promises` template's `due` field says where a due date may come from. Tests that the section is
the spec verbatim, sorts right after the attention section and before the mode sections, and
rides every pack.

Out: any check that a bot's outgoing post holds a made-up time. That would be a screen policy,
not a pack section.

## Implements

- `specs/skills/opsbot-core.md`: *Promised times*; the `cold-start` row; the `promises`
  template's `due`.

## Validation

- [x] `19-promised-times.md` is the spec's quoted text under its comment header.
- [x] It sorts right after `18-attention.md`, before the delegation and mode sections, and
      rides the strategist, dispatcher and memory-off packs.
- [x] The cold-start numbering test names it kit section 1.6; delegation is now 1.7.
- [x] No example phrase in the kit's SKILL.md files, templates or specs has a bot giving a
      person a time for its own work. The only near miss was the `promises` template's `due`,
      which now says it is a date set outside the bot or the day it said it would look again.
- [x] `bun run type-check`, `bun run check`, `tests/record.test.ts` and
      `tests/coldstart.test.ts` pass.

## Notes

- The writing section's line "Never estimate how long your own work will take" stays; this
  section says what to say instead and when a time is fair.

## Follow-ups
