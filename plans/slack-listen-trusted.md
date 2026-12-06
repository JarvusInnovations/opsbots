---
status: done
done: 2026-12-01
pr: 147
depends: [opsbot-slack, slack-own-threads, slack-listen-channels]
specs:
  - specs/skills/opsbot-slack.md
---

# Plan: listen_to "trusted", group DM threads, and dropped mentions

## Why

A bot in production missed a reply from a person its operator had asked it to work with. The
operator pulled the bot into a group DM and asked it to collect a colleague's input. Under
`listen_to: "operators"` the colleague's reply, even one that @mentioned the bot, was dropped:
no record, no reaction, no wake, one journal line of ids. Nothing downstream reads the journal,
so the operator never learned of it. `anyone` is too wide for an assistant-style bot.

The same reading found a second gap: in a group DM (`channel_type: "mpim"`), a thread reply
without a mention was never kept, even from the operator, and the bot's own group DM posts
were never remembered as thread roots.

## Scope

In: `templates/monitor.d/10-slack-listener` (the `trusted` mode and list, the trust lookups,
the operator group DM lines in the own-threads file, the mark, the journal line, group DMs in
`isChannel()` and `ownRoot()`, `report_dropped`, the status rows),
`templates/heartbeat.d/20-slack-events` (the trusted mark and note, the dropped mention item),
`scripts/opsbot-slack` (the install command's optional keys), the spec, SKILL.md, README, and
`tests/slack.test.ts`.

Out: keeping a top-level group DM message that does not @mention the bot (not kept today, from
anyone); reading a group DM's members from Slack; any change to the post command's classes or
the screen; trust for a reaction or a `team_join` by context.

## Implements

- `specs/skills/opsbot-slack.md`: *Trusted listening*; *Dropped mentions*; the `listen_to`,
  `trusted` and `report_dropped` settings; group DMs in *The pieces*; the own-threads file's
  operator lines; the recorded line's and the item's new fields; the status row; two rules and
  their why.

## Approach

1. `trustedList(raw)`: the usable user ids and one problem per bad entry. `settings()` reads
   `listen_to: "trusted"`, `trusted` and `report_dropped`.
2. `trustedWhy(event, lookups)`: `list`, `operator thread`, `bot thread`, `operator group DM`,
   or null. Lookups: `operatorInThread()` over the events file, `rootIsMine()` over the
   own-threads file, `groupDmHasOperator()` over the own-threads file.
3. `heardWhy()` returns `trusted` under `listen_to: "trusted"` when its `trust` callback gives a
   reason, after `peer`, `operator`, `escalate_dm` and `channel`.
4. Under `trusted`, an operator's post in a group DM appends `{conv, ts, operator}` to the
   own-threads file, at most once a day per group DM. `rootIsMine()` ignores such lines.
5. The listener marks a trusted item `from_operator: false`, `from_trusted: true`,
   `trusted_by`, and `matchIntercept()` skips it.
6. `isChannel()` accepts `mpim`, so `classify()` and `ownRoot()` treat a group DM like a private
   channel.
7. With `report_dropped`, a dropped `app_mention` is one ids-only line, `dropped_mention`, in the
   events file; no reaction, no backstop.
8. The reader marks trusted items (`listen_note`, `gate_word_void`) and prints a dropped mention
   from its ids alone.
9. `checkRows` gains the `trusted` and `report_dropped` rows and accepts `listen_to: "trusted"`.

## Validation

- [x] `trustedList` and `settings` accept and refuse the right values.
- [x] `trustedWhy` gives each reason, and null for a one-to-one DM, an operator, the bot, a
      `team_join`, and a person with no tie to the operator or the bot.
- [x] A group DM thread reply in the bot's thread is kept; the bot's own group DM post is a root.
- [x] The running listener under `trusted` records a guest's mention in an operator's group DM
      and reply in an operator's thread, marked; the same guest elsewhere and in a DM is dropped.
- [x] Under `operators` the same guest is dropped as before and no operator line is written;
      with `report_dropped` the mention is one ids-only line, with no reaction and no nudge.
- [x] The reader marks a trusted item and prints a dropped mention without its text.
- [x] Through `opsbot-core check`, a gate word from a trusted person is flagged
      `present, does not count: not from an operator`; an operator's is `present`.
- [x] An intercept rule never takes a trusted item.
- [x] `status` rows for `listen_to: "trusted"`, `trusted` and `report_dropped`.
- [x] `bun test`, `bun run type-check` and `bun run check` pass.

## Notes

- Context trust reaches a thread in a channel and a whole conversation only in a group DM. One
  operator mention in a channel must not open the channel to everyone.
- An operator group DM is known from the operator's own posts there, kept as lines in the
  existing own-threads file, not from a member lookup. `rootIsMine()` ignores those lines.
- `report_dropped` is opt-in, so existing `operators` configs record nothing new.
- The group DM fix in `isChannel()` applies in every mode: a reply without a mention in a group
  DM thread the bot started or was mentioned in is now kept.
- Carried to `develop` with the rest of `maint/0.16` (the "port maint/0.16" pull request). On
  `develop` the listener asks `opsbot-core log seen` for the read reaction rather than reading
  `logs/intake/seen`, so the cherry-pick kept that and took only this plan's additions.
- Not verified without a live Slack connection: whether an `app_mention` in a thread carries
  `parent_user_id`, and the exact event shapes in a group DM.

## Follow-ups

- Tracked as: PR #147 body, "Not in this PR": top-level unaddressed group DM messages, a member
  lookup for group DMs, and screen classes for `trusted`.
