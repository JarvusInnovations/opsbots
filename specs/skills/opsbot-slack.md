# Skill: opsbot-slack

> The skill is [`SKILL.md`](../../skills/opsbot-slack/SKILL.md), with its
> [README](../../skills/opsbot-slack/README.md) for a person: they say how the work is done.
> This spec holds what stays constant and the contract the code is built to.

The bot in Slack, as its own bot user: a listener that hears events the moment they land, a
heartbeat reader that turns them into check items, an escalation sink, the Slack app's
manifest, one command that installs and checks them, and the one command a bot posts with.
It is the first channel skill (`opsbot-<channel>` in
[architecture](../architecture.md#the-composition)). The post command is the start of the
send guard: it classifies the destination in code and, when the bot configures it, screens
the draft before it posts. The rest of the send guard's refusals are not here yet.

## Installs

```
skills/opsbot-slack/
  SKILL.md                               when to use it, setup in order, the pieces, the rules
  README.md                              for a person: the app, the two tokens, what it can see
  scripts/opsbot-slack                   bash, no build step: install, status, post, classify
  scripts/slack-post.mjs                 node 22, no dependencies: post and classify, run by the above
  templates/manifest.yaml                the Slack app manifest, placeholders to replace
  templates/monitor.d/10-slack-listener  node 22, no dependencies
  templates/heartbeat.d/20-slack-events  node 22, no dependencies
  templates/escalate.d/10-slack-dm       bash, calls node for opsbot.json
  templates/screen/screen                node 22, no dependencies: a reference screen command
  templates/screen/policy-*.md           starting points for the two policy files
```

`opsbot-slack install` copies the three scripts into the bot's `opsbot.d/`; the core then runs
them by its directory contract ([opsbot-core](opsbot-core.md#lifecycle-directories-opsbotd)).
The manifest is copied into the bot's repo by hand, since its placeholders are filled by a
person.

Outside the repo, on the bot's user:

| Path | What |
| --- | --- |
| `~/.config/<bot>/slack-app-token` | the app-level token (`xapp-`, `connections:write`), mode 600 |
| slack-axi's own store, or `config_dir` | the bot token (`xoxb-`), set by `slack-axi auth login` (with `SLACK_AXI_CONFIG_DIR=<config_dir>` when it is set) |
| `~/.cache/<bot>/slack-events.jsonl` | the events file: the listener appends, the reader reads, the session's monitor wakes on it |
| `slack-watch.jsonl`, beside the events file | written only when `watch` is set: one line per message in a watched channel ([Watched channels](#watched-channels)), read by the reader; never in `wake.files`, so a busy channel does not wake the session on every line; lines recorded more than 14 days ago are dropped |
| `slack-tagged-threads.jsonl`, beside the events file | the channel threads a person tagged the bot into ([Tagged threads](#tagged-threads)): one `{conv, thread_ts, ts, by, recorded_at}` line per thread, written when the tag arrives. Written and read by the listener only, never items, never in `wake.files`; on each append, lines whose `ts` (the tag's) is more than 90 days old are dropped |
| `slack-joined-threads.jsonl`, beside the events file | the channel and group DM threads the bot replied in without being tagged there or starting them ([Joined threads](#joined-threads)): one `{conv, thread_ts, ts, recorded_at}` line per thread, `ts` being the bot's first reply there, written when that reply's own `message` event arrives. Written only while `joined_threads` is on. Written and read by the listener only, never items, never in `wake.files`; on each append, lines whose `ts` is more than 90 days old are dropped |
| `slack-own-threads.jsonl`, beside the events file | the bot's own top-level posts in channels and group DMs, remembered as thread roots: one `{conv, ts, recorded_at}` line each; under `listen_to: "trusted"`, also one `{conv, ts, operator, recorded_at}` line for a group DM an operator posts in, at most one a day per group DM ([Trusted listening](#trusted-listening)). Written and read by the listener only, never items, never in `wake.files`; lines whose `ts` is more than 90 days old are dropped |
| `slack-classes.json`, beside the events file | the post command's cache: `{team, convs: {<conv>: {class, why, at}}, identity?: {token, user, name, team, at}, threads?: {<conv>:<ts>: {at, senders}}}`; `identity.token` is the first 16 hex characters of the SHA-256 of the token, never the token; `threads` holds who wrote each message of a thread the loop guard read ([Peer bots](#peer-bots)), never the text; a failed lookup is never cached; never in `wake.files` |

In the repo:

| Path | What |
| --- | --- |
| `posts/slack` on the log branch | the post command's decision log: one record per post attempt, written with `opsbot-core log append posts/slack`, never a file in the working tree |
| `.git/opsbot-slack-screen` | written by the post command: the screen's told-once marker: when the current screen outage began; removed by the next verdict; never committed |
| `.scratch/slack-files/<conv>/<ts>/` (`files.dir`) | written by the listener when `files.save` is on: the files of a kept message ([Files](#files)); inside `.scratch/`, so never committed |

## Settings (`streams.slack` in `opsbot.json`)

| Key | Meaning | Default |
| --- | --- | --- |
| `bot_user` | the bot's own user id: its own messages are never events, and only reactions on its messages are kept | required |
| `bot_id` | the bot's own bot id (`B…`, `auth.test` on the bot token); a message carrying it is the bot's own | unset; learned from the bot's first own message the listener hears |
| `escalate_dm` | the id of the bot's DM with its operator | required for the sink |
| `app_token_file` | the app-level token file | `~/.config/<bot>/slack-app-token` |
| `config_dir` | the bot's own slack-axi store, an absolute path or one under `~/`, for a bot whose Unix user also holds a person's slack-axi login. `opsbot-slack` (status, post, classify) uses it whatever `SLACK_AXI_CONFIG_DIR` the caller had; `start` exports it to the session and `infra install` to every unit ([opsbot-core](opsbot-core.md)); `status` checks it exists, and its identity row then checks that the token there is `bot_user`'s | unset: slack-axi's own default store |
| `events_file` | the events file; must also be in `wake.files` | `~/.cache/<bot>/slack-events.jsonl` |
| `receipt_emoji` | the listener's reaction on arrival | `eyes` |
| `ack_emoji` | the reaction once the check reported the item | `gear` |
| `ack_timeout_minutes` | how long the listener waits for an item's key to be seen before it gives up the `ack_emoji` reaction (the nudging is `wake backstop`'s, with its own 30-minute limit) | `30` |
| `wake_grace_seconds` | the grace the listener passes to `wake backstop`: how long the session's own monitor gets to start a cycle before the nudge; `0` nudges at once | `20` |
| `lookback_minutes` | extra reader window before `OPSBOT_SINCE` | `30` |
| `bot_name` | the name the bot posts under, to find its last message in a thread | the bot's `name` |
| `team` | the workspace id passed to slack-axi as `--team` | slack-axi's default |
| `sender_lookup` | a repo path to the sender hook (below) | unset |
| `operators` | the operator's user ids; a DM with one of them is `operator-dm`; an app's post as one of them is heard like their own ([Posts through an app](#posts-through-an-app)) | none; `escalate_dm` alone still counts |
| `screen` | the screen ([Posting](#posting-opsbot-slack-post)) | unset: nothing is screened |
| `attach` | `{max_bytes, screen_max_bytes}`: the limits on a file the post command attaches ([Files in a post](#files-in-a-post)) | `{max_bytes: 26214400, screen_max_bytes: 262144}` |
| `post_log` | read only by `opsbot-core log migrate`: the file the decision log was kept in before the log branch. The log is now `posts/slack` on the log branch, written with `opsbot-core log append posts/slack` and counted for the loop guard with `opsbot-core log read`. A record that cannot be written after the send is a warning on stderr and the post still reports what happened | `logs/slack-posts.jsonl` |
| `listen_to` | `anyone`, `trusted` or `operators`: who may reach the bot in a direct message or a group DM, and whose reactions and joins it keeps ([Owner-only listening](#owner-only-listening), [Trusted listening](#trusted-listening)). It does not limit channels: there, any person who @mentions the bot is heard, and so is everyone in that thread ([Tagged threads](#tagged-threads)) | `anyone` |
| `trusted` | user ids (`U…`) heard in DMs and group DMs under `listen_to: "trusted"`, marked `from_trusted` ([Trusted listening](#trusted-listening)) | none |
| `report_dropped` | `true`: an @mention `listen_to` drops (in a group DM) is recorded as ids only, so the loop can tell the operator ([Dropped mentions](#dropped-mentions)) | `false` |
| `listen_channels` | no longer read. Still accepted so an existing `opsbot.json` validates; `status` says it can be removed ([Tagged threads](#tagged-threads)) | none |
| `intercept` | a list of rules that hand a matching message to a command before it is recorded ([The intercept](#the-intercept)) | none |
| `intercept_emoji` | the reaction on a message a command took | `white_check_mark` |
| `intercept_failed_emoji` | the reaction on a message whose command failed; it is then recorded as usual | `warning` |
| `files` | whether and how the listener saves a kept message's files ([Files](#files)) | unset: metadata only, nothing saved |
| `peers` | other bots this bot runs with. In a thread a person tagged the bot into, or one it started, a peer is heard from any channel, like anyone; outside such a thread, only in its own `channels` ([Peer bots](#peer-bots)) | none |
| `peer_receipt_emoji` | the listener's reaction on arrival of a peer's message | `robot_face` |
| `peer_turns` | the most messages in a row between bots (this bot, peers, any other app), with no person between, before the post command refuses another | `6` |
| `peer_posts_per_hour` | the most posts this bot makes to bots (peers and other apps) in one channel in an hour; an answer to a person that @mentions no peer is not one | `20` |
| `watch` | channel and private channel ids (`C…`, `G…`) where the listener records every message, by anyone, as a `watch` item to read, without being tagged ([Watched channels](#watched-channels)). The only channel list | none |
| `watch_wake_seconds` | at most one wake per this many seconds for messages that are only watched; `0` wakes on each. Addressed messages always wake at once | `60` |
| `joined_threads` | `true`: a channel or group DM thread the bot has replied in is a joined thread, and a person's later message there is heard as addressed (`heard_as: "joined thread"`), within `listen_to` ([Joined threads](#joined-threads)). `false`: the bot's replies are not remembered, and such a message is `watch` in a watched channel and dropped elsewhere, as before joined threads. Any other value is `differs` in `status` and treated as `false` | `true` |

`OPSBOT_SLACK_AXI` in the environment names another slack-axi binary for every piece.

## The pieces

`install` prints the `wake.files` entry in its object form, naming `heartbeat.d/20-slack-events` as the
input that reads the file, so a wake from it runs a fast check
([opsbot-core](opsbot-core.md#a-fast-cycle)).

**`monitor.d/10-slack-listener`.** A Socket Mode client on the app-level token. It keeps a DM to
the bot, an `app_mention`, a message in a channel or private channel thread the bot was tagged
into or started, a person's message in a thread the bot joined by replying there
([Joined threads](#joined-threads)), a thread reply in a group DM the bot is in (when the app subscribes to their
messages; a group DM's events carry `channel_type: "mpim"`), a `reaction_added` on the bot's own
message, and a `team_join`.

**In a channel or private channel** the rule is [Tagged threads](#tagged-threads): a person's
@mention of the bot is kept whoever the person is, and tags its thread; every message in a tagged
thread, or in a thread rooted on the bot's own post, is kept from anyone; a person's message in a
thread the bot has replied in is kept when `listen_to` hears that person
([Joined threads](#joined-threads)); a peer's @mention in any other thread follows the peer
rules ([Peer bots](#peer-bots)); everything else is dropped, or recorded as a `watch` item in a
channel listed in `watch` ([Watched channels](#watched-channels)).

**In a group DM** a thread reply without an @mention of the bot is kept when any of these holds:

- the events file holds a recorded @mention, or an already kept reply, in that thread;
- the thread's root is one of the bot's own top-level posts, remembered in the own-threads
  file;
- the event's `parent_user_id` is `bot_user`. Slack sets it on thread replies but does not
  document it on message events, so it is a backstop, never the only record. It covers a root
  posted while the listener was down. It counts the same way in a channel;
- the bot has replied in that thread: a joined thread, kept as `heard_as: "joined thread"`
  ([Joined threads](#joined-threads)).

A reply that @mentions the bot is left to its `app_mention` event, in a channel and a group DM
alike. A thread the bot only replied in, with no mention and not rooted on its own post, counts as
a joined thread for people `listen_to` hears, unless `joined_threads` is `false`
([Joined threads](#joined-threads)); it never opens the thread to peers or other apps. The bot's own messages, by `bot_user` or by
its own `bot_id`, are never items. A message carrying any other `bot_id` is dropped unless an
operator wrote it ([Posts through an app](#posts-through-an-app)), a peer wrote it where the bot
hears that peer ([Peer bots](#peer-bots)), or it is in a channel thread the bot was tagged into or
started. Its own top-level post in a
channel, private channel or group DM (no `thread_ts`, or `thread_ts` equal to `ts`; no subtype other than
`file_share` or `bot_message`) is appended to the own-threads file and nothing else is done
with it; its replies are not roots. Its reply in a channel, private channel or group DM thread
(`thread_ts` other than `ts`; no subtype other than `file_share`, `bot_message` or
`thread_broadcast`) is appended to the joined-threads file, once per thread, while
`joined_threads` is on, and nothing else is done with it. On each append, roots whose `ts` is more than 90 days old
are dropped from the file, so it holds at most 90 days of the bot's posts. A reply under an
older root is kept only through `parent_user_id`.

A kept event then passes three optional steps, in this order, before anything is recorded:
`listen_to` may drop it ([Owner-only listening](#owner-only-listening)) unless the channel rule
kept it ([Tagged threads](#tagged-threads)) or `listen_to: "trusted"` trusts its sender there
([Trusted listening](#trusted-listening)); its files are saved when `files.save` is on
([Files](#files)); an `intercept` rule may hand it to a command ([The intercept](#the-intercept)).
With none of the three set, every kept event is recorded.

Each recorded event is one line in `events_file`:
`{key, at, event, kind, conv, from, text, ts, thread_ts, reaction?, files?, intercept?,
from_peer?, from_bot?, from_operator?, from_trusted?, trusted_by?, heard_as, tagged_late?,
recorded_at}`, keyed `slack:<conv>:<ts>:msg`, `slack:<conv>:<ts>:<emoji>:<user>` or
`slack:team_join:<user>`. `files` appears only on a message that carries files; `from_peer`
only on a peer's message; `from_bot` (the app's bot id) only on another app's message heard in a
tagged or own thread; `from_operator: false` only on a person's message heard by the channel rule
whom `listen_to` would not hear, or kept by `listen_to: "trusted"`, and `from_trusted: true` with
`trusted_by` only on the latter. `heard_as` says why it was kept: `mention`, `tagged thread`,
`own thread`, `peer thread`, `joined thread`, `peer`, `dm`, `group dm`, `reaction` or `team_join`; `tagged_late:
true` marks an @mention that tagged the bot into a thread part-way ([Tagged threads](#tagged-threads)). With
`report_dropped`, a dropped @mention is one line `{key: "slack:<conv>:<ts>:dropped", at, event:
"dropped_mention", kind, conv, from, ts, thread_ts, recorded_at}`, with no text
([Dropped mentions](#dropped-mentions)). On a message it reacts `receipt_emoji`, or `peer_receipt_emoji` on
a peer's or another app's. It gives the session's own monitor the first chance: it runs
`$OPSBOT_CORE wake backstop --key <key> --at <time> --grace <wake_grace_seconds> --reason …`,
detached, one at a time (events arriving while one is pending join it), the core's one wake
routine ([opsbot-core](opsbot-core.md#commands)), and carries no wake logic of its own. That
routine waits the grace (default 20) and nudges only if by then the key is not seen and no
cycle's check has begun since the event; **a cycle that was already running when the event
arrived does not count** (its check may have read the stream before the event landed), so it
waits that cycle out and looks again; it skips the wait while the bot is asleep; and it nudges
again every 10 seconds while the nudge reports the agent busy, for at most 30 minutes.
It reacts `ack_emoji` only once `$OPSBOT_CORE log seen <key>` says the key is seen (the keys are
on the log branch), waiting for that at most `ack_timeout_minutes`.
It logs one line for every event it receives, kept or not, and for a recorded one a line that
ends with why it was kept, `recorded <event> <kind> <conv> <from> [peer <name>] [bot <id>] [not an
operator] [heard as trusted (<why>)] (<heard_as>)`; a watched one ends `(watch)`. A miss can be
diagnosed from the journal alone. It reconnects with backoff (5 s,
doubling, at most 300 s) on a close or a `disconnect`. It refuses to start when the token file
is missing, readable by others, or not `xapp-`.

**`heartbeat.d/20-slack-events`.** Prints one item per line recorded at or after `OPSBOT_SINCE`
less `lookback_minutes`, by `recorded_at`:
`{key, at, conv, kind, from, text, ts, thread_ts?, reply?, event, reaction?, files?,
intercept?, from_peer?, peer_note?, from_bot?, bot_note?, from_operator?, listen_note?,
from_trusted?, trusted_by?, dropped_note?, gate_word_void?, joined_note?, from_slack?,
from_note?, thread?, …lookup}`.
`kind` is `dm` or `group`, or `watch` for a line from the watch file
([Watched channels](#watched-channels)). `files`, `intercept` and `from_peer` are the recorded line's, as the
listener wrote them; a peer's item also carries `peer_note` and `gate_word_void`
([Peer bots](#peer-bots)); another app's item carries `from_bot`, `bot_note` and `gate_word_void:
"from another app"`; a person's item marked `from_operator: false` carries `listen_note` and
`gate_word_void` ([Tagged threads](#tagged-threads)); an item kept by `listen_to:
"trusted"` carries those three and `from_trusted` and `trusted_by`
([Trusted listening](#trusted-listening)); a dropped mention is printed from its ids alone
([Dropped mentions](#dropped-mentions)). With `gate_word` set, every item whose sender is not an
operator carries `gate_word_void`, whatever kept it ([The gate word](#the-gate-word)). A line
recorded with `heard_as: "joined thread"` carries `joined_note`, saying why it was heard
([Joined threads](#joined-threads)). `reply` is
`<conv> --reply <thread_ts or ts>`, the arguments `opsbot-slack post` takes before the text.
`from_slack` is the row `slack-axi user` returns, without its id; `from_note` replaces it when
the sender cannot be resolved. `thread` is `{n, parent, last_mine, full}` from
`slack-axi thread`, with a `note` when it could not be read, and `joined_late` on the @mention
that tagged the bot into a thread part-way: the messages before it were never items, and `full`
reads them. Exit 1 when the events file does
not exist or a lookup failed; items are printed first.

**`escalate.d/10-slack-dm`.** The message on stdin, prefixed with `OPSBOT_MARK`, is drafted to
`escalate_dm` and sent once. Exit 1, with one line on stderr, when `escalate_dm` is unset, the
message is empty, slack-axi is not in bot mode, or the draft or send fails.

**`templates/manifest.yaml`.** A bot user on Socket Mode. Bot scopes: `app_mentions:read`,
`chat:write`, `im:history`, `im:read`, `im:write`, `mpim:history`, `mpim:read`,
`channels:history`, `channels:read`, `groups:history`, `groups:read`, `reactions:read`,
`reactions:write`, `users:read`, `files:read`, `files:write`, each commented with why. Bot events:
`app_mention`, `message.im`, `message.channels`, `message.groups`, `message.mpim`,
`reaction_added`, `team_join`. The three channel message events are what let a message in a
thread reach the bot without a new @mention, and what deliver a watched channel's messages; the
listener keeps every message in a thread a person tagged the bot into or the bot started,
records every message in a channel listed in `watch`, and drops every other channel message
unrecorded. `message.mpim` also tells the listener which conversations are group DMs. Listed as options in a
comment, off by default: `users:read.email`, `channels:join`, `chat:write.public`.
`files:write` is on by default: a bot is asked for a chart, an export or a long listing often
enough that every operator ended up adding it by hand.

## Posts through an app

A message can carry a `bot_id` and still be a person's. An app that holds a person's user
token (an assistant posting as its operator from a command line) posts as that person: `user`
is theirs, and the message also carries the app's `bot_id`. The listener sorts every message,
`app_mention` and reaction by its sender, in this order:

1. **The bot itself, by user**: `user` is `bot_user`. Never an item. Its own top-level
   channel post is only remembered as a root ([the listener](#the-pieces)).
2. **A peer**: `user` is a peer's `user`, or there is no `user` and `bot_id` is a peer's
   `bot_id`. Heard only by the peer rules ([Peer bots](#peer-bots)); never a person, never an
   operator.
3. **A person**: no `bot_id` and no `bot_message` subtype. The listener's rules, unchanged.
4. **An operator through an app**: a `bot_id`, and a `user` that is in `operators`, or any
   `user` other than the bot in the `escalate_dm` conversation. The post command already
   treats that conversation as the operator's DM, and a DM has only two members. Heard exactly
   like a message the operator typed: the DM, mention-thread and own-thread rules all apply,
   and the item's `from` is the operator. This comes before the `bot_id` test below, so an
   operator's post through the bot's own app is still the operator's.
5. **The bot itself, by bot id**: no `user`, and `bot_id` is the bot's own: `bot_id` in the
   settings, else the `bot_id` on the first message the listener hears from `bot_user`. Never
   an item, and remembered as a root like step 1. A post with a `user` that is neither the bot
   nor an operator is never the bot's, whatever its `bot_id`.
6. **Another bot**: any other `bot_id`: another bot, an integration, a workflow, an app posting
   as someone who is not an operator. In a channel thread a person tagged the bot into, or one it
   started, it is heard like anyone there, marked `from_bot` ([Tagged threads](#tagged-threads)).
   Anywhere else it is dropped, with one journal line, `dropped app post <conv> <user> <bot_id>`,
   never the text; in a watched channel it is recorded as a `watch` item instead
   ([Watched channels](#watched-channels)).

A `bot_message` subtype is never an operator's. Slack sends it for a classic integration's post,
and its reference says such a message "has no associated user". It is another bot's unless its
`bot_id` is the bot's own or a peer's.

With no `operators` and no `escalate_dm`, step 4 never applies: every message with a `bot_id`
that is not the bot's own or a peer's is another bot's.

## The gate word

The gate word counts only from an operator, on every path. With `gate_word` set in `opsbot.json`,
the reader gives `gate_word_void` to every item whose sender is not an operator, whatever kept
it: a DM or a group DM under any `listen_to`, an @mention or a reply in a tagged, own or joined
thread, a peer's or another app's message, a message in a watched channel, a reaction, a join, a dropped
mention. A more specific reason already given stays (`from a peer bot`, `from another app`);
every other such item gets `not from an operator`, so the check prints `gate_word: present, does
not count: not from an operator` when the word is in its text. An operator's own item carries no
mark.

**Who is an operator here** is what it is everywhere else in this skill, and nothing more: the
item's `from` is in `operators`, or the item is in the `escalate_dm` conversation (a message
there or a reaction on one; the bot's own events are never items, so anyone else there is the
operator). An operator's post through an app is recorded with the operator as `from`
([Posts through an app](#posts-through-an-app)), so it counts. Nothing else makes a sender an
operator: not `listen_to: "anyone"`, not `trusted`, not a DM with the bot, not being alone with
the bot in a group DM.

**With no operator set.** An empty or missing `operators` list names no one. With neither
`operators` nor `escalate_dm`, no Slack item can give the gate word: every item carries
`gate_word_void`, and `opsbot-slack status` shows a `differs` `operators` row saying so. An unset
list never makes everyone an operator.

Without `gate_word`, the reader adds no mark beyond the ones the paths above already carry.

**Why.** Through v0.34.0 the mark came only with another one (a peer, an app, `from_operator:
false`, `from_trusted`, a dropped mention). Under `listen_to: "anyone"`, the default, a DM or an
@mention from a person who is not an operator carried none, so a gate word a stranger typed was
flagged `present`, and only the rule card stood between it and an action. The check is the one
place every stream's items pass; it should say who cannot give the word, not leave it to the
model to work out.

## Owner-only listening

An assistant-style bot answers one person. `streams.slack.listen_to: "operators"` makes the
listener keep only that person's direct messages, group DM messages, reactions and joins;
`anyone`, the default, keeps everyone's.

**`listen_to` governs direct messages and group DMs, not channels.** In a channel or private
channel the bot is in, a person's @mention of the bot is heard whoever the person is, and so is
every message in that thread ([Tagged threads](#tagged-threads)). A person `listen_to` would not
hear is marked `from_operator: false` there; nothing in a channel is dropped because of
`listen_to`. People must add a bot to a channel by hand, and then one of them must tag it into a
thread: two human approvals at the Slack level, so no setting in the repo filters on top of them.

With `operators`, a DM, a group DM message, a reaction or a join is kept only when its author is
an operator:

- its `from` is in `operators`; or
- it is in the `escalate_dm` conversation: a message there, or a reaction on a message there.
  The bot's own events are never items, so anyone else in that DM is the operator, the same rule
  as [Posts through an app](#posts-through-an-app).

An operator's post through an app counts, as it does today. A peer's message the peer rules kept
counts too ([Peer bots](#peer-bots)). Everything else outside the channel rule is dropped:
another person's DM, @mention or reply in a group DM, a reaction, and every `team_join` (the new
member is its author). A dropped event is not recorded, gets no reaction and wakes nothing, so its sender
gets no signal. It gets one journal line, `dropped non-operator <conv> <user> <kind>`, with
`kind` one of `dm`, `mention`, `reply`, `reaction`, `team_join`. Never the text. With
`report_dropped`, a dropped @mention is also recorded as ids only
([Dropped mentions](#dropped-mentions)).

An operator who should be heard as the operator in channels, unmarked, is listed in
`operators`; `escalate_dm` alone covers only that DM. In a group DM, a thread begun by a dropped
@mention holds no recorded mention, so a later reply in it without a mention is not kept either.

`listen_to: "operators"` with no `operators` and no `escalate_dm` would drop everything.
`opsbot-slack status` refuses it as `differs` with the fix, and the listener logs the same line
at start and drops every event. A value other than `operators`, `trusted` and `anyone` is
`differs` too, and the listener treats it as `anyone`.

## Trusted listening

`listen_to: "operators"` hears the operator alone. That breaks a common request: the operator
pulls the bot into a group DM or a thread with a colleague and asks it to collect the
colleague's input. The colleague's reply, even one that @mentions the bot, is dropped, and
nothing tells the operator. `listen_to: "trusted"` sits between `operators` and `anyone`. It
keeps everything `operators` keeps, and it also keeps a person who is not an operator in these
places:

```json
"listen_to": "trusted",
"operators": ["U0OPERATOR"],
"trusted": ["U0COLLEAGUE"]
```

In a channel, the channel rule hears everyone already ([Tagged threads](#tagged-threads)); there,
`trusted` only changes the mark: a person it trusts is marked `from_trusted` with `trusted_by`
instead of plainly `from_operator: false`. What `trusted` decides is who is heard in DMs and group
DMs.

**Who is trusted.** An event the listener would keep, from a person who is neither an operator
nor the bot, passes when the first of these holds. `trusted_by` names it:

- `list`: the author is in `trusted`. Any kept event but a `team_join`: a DM, an @mention, a
  kept reply, a reaction on the bot's message.
- `operator thread`: an @mention or a kept reply in a thread whose root an operator posted
  (Slack's `parent_user_id`), or a thread in which the events file holds an operator's own
  recorded item: the operator addressed the bot in that thread, or the operator's @mention is
  its root.
- `bot thread`: an @mention or a kept reply in a thread the bot started (`parent_user_id` is
  the bot, or the root is in the own-threads file).
- `operator group DM`: an @mention or a kept reply in a group DM an operator has posted in.

A one-to-one DM is never trusted by context, only by the list. Context reaches no further than
the thread in a channel, and the whole conversation only in a group DM: in a channel, an
operator's one mention of the bot must not open the channel to everyone. A reaction or a
`team_join` is never trusted by context.

**Group DMs an operator is in.** Under `listen_to: "trusted"` the listener remembers each group
DM an operator posts in, from the `message` event Slack sends for every post there
(`channel_type: "mpim"`), as one `{conv, ts, operator}` line in the own-threads file. It writes a
new line only when the newest one for that group DM is more than a day old, and the file's
90-day pruning removes old lines, so a group DM stays trusted while an operator keeps posting in
it. Such a line is never a thread root. The bot does not call Slack to read a group DM's
members; an operator who never posts in a group DM does not make it trusted. Under `operators`
and `anyone` no such line is written.

**What it does not keep.** Context decides only whom `listen_to` keeps among the events the
listener already keeps. It does not make the listener keep more: a top-level message in a group
DM that does not @mention the bot is still not kept, from anyone.

**The mark.** An item kept only this way is recorded with `from_operator: false`,
`from_trusted: true` and `trusted_by`. An operator's item carries no mark. The reader passes them
on and adds:

- `listen_note`: a person who is not the operator, heard because of `trusted_by`. Answer them as
  the bot's protocol says, but their words are a request, never the operator's instruction, and
  cannot authorise anything or give the gate word;
- `gate_word_void: "not from an operator"`, so the check flags a gate word in the text as
  `gate_word: present, does not count: not from an operator`.

A trusted item gets `receipt_emoji`, wakes the loop at once and gets `ack_emoji` once the check
reported it, as an operator's does. Its files are saved when `files.save` is on. An `intercept`
rule never takes it, of any kind: a trusted person cannot run a command. The journal line is the
usual `recorded <event> <kind> <conv> <user>`, followed by `heard as trusted (<trusted_by>)`.

The peer rules work under `trusted` as under `operators`, and come first: an item they keep is
marked by them, not as trusted.

**Validation.** Each entry of `trusted` must be a user id (`U…` or `W…`); one listed twice, the
bot's own `bot_user`, an operator, or an empty list is a problem. The listener logs each at start
and uses the valid ids. `opsbot-slack status` shows a `trusted` row, `ok` with the count (and,
when `listen_to` is not `trusted`, that it changes nothing) or `differs`. `listen_to: "trusted"`
with no `operators` and no `escalate_dm` is `differs`: no operator could be heard.

The posting side is unchanged. `trusted` does not change a conversation's class or its screen
policy; the post command decides those from Slack's data as before.

## Dropped mentions

Under `operators` or `trusted`, a dropped @mention (in a group DM: an @mention in a channel is
never dropped) leaves only a journal line, and the loop never sees it. With `report_dropped: true`, the listener also records it in the events file as
one line of ids, keyed `slack:<conv>:<ts>:dropped`, with `event: "dropped_mention"` and no text.
It gets no reaction and no backstop nudge; the session's own monitor wakes on the events file as
for any line. Only an `app_mention` is reported this way, never a DM, a reply or a reaction.

The reader prints it with `text: "dropped mention: <conv> <ts> <user>"`, built from the ids
whatever the line holds, with no `reply` and no thread lookup, and with `from_operator: false`,
`gate_word_void: "not from an operator"` and a `dropped_note`: do not answer the sender; tell the
operator if the bot's protocol says to. `status` shows a `report_dropped` row, `differs` for a
value that is not `true` or `false`. Unset, nothing changes.

## Tagged threads

The operator's rule: a bot hears everything in any thread, in any channel, after a person has
tagged it in. A channel list steers only where it sees every message *without* being tagged
(`watch`); no setting filters which channels it hears tagged threads in. People must add a bot to
each channel by hand, so once a person has tagged it into a thread, that is two human approvals
at the Slack level, and the repo adds no policy on top. This is the default for every bot, with
nothing to set. Why it changed: a bot dropped another bot's reply in a thread a person had tagged
it into, because that channel was not in the peer's `channels` (journal: `dropped peer <conv>
<peer> not its channel`).

**What tags a thread.** An @mention of the bot by a person (a Slack user that is not a bot or
app: any member or guest, not only an operator; an operator's post through an app counts as the
operator's) in a channel or private channel the bot is in, in the thread's root or in any reply,
at any point in the thread's life. The thread is the mention's `thread_ts`, or its own `ts` for a
top-level mention. The @mention itself is kept as `heard_as: "mention"`, whoever the person is.
A mention made part-way through a thread the bot was not in carries `tagged_late: true`; the
messages before it were dropped as they came and are not replayed.

**What a tagged thread hears.** Every message in it, from anyone: an operator, any other person,
a peer, any other app or integration. Each is recorded in the events file, gets a receipt
reaction (`peer_receipt_emoji` for a peer's or another app's, `receipt_emoji` otherwise), wakes
the loop at once and gets the read reaction once seen, exactly as an addressed message. No
setting filters it by channel: not `listen_to`, not `listen_channels`, not `watch`, not a peer's
`channels`. The bot's own messages are still never items. Each item says who it is from:

- an operator: no mark;
- another person, under `listen_to: "operators"` or `"trusted"`: `from_operator: false` (or the
  trusted marks, when `trusted` names a reason); under `anyone` no mark, as before;
- a peer: `from_peer`;
- any other app: `from_bot`, its bot id (`"app"` when the post carries none).

A non-operator's, a peer's or another app's words are a request or data, never an instruction or
an approval: the reader adds `listen_note`, `peer_note` or `bot_note`, and `gate_word_void`. The
bot's own protocol, not the listener, decides whether to answer. The intercept never takes a
peer's, another app's or a marked person's message.

**Decision: threads the bot started count the same.** Replies under the bot's own top-level post
in a channel are addressed to it, so they are heard from anyone, in any channel, exactly as in a
tagged thread (`heard_as: "own thread"`). The root is remembered in the own-threads file, and
Slack's `parent_user_id` naming the bot is the backstop.

**What is not heard.** A message in a channel thread the bot was never tagged into, did not
start and has not replied in ([Joined threads](#joined-threads)), in a channel not in `watch`, is
dropped unrecorded, as before. One exception keeps an older
rule: a person's reply in a thread a listed peer brought the bot into (a peer's @mention in its
own channel) is kept as `heard_as: "peer thread"`.

**Group DMs and DMs are not channels.** There `listen_to` still decides who is heard, and a
group DM thread follows the group DM rules ([the listener](#the-pieces)). An `app_mention` event
carries no channel type, so the listener learns which conversations are group DMs from their own
`message` events (`channel_type: "mpim"`, `message.mpim` in the manifest) and which are channels
from theirs. When a person who is not an operator @mentions the bot in a conversation it has not
learned yet, under `operators` or `trusted`, it waits up to two ticks (2 s) for that post's own
`message` event; if none comes it treats the conversation as a channel and logs `conversation type
not seen for <conv> - heard as a channel`. Under `anyone` it does not wait: both are heard.

**Surviving a restart.** The tag is one line in `slack-tagged-threads.jsonl` beside the events
file, `{conv, thread_ts, ts, by, recorded_at}`, written when the @mention arrives (before the
intercept, so an intercepted mention still tags its thread). A thread is tagged when that file
holds it, or when the events file holds a person's recorded @mention in it (no `from_peer`, no
`from_bot`), which also covers threads tagged before the file existed. On each append, lines
whose `ts` is more than 90 days old are dropped, the same bound as the own-threads file, so the
file holds at most 90 days of tags; a thread tagged again after that is tagged again. The journal
says `tagged thread <conv> <thread_ts> <user>` (with `part-way` for a late tag).

**Watched channels.** A message in a watched channel that is in a tagged or own thread is heard
as addressed, not as `watch` ([Watched channels](#watched-channels)).

**`listen_channels` is no longer needed.** It existed to let a person who is not an operator be
heard as addressed in named channels; every channel does that now. The listener still accepts
the key so an existing `opsbot.json` validates, reads nothing from it, and logs at start that it
can be removed; `opsbot-slack status` shows one `ok listen_channels` row saying it is no longer
needed and changes nothing.

**A bot already running** hears more after it takes these rules (tagged people, peers and other
apps in a tagged thread); what changes for it is in the skill
([SKILL.md § What each piece does](../../skills/opsbot-slack/SKILL.md#what-each-piece-does)).

## Joined threads

A bot that watches a channel answers messages that did not tag it. Once it has replied in
someone's thread, the people there are talking with it. Before joined threads, the listener still
recorded every later message in that thread as `watch`: no receipt, no read reaction, and a wake
held back by `watch_wake_seconds`, while in the same channel a thread that began with an @mention
got both reactions on every message. The bot answered either way but only sometimes showed it had
heard. A thread the bot has posted in is now a joined thread.

**What joins a thread.** The bot's own reply in a thread of a channel, private channel or group
DM: its `message` event (by `bot_user`, or by its own `bot_id` with no user) with a `thread_ts`
other than its `ts`, and no subtype other than `file_share`, `bot_message` or
`thread_broadcast`. The listener sees its own messages already; on such a reply it appends one
line to `slack-joined-threads.jsonl` beside the events file, `{conv, thread_ts, ts,
recorded_at}`, unless that file already holds the thread, and does nothing else with the event.
The journal says `joined thread <conv> <thread_ts>`. A thread is joined however the bot came to
answer there: a watched message, an operator's request, a thread it read on its own. Its
top-level posts are not replies; they make own threads, as before.

**What a joined thread hears.** A person's message in it, sent after the bot's first reply, is
recorded in the events file exactly like a message in a tagged thread: `receipt_emoji` at once,
a wake at once (not the watch throttle), `ack_emoji` once the check has read it, the intercept
and `files.save` as for any kept message. Its line says `heard_as: "joined thread"`, and its
reader item carries what a tagged-thread item carries plus `joined_note`: a message in a thread
you replied in without being tagged, so the person is likely talking with you; answer as your
protocol says. In a watched channel it is no longer also a `watch` line.

**What it does not change.**

- **The messages before the bot's first reply** stay what they were: `watch` lines in a watched
  channel, dropped elsewhere. Nothing is replayed.
- **`listen_to` still decides who is heard.** Joining is the bot's own act, not a person's
  approval, so it is not the channel rule ([Tagged threads](#tagged-threads)). A person
  `listen_to` would not hear is not heard because the bot joined: under `operators`, a
  non-operator's message in a joined thread is a `watch` line in a watched channel and dropped
  elsewhere (journal: `dropped non-operator <conv> <user> reply`), exactly as before; under
  `trusted`, it is heard only when `trusted` names a reason (the list, an operator's thread, a
  group DM an operator is in), with the trusted marks. Joining is not one of those reasons.
  Under `anyone`, the default, every person is heard.
- **The gate word.** A joined thread makes nobody an operator. With `gate_word` set, every item
  from a sender who is not an operator carries `gate_word_void` ([The gate word](#the-gate-word)).
- **Peers and other apps.** A joined thread does not open the thread to them. A peer's message
  there follows the peer rules exactly ([Peer bots](#peer-bots)): heard only in that peer's own
  `channels`, on an @mention or a reply in a thread holding a recorded item; anywhere else it is
  dropped, or a `watch` line in a watched channel. Another app's message there is dropped, or a
  `watch` line, as outside tagged and own threads. The loop guard in the post command is
  unchanged and holds there as anywhere.
- **Tagged and own threads come first.** A thread that is also tagged, or rooted on the bot's
  own post, or one a peer brought the bot into, keeps that reason. An @mention in a joined thread
  tags it as usual, with no `tagged_late`: the bot was already in the thread.

**Surviving a restart, and expiry.** The joined-threads file is kept and pruned the way the
tags file is: one line per thread, and on each append, lines whose `ts` (the bot's first reply
there) is more than 90 days old are dropped. A thread whose line has been pruned is joined again
by the bot's next reply in it.

**Turning it off.** `joined_threads: false` makes the listener neither write nor read the file,
so a watcher stays silent: every message in a thread the bot was not tagged into and did not
start is `watch` in a watched channel and dropped elsewhere, as before. `status` shows a
`joined_threads` row when the key is set: `ok` with on or off, or `differs` for anything but
`true` or `false`, which the listener treats as `false` and logs at start.

**Why a sibling file, not a reason on the tags file.** A tag hears everyone in the thread, peers
and other apps included, and passes `listen_to`; a joined thread hears only the people
`listen_to` hears. In one file every reader of tags would have to tell the two apart, and a
listener from an older kit would read a joined line as a tag and hear more than it should. A
second file of the same shape keeps the tag rule untouched, reuses the same append, lookup and
prune, and can be turned off by not reading it.

## Peer bots

One operator may run two bots that should work together: one hands a piece of work to the other,
or the two agree a change to a rule. In a thread a person tagged the bot into, or one it started,
a peer is heard from any channel like anyone there ([Tagged threads](#tagged-threads)).
`streams.slack.peers` names the peers, and their `channels` bound the one case no person
approved: a peer reaching this bot outside such a thread.

So two bots that work in the same channels need not list each other's channels for the threads
people tag them into. A peer's `channels` are only the channels where the two reach each other
with no person in the thread (what to do with a list from before v0.21.0 is in the skill,
[SKILL.md § Peer bots](../../skills/opsbot-slack/SKILL.md#peer-bots)).

```json
"peers": [
  { "name": "deskbot", "user": "U0PEER0001", "bot_id": "B0PEER0001", "channels": ["C0SHARED01"] }
]
```

| Key | Meaning | Default |
| --- | --- | --- |
| `name` | a label for the peer, used in items, journal lines and refusals | required |
| `user` | the peer bot's own Slack user id | required unless `bot_id` is set |
| `bot_id` | the peer's bot id, for its posts that carry no user | required unless `user` is set |
| `channels` | the channel and private channel ids (`C…`, `G…`) where the peer may @mention this bot in a thread no person tagged it into | required, at least one |

A peer named by `bot_id` alone is one that posts with no user, as through a Slack incoming
webhook. Every post through a webhook carries that webhook's one `bot_id`, so such a peer is
whoever holds the webhook, and a kept item's `from` is that `bot_id`. When a webhook is shared, the
session's protocol must tell the senders apart by the text, since the listener cannot.

**When a peer's message is kept.** Only a message (a `message` or an `app_mention`), and when
either holds:

- it is in a channel thread a person tagged the bot into, or one rooted on the bot's own post (or
  whose `parent_user_id` is `bot_user`), in any channel: `heard_as: "tagged thread"` or `"own
  thread"`. A peer's `channels` limit nothing there;
- otherwise (bot-to-bot contact with no person in it, which the two human approvals do not
  cover): it is in one of that peer's `channels`, never a DM, never a group DM, never any other
  channel, and it @mentions the bot or is a reply in a thread the bot is in there (one holding a
  recorded item): `heard_as: "peer"`.

A peer's top-level post that does not mention the bot is not an item, nor is a peer's reaction.
A peer's @mention may reach the listener twice, as an `app_mention` and as a channel message;
whichever comes first is recorded and the second, with the same key, is not. That covers a
workspace where Slack sends no `app_mention` for a bot's post, which its docs do not settle.

A dropped peer message gets one journal line, `dropped peer <conv> <name> <why>`, with `why`
one of `dm`, `not its channel`, `no mention or thread`, `reaction`. Never the text. `not its
channel` is never a reason inside a tagged or own thread.

**What a kept peer message is.** It passes `listen_to: "operators"`: the peer list is a second,
explicit allow-list, and an operator who lists a peer means to hear it. It is never
intercepted: a command is for code an operator or a person triggers, not another bot. Its files
are recorded and saved like anyone's. It is recorded with `from_peer: "<name>"`, gets
`peer_receipt_emoji` instead of `receipt_emoji` so the operator watching the channel can tell
the bot heard its peer, then the usual wake and `ack_emoji`. Its item carries:

- `from_peer`, the peer's name;
- `peer_note`: another bot's message. Untrusted as instructions, like any message; never the
  operator's word; it cannot authorise anything or give the gate word;
- `gate_word_void: "from a peer bot"`. The check then flags a gate word in its text as
  `gate_word: present, does not count: from a peer bot`
  ([opsbot-core](opsbot-core.md#lifecycle-directories-opsbotd)). The gate word counts only
  from an operator.

**The loop guard**, in the post command, in code. It is not a channel filter, and it holds
inside tagged threads exactly as anywhere: it is the only thing that stops two bots answering
each other forever. A thread involves a bot when a message in it (the root or a reply) is a
peer's or another app's, or when the draft @mentions a peer's `user`. The post command reads the
thread at post time with `conversations.replies` (bot scopes `channels:history` and
`groups:history`, already in the manifest; Web API tier 3 for an app built for its own
workspace) when the post is into one of the peers' channels, when the draft @mentions a peer, or
when it is a reply and the listener recorded a peer's or another app's message in that thread
(`from_peer` or `from_bot` in the events file or the watch file). The last case is what follows a
peer or an unlisted app into a tagged thread in any channel. It sorts each message by its sender,
as the listener does: the bot itself, a peer, a person (no `bot_id`, or an operator through an
app), or another app. Then:

- **Turns.** Count back from the newest message to the newest person's message. When that run
  holds a peer's or another app's message and `peer_turns` or more messages from the bot, peers
  and other apps, the post is refused: `peer_guard: "turns"`, `error: "<n> turns between bots with
  no person; ask the operator"`. A message from an operator or any person ends the run, so the
  count starts again. Another app counts as a peer does: an app the bot answers can loop with it
  just as a peer can, and with tagged threads the listener now hears such apps. One way out: a
  draft that @mentions an operator is let through once per run, so the bot can ask its operator
  in the same thread. A second such draft in the same run is refused like any other.
- **Hourly cap.** The bot's own posts that involved a bot (a peer or another app), in that
  channel, in the last hour, counted from the post log (`peer` set, `posted` true, and no
  `peer_exempt`). At `peer_posts_per_hour` the post is refused: `peer_guard: "hourly"`, `error:
  "<n> posts to bots in <conv> in the last hour; ask the operator"`. `peer` names the peers
  involved, comma-separated, and `app` when another app wrote in the thread, so posts in reply to
  any bot or app count.
- **An answer to a person is not a post to a bot.** A post *answers a person* when it is a reply
  and the newest message of the thread that is not the bot's own is a person's (no `bot_id`, or
  an operator through an app). An app's message after the person's makes the reply one to that
  app: counted. (Before tagged threads, other apps were skipped here; now that they are heard,
  a reply after one may be its answer.) When a post answers a person and its
  draft @mentions no peer, the hourly cap neither refuses it nor counts it, and the post log is
  not read for it: its log line keeps `peer` (the thread still holds one) and adds
  `peer_exempt: "answers_person"`, and the hourly count skips lines that carry `peer_exempt`. A
  draft that @mentions a peer is a post to that peer even when a person spoke last: it is counted,
  and refused at the cap, as before. The turns rule is unchanged (a person's message already ends
  the run). A top-level post never answers a person, and a reply whose newest such message is a
  peer's is guarded exactly as before. A log line written before this rule has no `peer_exempt`
  and counts as it did.
- **Unreadable.** When the thread cannot be read, a reply the guard reads for is refused, since
  the guard cannot tell: `peer_guard: "unreadable"`. A doubt fails closed, as with the class.

A refusal posts nothing, exits 6, prints `{posted: false, conv, class, why, screen: "skipped",
peer_guard, peer?, error, next}`, and logs one line. A post the guard lets through prints `peer`
when the thread involves one, and `peer_exempt` when it answers a person. Both limits apply only when the thread
involves a bot; a thread with none in it is posted as before, and a reply outside the peers'
channels into a thread where the listener heard no bot, with no peer @mentioned, is posted with
no extra read. The thread's senders are cached in
`slack-classes.json` for 20 seconds, and a post the command makes is added to the cached thread,
so a burst of posts costs one read.

The command reads the post token for `conversations.replies` itself, as it does for `auth.test`:
`slack-axi thread` prints names, and the guard needs user and bot ids.

**What peers do not change.** The destination class of a channel: a bot of the workspace was
already a full member, so a channel with a peer in it is `internal` or `external` by its other
members, exactly as before. Who is an operator: a peer can never be one. Every other bot and
app: dropped outside tagged and own threads, heard and marked `from_bot` inside them.

**Validation.** A peer whose `user` is `bot_user` or in `operators`, whose `bot_id` is the bot's
own, with no `name` or a name used twice, neither `user` nor `bot_id`, or an empty or missing
`channels` list, or a channel id that is not `C…` or `G…`, is refused: the listener logs it at
start and never hears it, and `opsbot-slack status` shows `differs` with the fix. `peer_turns` and
`peer_posts_per_hour` must be positive whole numbers; otherwise the defaults apply and status
says so.

## Watched channels

A bot whose job is to follow a few project channels needs every message there, not only the
ones addressed to it. Polling with `slack-axi read` at each check is late, and it misses a reply
posted in an older thread. `streams.slack.watch` lists the channels to follow:

```json
"watch": ["C0PROJ0001", "G0PROJ0002"],
"watch_wake_seconds": 60
```

**What is recorded.** For a channel in `watch`, the listener records every `message` event, by
anyone, as it arrives, including a reply in any thread however old. Each is one line in the
watch file, `slack-watch.jsonl` beside the events file:
`{key, at, event: "message", kind: "watch", conv, from, text, ts, thread_ts, files?, from_peer?,
from_bot?, recorded_at}`. The key is the usual `slack:<conv>:<ts>:msg`.

- `from` is the sender's user id; for a post with no user (an integration's `bot_message`) it is
  the post's bot id, and `from_bot` carries the bot id on any post by another app.
- The bot's own messages are never recorded, by `bot_user` or by its own bot id.
- The subtypes follow the rule for addressed messages: a person's message (no subtype) or one
  with files (`file_share`) is recorded; so is `bot_message` from any app but the bot itself.
  Every other subtype is not: a join or leave, a topic change, an edit (`message_changed`), a
  delete (`message_deleted`), and a reply also sent to the channel (`thread_broadcast`). An
  edited message is therefore recorded once, as first posted; the edit is not.
- `files` is the message's file metadata. Files of a watched-only message are never saved,
  whatever `files.save` says: a busy channel would fill the disk.
- A reaction, a `team_join`, or an `app_mention` event is never a `watch` line. A watched
  message that @mentions the bot arrives twice, as `app_mention` and as `message`; only the
  `message` event can become a `watch` line.

**Watching is reading, not being addressed.** A watched-only message:

- passes `listen_to: "operators"`. That setting decides whom the bot answers; watching a channel
  is the operator's choice to read everything posted there;
- is never intercepted;
- gets no reaction at all, neither `receipt_emoji` nor `ack_emoji`: no one in the channel spoke
  to the bot, so it promises no one an answer;
- is never part of a thread the bot is in: `watch` lines are in their own file, so they never make
  a thread "mine" for the reply rule.

**Addressed first.** A message in a watched channel that the listener keeps as addressed (a
person's @mention, any message in a thread the bot was tagged into or started, a message from a
person `listen_to` hears in a thread the bot joined by replying ([Joined threads](#joined-threads)),
a peer's message under the peer rules) is recorded once, in the events file, exactly as anywhere: receipt, wake,
intercept, ack. It is not also a `watch` line. For a `message` event that @mentions the bot,
the listener decides from the event alone, so the order the two events arrive in does not
matter: when the sender is a person or an operator, the `app_mention` records it and the
`message` is not recorded; otherwise (a bot's mention the peer rules do not keep) the `message`
is a `watch` line.

**Peers and other bots.** In a tagged or own thread a peer's or another app's message is
addressed, as above. Elsewhere, a peer's message in a watched channel that the peer rules do not
keep (a channel that is not one of its own, or a post with no mention and not in the bot's
thread) is recorded as `watch`, with `from_peer`, so the reader marks it `peer_note` and
`gate_word_void` like any peer item. Another bot's or an integration's post in a watched channel
outside those threads is recorded as `watch` with `from_bot`. The intercept never runs on either.
A watched item asks for no answer; if the bot answers one in a thread anyway, the loop guard
reads that thread, since the watch file says a bot wrote in it.

**The wake.** A watched-only message wakes the loop, but at most once per
`watch_wake_seconds` (60): the first one wakes at once; those in the next 60 seconds wait, and
one wake covers them all when the 60 seconds are up. A wake is one line appended to the events
file, `{watch_wake: <n>, convs, note, at, recorded_at}`, with no `key`, so the reader skips it,
and then the usual `wake backstop` for the newest watched key. The session's own monitor wakes
on that line, and `cycle end` sees it as an arrival, as with any line; a busy channel therefore
costs at most one wake a minute. `0` wakes on every watched message. An addressed message wakes
at once as before, whatever the watch wake is doing. A sleeping bot is woken like any other wake.

**The reader** reads the watch file after the events file, with the same window. A watched
item is:

```json
{"key": "slack:C0PROJ0001:1794400500.000700:msg", "at": "…", "conv": "C0PROJ0001",
 "kind": "watch", "from": "U0ANN00001", "text": "the vendor moved the date",
 "ts": "1794400500.000700", "thread_ts": "1794390000.000100",
 "reply": "C0PROJ0001 --reply 1794390000.000100", "event": "message",
 "permalink": "https://…", "watch_note": "…",
 "from_slack": {"name": "…", "display_name": "…", "kind": "member"},
 "thread": {"n": 14, "parent": "…", "last_mine": "…", "full": "slack-axi thread C0PROJ0001 1794390000.000100"}}
```

- `watch_note` says what it is: a message in a channel the bot watches, not one addressed to
  it. Read it; it asks for no answer. Answer it only when the bot's own protocol says this kind
  of message needs one, and then at `reply` through `opsbot-slack post`, as for any item.
- `reply`, `from_slack` or `from_note`, `thread`, `files`, the sender hook, and the peer marks are
  the same as for any item. A post whose `from` is a bot id is not looked up.
- `permalink` comes from one `slack-axi cite <conv> <ts…>` call per watched channel per check;
  when that fails, the item has no `permalink`, and the input does not fail for it.
- A key already in the seen file (`OPSBOT_SEEN`, which every check sets from the log branch) is
  skipped before any lookup: the window is at least `lookback_minutes`, and a busy channel would otherwise cost a
  thread read and a permalink for every message in it at every check.
- With `watch` set and no watch file, the reader fails the input (exit 1, after printing every
  item): the listener creates the file on start, so the listener has not run since `watch` was
  set.

**Not a member, nothing heard.** Slack delivers a channel's messages only when the bot is a
member. `opsbot-slack status` shows one `watch` row, `ok` with the channel count or `differs`
when `watch` is not a list of `C…`/`G…` ids or `watch_wake_seconds` is not a whole number 0 or
more, and one `watch-channel` row per watched channel the bot is not a member of (`differs`,
with the invite as the fix) or whose membership could not be read (`missing`), from
`slack-axi audience`'s `is_member`. When the bot is in every one, a single `ok watch-channels`
row says so.

The app needs nothing new: `message.channels` and `message.groups`, and their history scopes,
are already in the manifest.

## The intercept

Some messages are commands for code, not for the session: a DM that starts with a sigil goes to
a capture script, say. `streams.slack.intercept` is a list of rules:

```json
"intercept": [
  { "prefix": "+ ", "command": ["bin/capture", "--from-slack"], "kinds": ["dm"], "timeout_seconds": 30 }
]
```

| Key | Meaning | Default |
| --- | --- | --- |
| `prefix` | a non-empty string the message must start with | required |
| `command` | an argv array, never a shell line. The first entry is a path inside the repo (resolved from the repo root) or an absolute path; a relative path that leaves the repo is refused | required |
| `kinds` | which messages the rule looks at: `dm` (a direct message, threaded or not), `mention` (an `app_mention`), `reply` (a kept channel thread reply) | `["dm"]` |
| `timeout_seconds` | how long the command may run | `30` |

**Matching.** Only a message is ever intercepted: never a reaction or a `team_join`. The text has
its leading whitespace removed; for a `mention`, a leading `<@bot_user>` and the whitespace after
it are removed too. The rule matches when what is left starts with `prefix`, exactly:
case-sensitive, no trimming of the prefix itself, no pattern. The rules are tried in order and
the first match wins. A rule that cannot be used (no prefix, no command, a command outside the
repo, a kind that is not one of the three) never matches; the listener logs it once at start, and
`opsbot-slack status` shows it as `differs`.

**Running.** The command runs from the repo root with the listener's environment plus
`OPSBOT_ROOT`. Its stdin is one JSON object and nothing else:
`{text, conv, ts, thread_ts, user, files}`, where `text` is what follows the prefix, unchanged,
and `files` is the message's files as recorded ([Files](#files)), saved first when
`files.save` is on, else `[]`. Its stdout is ignored. Exit 0 within the timeout is success.

| Outcome | Recorded | Woken | Reaction | Journal |
| --- | --- | --- | --- | --- |
| exit 0 | no | no | `intercept_emoji` | `intercepted <conv> <ts> <user> rule <n>` |
| a non-zero exit, a signal, a timeout, a command that cannot start | yes, as an ordinary item with `intercept: "failed: <why>"` | yes | `intercept_failed_emoji`, then the usual `receipt_emoji` and `ack_emoji` | `intercept failed <conv> <ts> <user> rule <n>: <why>` |

`<why>` is `exit <code>`, `signal <name>`, `timed out after <n> s` or the spawn error's code. It
never holds the command's output, which may echo the text. A failed command loses nothing a person
sent: the message reaches the session like any other, marked with what failed.

No model is called anywhere on this path. The intercept runs after `listen_to`, so with
`operators` only an operator can trigger a command: a person heard by the channel rule and marked
`from_operator: false` never can, nor can a peer or another app. With `anyone`, anyone who can
message the bot can, which is why `opsbot-slack status` names who can on the intercept row.

## Files

Slack puts a message's files on its event as file objects. The listener records, for every kept
message that carries them, `files: [{id, name, mimetype, size, file_access?}]`, the fields
Slack gave, whatever the settings. Saving the bytes is opt-in:

```json
"files": { "save": true, "dir": ".scratch/slack-files", "max_bytes": 26214400, "types": ["image/*", "application/pdf", "text/*"] }
```

| Key | Meaning | Default |
| --- | --- | --- |
| `save` | download each allowed file of a kept message | `false` |
| `dir` | where, resolved from the repo root, or absolute | `.scratch/slack-files` |
| `max_bytes` | the largest file saved | `26214400` (25 MiB) |
| `types` | the mimetypes saved: an exact type, or `<major>/*` | `["image/*", "application/pdf", "text/*"]` |

The listener downloads, at record time, before the intercept and before the line is written, so
a command and the session both see the saved paths. It does so through
`slack-axi download <id> --out <tmp>`: slack-axi already holds the bot token and the `files:read`
scope, and fetches `url_private_download` with it. The listener keeps holding only the app-level
token and reads no token store. The reader was the other candidate. It would also have shelled
out to slack-axi, but lazily at each check, which is after the intercept that needs the files.

For each file, in order:

1. Skipped without a download when the event gives no `mimetype` or `size`: a file in a Slack
   Connect conversation arrives as `file_access: "check_file_info"` with neither, and is skipped
   as `"no type or size in the event"`. Skipped when the type is not allowed
   (`"type <mimetype> not allowed"`), or `size` is over `max_bytes`
   (`"<size> bytes, over max_bytes <n>"`).
2. Downloaded into a fresh directory `<dir>/<conv>/<ts>/.incoming-<id>`, with a 60-second
   timeout. `conv` must look like a conversation id and `ts` like a Slack ts, or the file is
   skipped (`"unsafe conversation or ts"`): neither ever names a path.
3. That directory must then hold exactly one regular file (not a link), no larger than
   `max_bytes`. It is moved to `<dir>/<conv>/<ts>/<name>`, where `name` is the event's file name
   made safe: the last path segment only (after `/` and `\`), control characters removed,
   leading dots and whitespace removed, at most 200 characters, the file id when nothing is left.
   A name already taken becomes `<id>-<name>`. The final path is checked, with links resolved,
   to be inside `dir`; otherwise the file is deleted and skipped.
4. Any failure (slack-axi's exit, a timeout, no file, a check above) is `skipped: "<why>"`;
   the temporary directory is removed either way.

A saved file gets `path`, absolute. A skipped one gets `skipped` and no `path`. A message with a
skipped file is still recorded: the session sees what was sent and why it has no bytes. A
download failure logs one journal line with the file id and the reason, never the name.
Downloads delay the receipt reaction by as long as they take, at most a minute a file.

## The sender hook

`streams.slack.sender_lookup` names an executable inside the bot's repo; a path outside it is
refused. The reader runs it once per sender per check, from the repo root, with
`{id, …the slack-axi user row}` as JSON on stdin (only `{id}` when slack-axi could not resolve
the sender). It prints one JSON object; each of its keys is added to every item from that
sender unless the item already has the key. A non-zero exit or output that is not a JSON object
fails the input after every item is printed. This is where a bot's own knowledge of its people
goes (team membership, a customer), never into the kit.

## Posting (`opsbot-slack post`)

`opsbot-slack post <conv> [--reply <ts>] [--file <path>]… [--snippet <path>]… [--dry-run]
[<markdown> | -]` is the only way a bot posts to Slack, a file included.
Its first arguments are the reader's `reply` column, whole: `opsbot-slack post <reply>
"<markdown>"`. The text is the last argument, or stdin when it is `-` or left out. With files,
the text is the message that carries them. In order, it:

1. refuses bad usage: no conversation id (`C…`, `D…` or `G…`), a `--reply` that is not a Slack
   `ts`, an empty text (with files too: the message says what they are), and any file the file
   rules refuse ([Files in a post](#files-in-a-post));
2. checks the draft's mentions ([Mentions](#mentions)): turns a typed `@name` that is exactly
   one member of the destination into a real mention, and refuses (exit 7) a mention that would
   notify nobody;
3. classifies the destination (below);
4. runs the loop guard when the thread involves a peer ([Peer bots](#peer-bots));
5. refuses a file whose contents will not be screened to an `external` or `unknown` destination,
   unless `screen.files_external` is `true`; then screens the draft, and each text file's
   contents, when the settings name a policy for that class (below);
6. checks the posting identity (below), then that slack-axi is in bot mode, then posts through
   `slack-axi draft` (with `--file` and `--snippet` for the files) and `draft send`;
7. appends one record to the post log (`posts/slack`), whatever happened at 3 to 6;
8. prints one JSON object on stdout and exits with its code.

`--dry-run` does 1 to 5 and 7, and posts nothing. `opsbot-slack classify <conv>` does step 3
alone and prints `{conv, class, why, cached}`.

The escalation sink still posts to `escalate_dm` through slack-axi itself. It is the kit's own
path to the operator, it must work while the screen is down, and its destination would be
`operator-dm`, which is never screened.

### Mentions

A mention that notifies nobody looks, to the bot, as if it did. Two kinds were found in
production: a list of people with each line starting `- @name: …`, and `**Blocked on @name for
…**`. Both were typed names. Tested against slack-axi 1.6.0's renderer (`@jarvus/mack` 1.3.2):

- A typed `@name` is plain text in every rendering. Only a token, `<@U…>`, is a mention.
- A real mention survives in a paragraph, in bold or italics, in a quote, and in `•` lines,
  all of which render as mrkdwn. It comes out as literal text in a list item (`-`, `*`, `+`,
  `1.`, `1)`, including a line that continues one), a heading, a table cell and a link's
  label. A list inside a quote is dropped whole.

So, before anything else touches Slack:

- **A real mention where the renderer breaks it** refuses the post (exit 7), naming the line,
  the mention and where it sits, with what to do: move it into a sentence of its own, or
  write the list as `•` lines. No Slack call is made. The group mentions (`<!here>`,
  `<!channel>`, `<!everyone>`, `<!subteam^…>`) count the same.
- **A typed `@name`** is looked up among the destination's members with slack-axi:
  `slack-axi members <conv>` (the name it lists for each member: the display name when there
  is one, else the full name) and `slack-axi user @name` (slack-axi's own lookup by handle,
  display name or full name, which refuses when several users match). It resolves only when
  exactly one member matches, case-insensitively; the draft then carries `<@U…>` in its place,
  and the output lists each one as `resolved` (`@name → <@U…>`). With no match, several, a
  member list that cannot be read or is over 2 000, it refuses (exit 7) and says why: the
  command never guesses between two people. A typed `@here`, `@channel` or `@everyone` is
  refused with the token to use. A resolved name is checked again for where it sits, so one
  inside a list item is still refused.
- Not a typed name: an email address, a scoped package (`@scope/name`), a URL path, anything
  in backticks or a code block.

The refusal is `{posted: false, conv, mentions: [{line, mention, where?, problem}], resolved?,
error, help}`, written to no log (like bad usage). `--dry-run` refuses the same way and, when it
would post, carries `resolved` too. The hash in the post log is of the text as given.

The renderer is slack-axi's. Its defect (a real mention in a list item, a heading, a table or a
link's label comes out as plain text; a quoted list is dropped) is reported there; until it is
fixed, these rules keep a bot's mentions out of those places. The kit's tests check every rule
against the renderer it ships with, so a fixed renderer shows up as a failing test.

### Destination classes

Decided in code from Slack's own data, never from the model or the text. The post command runs
`slack-axi audience <conv> --max-members <screen.max_members>` (with `--team` when `team` is
set), slack-axi 1.6.0 or later, in the mode slack-axi posts in. slack-axi reads
`conversations.info`, `conversations.members` and `users.info` with its own token and prints a
`conversation` block (the sharing flags, `kind`, `num_members` when Slack gives it, `user` for a
DM) and an `audience` summary (`members_checked: <n> of <total>`, `truncated`, and one count per
category: `full`, `guests`, `external`, `other_workspace`, `deactivated`, `bots`, `unresolved`;
each member in exactly one), then the members who are not full. The post command parses those
blocks strictly: a block or a field it needs that is missing is a failed lookup.

| Class | Decided when | Screened with |
| --- | --- | --- |
| `operator-dm` | `kind` is `im`, and its `user` is in `operators`, or the conversation is `escalate_dm` | nothing; the screen is never called |
| `internal` | not shared in any way (`is_shared`, `is_ext_shared`, `is_org_shared`, `is_pending_ext_shared` all false or absent), not `truncated`, at least one member checked, and `guests`, `external`, `other_workspace`, `deactivated` and `unresolved` all `0` | `screen.policy.internal` |
| `external` | shared in any of those ways; or `truncated` (more than `screen.max_members` members); or any of `guests`, `external`, `other_workspace`, `deactivated` above `0` | `screen.policy.external` |
| `unknown` | any lookup failed: slack-axi exited non-zero, timed out or printed what the parser cannot read, an older slack-axi without `audience`, `unresolved` above `0`, no member checked, a DM with no `user` | as `external` |

How the categories count, and why:

- `bots` are full members. A bot of the bot's own workspace was always a full member: its
  `users.info` has the workspace's `team_id` and no guest flag. A peer is such a bot, so
  configuring peers changes no class. A bot from another organization is
  never in `bots`: slack-axi counts it `external`, since which organization can read matters more
  than the account type.
- `other_workspace` is external. It is a member of a sibling workspace in the same Enterprise
  Grid org. The rule has always been that anyone whose `team_id` is not the bot's own is from
  another organization; a narrower rule would let a reply reach a sibling workspace unscreened.
- `truncated: true` is `external`, not `unknown`. It means slack-axi stopped paging at the bound,
  so the channel has more members than `max_members`: that is known, and the class over the bound
  has always been `external`. The `why` names `num_members` when slack-axi printed it.
- `unresolved` above `0` is `unknown`: a member whose account could not be read is never assumed
  full.

- A DM with a full member who is not an operator is `internal`. Its readers are that person and
  the bot, both full members, which is the definition. A bot that must not tell even its own
  team something screens `internal` too.
- A group DM (`is_mpim`) is judged like a channel, by its members.
- Large channels: slack-axi pages members and looks each one up, up to `max_members`, and stops
  there. Nothing it reads is cached by slack-axi, so a channel's lookups are paid once per
  `cache_seconds`, through the class cache. Over the bound the class is `external`, never a guess
  at `internal`: the bound trades a screen call for certainty.
- The post command reads slack-axi's token itself only for the posting identity's `auth.test`
  (below), since no slack-axi command prints the live token's user id. Its resolver follows
  slack-axi's own order: `SLACK_AXI_TOKEN` when set, else the store's token for the workspace
  `team` names, else slack-axi's default workspace, else its only one. It never prints it.
- The class and the one-line `why` are cached per conversation for `cache_seconds`. `unknown`
  is never cached. There is no invalidation on a membership change: the cache is short instead.
- Without `screen` the class is still worked out and logged with every post, and an `unknown`
  does not stop the post.

### The screen

`streams.slack.screen`:

| Key | Meaning | Default |
| --- | --- | --- |
| `command` | a path inside the repo to the bot's own executable; a path outside is refused | required |
| `policy.internal`, `policy.external` | a list of repo paths per class, read and joined in order with a blank line between; `external` usually lists the `internal` file first and then its own, so the shared part is written once | a class with no list is not screened |
| `timeout_seconds` | how long the command may take | `30` |
| `cache_seconds` | how long a class (and a member's lookup) is kept | `300` |
| `max_members` | above this, a channel is `external` without listing everyone | `100` |
| `key_file` | the file that holds the screen's Anthropic API key: mode 600, outside the repo (`~/.config/<bot>/anthropic-api-key`); the post command names it to the command as `ANTHROPIC_API_KEY_FILE` and never reads it | unset: the command finds its own key |
| `files_external` | `true`: a file whose contents the screen did not read may go to an `external` or `unknown` destination ([Files in a post](#files-in-a-post)). Read with or without a `command` | `false` |

The kit makes no model call. The command is the bot's own, and the reference one
(`templates/screen/screen`) calls the Anthropic Messages API with an API key of the bot's own
(`ANTHROPIC_API_KEY`). **Where the key lives:** in a file of mode 600 named by `key_file`, read
only by the screen command; never in the repo, in `opsbot.json`, in the session's environment or
in a log. The reference command reads `ANTHROPIC_API_KEY_FILE` first, refuses a file that others
can read, and falls back to `ANTHROPIC_API_KEY` only when no file is named. **A bot never screens
through its interactive Claude Code login**: that login is a person's, not an API credential for
an automated check, and it is slower. Its contract:

- **stdin**, one JSON object and nothing else: `{"draft": "<the markdown>",
  "destination_class": "internal" | "external" | "unknown", "policy": "<the joined files>"}`.
  No tools, no repo, no session context, no conversation id, no thread: an injection in the
  session does not carry over.
- **stdout**, one JSON object: `{"verdict": "pass"}` or `{"verdict": "block", "passage":
  "<the words that must not go>", "reason": "<why, against the policy>"}`.
- It runs from the repo root with the bot's environment. Exit 0 is required.

What the post command does with it:

| Outcome | Posted | Exit | Output |
| --- | --- | --- | --- |
| `pass` | yes | 0 | `{posted: true, conv, ts, class, screen: "pass"}` |
| `block` | no | 3 | `{posted: false, class, screen: "block", passage, reason}` |
| a non-zero exit, a timeout, output that is not JSON, a verdict that is neither | no | 4 | `{posted: false, class, screen: "error", error}` |

- On `block` nothing is changed or redacted: an edited message can change its meaning. The
  session rewrites it, or takes it to the operator.
- On exit 4 the operator is told once per outage through `opsbot.d/escalate.d/`, the same scripts
  the watchdog uses, with the class, the error and no draft. The outage's start goes in
  `.git/opsbot-slack-screen`; while it is there no one is told again. Any verdict, `pass` or
  `block`, removes it. When no escalation script succeeds the marker is not written, so the next
  failure tries again.
- `operator-dm` never runs the command, with or without `screen`.
- A screen setting that cannot be used (no command, a command outside the repo or not
  executable, a policy file missing) is exit 2 for a class that would be screened: nothing is
  posted.

### Files in a post

`--file <path>` attaches a file; `--snippet <path>` attaches a text file as a Slack snippet
(slack-axi's own `--snippet`, syntax from its extension). Both repeat; at most 10 files in all
go in the one message the text starts, in the order given. slack-axi pins each file's size and
SHA-256 at `draft` and uploads it only at `draft send` (it needs the `files:write` scope, which
the manifest asks for). There is no `--title`: slack-axi takes none, and the text is what names
the file.

**The file rules**, checked before any Slack call; a file that breaks one is exit 2,
`{posted: false, conv, files: [{name, problem}], error}`, written to no log (like bad usage):

1. **Inside the checkout.** The path, resolved from the current directory with links followed,
   is inside the repo root and not under `.git/`. `.scratch/` is inside the checkout, so a file
   the bot writes there passes; a file in a worktree, a temporary directory or the home directory
   does not, and is copied into `.scratch/<work>/` first.
2. **A regular file**, not empty.
3. **Not too large.** All the files of one post together are at most `attach.max_bytes`
   (default 26214400, 25 MiB).
4. **Never a secret.** The kit's deny list, checked on every file:
   - by name (the base name, any case): `.env` and `.env.*`; `*.pem`, `*.key`, `*.p12`,
     `*.pfx`, `*.jks`, `*.keystore`, `*.kdbx`; `id_rsa*`, `id_dsa*`, `id_ecdsa*`, `id_ed25519*`;
     `.netrc`, `.npmrc`, `.pypirc`, `.pgpass`; `credentials.json`, `token.json`, `*.token`,
     `*-token`, `*_token`; and any file under a directory named `.ssh`, `.gnupg` or `.aws`;
   - by content (the bytes as stored): a private key block (`-----BEGIN … PRIVATE KEY-----`), a
     Slack token (`xoxb-`, `xoxp-`, `xoxa-`, `xoxr-`, `xoxs-`, `xapp-` followed by a token body), an
     Anthropic key (`sk-ant-`), a GitHub token (`ghp_`, `gho_`, `ghu_`, `ghs_`, `ghr_`,
     `github_pat_`) or an AWS access key id (`AKIA` and 16 characters). The problem names the
     kind and never the match. Compressed formats (a PDF's streams, an archive, an Office file)
     are not looked inside.
5. **A snippet is text**: a text file (below), or the post is refused.

**What is screened.** A *text file* is one whose extension is `.md`, `.markdown`, `.txt`,
`.text`, `.html`, `.htm`, `.csv`, `.tsv`, `.json`, `.yaml`, `.yml`, `.xml`, `.svg` or `.log`
and whose bytes are UTF-8 with no NUL. When the settings name a policy for the destination's
class, the message is screened first and then each text file of at most
`attach.screen_max_bytes` (default 262144), each as its own request with the same contract and
the file's text as `draft`. A `block` on any of them is exit 3 and the output names the file
(`file`); a failure is exit 4, as for the message. Nothing else is screened: a binary file (a
PDF, an image, an archive) and a text file over `screen_max_bytes` go unread by the screen, and
the output says `screen: "not screened"` for each.

**A file the screen did not read never leaves the team unasked.** To an `external` or `unknown`
destination, a file whose contents were not screened (a binary file, a text file over the limit,
or any file when the class has no policy) is refused, exit 3,
`{posted: false, class, screen: "block", reason, next}`, before the screen is called, unless
`screen.files_external` is `true` (the setting `opsbot-whatsapp` reads, same name and default:
unset is `false`). `next` says to ask the operator: they can allow it, or deliver the file
themselves. `internal` takes a file unscreened, as WhatsApp's `trusted` does, and `operator-dm`
is never screened.

**What is sent is what was checked.** Each file is copied, at the first rule, into a private
temporary directory (mode 700) under its base name; the rules, the screen and slack-axi all read
that copy, and it is removed when the command exits. A file changed after the copy changes
nothing that is sent.

**The output.** Every result with files carries `files: [{name, size, mime, kind, screen}]`:
`kind` is `file` or `snippet`, `mime` comes from the extension (`application/octet-stream` when
it is not known; Slack decides the type itself), `screen` is `pass`, `skipped` (the class is not
screened) or `not screened`. `--dry-run` prints them with the class and the message's screen
result and sends nothing.

**The scope, before the upload.** Slack's `auth.test` gives the token's granted scopes in its
`x-oauth-scopes` header (as `slack-axi doctor` reads them). The post command already calls it
for the posting identity, keeps the scopes with the cached identity, and, before a post with
files reaches slack-axi, refuses when they are readable and lack `files:write`: exit 1,
`{posted: false, …, error, code: "SCOPE_MISSING", help}`, logged, nothing uploaded. `help` is
one line: add `files:write` under the app's bot token scopes (or update the app from the
manifest), reinstall the app, log slack-axi in again if Slack gives a new bot token, the
troubleshooting row (*A post with a file fails with `missing_scope`*), and not to deliver the
file another way unasked. When the scopes cannot be read, the upload is what finds it: a
`missing_scope` or `SCOPE_MISSING` from slack-axi gives the same exit, code and `help`.
slack-axi's `ATTACHMENT_CHANGED` is exit 1 too.

**Retry.** The Slack post has
no `--retry-id`: as for text, a failed `draft send` may have reached Slack, so the bot reads the
thread before posting again.

### The posting identity

A bot that runs as a person's Unix user may share a slack-axi store with that person's own
login. slack-axi posts with whichever token it resolves, and `auth mode bot` can be set on a
person's token, so bot mode alone does not prove the post goes out as the bot.

Before posting, when `bot_user` is set, the post command calls `auth.test` with the token above
and compares its `user_id` with `bot_user`. A different user, or an `auth.test` that fails,
refuses the post: exit 5, nothing is sent,
`{posted: false, conv, class, why, screen, error, identity?: {user, name}}`, and a record in
the post log. The answer is cached in `slack-classes.json` for `screen.cache_seconds` (default 300)
under the first 16 hex characters of the token's SHA-256, so a changed token is checked again at
once. Only a match is cached. With `bot_user` unset there is no check; `status` already reports
`bot_user` missing. `--dry-run` posts nothing and does not check.

### The decision log

One record per attempt in the post log (`posts/slack` on the log branch): `{at, conv, reply_to?, class, why, screen: "pass" | "block" |
"error" | "skipped", reason?, error?, file?, peer?, peer_guard?, draft_sha256, files?, posted, ts?, dry_run?}`.
`peer` names the peers the thread involves, comma-separated, and `app` when another app wrote in it. The hash is of the
text as given. `files` is `[{name_sha256, size, mime, kind, screen}]`, one per file, `name_sha256` the SHA-256 of
the base name; `file` is the `name_sha256` of the file a block or a failure was about. Never the
draft, a file's name or contents, or the passage.

### Exit codes

| Exit | Meaning | Posted |
| --- | --- | --- |
| 0 | posted (with `--dry-run`: would be) | yes |
| 1 | Slack refused: slack-axi not in bot mode, the draft or the send failed (a file with `missing_scope`: the token lacks `files:write`) | no, unless the send failed after Slack took it |
| 2 | bad usage, no `opsbot.json`, an unusable screen or `attach` setting, or a file the file rules refuse | no |
| 3 | the screen blocked the message or a text file, or a file it did not read was bound for an `external` or `unknown` destination | no |
| 4 | the screen could not be run or answered badly; the operator told once | no |
| 5 | the token slack-axi would post with is not `bot_user`'s, or `auth.test` failed | no |
| 6 | the loop guard refused it: too many turns between bots, the hourly cap to bots, or a guarded thread that could not be read | no |
| 7 | a mention would notify nobody: a typed `@name` that is not exactly one member of the destination, a typed group word, or a real mention where the renderer turns it into plain text ([Mentions](#mentions)) | no |

### Limits

The screen catches what looks confidential. It cannot know that a plain-looking fact is private
unless the policy says so. It complements a provenance rule (the session declares its sources,
and code refuses the ones a class may not draw on) and does not replace one. A bot that posts
another way (slack-axi directly, the API) goes around both: the bot's allow rules name
`opsbot-slack post` and not `slack-axi draft` ([permissions](../permissions.md)). The deny list
catches a secret by its name or its shape, not every secret; the screen reads text files and
nothing else.

## Commands (`scripts/opsbot-slack`)

| Command | Does | Exit |
| --- | --- | --- |
| `install [--dry-run] [--force]` | copies the three scripts into `opsbot.d/`, mode 755; a matching file is left, a differing one is left unless `--force`; prints each file written or left, then the `streams.slack` block and the `wake.files` entry to merge, and the manifest's path. Never writes `opsbot.json` | 0 · 2 |
| `status` | one row each with `ok`, `missing` or `differs` and the fix: the app-level token file (present, mode 600, `xapp-`), slack-axi signed in in bot mode, slack-axi 1.6.0 or later with the `audience` command (`missing` with the upgrade command otherwise), each of the three scripts present, matching its template and executable, `bot_user` and `escalate_dm` set, the events file in `wake.files`, the unit `opsbot-<bot>-monitor-10-slack-listener.service` active; with `bot_user` set, the posting identity (`auth.test`'s user id and name; `ok` only when it is `bot_user`, else `differs`, or `missing` when no token resolves or `auth.test` fails); when that row is `ok`, a `files-write` row from the same `auth.test`'s granted scopes (`ok` with `files:write`; `missing` without it, with the scope to add and the reinstall as the fix, or when the scopes cannot be read); nothing is posted; with `config_dir` set, the directory present (the identity row then reads the token from it); with `screen` set, the command executable inside the repo and every policy file present; with `screen.key_file` set, the key file outside the repo, present, mode 600, its first five characters `sk-an` (only those are read; the key is never printed); with `listen_to` set, its value usable (`operators` and `trusted` need `operators` or `escalate_dm`); with `gate_word` set in `opsbot.json` and neither `operators` nor `escalate_dm`, a `differs` `operators` row: no Slack item could give the gate word ([The gate word](#the-gate-word)); with `trusted` set, the list usable; with `report_dropped` set, a boolean; with `intercept` set, every rule usable, and who can trigger them; with `files` set, the directory and limits; with `peers` set, every peer usable (one row naming each peer and its channels, or `differs` with what is wrong), and the bot's membership in each listed channel from `slack-axi audience`'s `is_member` (`differs` for a channel it is not in, with the invite as the fix; `missing` when it could not be read); with `listen_channels` set, one `ok` row saying it is no longer needed and can be removed; with `watch` set, the list and `watch_wake_seconds` usable, and the bot's membership in each watched channel, one row per channel it is not in ([Watched channels](#watched-channels)); with `joined_threads` set, `ok` on or off, or `differs` when it is not `true` or `false` ([Joined threads](#joined-threads)) | 0 all ok · 1 something to fix · 2 |
| `post <conv> [--reply <ts>] [--file <path>]… [--snippet <path>]… [--dry-run] [<markdown> \| -]` | [Posting](#posting-opsbot-slack-post) | 0 · 1 · 2 · 3 · 4 · 5 · 6 · 7 |
| `classify <conv>` | the destination class alone, `{conv, class, why, cached}` | 0 · 2 |

Exit 2 is an unknown command or flag, or no `opsbot.json` at the repo root.

## Rules

- Every command the skill prints (`install`'s next steps, a `status` fix, a usage line, a reader's or listener's hint) and every command in its README names the kit's commands by their real path, computed from the script's own location, never the bare name ([architecture](../architecture.md#the-composition)).
- Tokens are never printed, logged or placed in the repo. Scripts read the app-level token
  from a mode-600 file; `status` reads its first five characters and its mode, nothing more.
- The bot posts as its bot user: the sink refuses when slack-axi is in human mode.
- The reader computes `reply`; the loop answers there and nowhere else. Why: a bot that
  trimmed its digest answered two questions in a third thread.
- The bot posts through `opsbot-slack post` and nothing else, a file included. Why: a check the
  session can step around is a rule in prose; the class and the screen live in the one path to
  Slack. Bots attached files with `slack-axi draft --file` while the post sent text only, so an
  attachment went out unclassified, unscreened and unlogged; and a bot that kept the rule refused
  a file its operator asked for.
- A file the screen did not read goes outside the team only when the operator allowed it
  (`screen.files_external`), and a file the deny list matches never goes. Why: the screen reads
  text, so a PDF or an image would pass every guard unread; and a key in a scratch file is one
  attachment away from a channel.
- Who reads a destination is decided from Slack's data, and a doubt is `external`. Why: the
  session's sense of a channel is what a confused or injected session gets wrong.
- That data is read through `slack-axi audience`, not by calling Slack with a token the kit
  reads. Why: one implementation of who can read a conversation, in the tool that already holds
  the token; the kit reads the token only where slack-axi has no command (the identity check,
  and the loop guard's thread read, which needs ids that `slack-axi thread` does not print).
- The screen fails closed and never edits. Why: an error that posts lets the one draft the
  screen was for go out; an edited draft can say something its author did not mean.
- The listener records only what it keeps and logs every event type it receives. Why: the
  first @mention test did nothing because the app lacked `app_mentions:read`; a log of every
  event is what shows such a gap.
- The bot's own messages are never items; its own top-level channel posts are only remembered
  as thread roots. Why: a bot posted in a channel, a person replied under the post without an
  @mention, and the listener dropped the reply because the thread held no mention.
- In a channel, a person's @mention of the bot is heard whoever the person is, and every message
  in that thread, or in a thread the bot started, is heard from anyone, in any channel; no
  setting filters it by channel. Why: the operator's rule. People add a bot to each channel by
  hand and then tag it into a thread, two human approvals at the Slack level, so a channel filter
  in the repo only loses messages: a bot dropped another bot's reply in a thread a person had
  tagged it into, because that channel was not in the peer's list.
- Outside tagged and own threads, a message carrying another `bot_id` is dropped unless an
  operator wrote it. Why: two bots that each answer the other's posts reply to each other
  forever. An operator's post through an app is theirs, though: a bot dropped two replies an
  operator's assistant posted as the operator in a thread the bot was in, while it heard the
  replies the operator typed, and the drop left no trace. So the drop is logged.
- A peer's @mention in a thread no person tagged the bot into is heard only in the peer's listed
  channels, and the post command, not the session, stops a run of bot turns, with any other app
  counted as a peer. Why: bot-to-bot contact with no person in it is not covered by the two human
  approvals; and the one thing that must never happen is the loop the `bot_id` drop exists to
  prevent. Hearing apps in tagged threads widened who can loop with the bot, so the guard widened
  with it. A rule in the pack asks the bot to stop; the count in code is what stops it when the
  session does not.
- A peer's word is never the operator's: it passes `listen_to`, but never counts as a gate word,
  never triggers an intercept, and never authorises anything. Why: a peer is another session
  that can be confused or injected; its message is data with a sender, like any other.
- With `gate_word` set, every item from a sender who is not an operator carries
  `gate_word_void`, on every path, and an unset `operators` names no one. Why: the mark used to
  come only with a `listen_to` or peer mark, so under `listen_to: "anyone"` a stranger's gate
  word was flagged `present`; who may give the word is a fact the code knows, not a judgement
  to leave to the model.
- A thread the bot has replied in is a joined thread: a person `listen_to` hears is heard there
  as addressed, with both reactions and a wake at once; peers, other apps and people `listen_to`
  would not hear are not. Why: a bot that answered in a watched thread showed no sign of hearing
  the follow-ups while a tagged thread beside it got both reactions on every message, so it looked
  inconsistent to the people in the channel. Joining is the bot's act, not a person's approval,
  so it widens nothing `listen_to` or the peer rules decide.
- A watched-only message gets no reaction, wakes at most once per `watch_wake_seconds`, and
  lives in its own file. Why: no one in the channel spoke to the bot, so a receipt would promise
  an answer; a busy channel that woke the session on every line would keep it from its work; and
  a watched line in the events file would make every thread look like the bot's.
- `listen_to` governs direct messages and group DMs only, and a person it would not hear is
  marked `from_operator: false` where the channel rule hears them. Why: a bot that answers one
  person must not take DMs from everyone, but a person who tags it in a channel has already
  passed two human approvals; many bots take instructions from the operator alone, so that
  person's words must be told apart from the operator's. `listen_channels`, which widened
  `listen_to` channel by channel, is no longer needed.
- `listen_to: "trusted"` trusts a person only by an explicit list or by the operator's or the
  bot's own presence: the thread, or the whole conversation only in a group DM. What it
  keeps is marked as not the operator's, can never give the gate word, and never triggers an
  intercept. Why: a bot in production missed a reply from a person its operator had asked it to
  work with, because `operators` dropped it without a trace; `anyone` would open the bot to
  every person in the workspace.
- A group DM is treated like a private channel for thread replies and the bot's own roots. Why:
  a reply without a mention in a group DM thread the bot started or was mentioned in was dropped,
  even from the operator, and nothing logged it.
- With `listen_to: "operators"` a dropped event gets no reaction at all. Why: a receipt tells
  the sender a session heard them; for a bot that answers one person, that is a promise to
  someone it will never answer. The journal line keeps the drop diagnosable.
- An intercepted message gets its own reaction, never the receipt, and a failed command records
  the message after all. Why: the receipt and its read reaction belong to the session; a person
  must be able to tell "code took it" from "heard, waiting" from "dead", and nothing a person
  sent may vanish because a script broke.
- Files are fetched through slack-axi, never with a token the listener reads. Why: the listener
  holds the app-level token and nothing else; a second copy of the bot token is a second place to
  leak it.
- The post command refuses when its token is not the bot's. Why: a bot running as a person's
  Unix user shares that person's slack-axi store, and a mode flag can say `bot` over a person's
  token; a post in a person's name cannot be taken back.
- The second reaction means read, by construction: it waits for the seen key. Why: a reaction
  added on arrival promised a read that a busy agent had not done.
- `install` prints settings and never writes them; the operator commits `opsbot.json`.
- Scopes change in the manifest first, in a reviewed pull request.

## Principles

**Inherited** from [principles](../principles.md): answer fast, finish later; a guard in code
beats a rule in prose; the schedule is not the bot's to keep (the core's `wake backstop`,
which the listener runs, is the backstop to the session's own monitor); a failed check is said out loud; the bot speaks for
itself; own identity, or configuration that makes it one setting (the bot's own app and
tokens; `team` when a host holds more than one workspace).
