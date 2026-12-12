# Discord: set up the bot's control surface

This guide takes a bot that already runs cycles ([getting started](../getting-started.md),
steps 1 to 6) to one that answers you in Discord. At the end, you DM the bot, 👀 appears within
seconds, ⚙️ once the bot has read your message, and the answer follows.

The bot joins Discord as its **own bot user**, from an application you create in Discord's
Developer Portal. People DM it or @mention it in a server's channels. It posts only as itself,
and it DMs you when its loop stops. It never runs on a person's account: automating a user
account (a "self-bot") is against Discord's terms, and the kit refuses a token that is not a
bot's.

Run every command as the bot's Linux user, from its checkout (`sudo -u mybot -i`, then `cd`
to the repo). `$core` stands for `.agents/skills/opsbot-core/scripts/opsbot-core` and
`$discord` for `.agents/skills/opsbot-discord/scripts/opsbot-discord`.

## What you need

- A Discord account that can create applications, and a server (guild) where you may add a bot:
  you need the **Manage Server** permission there.
- The bot's repo with `opsbot-core` installed, and a first cycle run.
- Node 22 on the bot's host. There is no other tool to install: the skill talks to Discord
  itself.

## 1. Install the skill

```bash
npx skills add JarvusInnovations/opsbots -s opsbot-discord -y
```

## 2. Create the application and its bot user

1. Open <https://discord.com/developers/applications> and choose **New Application**. Name it
   as the bot is named. Accept the terms.
2. On **Bot**, set the username and, if you like, an icon. Under **Authorization Flow**, turn
   **Public Bot** off, so only you can add it to a server.
3. Still on **Bot**, under **Privileged Gateway Intents**, turn on **Message Content Intent**
   and save. Leave the other two privileged intents (Presence, Server Members) off: the bot
   does not use them.
4. Copy the **Application ID** from **General Information**. You need it for the invite.

### The intents

The listener asks Discord for six gateway intents, 46593 in all:

| Intent | Why |
| --- | --- |
| Guilds | to learn which channel a thread belongs to |
| Guild Messages | to hear messages in the server's channels and threads |
| Guild Message Reactions | to hear a reaction on the bot's own message |
| Direct Messages | to hear a DM |
| Direct Message Reactions | to hear a reaction in a DM |
| Message Content (privileged) | to read the words of a message that does not mention the bot |

**Without Message Content**, Discord refuses the connection (close code 4014) and the listener
parks: it logs the fix, stops trying, and tries again when you restart it or change the token
file. If Discord ever delivers messages without content anyway, the words of every server
message that does not @mention the bot arrive empty: the bot still hears DMs and mentions, but
the follow-ups in a thread you tagged it into, and every message in a watched channel, reach it
with no text. The reader marks such an item with a `content_note`.

## 3. Store the token

On **Bot**, choose **Reset Token** and copy it. It is shown once. The token never goes in the
repo, in Discord, in a chat or in an issue.

```bash
install -d -m 700 ~/.config/mybot
(umask 077; cat > ~/.config/mybot/discord-bot-token)   # paste the token, Enter, Ctrl-D
```

The listener refuses to start, and `post` refuses to run, if that file is readable by anyone
else.

## 4. Invite the bot with the least it needs

The bot needs one OAuth2 scope, `bot`, and these permissions: View Channels, Send Messages,
Send Messages in Threads, Create Public Threads, Read Message History, Add Reactions, and
Attach Files. Together they are `309237746752`. Open this URL with your application id in it,
pick the server, and approve:

```
https://discord.com/oauth2/authorize?client_id=<application id>&scope=bot&permissions=309237746752
```

Not asked for: Administrator, Mention Everyone, Manage Messages, Manage Threads, Embed Links.
The bot's link previews do not unfurl without Embed Links; that is on purpose. To let it in a
private channel, add the bot (or its role) to the channel's permissions.

## 5. Install the scripts and merge the settings

```bash
$discord install
```

```
wrote        opsbot.d/monitor.d/10-discord-listener
wrote        opsbot.d/heartbeat.d/20-discord-events
wrote        opsbot.d/escalate.d/10-discord-dm

Merge into opsbot.json yourself (this command never writes it), then commit:

  "streams": {
    "discord": {
      "bot_user_id": "<the bot user's id: ...>",
      "operator_user_id": "<your own user id: ...>",
      "guild_ids": ["<the server's id: Copy Server ID>"],
      "token_file": "~/.config/mybot/discord-bot-token",
      "events_file": "~/.cache/mybot/discord-events.jsonl"
    }
  },
  "wake": { "files": [{ "file": "~/.cache/mybot/discord-events.jsonl", "inputs": ["20-discord-events"] }] }
```

The three scripts are the **listener** (always on: it hears a DM or @mention, reacts 👀, and
wakes the session), the **reader** (at every check: it turns the events into items), and the
**escalation sink** (the DM the watchdog uses to tell you the loop stopped).

Fill in three ids. Turn on **Developer Mode** in your Discord client (User Settings, Advanced),
then right-click to copy them:

- `bot_user_id`: the bot in the member list, **Copy User ID**.
- `operator_user_id`: yourself, **Copy User ID**. The bot DMs you there when its loop stops.
- `guild_ids`: the server's icon, **Copy Server ID**. The bot ignores every other server.

Ids are strings of digits; keep the quotes. If `opsbot.json` already has a `wake.files` list,
add the entry to it. Commit `opsbot.json` and `opsbot.d/`, then check the committed file:

```bash
$core settings validate --head
```

`settings validate` checks the whole `streams.discord` block: a wrong id, an unknown key or a
bad `listen_to` is refused there.

## 6. Start the listener and check

```bash
$core infra install
$discord status
```

`infra install` writes and starts `opsbot-mybot-monitor-10-discord-listener.service`, beside the
watchdog and nudge timers. Run it from the bot's own login shell: the units carry that shell's
`PATH`.

`status` prints one row per piece and asks Discord about the token, the intent and the servers.
Fix every row that is not `ok`; each prints its fix. For example:

```
differs  message-content-intent     off: a tagged thread's follow-ups and watched channels arrive with no words
                                    fix: Developer Portal, the application's Bot page: switch on Message Content Intent, save, then restart the listener
```

## 7. Talk to it

With the session running ([getting started, step 8](../getting-started.md#8-start-the-session)),
DM the bot. 👀 appears within seconds (the listener heard you), ⚙️ once the bot's check has read
the message, and the answer follows.

In a channel the bot can see, @mention it. It answers in a thread started from your message,
and from then on hears everyone in that thread for 90 days. It also hears every message in a
thread it started, and a reply to one of its own messages. It does not hear the rest of a
channel unless you list the channel in `streams.discord.watch`.

The bot posts through one command, `opsbot-discord post`. It refuses to post with a token that
is not the bot's, refuses a typed `@name` (which Discord shows as plain text and notifies
nobody), refuses `@everyone`, `@here` and role mentions unless you allow them, splits long
answers at 2,000 characters, and stops two bots answering each other forever. Allow it in
`.claude/settings.json` by its path:
`Bash(.agents/skills/opsbot-discord/scripts/opsbot-discord post:*)`.

## Options

Each is a key under `streams.discord`, described in the skill's
[README](../../skills/opsbot-discord/README.md) and [SKILL.md](../../skills/opsbot-discord/SKILL.md):

- **Only you, or you and a few trusted people,** may DM it: `listen_to` with `operators` or
  `trusted`.
- **Channels it follows** without being tagged: `watch`.
- **Another of your bots** in the same server: `peers`.
- **Screening** each draft against a written policy: `screen`, the same contract as Slack's,
  with `internal_channels` naming the channels whose readers are all inside your organization.
  Every other channel is `external`: a Discord server can be open to anyone with an invite.
- **Pinging a role or everyone**: `allow_mentions`.

## When it does not work

| What you see | Why | Fix |
| --- | --- | --- |
| A cycle is degraded: `no Discord events file at …; is the listener running?` | The listener has not run yet | `$core infra install`; then `journalctl --user -u opsbot-mybot-monitor-10-discord-listener` |
| `status`: `token missing` | No token file | Step 3 |
| The listener will not start: `readable by others` | The token file's mode | `chmod 600 ~/.config/mybot/discord-bot-token` |
| `gateway differs parked … 4004` | The token is wrong or was reset | Reset it on **Bot**, write it to the file; the listener tries again when the file changes |
| `gateway differs parked … 4014` | Message Content is off | Step 2.3, then `systemctl --user restart opsbot-mybot-monitor-10-discord-listener` |
| `identity differs: … not a bot user` | The token file holds a person's token | Use the bot token from **Bot**; a bot never runs on a person's account |
| `guilds differs: the bot is not in …` | Not invited, or a wrong `guild_ids` | Step 4 |
| No 👀 on a message in a channel | The message did not @mention the bot, the thread was never tagged, or the bot cannot see the channel | Mention it; give it View Channels there; read the listener's journal, which logs every event and why it dropped one |
| 👀 but the item's text is empty, with a `content_note` | Message Content is off | Step 2.3 |
| `post` exits 7 | A typed `@name`, `@everyone`, `@here` or a role in the draft | Write a person as `<@id>`; allow the rest in `allow_mentions` |
| `post` exits 1: `Missing Permissions` | The bot lacks a permission in that channel | Step 4's permissions, in that channel's settings |

## Tested state

Built from Discord's public developer documentation and tested against a stand-in for Discord's
HTTP API and Gateway that the kit's tests run. **It has never run against a live Discord
server.** What only a live run can confirm: that Discord accepts the identify with these
intents; the resume and reconnect paths against Discord's own timing; that `MESSAGE_CREATE`
carries `channel_type` for thread messages, as the listener expects before it asks for a
channel; the thread started from a message having the message's id; reactions with every emoji
setting; the multipart file upload; and real rate limits. The first install against a real
server will find what the documents did not say, and the plan
([plans/opsbot-discord.md](../../plans/opsbot-discord.md)) records it.
