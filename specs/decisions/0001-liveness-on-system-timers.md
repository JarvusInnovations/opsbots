---
status: accepted
date: 2026-10-21
supersedes: []
superseded_by:
governs:
  - specs/architecture.md#staying-alive
  - specs/skills/opsbot-core.md
---

# 0001: Keep the loop alive with system timers, not from inside the session

## Question
What keeps a bot's loop running and restarts it when it stops: something inside the agent
session, or timers outside it? This record was written after the fact from the cited sources:
the *Divergences resolved* table in `specs/architecture.md` (added with PR #2) and its
*Staying alive* section.

## Constraints
- The kit was extracted from two running bots that had solved this two different ways.
- About 100 hours of bot time had been lost to loops that re-armed themselves.

## Options

### A: In-session cron or monitor (the campaign bot's way)
- **Buys:** not recorded in the sources.
- **Costs:** a loop that re-arms itself can stop, or spin, with nothing outside it to notice.
  This is where the ~100 lost hours came from.

### B: System watchdog and nudge (the support-desk bot's way)
- **Buys:** liveness survives the session. A timer outside the model notices a quiet loop,
  escalates, records the outage and re-issues the loop prompt.
- **Costs:** units to install per bot, and the session must be addressable (a named agent in a
  multiplexer) for the nudge to reach it.

## Choice
B, system timers. The architecture table gives the reason in one line: "~100 hours lost to
loops that re-armed themselves."

- A lost because a schedule kept inside the session failed in practice and cost those hours.

Consequences the spec records: the runtime adapter and a named agent became requirements, and
the later fast wake kept a bounded session monitor only as a live wake in front of the nudge,
which stays the backstop.

## Revisit if
- The agent runtime offers a schedule that lives outside the session and survives it, so a
  timer the kit installs adds nothing.
