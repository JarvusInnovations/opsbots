---
status: in-progress
depends: [start-command, loop-modes, sleep-and-wake, sleep-operator-wake, monitor-schedule]
specs:
  - specs/skills/opsbot-core.md
---

# Plan: a standard loop prompt

## Why

Every bot hand-writes `loop.prompt`, and they drift apart: some lack the operator's keyword for
automated prompts, one starts with `/loop` where it should not, and the path to the core
differs. The prompt is the kit's to write.

## Scope

In: `loop.prompt` becomes optional. Unset, the kit builds
`<display_name> cycle[ (<loop.prompt_suffix>)]. Follow the opsbot-core skill: start with
\`<core> cycle begin\`.`,`/loop `-prefixed with`loop.schedule: "self"` and plain with
`"monitor"`. New optional`display_name` (default `name`) and`loop.prompt_suffix`.`loop` itself
is optional. An explicit `loop.prompt` wins; `settings validate` adds a note when it differs.
`start`, the nudge and the sleep timer type the built prompt (they read`settings.loop.prompt`);
the cold-start readers (agent-recall-axi and the kit's fallback) and the sleep timer's
operator test exclude it with and without its`/loop `. Spec, SKILL.md, the template, tests.

Out: rewriting bots' committed prompts (each operator removes `loop.prompt` when ready; the
note says so).

## Implements

- `specs/skills/opsbot-core.md`: `display_name`, `loop.prompt`, `loop.prompt_suffix`, the
  required keys.

## The core's path

The prompt names the core relative to the repo root, since the session runs there: the running
shim's path when it is inside the bot's repo, else `.agents/skills/opsbot-core/scripts/opsbot-core`,
where `npx skills` installs it. Every process that builds the prompt (the session, the nudge and
sleep timers) runs the same installed core, so they build the same text.

## Validation

- [ ] Unset `loop.prompt`: the standard prompt, `/loop`-prefixed for `self`, plain for
      `monitor`; `display_name` and `loop.prompt_suffix` appear as specified; `loop` may be
      omitted.
- [ ] An explicit prompt wins; the monitor slash rule still refuses; `settings validate` notes a
      differing explicit prompt and passes.
- [ ] `start --dry-run` and the nudge type the built prompt.
- [ ] The operator's words (sleep's test, the kit's reader, the cold-start pack) exclude the
      built prompt in both forms and keep a real message.
- [ ] `bun run type-check`, `bun run check` and the affected test files pass.

## Notes

## Follow-ups
