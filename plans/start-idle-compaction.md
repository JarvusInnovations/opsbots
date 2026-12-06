---
status: done
done: 2026-12-06
pr: 151
depends: [start-command, start-resumes-loop-session, session-drift, port-maint-0.16]
specs:
  - specs/skills/opsbot-core.md
  - specs/permissions.md
---

# Plan: start turns idle compaction off; the session is named bot:<name>

## Why

Claude Code compacts a long conversation that has sat idle for about an hour (idle
compaction, on by default since 2.1.290). A bot idles by design, between cycles and asleep,
and already has its own compaction window and its own sleep. Idle compaction summarizes the
bot's context at times nobody chose, so it must never be on for a bot.

The main session is named after the bot (`name`), which looks like any session in a person's
picker and in peer lists. `bot:<name>` makes it stand out.

## Scope

In: `start` passes `idleCompaction: false` in its `--settings` object and a mark,
`OPSBOT_IDLE_COMPACTION=off`, in that object's `env` and the process environment; `settings
validate` refuses a `.claude/settings.json` that sets `idleCompaction` to anything but `false`;
session drift names a running session without the mark; `loop.session_name` defaults to
`bot:<name>` and accepts a colon; spec, SKILL.md, tests.

Out: `.claude/settings.local.json` and user settings (the `--settings` flag outranks both, so
`start` wins there anyway); a status command for a running session's settings (the kit has no
`doctor`; session drift at `cycle begin` is the one place that reports what a running session
has).

## Implements

- `specs/skills/opsbot-core.md`: `loop.session_name`, the `settings validate` paragraph,
  *Session drift*, the `start` row.
- `specs/permissions.md`: what a bot's `.claude/settings.json` carries.

## The control

The settings key `idleCompaction` (Boolean, any settings file, default `true`; `false` turns
idle compaction off; the key needs Claude Code 2.1.290 or later). Evidence: the settings
reference at code.claude.com/docs/en/settings-reference (`idleCompaction`), the installed CLI
2.1.332, whose settings schema describes it ("Set to false to stop Claude Code from compacting
a long conversation while the session is idle. Defaults to true.") and whose idle and sleep
compactors both return `idle_compaction_off` when it is false, and the notice it prints after
an idle compaction (`turn off with "idleCompaction": false in settings.json`). There is no
environment variable for idle compaction alone: `CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS` only moves
its threshold, and `DISABLE_AUTO_COMPACT` turns all auto-compaction off, which a bot must keep.

## Validation

- [x] `start --dry-run` shows `idleCompaction: false` and `OPSBOT_IDLE_COMPACTION: off` in the
      one `--settings` object.
- [x] `settings validate` refuses `idleCompaction` `true`, `"true"` or `1` in
      `.claude/settings.json` and accepts `false` or no key.
- [x] `cycle begin` in a session without the mark prints an idle compaction drift line once.
- [x] `start` passes `--name bot:<name>` and `--resume bot:<name>` with nothing recorded; an
      explicit `loop.session_name` wins; a recorded session id still wins over any name.
- [x] `bun run type-check`, `bun run check` and the start, drift, cli and memory test files pass.

## Notes

- The kit has no `doctor`; session drift at `cycle begin` is where a running session's settings
  are reported, so the idle compaction line goes there.
- Herdr finds the pane by `runtime.agent`, never by the session name. The peer-session reader
  skips the bot's own sessions by its name as a substring of the title, so `bot:<name>` still
  matches.
- 51 tests across the setup, drift, cli and memory files pass.

## Follow-ups
