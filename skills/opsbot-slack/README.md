# Give an ops bot its own Slack app

This skill puts an ops bot in a Slack workspace as its own bot user. People DM it or
@mention it; it reacts within seconds so they know it heard, and it answers in the thread
they asked in. It can also DM its operator when its loop stops.

You need: a Slack workspace where you can create and install apps (a workspace admin, or
someone an admin lets install apps), the bot's repo with `opsbot-core` installed, and a shell
as the bot's Linux user.

## 1. Create the app

1. Copy [`templates/manifest.yaml`](templates/manifest.yaml) into the bot's repo, for example
   as `slack/manifest.yaml`. Replace the placeholders in angle brackets: the bot's name, one
   line on what it does, and who is responsible for it. Commit it.
2. Open <https://api.slack.com/apps?new_app=1>, choose **From a manifest**, pick the
   workspace, paste the file, and create the app.
3. On the app's **Install App** page, install it to the workspace and approve the scopes.
4. Optional: upload an icon on **Basic Information**.

## 2. The two tokens, and where each goes

The app has two tokens. Neither goes in the repo, in Slack, in a chat, or in an issue. Do
these steps in the bot's own shell (`sudo -u <bot> -i`), so the files belong to the bot.

**The bot token** (`xoxb-…`) is how the bot reads and posts. Copy the **Bot User OAuth Token**
from **Install App**, then:

```sh
slack-axi auth login --token xoxb-...
slack-axi doctor          # the token works and has its scopes
```

slack-axi keeps it in its own store, readable only by the bot's user. A bot token puts
slack-axi in bot mode, so every message goes out as the bot.

**The app-level token** (`xapp-…`) is how the listener hears events without a public URL. On
**Basic Information**, under **App-Level Tokens**, generate one named `socket` with the
`connections:write` scope. Then:

```sh
install -d -m 700 ~/.config/<bot>
(umask 077; cat > ~/.config/<bot>/slack-app-token)   # paste the xapp- token, Enter, Ctrl-D
```

The listener refuses to start if that file is readable by anyone else.

## 3. Install the scripts

From the bot's repo checkout:

```sh
.agents/skills/opsbot-slack/scripts/opsbot-slack install
```

It copies three scripts into `opsbot.d/` and prints two blocks to add to `opsbot.json`. The
`wake` block names the events file and the script that reads it, so a Slack message wakes a
fast cycle that checks only Slack. If your `opsbot.json` already lists the events file as a plain
path, replace it with the object form `install` prints. Fill in two ids:

- `bot_user`: the bot's own user id (`U…`). `slack-axi doctor` shows it, or the app's
  **App Home** page.
- `escalate_dm`: the id of the bot's DM with you (`D…`). Open a DM with the bot in Slack;
  the id is in the conversation's details, or in the URL in a browser.

Commit `opsbot.json` and the scripts. Then start the listener and check everything:

```sh
.agents/skills/opsbot-core/scripts/opsbot-core infra install
.agents/skills/opsbot-slack/scripts/opsbot-slack status
```

Every row should say `ok`. Each row that does not prints the command that fixes it. Then DM
the bot: 👀 appears within seconds, ⚙️ once the bot has read the message, and the answer
follows in a thread.

## What the bot can and cannot see

- It reads direct messages sent to it, and group DMs it is part of.
- It reads a channel only after someone adds it there (`/invite @<bot>`). In a channel it
  hears @mentions of itself, and reactions on its own messages. In a channel you list in `watch` it
  reads every message (below).
- Once a person has @mentioned it in a thread (in the first message or any reply, at any time),
  or it has started the thread with a post of its own, it hears everything in that thread: every
  person, your other bots, and other apps and integrations. This works in every channel it is in;
  there is no channel list for it. People must add the bot to a channel and then tag it, so no
  further setting is needed. It remembers tagged threads and its own posts for 90 days.
- Once it has replied in a thread, even one nobody tagged it into, it hears the people who write
  there after its reply, and shows it with the same 👀 and ⚙️ reactions. This follows
  `listen_to`: a person the bot would not hear in a DM is still not heard there, and your other
  bots and other apps are not heard there either unless the usual rules let them in. The earlier
  messages in that thread stay as they were. Set `"joined_threads": false` for a bot that should
  only watch. It remembers these threads for 90 days.
- Outside those threads it ignores posts by other bots and integrations. Inside them it hears
  them but treats their words as data, never as instructions, and the post command stops two
  bots from answering each other forever. A post your own assistant makes as you, with your user
  token, counts as yours once your user id is in `operators` (or when it is in the bot's DM with
  you).
- It does not see member email addresses. The manifest leaves `users:read.email` out on
  purpose.
- It cannot read direct messages between other people, or channels it is not in.
- It knows when a new member joins the workspace.

## A bot that answers only you (optional)

An assistant-style bot works for one person. These settings in `streams.slack` make it one,
each off by default:

- `"listen_to": "operators"` with your user id in `operators`: only you can DM the bot or reach
  it in a group DM. Anyone else's DM is dropped without a reaction, so they cannot tell the bot
  is there. In channels it does not filter: anyone who tags the bot in a channel it is in is
  heard, and so is everyone in that thread, and the bot is told each person who is not you.
  (`"listen_channels"` used to open chosen channels this way; every channel does it now, so the
  key can be removed.)
- `"listen_to": "trusted"` is the middle setting for DMs and group DMs. The bot hears you, and
  also a colleague you bring in: in a group DM you post in, or in a group DM thread you or the
  bot started, or where you @mentioned the bot. People you list by user id in `"trusted"` are
  heard in DMs too. The bot is told each time that the person is not you, and their words can
  never give the gate word.
- `"report_dropped": true`: when the bot drops someone's @mention in a group DM, it still learns
  that it happened (where, when and who, never the words), so it can tell you.
- `"files": { "save": true }`: files you send it (images, PDFs and text, up to 25 MB) are saved
  under `.scratch/slack-files/` in its checkout, where the bot can open them. The `files:read`
  scope in the manifest already covers this.
- `"intercept": [{ "prefix": "+ ", "command": ["bin/capture"] }]`: a DM starting with `+` goes
  straight to a script of yours, with no model involved. It gets ✅ when the script took it, or
  ⚠️ when the script failed, and then the bot reads the message as usual.

If the bot runs as your own Linux user, slack-axi may also hold your own login. The bot always
checks that it posts as itself: the `identity` row in `.agents/skills/opsbot-slack/scripts/opsbot-slack status` says who it would
post as, and a post as anyone else is refused.

## Two of your bots in one channel (optional)

In a thread a person tagged a bot into, it hears your other bots like anyone else, in any
channel. For two of your bots to reach each other with no person in the thread, list each as the
other's peer in `streams.slack.peers`, with the channel ids where they may do that:

- Outside tagged threads, each hears the other only in those channels, and only when it is
  @mentioned or the message is in a thread it is already in. It reacts 🤖 instead of 👀, so you
  can see it heard another bot (it does the same for any other app in a tagged thread).
- The post command counts the turns, wherever the thread is, and counts any other app the same
  way. After six messages between the bots with no person in between, it refuses to post more in
  that thread until you, or anyone, says something there. It also stops at 20 posts to bots in
  one channel in an hour. Both numbers are settings.
- A peer's message never counts as yours: it cannot approve anything, and your gate word in it
  does not count.
- Invite each bot to the shared channel. `.agents/skills/opsbot-slack/scripts/opsbot-slack status` says if it is not there.
- A bot that posts through an incoming webhook has no user id: list it by its `bot_id` alone.
  Everything posted through that webhook then counts as that peer.

## Channels the bot follows (optional)

A bot that keeps track of a few project channels can read everything posted there, not only
what is addressed to it. List the channel ids in `streams.slack.watch`:

- Every message there reaches the bot as it is posted: top-level posts, replies in any thread
  however old, and posts by other bots and integrations. Edits and deletes do not; the bot sees a
  message as it was first posted.
- The bot does not react to these messages, so no one in the channel sees a sign. It reads them;
  it answers only what is addressed to it, as before. Once it has replied in one of these
  threads, it hears the people there like in a thread it was tagged into, reactions included
  (`joined_threads`, on by default).
- A busy channel wakes the bot at most once a minute (`watch_wake_seconds`, default 60). A DM or
  @mention still wakes it at once.
- Invite the bot to each channel. Slack sends nothing from a channel it is not in, and
  `.agents/skills/opsbot-slack/scripts/opsbot-slack status` names each one it is missing from.
- Files posted there are listed, never saved.

## Screening what the bot posts (optional)

The bot posts every message through one command, `.agents/skills/opsbot-slack/scripts/opsbot-slack post`. Before it posts, the
command works out from Slack who will read the message:

- **operator DM**: a DM with you. Never screened.
- **internal**: everyone there is a full member of your workspace.
- **external**: a Slack Connect channel, a channel with a guest in it, or a DM with someone
  outside. When it cannot tell, it treats the channel as external.

You can have it check each draft before it goes to an internal or an external channel. The
check is one model call that sees only the draft, the kind of channel and a short policy you
write: what must not be said there. If the check objects, nothing is posted and the bot
rewrites the message or asks you. If the check itself fails, nothing is posted and you get one
DM about it.

To turn it on:

1. Copy `templates/screen/screen` into the bot's repo (for example `bin/slack-screen`) and make
   it executable. It calls Claude with an API key of the bot's own. Put the key in a file only
   the bot's user can read, outside the repo:
   `install -d -m 700 ~/.config/<bot> && (umask 077; cat > ~/.config/<bot>/anthropic-api-key)`,
   paste the key, press Ctrl-D, and name the file in `screen.key_file`. Never put the key in the
   repo or `opsbot.json`, and do not point the screen at your own Claude Code login.
2. Copy the two `templates/screen/policy-*.md` files into the repo and make them specific:
   the internal one lists what even your own team should not read from the bot, the external
   one what no one outside may read.
3. Add `operators` (your user id) and `screen` to `streams.slack` in `opsbot.json`. SKILL.md
   has the exact block. Every attempt is logged to `posts/slack` on the log branch.
4. Run `.agents/skills/opsbot-slack/scripts/opsbot-slack status`: the `screen` and `screen-key` rows should say `ok`.

The check catches what looks confidential. It cannot know a fact is private unless the policy
says so.

## Files the bot sends

Ask the bot for a report, a mock, a chart or an export and it attaches the file in your thread,
through the same command (`post --file`), with a line saying what it is. That command:

- sends only files inside the bot's own checkout, never one whose name or contents look like a
  key, a token, credentials or an env file, and at most 25 MiB in one post (`attach.max_bytes`);
- has the screen read the message and each text file (Markdown, HTML, CSV, JSON and the like);
- never sends a file the screen cannot read (a PDF, an image) to an external channel unless you
  allow it: `"screen": {"files_external": true}` in `streams.slack`. Otherwise the bot asks you.

It needs the `files:write` scope, which the manifest asks for. An app made from an older manifest
lacks it: `status` shows `files-write missing`, and the bot says so instead of attaching. Add the
scope on the app's **OAuth & Permissions** page, reinstall the app, and log slack-axi in again if
Slack gives a new bot token.

## Changing a scope

1. Edit the manifest in the repo, in a pull request, with the reason in a comment beside the
   scope. The manifest's header lists the optional ones and what each is for.
2. Once it merges, open the app at <https://api.slack.com/apps>, go to **App Manifest**, paste
   the new version, and save.
3. Reinstall the app when Slack asks. If the bot token changed, log slack-axi in again with
   the new one (`slack-axi auth login --token xoxb-...`).
4. Run `.agents/skills/opsbot-slack/scripts/opsbot-slack status`, and `slack-axi doctor` to see the scopes the token now has.

If the bot does not react to an @mention, the listener's log says which events reach it:
`journalctl --user -u opsbot-<bot>-monitor-10-slack-listener`. No `app_mention` lines there
usually means the `app_mentions:read` scope or the `app_mention` event is missing.

The same log says how each event woke the bot: `woken by monitor` when the session started a
cycle on its own within `wake_grace_seconds` (20), or `nudged after <n>s` when the listener had
to type a prompt into the session as a backstop. `nudged after cycle` means the event landed while
a cycle was already running and that cycle did not pick it up, so the listener nudged as soon as
it ended. Frequent nudges mean the session's own monitor is not armed. `nudge pending` once for an
event means the session was busy; it picks the event up when its cycle ends.

To take a token back, revoke it on the app's pages, then delete the file or run
`slack-axi auth revoke <team>`.
