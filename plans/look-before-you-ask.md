---
status: done
done: 2026-12-16
pr: 216
depends: [unit-path-gate, pack-promised-times]
specs:
  - specs/skills/opsbot-core.md
  - specs/skills/opsbot-host.md
issues: [214]
---

# Plan: look before you ask, and agent-recall-axi as a requirement

## Why

When a person refers to something as if the bot knows it and it does not (a name, a decision,
a thread it joins part-way), bots went looking unevenly, and a new bot had no instruction to.
The maintainer's decision (#214): the short form is ring 0, in the `CLAUDE.md` `init` writes,
as part of a section on how things get into and out of the session's context; the steps, the
signals and the limits are a pack section; and `agent-recall-axi`, the tool step 2 relies on,
becomes a hard requirement rather than an optional tool.

## Scope

In: `templates/claude/context.md` and `init` writing and naming it; the pack section
`17-look-before-you-ask.md`, canonical in the core spec; the step-4 commands in each chat
skill's SKILL.md; `bootstrap` installing `agent-recall-axi` and its hook whatever `--tools`
says; `opsbot-host status` marking it required, with a hook row; `start` refusing without it
on the session's and the units' `PATH`; a refusal in `settings validate`, as for `gitsheets-axi`; the docs (README,
getting-started, manual-setup, troubleshooting, operations' update steps).

Out: no line on the rule-card template (the maintainer placed ring 0 in `CLAUDE.md`).

## Implements

- `specs/skills/opsbot-core.md`: *What is in your context* under *Scaffolding a bot*; the
  `CLAUDE.md` row of `init`; the `Installs` list; *Look before you ask*; the attention and
  promised-times ordinals; the `cold-start` row; the `start` row; the `settings validate` refusal.
- `specs/skills/opsbot-host.md`: the `bootstrap` and `status` rows; the *Rules* entry.

## Approach

1. Template `claude/context.md`; `init`'s `CLAUDE_SECTIONS` gains it between the two others.
2. `references/pack/17-look-before-you-ask.md`: the spec's text under a one-line comment.
3. Chat SKILL.md text: Slack (`slack-axi read`, `thread`; search needs a user token, so a
   bot has none), Discord (`opsbot-discord read`; no search for a bot), WhatsApp
   (`whatsapp-axi chats`, `read --before`; no search), Google (`gws-axi chat search`,
   `chat messages --thread`, `gmail search`).
4. `bootstrap.sh`: `agent-recall-axi` added to the tool list when missing; the hook step
   unconditional.
5. `status.ts`: the row says required; a `recall hook` row.
6. `start.ts`: resolve `agent-recall-axi` on `process.env.PATH` and on `unitPathValue(s)`
   with `resolveOn` from `unitpath.ts`; refuse (exit 2) before the dry-run return.
7. Tests: the template and init, the pack section verbatim and in order, the bootstrap dry
   runs, the status rows, the start refusal on each `PATH`; `makeBot` gives every fixture a
   stub `agent-recall-axi` at the end of its `PATH` and its login `PATH`.

## Validation

- [x] `init` writes the three sections in order; an existing `CLAUDE.md` without the new
      heading is skipped naming `templates/claude/context.md`; the template holds the decision's
      line word for word.
- [x] `17-look-before-you-ask.md` is the spec's text under its comment header, sorts between the
      references and attention sections, and rides every pack.
- [x] `bootstrap --dry-run --tools none` plans `agent-recall-axi` and its hook.
- [x] `opsbot-host status` without `agent-recall-axi` exits 1 with a required row and its fix.
- [x] `start` and `start --dry-run` refuse (exit 2) when the tool is missing from the session's
      `PATH` and when it is missing from the units' `PATH`, naming which; existing `start` tests
      pass through the fixture stub.
- [x] `settings validate` without `agent-recall-axi` on its `PATH` names it as a problem.
- [x] `bun run check`, `bun run type-check`, full `bun test`.
- [x] The rebuilt bundles and SKILL.md are their own commit, from `bun install --frozen-lockfile`.

## Risks / unknowns

- **Slack search under a bot token.** Slack's search API takes only a user token, so the Slack
  skill says a bot has no search; checked against the API's scope, not on a live workspace.
- **Google Chat search scopes.** `gws-axi chat search` may need a scope the bot's sign-in lacks.

## Notes

- Ring 0 is `CLAUDE.md`, by the maintainer's placement after the issue comment: the rule-card
  template is unchanged, and no template text was folded, since none repeated the new section.
- `settings validate` refuses a missing `agent-recall-axi`, as it already refuses a missing
  `gitsheets-axi`, rather than only noting it (the plan was amended before the build).
- Full suite: 1158 pass, 2 skip, 1 fail of 1161; the failure (`google-meet.test.ts`, a fake
  server seeing stray requests while another checkout's suite ran on the host) passed on one
  rerun of that file (16/16). The seven files that call `start`, run with no real
  `agent-recall-axi` on `PATH`: 138 pass, 0 fail.
- Slack search under a bot token and the Google Chat search scope are taken from the APIs'
  documentation and the tools' help, not tried on live accounts.

## Follow-ups

None.
