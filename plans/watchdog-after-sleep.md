---
status: done
done: 2026-12-16
pr: 223
depends: [sleep-and-wake]
specs:
  - specs/skills/opsbot-core.md
---

# Plan: the watchdog after a sleep, and a failed input told on its second failure

## Scope

Issue 220. With `sleep` on, the watchdog paged the operator "stopped since <the last cycle
before the sleep>" minutes after the sleep tick woke the bot, while it was awake and running
its first cycle, and recorded the time asleep as an outage. And a single failed read of one
check input was raised to the operator as urgent.

The watchdog, as *The watchdog* in `specs/skills/opsbot-core.md` now says:

- silence counts from the later of the last cycle and the last wake from sleep
  (`.git/opsbot-woke`, written by the `cycle begin` that ends a sleep; the log's `wake` line
  when the file is missing);
- a cycle that holds the checkout is alive, by the nudge's own lock judgment;
- a session that is mid-turn is alive up to `liveness.working_minutes` (default 180); past it
  the watchdog says `working · working for N minutes without a cycle` and tells the operator
  once, as a note (`OPSBOT_ESCALATE_LEVEL=note`), recording no outage;
- a stop records its outage from the start of the silence: after a wake, from the wake.

A failed input (*A failed input*): each `failed` entry of the check carries `tell`, `yes` once
the input has failed `check.tell_after` checks in a row (default 2), else `not yet`. The core's
own entries are always `yes`. The skill, the rule card template and the docs say to tell the
operator only about `yes`.

## Approach

- `cycle begin`: write `.git/opsbot-woke` before `clearSleep`.
- `watchdog`: the later of `lastCycleTime` and the wake; past the limit, `judgeLock` held →
  alive; runtime `working` with an open turn in the session log (`sessionIdle`, which now
  returns the turn's start) → alive or working; else stopped as before, `started` = the start
  of the silence.
- `escalate()` passes `OPSBOT_ESCALATE_LEVEL`.
- Settings: `liveness.working_minutes` (180, or `watchdog_minutes` when longer; set, not shorter), `check.tell_after`
  (2, at least 1).
- `check`: on a degraded check, each failure's run from the cycle log, and its `tell`.
- Docs: operations, troubleshooting, the core SKILL.md, the rule card template, the manual setup.

## Validation

- [x] Wake, then the watchdog before the first cycle logs: alive, counting from the wake
- [x] A cycle holds the checkout past the limit: alive; an abandoned hold does not count
- [x] Mid-turn within `working_minutes`: alive; past it: `working`, told once as a note, no outage
- [x] A real stop after a wake pages once the full limit passes from the wake, not before
- [x] The outage record after a wake starts at the wake
- [x] A single failed read says `tell: not yet`; the second in a row says `tell: yes`; a fast
      check that did not run the input does not end the run; a clean check does
- [x] Settings validate the two new keys
- [x] `bun run check`, type-check and the full suite pass

## Notes

Where each box is tested:
- Wake, then the watchdog before the first cycle logs; a real stop after a wake; the outage
  from the wake: `tests/sleep.test.ts`, "the watchdog after a wake (issue 220)". A heartbeat
  script runs the real watchdog in the middle of the first cycle after an eight-hour sleep (the
  sleep file gone, the lock held, no check of the cycle logged): alive at 1, 15 and 35 minutes
  (the last with `.git/opsbot-woke` removed, so the log's wake line is read), and at 60 minutes,
  with the cycle's hold abandoned (`lock_max_minutes: 30`), a stop paged once and recorded from
  the wake. A second test checks the file `cycle begin` writes.
- Held and abandoned locks; mid-turn within and past the limit, the note's level, no outage, and
  a page once the turn ends with no cycle; a `working` the log cannot confirm; the settings:
  `tests/liveness.test.ts`, "watchdog: a held lock and a turn in progress (issue 220)".
- A failed input: `tests/check.test.ts`, "a failed input: told on its second failure in a row
  (issue 220)": not yet, yes, yes, a clean check, not yet again; `tell_after: 1`; the core's
  own failures; the run over fast checks, a failed begin hook, a finish and a quiet full check;
  the settings.

Choices within the spec:
- The long turn is a note, not a page, and records no outage: a session mid-turn is working,
  usually on the operator's own request. `escalate.d/` scripts get `OPSBOT_ESCALATE_LEVEL`
  (`urgent` or `note`); the shipped Slack, WhatsApp and Discord scripts ignore it and send both
  alike, so the wording says which it is. No setting turns the note into a page.
- `working_minutes` counts the same silence as `watchdog_minutes` (from the later of the last
  cycle and the wake), not the turn's own start, which the session log gives only as the last
  assistant entry.
- Silence after a wake counts from when `cycle begin` ended the sleep (`.git/opsbot-woke`'s
  `at`), which is never earlier than the typed wake. An unanswered typed wake is still the sleep
  timer's to report, as before.
- A failed begin hook (`cycle.d/begin/`) stops the cycle before the check, so it prints no
  `tell`; its line is passed over when counting a stream's run.
- Only the core bundle is rebuilt; the other bundles' only difference would be their version
  string.

## Follow-ups
