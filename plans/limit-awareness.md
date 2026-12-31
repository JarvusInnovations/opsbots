---
status: done
done: 2026-12-31
depends: [watchdog-after-sleep]
pr: 253
specs:
  - specs/skills/opsbot-core.md
issues: [234]
---

# Plan: name a usage limit, a spend limit or an expired sign-in, and resume after the reset

## Scope

Issue 234. Sessions stopped at a usage limit, a spend limit or an expired sign-in, and the
watchdog paged "stopped" with "nothing outside the session shows why" while the cause and the
reset time were on the session's screen. As *What the session's screen says* in
`specs/skills/opsbot-core.md` now says:

- the runtime adapter reads the session's last screen lines (`read`; herdr's `pane read`);
- one table of known Claude Code messages classifies them: `usage-limit` (with its reset time
  when stated), `spend-limit`, `sign-in`, else `unknown-dialog` (today's behaviour);
- the watchdog's page names the cause, the line, the reset in the bot's timezone, what to do and
  since when; once per episode, again only when the kind changes;
- the outage record's kind is `plan-limit` or the new `sign-in` (existing kinds kept);
- the nudge holds off until a stated reset, then prompts once without paging, and tells the
  operator once if the session is still stopped `liveness.limit_recheck_minutes` (15) later;
  with "set to continue automatically" it only checks afterwards;
- `infra status`'s `runtime` line and the watchdog's own line show the cause.

## Implements

- `specs/skills/opsbot-core.md`: *What the session's screen says*; the files table
  (`.git/opsbot-limit`, the stop marker's second line), `liveness.limit_recheck_minutes`, the
  runtime's `read`, the `outage`, `watchdog`, `nudge` and `infra status` rows.

## Approach

- `src/opsbot-core/screen.ts`: the message table, `classifyScreen(text, {anchor, timezone})`,
  the reset-time parser (zone arithmetic through `Intl`), the episode file and the plain-words
  wording shared by the watchdog, the nudge and `infra status`.
- `runtime.ts`: `read(agent)` on the adapter; the fake takes a `screen` field.
- `liveness.ts`: the watchdog reads the screen at the stop decision; the told marker gains the
  kind; a kind change ends the open outage and records the new one from now. The nudge reads it
  before prompting and follows the five resume steps.
- `state.ts`: `sign-in` joins `OUTAGE_KINDS`; readers that list kinds are unchanged.
- Docs: operations (shared sign-ins, prompt hooks, other-organization sign-in, what each page
  means), troubleshooting, the core SKILL.md.

## Validation

- [x] Each message in the table has a captured-screen fixture that classifies to its kind, with
      the reset time where one is stated; the non-stopping limit messages do not match
- [x] Reset times: time only, weekday and time, month and day, day only, a stated zone, relative;
      a reset that has passed is not moved to the next day
- [x] The watchdog pages once per episode with the cause, the reset in the bot's timezone, the
      action and the start; a second run says already told
- [x] A kind change pages again and splits the outage by kind
- [x] The outage record carries `plan-limit` or `sign-in`; `outage record sign-in` works
- [x] An unknown dialog keeps today's message and a `stopped` outage
- [x] The nudge holds before the reset, prompts once after it with no page, and tells once when
      still stopped `limit_recheck_minutes` later
- [x] With `auto`, the nudge never prompts and tells once when the session did not continue
- [x] `infra status`'s `runtime` line names the cause
- [x] `bun run check`, type-check and the suite pass

## Risks / unknowns

- The message wordings come from sessions seen in the field, Anthropic's help pages and the
  installed Claude Code's own strings; a wording Claude Code changes later falls back to today's
  behaviour until a row is added.
- What herdr reports as the agent's status while the limit menu is open (`blocked` or `idle`) was
  not observed on a limited session; both paths are handled.

## Notes

Where each box is tested:
- The message table, reset times and the short cause: `tests/screen.test.ts` (every row's
  example; the field's wordings; the non-stopping limits; the newest line wins; a cancelled
  automatic continue; time only, weekday, month and day, day only, a stated zone, relative, a
  stated year, 24-hour and dotted p.m.).
- The watchdog's pages, once per episode, the kind change and the split outage, the unknown
  dialog, an old one-line marker, `--dry-run`; the nudge's hold, prompt once, still stopped,
  the automatic continue, the limit's dialog, a spend limit and a sign-in, an unreadable screen;
  `outage record sign-in`; the setting's validation: `tests/limits.test.ts`.
- `infra status`'s `runtime` line: `tests/setup.test.ts`, "infra status says whether the adapter
  finds the session".

Suite, on the replacement branch (from `develop` after #250): run file by file, since the
whole `bun test --timeout 30000` did not finish within 25 minutes on the shared machine
earlier: 55 files, 1 324 pass, 2 fail, both in `tests/record.test.ts` (two `record.recall`
cases at 6.4 s and 1.6 s under load), which passed 32 of 32 on its one rerun. The Google files
(issue 229) all passed this run. On the first branch, the same run had 2 Google flakes.

Choices within the spec:
- The herdr pane read is its own function (`herdrReadPane`), its exact command in a comment,
  so another reader of the pane can share it.
- A failed screen read keeps an open episode, so a flaky read never pages a new cause.
- A reset is read against the start of the silence, not the time of the read, so a reset that
  passed while nobody looked is not moved to the next day.
- The nudge's cooldown holds a prompt, never the check on an episode, so a still-stopped session
  is told `limit_recheck_minutes` after the prompt rather than after the cooldown.
- Message wordings: the field's own, Anthropic's help page on error messages, and strings in the
  installed Claude Code (2.1.358). Not seen live: the exact separator before `resets` in every
  form, "OAuth token has expired", "Invalid API key", the team's shared limits.
- The sleep timer does not read the screen; a wake it types during a limit is told as before.

## Follow-ups

- None tracked. A new wording is one row in `MESSAGES` and one fixture.
