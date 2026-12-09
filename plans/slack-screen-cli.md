---
status: done
done: 2026-12-08
pr: 169
depends: [slack-post-screen]
specs:
  - specs/skills/opsbot-slack.md
---

# Plan: a screen template that calls the Claude CLI

## Scope

The reference screen command makes one Anthropic Messages API call with `ANTHROPIC_API_KEY`.
A bot that runs under its operator's Claude Code login has no API key. Two bots wrote the same
replacement by hand, identical but for their environment variable names, with identical tests.

In: a second reference command, `templates/screen/screen-cli`, with kit environment names; its
tests; the spec, SKILL.md and README saying which template fits which bot and what the CLI form
costs. Out: any change to `opsbot-slack post` or to the `screen` template.

## Implements

`specs/skills/opsbot-slack.md`: *Installs* (the new template) and *The screen* (the table of
the two templates and the CLI form's isolation and cost).

## Approach

1. Port the bots' command to an ES module beside `screen`: one `claude -p` in an empty
   temporary directory with `--tools ""`, `--setting-sources ""`, `--strict-mcp-config`,
   `--disable-slash-commands`, `--no-session-persistence`, `--output-format json`, a fixed
   `--system-prompt`, and `--json-schema` for the verdict; the draft on stdin.
2. Environment: `OPSBOT_SCREEN_CLAUDE`, `OPSBOT_SCREEN_MODEL` (default `haiku`),
   `OPSBOT_SCREEN_TIMEOUT_MS` (default 25000, under the kit's default `timeout_seconds` of 30;
   the bots used 50000 under their own 60 and 90).
3. Exit 2 for bad stdin or a missing CLI, 1 for every other failure; stdout empty on any failure.

## Validation

- [x] Each flag checked against `claude --help` of Claude Code 2.1.340.
- [x] One real call through the template (a draft quoting a rate, `external`, a policy naming
      rates): `block` with the rate as the passage, exit 0, in under 4 s.
- [x] `tests/slack-screen-cli.test.ts` against a stub CLI (no model call): pass, block, an
      answer only in `result`, five malformed or failed answers, a timeout, no CLI, four kinds of
      bad stdin (the CLI never runs), the isolation (empty and removed cwd, the flags, the draft
      on stdin and not in argv), and the model override. 17 tests.
- [x] `bun run type-check` and `bun run check` clean.

## Notes

- A bot with its own screen of this shape deletes it and its tests, copies `screen-cli` to the
  same path, and renames its `<BOT>_SCREEN_*` variables to `OPSBOT_SCREEN_*` where it set any.

## Follow-ups

None.
