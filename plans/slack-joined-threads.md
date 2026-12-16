---
status: done
done: 2026-12-16
pr: 232
depends: [slack-tagged-threads, slack-watch, slack-own-threads]
specs:
  - specs/skills/opsbot-slack.md
---

# Plan: a thread the bot has replied in is heard like a tagged thread

## Why

In a watched channel the bot answers messages that did not tag it. Once it has replied in a
thread, the people there are talking with it, but the listener still recorded each later
message there as `watch`: no receipt, no read reaction, a wake held back by
`watch_wake_seconds`. A thread that began with an @mention, in the same channel, got both
reactions on every message. The bot looked inconsistent (issue #230).

## Scope

In: the listener remembers each channel or group DM thread the bot replies in (a joined thread)
in `slack-joined-threads.jsonl`, and records a later message from a person `listen_to` hears
there as addressed, `heard_as: "joined thread"`; the reader adds `joined_note`; a
`joined_threads` setting (default `true`) with a status row; the spec, SKILL.md, README, the
Slack guide and troubleshooting.

Out: peers and other apps in a joined thread (the peer rules and the drop are unchanged);
`listen_to` (joining is not a reason to hear anyone it drops, and not a `trusted` reason);
replaying the messages before the bot's first reply; Discord (it has the same gap for a reply in
a thread a person started, but the fix there touches the core-bundled config validator, the
rules, the listener, the reader and both bundles: listed in the pull request for a plan of its
own).

## Implements

- `specs/skills/opsbot-slack.md`: *Joined threads* (new); the joined-threads file; the
  `joined_threads` setting; the listener's keep list and own-message paragraph; `heard_as`
  values; the reader's `joined_note`; *Watched channels* (addressed first); the `status` row; a
  rule and its why.

## Approach

1. `templates/monitor.d/10-slack-listener`: `joinedLine(event, ids)` (the bot's own reply in a
   channel, private channel or group DM thread); `threadJoined`; `threadStateOf` takes the
   joined file and answers `"joined"` after tagged, own and peer; `channelItem` keeps a person's
   message in a joined thread as `joined thread` (not a channel reason, so `listen_to` decides);
   `classify`'s group DM branch keeps a reply in a joined thread the same way; `settings` gains
   `joinedFile` and `joinedThreads`; `checkRows` a `joined_threads` row; `handle` remembers a
   joined thread (append, prune at 90 days by `ts`) and returns, and reads the file only while
   the setting is on.
2. `templates/heartbeat.d/20-slack-events`: `joined_note` on a line with `heard_as: "joined
   thread"`.
3. Tests, then docs.

## Validation

- [x] The bot replies in a watched thread; a person's follow-up is recorded as `joined thread`,
      gets the receipt, wakes at once, and is not a watch line.
- [x] A thread the bot never posted in stays watch-only, with no reaction; so do the root and
      the messages before the bot's first reply.
- [x] A restart keeps the joined thread (the file alone is enough); a line older than 90 days is
      pruned and the thread is no longer joined.
- [x] `joined_threads: false` restores today's behaviour and writes no file; a bad value is
      `differs` in status and treated as off.
- [x] Under `listen_to: "operators"`, a non-operator's message in a joined thread is still a
      watch line (dropped outside a watched channel); an operator's is heard.
- [x] With `gate_word` set, a non-operator's item from a joined thread carries `gate_word_void`.
- [x] A peer's message in a joined thread follows the peer rules (watch or dropped outside its
      channels); another app's is not heard either.
- [x] A group DM thread the bot replied in hears a person's later reply.
- [x] The reader adds `joined_note` to a joined-thread item only.
- [x] `bun run check`, type-check and the tests pass.
