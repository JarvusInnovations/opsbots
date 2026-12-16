# Give an ops bot its own Discord bot user

The bot joins your Discord server as a bot user from an application you create. People DM it or
@mention it; it reacts 👀 within seconds, ⚙️ once it has read the message, and answers in a
thread. It DMs you when its loop stops. It never uses a person's account: a self-bot is against
Discord's terms, and the kit refuses a token that is not a bot's.

The step-by-step setup, with every click, is [docs/surfaces/discord.md](../../docs/surfaces/discord.md).
This page covers what the bot can see, and the options.

## What you set up

| Where | What |
| --- | --- |
| Discord's Developer Portal | an application with a bot user; **Public Bot** off; **Message Content Intent** on |
| Your server | the bot invited with scope `bot` and permissions `309237746752` |
| The bot's host | the token in `~/.config/<bot>/discord-bot-token`, mode 600 |
| The bot's repo | three scripts in `opsbot.d/` (`.agents/skills/opsbot-discord/scripts/opsbot-discord install`), and `streams.discord` in `opsbot.json` |

## What the bot can and cannot see

- **DMs to it**: all of them, or only yours and the people you trust (`listen_to`).
- **A message that @mentions it** in a channel it can see, from anyone in the server.
- **Everything in a thread** after a person @mentioned it there, and in a thread it started,
  for 90 days. The bot answers a mention at the top of a channel in a thread started from that
  message, so the conversation that follows is heard.
- **Every message in channels you list** in `watch`, without being tagged. It reads them; it
  does not react to them.
- **Not**: the rest of a channel, other servers, or a channel its permissions do not let it
  view.

To read the words of a message that does not mention it (a thread's follow-ups, a watched
channel), the bot needs the **Message Content** intent. Without it, Discord refuses the bot's
connection (close code 4014): the listener parks, trying again only after an hour or when the
token file changes, and `status` says why. A message that
still arrives with no words carries a note telling the bot the intent is off.

## A bot that answers only you (optional)

```json
"listen_to": "operators"
```

Only your DMs and reactions reach it. In a server channel, anyone who @mentions it is still
heard (you invited the bot there, and they tagged it), but their messages are marked as not
yours, so the bot treats them as requests, never as your instructions. `"trusted"` with a
`trusted` list of user ids lets a few more people DM it.

## Two of your bots in one server (optional)

```json
"peers": [{ "name": "deskbot", "user_id": "<the other bot's user id>", "channels": ["<channel id>"] }]
```

In a thread a person tagged it into, a peer is heard like anyone. Outside such threads, it is
heard only in its listed channels, when it mentions this bot. The post command stops the two
answering each other forever: after `peer_turns` (6) bot messages with no person between, it
refuses, and lets the bot ask you once.

## Channels the bot follows (optional)

```json
"watch": ["<channel id>"], "watch_wake_seconds": 60
```

## Screening what the bot posts (optional)

As with Slack: `screen` names the bot's own screen command and a policy per class. The
reference command is the Slack skill's `templates/screen/screen`; it reads only its input, so it
works for Discord unchanged. List the channels whose readers are all inside your organization in
`internal_channels`; every other channel, and a DM with anyone but you, is `external`.

## Pinging a role or everyone (optional)

The bot pings only the people its message names as `<@id>`. To let it ping `@everyone`, `@here`
or a role:

```json
"allow_mentions": { "everyone": true, "roles": ["<role id>"] }
```

## The token

Reset it on the application's **Bot** page and write the new one to the file. A listener parked
by a bad token notices the file changed and connects again; otherwise restart its unit
(`systemctl --user restart opsbot-<bot>-monitor-10-discord-listener`). Never put the token in
the repo, a chat or an issue.
