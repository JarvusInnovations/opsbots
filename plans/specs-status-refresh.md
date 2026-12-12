---
status: done
done: 2026-12-12
pr: 199
depends: []
specs:
  - specs/README.md
  - specs/permissions.md
  - specs/behaviors/log-branch.md
---

# Plan: the specs' status table says what is true, and `permissions render` says planned

## Scope

Two items from the first-run walk of the README (PR #188): `specs/README.md`'s status table was
dated October 2026, left out the Google and WhatsApp specs, listed `writing.md`, `persona.md`
and `permissions.md` as loose bullets under the table, and named `mothership.md` as `TK`
although no such file exists (item 13); and `specs/permissions.md` described
`opsbot-core permissions render` as if it ran, while its plan is still `planned` (item 9).

In: the table refreshed (date, every spec file, a state column, the mothership's missing spec
said plainly); the render's sentence marked planned with what is open; the log-branch spec's
banner, which said "planned" for three done plans; a dated note on
`plans/permissions-render.md`. Out: building the render (below), and any Discord row (another
change adds the Discord skill and its spec).

## Implements

- `specs/README.md`, *Status*.
- `specs/permissions.md`, *What the operator applies once per host*.
- `specs/behaviors/log-branch.md`, the banner.

## Approach

Build `permissions render` now, or mark it planned? Marked planned, because the plan is not
small and clear from the spec: the spec says the block is rendered from "organization, trusted
repo, the bot's accounts and surfaces, host containment, sensitive data and its audiences", and
`opsbot.json` holds no organization, sensitive data or audiences, so the render's inputs are not
specified; and the plan's first validation compares against a running bot's hand-written block,
which a public repo cannot hold. Building it would mean inventing that design here.

## Validation

- [x] Every file under `specs/` has a row; no row names a file that does not exist.
- [x] Each row's state agrees with `plans/`: the only `planned` plan is `permissions-render`,
      and only `permissions.md` says planned.
- [x] Nothing in the README, docs, help or SKILL.md claims `permissions render` runs.
- [x] `bun run check`, `bun run type-check` and the full `bun test` pass (no code changed).

## Notes

- Rebased twice over #192 (Discord) and #195 (the merge command); the table keeps #192's Discord
  row and follows #195's wording for GitHub and permissions.
- Full suite: 1091 pass, 2 skip, 1 fail (the gmail-push backstop race, which also failed once on
  rerun and passed on the second; this change touches no code).

## Follow-ups

- None.
