---
status: in-progress
depends: [watchdog-after-sleep]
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

- [ ] Each message in the table has a captured-screen fixture that classifies to its kind, with
      the reset time where one is stated; the non-stopping limit messages do not match
- [ ] Reset times: time only, weekday and time, month and day, day only, a stated zone, relative;
      a reset that has passed is not moved to the next day
- [ ] The watchdog pages once per episode with the cause, the reset in the bot's timezone, the
      action and the start; a second run says already told
- [ ] A kind change pages again and splits the outage by kind
- [ ] The outage record carries `plan-limit` or `sign-in`; `outage record sign-in` works
- [ ] An unknown dialog keeps today's message and a `stopped` outage
- [ ] The nudge holds before the reset, prompts once after it with no page, and tells once when
      still stopped `limit_recheck_minutes` later
- [ ] With `auto`, the nudge never prompts and tells once when the session did not continue
- [ ] `infra status`'s `runtime` line names the cause
- [ ] `bun run check`, type-check and the suite pass

## Risks / unknowns

- The message wordings come from sessions seen in the field, Anthropic's help pages and the
  installed Claude Code's own strings; a wording Claude Code changes later falls back to today's
  behaviour until a row is added.
- What herdr reports as the agent's status while the limit menu is open (`blocked` or `idle`) was
  not observed on a limited session; both paths are handled.

## Notes

## Follow-ups
