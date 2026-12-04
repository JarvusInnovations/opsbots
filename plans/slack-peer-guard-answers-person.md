---
status: done
done: 2026-12-04
pr: 148
depends: [slack-peers, slack-peer-bot-id]
specs:
  - specs/skills/opsbot-slack.md
---

# Plan: an answer to a person is not a post to a peer

## Why

In a deployment, an operator's questions in a thread that also held a peer bot's messages went
unanswered: the bot's answers were refused with `peer_guard: "hourly"` several times in one
afternoon. The hourly cap counted, and refused, any post into a thread where a peer had ever
spoken, so answering the person who asked spent the bot-to-bot budget and was then blocked by it.
The cap exists to stop two bots talking without a person; answering a person is not that.

## Scope

In: when a post answers a person; the hourly cap skipping such a post (no refusal, no count);
how the post log marks it; the spec's *Peer bots* loop-guard text and settings row; SKILL.md's
loop-guard bullet and settings row; tests.

Out: the turns rule (unchanged: a person's message already ends the run); the WhatsApp post
command's guard, which counts every post to a peer chat and may want the same rule.

## Implements

- `specs/skills/opsbot-slack.md`, *Peer bots*, the loop guard: *Hourly cap* skips lines with
  `peer_exempt`; *An answer to a person is not a post to a peer*; the success output's
  `peer_exempt`; the `peer_posts_per_hour` settings row.

## Approach

1. `answersPerson(reply, senders)`: a reply whose newest sender that is not the bot (`s`, `sa`)
   and not another app (`o`) is a person (`h`, which covers an operator through an app).
2. In `peerGuard`, after the turns rule: when the post answers a person and the draft @mentions
   no peer, return `{peer, kind, exempt: "answers_person"}` without reading the post log.
3. `cmdPost` writes `peer_exempt` on every log line for the post and prints it on success.
4. `peerPostsLastHour` skips lines with `peer_exempt`; old lines have none and count as before.

## Validation

- [x] A reply where a person spoke last, in a thread holding a peer, posts at the hourly limit,
      is logged with `peer` and `peer_exempt`, and is not counted by the next post.
- [x] A reply where a peer spoke last is counted and refused at the limit.
- [x] A top-level post that @mentions a peer is counted and refused at the limit.
- [x] The turns rule still refuses a run of bot turns and still resets after a person.
- [x] A reply that answers a person but @mentions a peer is counted and refused at the limit.
- [x] Log lines without `peer_exempt` count as before.
- [x] `bun run type-check`, `bun run check` and `bun test` pass.

## Notes

- Reproduced first: on the old post command, 6 of the 8 new tests fail. The two that pass cover
  behavior that should not change (a peer spoke last; a top-level post to a peer).
- Other apps (`o`) are skipped when finding who the reply answers, as the turns rule already
  ignores them, so an app's message after a person's does not hide the person.
- An exempt post does not read the post log, so an unreadable log does not refuse it.
- Backported to `maint/0.16`, where the hourly count reads `post_log` in the working tree rather
  than the log branch: the count skips `peer_exempt` lines the same way. A `post_log` that cannot
  be read counts as zero there, as it did before, so the log-branch test that an unreadable log
  does not refuse an exempt post is not carried over; the other seven tests are.

## Follow-ups

- The WhatsApp post command's guard counts every post to a peer chat and may want the same rule.
