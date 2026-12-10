---
status: done
done: 2026-12-09
depends: [console-and-record, opsbot-github]
specs:
  - specs/skills/opsbot-core.md
  - specs/skills/opsbot-github.md
pr: TBD
---

# Two timing tests that raced the clock; an ask is raised once

## Scope

1. **Issue #178's second and third flakes.** Two tests failed once on a shared runner and passed
   on a re-run of the same tree (the first one the issue names, ask-check's "it never loops",
   was fixed by #182):
   - `the schedule command, run for real > exits with cycle due at its own deadline`
   - `monitor.d/30-github-activity > a 5xx, a rate limit and a refused token are logged once…`
2. **Bots end every cycle with the same `Need input.` list.** The console section of the
   cold-start pack says where an ask goes, not that it is said once, so a bot restates every open
   ask at every cycle's end. The pack gains the rule.

Out: a change to the ask check itself (see *Follow-ups*).

## Implements

- `specs/skills/opsbot-github.md`, *It does not stop*: "a 5xx … is logged once until reads work
  again". The watcher logged an outage twice when it began part way through a poll.
- `specs/skills/opsbot-core.md`, *The console, and the record*: two new bullets in the quoted
  `12-console.md` (an ask is raised once; routine work is done, not asked about).

## What raced

- **The schedule command.** Its clock is `date +%s`, whole seconds, read every 2 s. A 3 s deadline
  set at x.99 s is due at second x+3, a little over 2 s of wall-clock later, so the test's floor
  of 2 900 ms failed whenever the start fell late in a second and a read landed just after the
  turn. The test now asserts the contract in the command's own unit: it exits in a second at
  least 3 past the one it started in. The ceiling went with it; the 12 s kill bounds it.
- **The GitHub watcher, two races.**
  - *The outage's first line.* `fail(4, 502)` started the outage at whatever request came next.
    When a poll was in flight that was a later list, so the first lapse named that list and the
    next poll's lapse named the first list: two different messages, "HTTP 502" logged twice. A
    real outage does the same, so this was the watcher's bug, not only the test's. The watcher
    now compares a lapse without the list it names, and the test starts the outage at the second
    list every time, so the case is covered on every run instead of by chance.
  - *The rate-limit reset.* `x-ratelimit-reset` is whole seconds. One second ahead can already be
    past when the watcher reads it, which sends it to the ordinary backoff (300 ms) and polls
    inside the test's 400 ms quiet window. The stub now sets it two seconds ahead.
  - The two waits that follow a backoff (4.35 s for four failures; up to 3 s for the reset) were
    given 6 s and 5 s; they now get 15 s and 10 s, since they wait on the event and only a hang
    reaches them.

## Validation

- [x] Baseline, before the change, each test 20 times with the other's loop running beside it:
      schedule 19 pass, 1 fail; watcher 18 pass, 2 fail (both failures "HTTP 502" counted 2)
- [x] The watcher test, with the outage started at the second list, fails before the watcher
      change (counts 2) and passes after
- [x] Each fixed test 20 times in a loop, and once with two other test files running at once
- [x] `12-console.md` carries the spec's text verbatim (`tests/record.test.ts`); the pack tests pass
- [x] `bun run type-check`, `bun run check`

## Follow-ups

- **The ask check could hold the repeat in code.** A block when the last reply's ask paragraphs
  cite only open asks that an earlier reply in the session already cited. Not done here, because
  it is not a small change: the turn before is not enough (a block's own rewrite becomes the turn
  before, so the check would fire every other cycle), it needs a record of what was last said
  that outlives compaction, and the hook cannot tell a changed ask from an unchanged one without
  reading each row's history. Worth doing if the prose alone does not hold.
