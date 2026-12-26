# Skill: opsbot-discord

> The skill is [`SKILL.md`](../../skills/opsbot-discord/SKILL.md), with its
> [README](../../skills/opsbot-discord/README.md) for a person: they say how the work is done.
> This spec holds what stays constant and the contract the code is built to.

The bot in Discord, as its own bot user: a listener on the Discord Gateway that hears events the
moment they land, a heartbeat reader that turns them into check items, an escalation sink, one
command that installs and checks them, and the one command a bot posts with. It is the fifth
channel skill (`opsbot-<channel>` in [architecture](../architecture.md#the-composition)) and
gives a bot what [opsbot-slack](opsbot-slack.md) gives it, in the same shapes, as far as
Discord allows: a bot's cycle reads a Discord item the way it reads a Slack one, and answers it
through the same kind of command. Where this spec says nothing, the Slack spec's rule holds,
with Discord's names.

## Installs

```
skills/opsbot-discord/
  SKILL.md                                 when to use it, setup in order, the pieces, the rules
  README.md                                for a person: what the bot sees, the options; the
                                           setup with every click is docs/surfaces/discord.md
  scripts/opsbot-discord                   bash shim: runs the bundle beside it
  scripts/opsbot-discord.mjs               the bundle (built from src/opsbot-discord/), Node 22,
                                           no dependencies at run time
  templates/monitor.d/10-discord-listener  bash: runs the bundle's `listen`
  templates/heartbeat.d/20-discord-events  bash: runs the bundle's `check`
  templates/escalate.d/10-discord-dm       bash: runs the bundle's `escalate`
```

`opsbot-discord install` copies the three templates into the bot's `opsbot.d/`; the core runs
them by its directory contract ([opsbot-core](opsbot-core.md#lifecycle-directories-opsbotd)).
Each template runs `.agents/skills/opsbot-discord/scripts/opsbot-discord.mjs` (or
`OPSBOT_DISCORD` when set), so a kit update changes what runs without a reinstall. Not
self-contained `.mjs` templates like Slack's, because the settings validator could not then be
shared with `settings validate` without a second copy.

Outside the repo, on the bot's user:

| Path | What |
| --- | --- |
| `~/.config/<bot>/discord-bot-token` (`token_file`) | the bot token, mode 600. Never printed, logged or placed in the repo |
| `~/.cache/<bot>/discord-events.jsonl` (`events_file`) | the events file: the listener appends, the reader reads, the session's monitor wakes on it |
| `discord-watch.jsonl`, beside the events file | written only when `watch` is set: one line per message in a watched channel; never in `wake.files`; lines recorded more than 14 days ago are dropped |
| `discord-tagged-threads.jsonl`, beside the events file | the threads a person tagged the bot into: one `{conv, thread, id, by, recorded_at}` line each; written and read by the listener only; lines whose tag is more than 90 days old are dropped on each append |
| `discord-own-threads.jsonl`, beside the events file | the bot's own top-level posts in guild channels and the threads it created, remembered as thread roots: one `{conv, thread, recorded_at}` line each; same 90-day bound |
| `discord-listener.json`, beside the events file | the listener's last state, `{state: "connected" \| "parked", reason?, at}`, written on each change; `status` shows a parked listener and why |
| `discord-channels.json`, beside the events file | the cache of channel lookups (`{<id>: {type, guild_id, parent_id, recipient, at}}`) and of the posting identity (`{identity: {token, user, at}}`, `token` the first 16 hex characters of the token's SHA-256); never in `wake.files` |

In the repo: `posts/discord` on the log branch (the post command's decision log, written with
`opsbot-core log append posts/discord`); `.git/opsbot-discord-screen` (the screen's told-once
marker, never committed).

## Identity

The bot is a Discord **application with a bot user**, created by a person in the Developer
Portal; its token is the bot token. A bot never runs on a person's account: automating a user
account (a "self-bot") is against Discord's terms. The kit enforces it in code: the listener
refuses a session whose `READY` user is not `bot_user_id` or is not a bot, and the post command
refuses a token whose `GET /users/@me` is not a bot user with id `bot_user_id`.

## Settings (`streams.discord` in `opsbot.json`)

`opsbot-core settings validate` checks this block whole (the one channel block it reads inside,
since its validator ships in the core bundle); the listener's start and `opsbot-discord status`
run the same checks.

| Key | Meaning | Default |
| --- | --- | --- |
| `bot_user_id` | the bot user's id (a snowflake) | required |
| `operator_user_id` | the operator's user id: the escalation DM goes to them, a DM with them is `operator-dm`, and they are heard as the operator | required |
| `guild_ids` | the servers (guilds) the bot works in, at least one; an event from any other guild is dropped with one journal line, and the post command refuses a channel outside them | required |
| `token_file` | the bot token's file | `~/.config/<bot>/discord-bot-token` |
| `events_file` | the events file; must also be in `wake.files` | `~/.cache/<bot>/discord-events.jsonl` |
| `operators` | more user ids heard as an operator | none |
| `listen_to` | `anyone`, `trusted` or `operators`: who may reach the bot in a DM, and whose reactions it keeps. It does not limit channels ([Tagged threads](#tagged-threads)) | `anyone` |
| `trusted` | user ids heard in DMs under `listen_to: "trusted"`, marked `from_trusted` with `trusted_by: "list"` | none |
| `watch` | channel ids where every message, by anyone, is recorded as a `watch` item, threads under them included | none |
| `watch_wake_seconds` | at most one wake per this many seconds for watched-only messages | `60` |
| `peers` | other bots this bot runs with: `[{name, user_id, channels}]` | none |
| `peer_turns` | the most messages in a row between bots with no person between before the post command refuses another | `6` |
| `peer_posts_per_hour` | the most posts to bots in one channel in an hour | `20` |
| `receipt_emoji` | the reaction on arrival | `eyes` (👀) |
| `ack_emoji` | the reaction once the check reported the item | `gear` (⚙️) |
| `peer_receipt_emoji` | the reaction on arrival of a peer's or another bot's message | `robot_face` (🤖) |
| `ack_timeout_minutes` | how long the listener waits for the read | `30` |
| `wake_grace_seconds` | how long the listener waits for the session's own monitor before the backstop nudges | `20` |
| `lookback_minutes` | extra reader window before `OPSBOT_SINCE` | `30` |
| `internal_channels` | channel ids whose readers are all inside the bot's organization: the post command's `internal` class; a thread is judged by its parent | none: every channel is `external` |
| `allow_mentions` | `{everyone: true}` lets a draft mention `@everyone`/`@here`; `{roles: [ids]}` lets it mention those roles | none: refused |
| `screen` | the screen, as `streams.slack.screen` ([Posting](#posting-opsbot-discord-post)) | unset: nothing is screened |

An emoji setting is a Unicode emoji, a custom emoji as `name:id`, or one of the names the
Slack settings use (`eyes`, `gear`, `robot_face`, `white_check_mark`, `warning`,
`hourglass`), so a bot's settings carry over.

Validation: every id is a snowflake (17 to 20 digits); `guild_ids` a non-empty list without
repeats; `listen_to` one of the three, and `operators` or `trusted` with it as for Slack (an
operator listed in `trusted`, the bot in either, a repeat, is a problem); `watch` and
`internal_channels` lists of channel ids; a peer needs a `name` used once, a `user_id` that is
not the bot or an operator, and at least one channel; the numbers whole and positive
(`watch_wake_seconds` 0 or more); `allow_mentions` only the two keys; an unknown key is a
problem. `opsbot-core settings validate` refuses an `opsbot.json` with any of them.

## The listener (`monitor.d/10-discord-listener`)

A Gateway client on the bot token, with no SDK: Node 22's `fetch` and `WebSocket`.

**Connecting.** `GET /gateway/bot` for the URL, then `?v=10&encoding=json`. On Hello it sends
its first heartbeat after `heartbeat_interval × jitter` (a random fraction) and then one every
interval, with the last sequence number; a Heartbeat request is answered at once. A heartbeat
sent before the last one was acknowledged means a zombie connection: it closes with a code
other than 1000 or 1001 and resumes.

**Intents.** `GUILDS` (1), `GUILD_MESSAGES` (512), `GUILD_MESSAGE_REACTIONS` (1024),
`DIRECT_MESSAGES` (4096), `DIRECT_MESSAGE_REACTIONS` (8192) and `MESSAGE_CONTENT` (32768), 46593
in all. Message Content is privileged: it is switched on in the Developer Portal. Without it,
the content of a guild message that does not mention the bot arrives empty, so a tagged
thread's follow-ups and a watched channel's messages would be heard with no words; DMs and
mentions still arrive whole. The gateway closes with 4014 when it is not enabled.

**Resume and reconnect.** It keeps `session_id`, `resume_gateway_url` and the sequence number
from `READY`. It resumes (op 6 on `resume_gateway_url`) after a Reconnect (op 7), a close with a
code Discord marks reconnectable or with none, and an Invalid Session whose `d` is `true`. An
Invalid Session with `d: false`, or a resume that fails, waits one to five seconds and
identifies afresh on the cached gateway URL. Reconnects back off from 5 s, doubling, to at most
300 s; a connection that reaches `READY` or `RESUMED` resets the backoff. A close Discord marks
not reconnectable (4004 authentication failed, 4010 to 4014) parks the listener: it logs the
code, what it means and the fix once, identifies nothing more (each identify counts toward
Discord's 1000 a day, and a unit restarted every 30 s would spend them), and tries again only
when the token file changes or an hour has passed. A `READY` whose user is not `bot_user_id`,
or not a bot, parks it the same way.

**What it keeps**, from `MESSAGE_CREATE` and `MESSAGE_REACTION_ADD`, in this order:

1. The bot's own message (author `bot_user_id`) is never an item. Its top-level message in a
   guild channel is remembered as a thread root (a thread started from it has the message's
   id); a `THREAD_CREATE` whose `owner_id` is the bot remembers that thread too.
2. A guild not in `guild_ids`: dropped, `dropped guild <guild> <channel>`.
3. A **DM** (no `guild_id`): a person's message is kept, `heard_as: "dm"`, subject to
   `listen_to`. Another bot's DM is dropped (`dropped bot <channel> <user>`), a peer's too (a
   peer is never heard in a DM).
4. In a **guild channel or thread**, the [tagged-thread rule](#tagged-threads).
5. A **reaction** on the bot's own message (`message_author_id` is the bot) by a person: kept,
   `heard_as: "reaction"`, subject to `listen_to`; never a bot's.

Message types kept: `DEFAULT` (0) and `REPLY` (19). Every other type (joins, pins, thread
created notices, the thread starter message) is not a message to answer.

**Who sent it**: the bot (`self`); a peer (author id in `peers`); a person (`author.bot` not
true and no `webhook_id`); an operator (a person whose id is `operator_user_id` or in
`operators`); another bot (any other `author.bot` or `webhook_id`). Discord has no posts made
through an app with a person's token, so Slack's "operator through an app" has no Discord form.

Each recorded event is one line in `events_file`:
`{key, at, event, kind, conv, guild?, thread?, parent?, from, from_name?, text, id, reply_to?,
reaction?, files?, from_peer?, from_bot?, from_operator?, from_trusted?, trusted_by?, heard_as,
tagged_late?, empty_content?, recorded_at}`. `event` is `message` or `reaction`; `kind` `dm` or `group`; `conv`
the channel the message is in (the thread's id for a thread message); `thread` that same id and
`parent` its channel when the message is in a thread; `id` the message id; `reply_to` the
message it replied to. Keys: `discord:<conv>:<id>:msg` and
`discord:<conv>:<id>:<emoji>:<user>`. `files` is
`[{id, name, mimetype?, size, url}]` from the message's attachments. `empty_content: true` marks a
message that arrived with no text, files, embeds or stickers (the Message Content intent off).

On a message it reacts `receipt_emoji` (`peer_receipt_emoji` on a peer's or another bot's),
gives the session's own monitor `wake_grace_seconds` through `$OPSBOT_CORE wake backstop` (the
core's one wake routine, the same block as the other listeners), and reacts `ack_emoji` only
once `$OPSBOT_CORE log seen <key>` says the key is seen. It logs one line per dispatch it
receives, kept or not, and for a recorded one `recorded <event> <kind> <conv> <from> [peer
<name>] [bot <id>] [not an operator] (<heard_as>)`. Never the text, never the token. It
refuses to start when the token file is missing or readable by others.

## Tagged threads

The Slack rule, unchanged: a bot hears everything in a thread after a person tagged it there,
in any channel the bot can see, and every message in a thread it started.

- **What tags a thread.** A person's message that mentions the bot (`mentions` holds
  `bot_user_id`), in a guild channel or thread, whoever the person is. It is kept as
  `heard_as: "mention"`. In a thread, it tags that thread. At the top of a channel, it tags the
  thread that would be started from it: Discord gives a thread started from a message that
  message's id, so the bot's own answer (the post command starts that thread) and everything
  after it are heard. A mention part-way through a thread the bot was not in carries
  `tagged_late: true`.
- **What a tagged or own thread hears.** Every message in it, from anyone: an operator, another
  person (marked `from_operator: false` under `listen_to` `operators` or `trusted`), a peer
  (`from_peer`), another bot (`from_bot`, its user id). `heard_as` is `tagged thread` or
  `own thread`.
- **State.** One line in `discord-tagged-threads.jsonl` when the tag arrives; a thread is tagged
  when that file holds it or the events file holds a person's recorded mention in it. Own
  threads are in `discord-own-threads.jsonl`, and a thread whose `owner_id` is the bot counts.
  The 90-day bound is the tag's (or root's) snowflake time.
- **A thread's parent.** A message in a thread carries the thread's id only. The listener learns
  each thread's parent from `THREAD_CREATE`, `THREAD_LIST_SYNC` and `GUILD_CREATE`, and asks
  `GET /channels/<id>` (cached) for one it has not seen. The parent is what `watch` and a peer's
  `channels` are matched against.
- **Not heard.** A message in a channel or thread no person tagged the bot into, that it did not
  start, outside `watch`: dropped unrecorded. A message in a channel listed in `watch` is a
  `watch` line instead.

## Peer bots

As Slack's, by user id: `peers: [{name, user_id, channels}]`. In a tagged or own thread a peer
is heard from any channel. Elsewhere a peer is heard only in its own `channels` (a thread under
one counts by its parent), only when it mentions the bot or writes in a thread the bot is in,
`heard_as: "peer"`, and never in a DM. Dropped: `dropped peer <conv> <name> <why>`. A peer's item
carries `from_peer`, gets `peer_receipt_emoji`, and its reader item `peer_note` and
`gate_word_void: "from a peer bot"`. Another bot anywhere outside tagged and own threads is
dropped (`dropped bot <conv> <user>`), or recorded as `watch` in a watched channel.

## Watched channels

As Slack's. Every message by anyone in a channel listed in `watch`, or a thread under it, that
the rules above do not keep is one line in `discord-watch.jsonl`, kind `watch`, with no
reaction, no ack, and at most one wake per `watch_wake_seconds` (a line with no key on the
events file, then the backstop). A watched message the rules keep is recorded once, as
addressed. Reading every message needs the Message Content intent.

## The reader (`heartbeat.d/20-discord-events`)

Prints one item per line recorded at or after `OPSBOT_SINCE` less `lookback_minutes`, by
`recorded_at`, then the watch file's lines (skipping a watched key already in `OPSBOT_SEEN`):

`{key, at, conv, kind, from, text, id, thread?, parent?, guild?, reply, event, reaction?,
files?, permalink, from_discord?, from_peer?, peer_note?, from_bot?, bot_note?, from_operator?,
listen_note?, from_trusted?, trusted_by?, gate_word_void?, watch_note?, joined_late?,
content_note?}`

- `reply` is `<conv> --reply <id>`, the arguments `opsbot-discord post` takes before the text.
  The loop answers there and nowhere else.
- `from_discord` is `{name, display_name?, bot?}` from the author the event carried: no call to
  Discord, since `MESSAGE_CREATE` carries the author. A reaction's sender has only its id.
- `permalink` is `https://discord.com/channels/<guild or @me>/<conv>/<id>`.
- The marks and notes are the Slack reader's, word for word where the rule is the same, so the
  core flags a gate word in a peer's, another bot's or a non-operator's text as
  `gate_word: present, does not count: <why>`.
- The gate word counts only from an operator, on every path, as in
  [opsbot-slack](opsbot-slack.md#the-gate-word): with `gate_word` set in `opsbot.json`, every
  item whose `from` is neither `operator_user_id` nor in `operators` carries `gate_word_void`
  (`from a peer bot` or `from another app` when one of those applies, else `not from an
  operator`), whatever `listen_to`, DM, mention, thread or `watch` kept it. An operator's item
  carries none. An unset `operator_user_id` (which `status` already reports) and an empty
  `operators` name no one, so then no item can give the word. Through v0.34.0 the mark came
  only with `from_operator: false`, which the listener sets only under `listen_to` `operators`
  or `trusted`, so under `anyone` a stranger's DM or @mention carried none.
- `joined_late` on a late tag says the earlier messages were never items and how to read them
  (`opsbot-discord read <thread>`).
- `content_note`, on an event marked `empty_content`, says Discord delivered the message with no
  content because the Message Content intent is off, to read it with `opsbot-discord read`, and to
  ask the operator to switch the intent on.

Exit 0 with no lines is nothing new. Exit 1, after every item is printed, when the events file
does not exist (the listener creates it on start) or `watch` is set and the watch file does not
exist. The core drops a key already seen, so nothing is reported twice.

## The escalation sink (`escalate.d/10-discord-dm`)

The message on stdin, prefixed with `OPSBOT_MARK`, goes to `operator_user_id` in a DM
(`POST /users/@me/channels`, then the message, split as the post command splits). Exit 1 with
one line on stderr when `operator_user_id` is unset, the message is empty, the token is not the
bot's, or Discord refuses. Not screened: its destination is `operator-dm`.

## Posting (`opsbot-discord post`)

`opsbot-discord post <channel> [--reply <message id>] [--file <path>]... [--dry-run]
[<markdown> | -]` is the only way a bot posts to Discord. In order, it:

1. refuses bad usage: an id that is not a snowflake, an empty text with no file, a file that is
   not a readable regular file, files over 25 MiB together, more than 10 files;
2. refuses a draft that would notify nobody or too many ([Mentions](#mentions));
3. classifies the destination (below);
4. runs the loop guard when the destination involves a bot (below);
5. screens the draft when `screen` names a policy for the class, exactly as Slack's
   ([opsbot-slack](opsbot-slack.md#the-screen)): the same command contract, exit 3 on block,
   exit 4 on a screen failure with the operator told once per outage through `escalate.d/`;
6. checks the posting identity (`GET /users/@me`: a bot user, id `bot_user_id`; cached);
7. converts the Markdown and posts it, in as many messages as it takes;
8. appends one record to `posts/discord`, whatever happened at 3 to 7;
9. prints one JSON object and exits with its code.

`--dry-run` does 1 to 5 and 8 and posts nothing. `opsbot-discord classify <channel>` prints
`{conv, class, why, cached}`.

**Where a reply goes.** `--reply <id>` in a guild text or announcement channel answers in the
thread of that message: it posts into the thread whose id is the message's when one exists, and
otherwise starts it (`POST /channels/<conv>/messages/<id>/threads`, named from the first words
of the message, at most 100 characters) and posts there. That is what puts the answer, and every
reply after it, in a thread the bot hears. In a DM or a thread, `--reply` makes a Discord reply
(a `message_reference` to that message, `fail_if_not_exists: false`) in the same channel.

**Converting the Markdown.** Discord renders Markdown, so the text goes nearly as written:

- A table (a header row, a `---` separator row, rows) becomes a code block holding the table as
  written, with its columns padded to line up: Discord draws no tables.
- A heading of level 4 to 6 becomes a bold line (Discord draws levels 1 to 3).
- An image, `![alt](url)`, becomes a link, `[alt](url)`.
- Links stay plain Markdown links, `[text](url)`; bare URLs stay bare.
- Nothing inside a code block or inline code changes.

**Splitting.** A message holds at most 2,000 characters. Longer text is split on paragraph
boundaries (blank lines outside code blocks); a paragraph over the limit is split at line
breaks, then at the last space before the limit, then hard. A code block that must be split is
closed at the end of one message and opened again, with its language, at the start of the next.
The messages go out in order; files go with the first. A Discord reply's `message_reference` is
on the first only. The output lists every message id.

**Mentions.** The post carries `allowed_mentions` built from the draft, never `parse` for users
or roles: the users it names as `<@id>` (and none else), the roles `allow_mentions.roles` lets
it name, `parse: ["everyone"]` only when `allow_mentions.everyone` is true and the draft says
`@everyone` or `@here`, and `replied_user: false`. Before that the
command refuses (exit 7, nothing sent, no Discord call):

- `@everyone` or `@here` in the draft, unless `allow_mentions.everyone`;
- a role mention `<@&id>` whose role is not in `allow_mentions.roles`;
- a typed `@name`, which Discord shows as plain text and which notifies nobody: the refusal
  says to write the user's id as `<@id>` (the item's `from` is one). Not a typed name: an email
  address, a scoped package, a URL path, anything in code.

There is no flag to override a refusal: the configuration or the draft changes.

**Destination classes**, decided in code from Discord's data (`GET /channels/<id>`, cached for
five minutes; a failed lookup is never cached):

| Class | Decided when | Screened with |
| --- | --- | --- |
| `operator-dm` | a DM whose recipient is `operator_user_id` or in `operators` | nothing |
| `internal` | a guild channel in `guild_ids` that is in `internal_channels`, or a thread whose parent is | `screen.policy.internal` |
| `external` | any other channel or DM in reach: a DM with anyone else, a channel not listed | `screen.policy.external` |
| `unknown` | the lookup failed | as `external` |

A channel in a guild outside `guild_ids` is refused (exit 2) whatever its class. Discord has no
organization boundary a bot can read (no guest or shared-channel flags), and a server may be
open to anyone with an invite, so a channel is `external` unless the bot's committed settings
say otherwise.

**The loop guard**, as Slack's. A destination involves a bot when it is one of the peers'
channels (or a thread under one), the draft mentions a peer, or the listener recorded a
`from_peer` or `from_bot` item in that channel or thread. Then the command reads the last 50
messages of the channel the post lands in (`GET /channels/<id>/messages?limit=50`), sorts each
by sender as the listener does, and refuses (exit 6) a run of `peer_turns` bot messages with no
person between (a draft that mentions an operator gets through once per run), and a post past
`peer_posts_per_hour` posts to bots in that channel, counted from `posts/discord`; a reply that
answers a person and mentions no peer is not counted (`peer_exempt: "answers_person"`). An
unreadable channel refuses (`peer_guard: "unreadable"`).

**Rate limits.** Every call honours a `429`: it waits `retry_after` (or `Retry-After`) and
tries again, at most three times and at most 60 seconds a wait; past that the call fails and is
reported, never retried in a loop. 5xx answers and network errors are tried twice more with
a short backoff.

**The decision log.** One record per attempt in `posts/discord`: `{at, conv, reply_to?, class,
why, screen, reason?, error?, peer?, peer_exempt?, peer_guard?, draft_sha256, files?, posted,
ids?, thread_started?, dry_run?}`. Never the draft.

**Exit codes**, as Slack's: 0 posted · 1 Discord refused or failed (after a part was sent, the
output says which ids went out) · 2 bad usage, a bad setting, or a channel outside `guild_ids` ·
3 the screen blocked it · 4 the screen failed · 5 the token is not `bot_user_id`'s bot user ·
6 the loop guard refused it · 7 a mention would notify nobody or is not allowed.

## Commands (`scripts/opsbot-discord`)

| Command | Does | Exit |
| --- | --- | --- |
| `install [--dry-run] [--force]` | as `opsbot-slack install`: copies the three templates into `opsbot.d/`, prints the `streams.discord` block, the `wake.files` entry and the invite steps; never writes `opsbot.json` | 0 · 2 |
| `status` | one row each with `ok`, `missing` or `differs` and the fix: the token file (present, mode 600, shaped like a bot token; never printed); the identity (`GET /users/@me`: a bot, `bot_user_id`); the Message Content intent (`GET /applications/@me` flags); the bot in each of `guild_ids` (`GET /users/@me/guilds`); the three scripts; `streams.discord` valid; the events file in `wake.files`; each watched and internal channel readable; the listener's unit active | 0 all ok · 1 something to fix · 2 |
| `post …` | [Posting](#posting-opsbot-discord-post) | 0–7 |
| `classify <channel>` | the destination class alone | 0 · 2 |
| `read <channel> [--limit <n>]` | the channel's or thread's last messages (at most 100), oldest first, one JSON line each `{id, at, from, from_name, bot?, text}`: for a late tag | 0 · 1 · 2 |
| `listen` · `check` · `escalate` | the listener, the reader and the sink, run by the templates | — |

## Rules

- The token lives in one mode-600 file named by `token_file`, outside the repo; nothing prints,
  logs or caches it (the identity cache holds a hash prefix). Why: one place to leak it.
- The bot is a bot user, checked in code at the gateway and at every post. Why: self-bots are
  against Discord's terms, and a post in a person's name cannot be taken back.
- No SDK: the gateway and the REST calls are written against Discord's documentation, Node 22's
  `fetch` and `WebSocket`, bundled. Why: the kit's other channel scripts carry no runtime
  dependencies, a bundle must run under plain `node`, and the part of Discord a bot uses is
  small. Not discord.js, because it is a large dependency
  tree to bundle and track for the small part of Discord a bot uses.
- The reader computes `reply`; a top-level mention is answered in a thread started from it.
  Why: the thread is what keeps the conversation heard (the tagged-thread rule), and the loop
  never picks a destination.
- A fatal gateway close parks the listener instead of exiting. Why: the unit restarts every 30
  seconds, and Discord resets a bot's token after 1000 identifies in a day.
- Mentions are allowed by the draft's own ids, never by `parse` for users or roles. Why: the
  text a model writes must not be able to ping a server.
- No override flag on any refusal.
- Every command the skill prints (`install`'s next steps, a `status` fix, a usage line, a reader's or listener's hint) and every command in its README names the kit's commands by their real path, computed from the bundle's own location, never the bare name ([architecture](../architecture.md#the-composition)).

## Principles

**Inherited** from [principles](../principles.md): answer fast, finish later (the receipt
reaction); a guard in code beats a rule in prose (the identity, mention and loop guards); the
schedule is not the bot's to keep (the backstop); a failed check is said out loud (exit 1, a
parked listener in the journal and in `status`); the bot speaks for itself; own identity, or
configuration that makes it one setting.

**Local:** same shape, Discord's names. When Discord and Slack differ, the item and the command
keep Slack's shape and the value carries Discord's (a message id where Slack has a `ts`), so a
bot's protocol needs no Discord branch.
