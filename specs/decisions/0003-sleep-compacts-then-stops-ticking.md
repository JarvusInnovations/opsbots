---
status: accepted
date: 2026-11-11
supersedes: []
superseded_by:
governs:
  - specs/skills/opsbot-core.md#sleep
---

# 0003: A quiet bot compacts and then stops ticking

## Question
What should a loop that is finding nothing do to cut its cost: keep ticking, compact, stop
ticking, or both? This record was written after the fact from the cited sources:
`plans/sleep-and-wake.md` (its *Why* table) and the body of PR #75.

## Constraints
- A replay of two bots' session logs under each rule (compact after 60 quiet minutes, make no
  call until something happens). The no-sleep model matched each bot's real usage within 5%.
- On the dispatcher, 63 of 2,300 cycles in 40 days found anything.
- The replay could not measure whether more compactions make the work worse.

## Options

### A: Keep ticking (no change)
- **Buys:** no new mechanism; the context is never compacted on a timer.
- **Costs:** the full daily cost: 6.7M, 3.6M and 21.8M input-token equivalents for the three
  replayed cases.

### B: Compact only
- **Buys:** cost down to 45%, 76% and 48% of today.
- **Costs:** every quiet tick still re-reads the context.

### C: Sleep only
- **Buys:** cost down to 51%, 49% and 89% of today.
- **Costs:** for a large-context bot, waking a large context cold costs nearly what the skipped
  ticks did, so it saves little.

### D: Compact and sleep
- **Buys:** cost down to 23%, 36% and 43% of today; the dispatcher would have slept 88% of the
  time.
- **Costs:** more compactions a day (the dispatcher from 0.4 to 1.3, the strategist from 0.6 to
  3.5), whose effect on the work is unmeasured. Needs an outside timer to compact and to wake.

## Choice
D, compact and sleep, off unless `sleep` is set. It was the cheapest rule in every replayed case.

- A lost on cost.
- B lost because quiet ticks still re-read the context.
- C lost because for the large-context bot the saving is the compaction.

## Revisit if
- A trial shows the extra compactions make the work worse.
- The cost of a cold wake or of a quiet tick changes enough to reorder the table.
