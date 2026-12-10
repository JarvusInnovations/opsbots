---
status: done
done: 2026-12-10
depends: [opsbot-google-chat-first-dm]
specs:
  - specs/skills/opsbot-google.md
  - specs/skills/opsbot-core.md
pr: TBD
---

# Plan: Chat reactions follow hearing; say you have it before the work

## Scope

Two findings from live use, both about a person not being able to tell the bot heard them:

1. **A space wake got no reaction.** With `wake_on_every_message` covering a space, an untagged
   message (a reply in a thread the bot is in, or a top-level message) woke the bot with reason
   `space`, but `receipt_emoji` and `ack_emoji` landed only on `dm` and `mention` lines (and their
   polled forms). The person saw no sign they were heard, and the operator's only workaround was
   to tag the bot on every message.
2. **No standard "on it" reply.** When the answer needs work first, a bot went quiet until the
   work was done. The operator wants an immediate one-line acknowledgement to be standard for
   every bot.

In: the Chat listener and health input (`google-push.mjs`, the two templates' comments), the
`react_to` setting, tests, SKILL.md, README, the opsbot-google spec; the kit's cold-start pack
(`references/pack/19-promised-times.md`, a pointer in `18-attention.md`) and its canonical text in
the opsbot-core spec. Out: any live Google call, the Slack and WhatsApp listeners.

## Implements

- `specs/skills/opsbot-google.md`: `react_to` in the `chat_push` settings; *The Chat listener*
  step 6 (reactions follow hearing; pacing; 429); the `16-chat-push` ack items; one new rule.
- `specs/skills/opsbot-core.md`: the promised-times section gains the acknowledgement rule; the
  attention section points to it.

## Approach

- **Reactions follow hearing.** One predicate, `chatReacts(line, settings)`, replaces the
  `dm`/`mention` set in both places that used it (the receipt and ack queue in the listener, the
  `report: false` items in `16-chat-push`), so the ack is queued and handed over for every line
  that got a receipt. A line reacts when it is a message line naming a message; with
  `react_to: "addressed"` only a `dm` or `mention` (pushed or polled). `new-space` lines and an
  `unchecked` line from an event that named no message have nothing to react to; the account's
  own messages never wake.
- **Rate limits.** Chat allows 5 reaction creates a second per space and 600 a minute per project
  ([lim]). Reactions now queue per space, at least 200 ms apart in a space and 100 ms apart
  overall (`OPSBOT_GOOGLE_REACTION_GAP_MS`, test-only). The wake never waits on the queue: a burst
  is recorded and woken for at once, and its reactions follow at that pace, none dropped. A 429
  is waited out twice (1 s, then 2 s, `OPSBOT_GOOGLE_RATE_WAIT_MS`, test-only), then counts as a
  failure toward the three-in-a-row `reaction` problem. Before this, every receipt in a burst
  fired at once.
- **The acknowledgement** lives in one home, the promised-times section, which already said to
  answer "working on it now" instead of a time; the attention section gets a one-bullet pointer.
  The pack files stay the spec's text verbatim (the existing tests check it).

## Validation

- [x] Settings: `react_to` defaults to `"all"`, takes `"addressed"`, refuses anything else; `chatReacts` is true for every message reason under `"all"`, only `dm`/`mention` (pushed or polled) under `"addressed"`, never for a `new-space` line or a line with no message
- [x] Listener: a `space` wake gets the receipt, `16-chat-push` prints its ack key, and the ack lands once seen; the account's own message in the same space wakes nothing and gets nothing; a `new-space` line in the wake file is no ack item
- [x] `react_to: "addressed"`: a `space` wake still wakes (line and backstop) but gets neither reaction and no ack item; a DM in the same run gets both
- [x] A burst of 7 messages in one space: 7 wake lines at once, 7 receipts, every two requests at least 180 ms apart, a 429 waited out, no problem raised
- [x] The existing reaction tests pass unchanged (a message not for the bot gets none; failures logged without text; three in a row raise `reaction`; no scope, no call)
- [x] Pack: `18-attention.md` and `19-promised-times.md` carry the spec's text verbatim; the cold-start pack prints the acknowledgement in every mode
- [x] `bun run type-check`, `bun run check`, the Chat, Gmail, Meet and shared Google suites, the record and cold-start suites

## Notes

Pack size: the kit's pack files grew from 27,985 to 29,234 bytes (`19-promised-times.md` 1,600
to 2,690; `18-attention.md` 2,238 to 2,397). The kit sections are printed whole, outside the
6,000-byte `wake.d` budget, so no budget changed.

A bot on the previous release adopts the reactions change with a skill update,
`opsbot-google install --source chat --force` (the two template comments changed) and a restart of
the listener unit. No new scope is asked, so no new sign-in. `react_to` is optional.

## Follow-ups

- Unverified against Google (no live call): the pacing against a real per-space limit, and a
  429's exact body for reactions.

[lim]: https://developers.google.com/workspace/chat/limits
