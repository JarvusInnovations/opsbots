---
status: done
done: 2026-12-08
pr: TBD
depends: [slack-peers, slack-listen-channels, slack-own-threads, slack-watch, slack-peer-guard-answers-person]
specs:
  - specs/skills/opsbot-slack.md
---

# Plan: tagged threads hear everyone, in any channel

## Why

A bot dropped another bot's reply in a thread a person had tagged it into, because that channel
was not in the peer's `channels` list (journal: `dropped peer <conv> <peer> not its channel`). The
operator's rule, for every current and future bot: once a person has tagged a bot into a thread,
it hears everything in that thread, in any channel. A channel list only steers where a bot sees
every message without being tagged. People add a bot to each channel by hand and then tag it, two
human approvals at the Slack level, so the repo adds no channel policy on top.

## Scope

In: the listener's channel rule (tags, tagged and own threads, who is heard and how marked, the
tags file, the group DM question for `app_mention`), `listen_to` narrowed to DMs, group DMs,
reactions and joins, `listen_channels` made a no-op, the peers' `channels` narrowed to bot-to-bot
contact with no person, the post command's loop guard following bots into tagged threads and
counting other apps, the reader's `from_bot` and late-tag notes, `status` rows, the install
command's printed list, the manifest comment, the spec, SKILL.md and README; tests.

Out: the WhatsApp listener (no tagged threads there); the rules pack (it does not say who is
heard).

## Implements

- `specs/skills/opsbot-slack.md`: *Tagged threads* (new); *The pieces* (the listener, the recorded
  line's `heard_as`, `from_bot`, `tagged_late`, the reader's `bot_note` and `thread.joined_late`,
  the manifest); *Owner-only listening*, *Trusted listening* and *Dropped mentions* narrowed to DMs
  and group DMs; *Posts through an app* step 6; *Peer bots* (when a peer is kept, the loop guard's
  trigger, other apps counted, `answersPerson`); *Watched channels*; *The intercept*; the settings
  table; *Commands*; *Rules*.

## Approach

1. Listener: `inChannel(event, isGroupDm)` splits channels from DMs and group DMs. An
   `app_mention` has no channel type, so the listener learns group DMs and channels from their
   own `message` events and, for a non-operator under `operators` or `trusted`, waits up to two
   ticks for the post's `message` event before deciding.
2. `classify()` sends channel events to `channelItem()`: a person's @mention is kept
   (`heard_as: "mention"`, `tagged_late` when part-way); a tagged or own thread keeps everyone,
   marking `from_peer` and `from_bot`; a peer otherwise follows `peerItem()` as before; a person's
   reply in a peer-only thread stays heard (`peer thread`).
3. `threadStateOf({events, roots, tags})`: tagged by the tags file or by a person's recorded
   @mention in the events file, own by the roots file, peer by a recorded peer item.
4. The tags file `slack-tagged-threads.jsonl`, written when the tag arrives, pruned to 90 days by
   the tag's ts on each append.
5. `handle()`: a channel item is never dropped by `listen_to`; a person `listen_to` would not
   hear is marked `from_operator: false`; bots' items are recorded once by key; the journal line
   ends with `(<heard_as>)`. `heardWhy()` loses its `channel` reason; `matchIntercept()` refuses
   `from_bot` and `from_operator: false`.
6. Post command: the guard reads the thread in a peer's channel, when the draft @mentions a peer,
   or when the events or watch file holds a `from_peer`/`from_bot` item in that thread. Another
   app (`o`) counts in the turns run and marks it as a bot run; `involved` adds `app`; an app's
   message after a person's makes the reply one to that app.
7. Reader: `from_bot` with `bot_note` and `gate_word_void` on any item; `thread.joined_late` on a
   late tag; `listen_note` reworded.
8. Docs and status rows.

## Validation

- [x] A person who is not an operator tags the bot in a channel under `listen_to: operators`:
      heard, marked `from_operator: false`, the thread tagged (pure and running listener).
- [x] In that thread, a third person, a listed peer in a channel not in its list, and an
      unlisted app are all recorded, receipted (👀 or 🤖) and marked.
- [x] A thread the bot started hears everyone the same way.
- [x] A mid-thread tag: the earlier reply is not replayed, the tag carries `tagged_late`, later
      replies are heard; the reader adds `thread.joined_late` naming the full-thread command.
- [x] A restart keeps the thread tagged, from the tags file alone and from the events file alone.
- [x] A non-operator's DM under `operators` is still dropped; so is their @mention in a group DM
      once its `message` event names the group DM.
- [x] An untagged thread in an unwatched channel is dropped; a peer's mention with no person's
      tag outside its channels is dropped `not its channel`; an app outside a tagged thread is
      dropped as before.
- [x] Two peers in one tagged thread outside the peer's channels stop at `peer_turns`; an
      unlisted app with no peers configured stops at `peer_turns` and at the hourly cap as `app`.
- [x] `listen_channels` set: validates whatever it holds, changes nothing, the listener says so
      at start and `status` says it is no longer needed.
- [x] Watch plus a tagged thread: addressed, not a watch line.
- [x] `bun run type-check` and `bun run check` pass; the slack test files pass.

## Notes

- Tagged-thread state is a small file, not only a rebuild from the events file: an intercepted
  @mention is never recorded in the events file, and the events file is not pruned, so scanning
  it alone would grow without bound. The events file is still read as a fallback, which covers
  threads tagged before the tags file existed.
- `from_operator: false` is set only under `operators` or `trusted`; under `anyone` nobody is
  marked, as before, since that setting already heard every person in channels.
- An `app_mention` in a conversation the listener has not seen a `message` event from, under
  `operators` or `trusted` and from a non-operator, waits up to 2 s and is then treated as a
  channel, with a journal line. A group DM's first post after a restart is the case this covers.
- The earlier decision that an app's message after a person's does not hide the person
  (slack-peer-guard-answers-person) is reversed: other apps are now heard in tagged threads, so a
  reply after one may be its answer, and it counts toward the hourly cap.
- Not checked against live Slack: whether Slack sends `app_mention` for a bot's post (the
  listener dedupes by key either way), and the arrival order of `app_mention` and `message` for
  one post in a group DM.
