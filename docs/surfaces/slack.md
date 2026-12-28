# Slack: set up the bot's control surface

This guide takes a bot that already runs cycles ([getting started](../getting-started.md),
steps 1 to 6) to one that answers you in Slack. At the end, you DM the bot, 👀 appears within
seconds, ⚙️ once the bot has read your message, and the answer follows in a thread.

The bot joins Slack as its **own bot user**, from an app you create. People DM it or @mention
it like a colleague. It posts only as itself, and it DMs you when its loop stops.

Run every command as the bot's Linux user, from its checkout (`sudo -u mybot -i`, then `cd`
to the repo). `$core` stands for `.agents/skills/opsbot-core/scripts/opsbot-core`.

## What you need

- A Slack workspace where you may create and install an app: a workspace admin, or someone an
  admin lets install apps.
- The bot's repo with `opsbot-core` installed, and a first cycle run.
- `slack-axi`, which the host bootstrap installs.

## 1. Install the skill

Skip this if you installed `opsbot-slack` during the manual setup.

```bash
npx skills add JarvusInnovations/opsbots -s opsbot-slack -y
```

## 2. Create the Slack app

1. Copy `.agents/skills/opsbot-slack/templates/manifest.yaml` to `slack/manifest.yaml`. Replace
   the placeholders in angle brackets: the bot's name, one line on what it does, and who is
   responsible for it. Commit it. The manifest asks for the scopes and events the listener
   needs, including `files:write` so the bot can attach a file to a post
   (`opsbot-slack post --file`), and leaves
   `users:read.email` out on purpose.
2. Open <https://api.slack.com/apps?new_app=1>, choose **From a manifest**, pick the
   workspace, paste the file, and create the app.
3. On the app's **Install App** page, install it to the workspace and approve the scopes.
4. Optional: upload an icon on **Basic Information**.

## 3. Store the two tokens

Neither token goes in the repo, in Slack, in a chat or in an issue.

**The bot token** (`xoxb-…`, the **Bot User OAuth Token** on **Install App**) is how the bot
reads and posts:

```bash
slack-axi auth login --token xoxb-...
slack-axi doctor          # the token works and has its scopes
```

`doctor` warns that `search:read` is missing. A bot token cannot have that scope, and the bot
does not need it.

slack-axi keeps it in its own store, which only the bot's user can read. A bot token puts
slack-axi in bot mode, so every message goes out as the bot.

**The app-level token** (`xapp-…`) is how the listener hears events without a public URL. On
**Basic Information**, under **App-Level Tokens**, generate one named `socket` with the
`connections:write` scope. Then:

```bash
install -d -m 700 ~/.config/mybot
(umask 077; cat > ~/.config/mybot/slack-app-token)   # paste the token, Enter, Ctrl-D
```

The listener refuses to start if that file is readable by anyone else.

## 4. Install the scripts

```bash
.agents/skills/opsbot-slack/scripts/opsbot-slack install
```

```
wrote        opsbot.d/monitor.d/10-slack-listener
wrote        opsbot.d/heartbeat.d/20-slack-events
wrote        opsbot.d/escalate.d/10-slack-dm

Merge into opsbot.json yourself (this command never writes it), then commit:

  "streams": {
    "slack": {
      "bot_user": "<the bot's user id, U...: slack-axi doctor or the app's App Home>",
      "escalate_dm": "<the id of the bot's DM with its operator, D...>",
      "app_token_file": "~/.config/mybot/slack-app-token",
      "events_file": "~/.cache/mybot/slack-events.jsonl"
    }
  },
  "wake": { "files": [{ "file": "~/.cache/mybot/slack-events.jsonl", "inputs": ["20-slack-events"] }] }
```

The three scripts are:

- the **listener** (`monitor.d/`), always on: it hears a DM or @mention, reacts 👀, and wakes
  the session;
- the **reader** (`heartbeat.d/`), run at every check: it turns the events into items;
- the **escalation sink** (`escalate.d/`): the DM the watchdog uses to tell you the loop stopped.

## 5. Merge the settings

Merge both blocks into `opsbot.json` and fill in two ids:

- `bot_user`: the bot's own user id (`U…`). `slack-axi doctor` shows it, or the app's
  **App Home** page.
- `escalate_dm`: the id of the bot's DM with you (`D…`). Open a DM with the bot in Slack; the
  id is in the conversation's details, or in the URL in a browser.

If you set a `gate_word`, also add `"operators": ["<your user id, U…>"]`. The gate word counts
only from an operator: the people in `operators`, and anyone in the `escalate_dm` DM. From
anyone else, in a DM, a channel or a thread, the check marks it `does not count: not from an
operator`, whoever may talk to the bot. With `escalate_dm` alone, your gate word counts only in
that DM; with neither set, it counts nowhere on Slack, and `opsbot-slack status` says so.

If `opsbot.json` already has a `wake.files` list, add the entry to it. Commit `opsbot.json`
and `opsbot.d/`, then check the committed file:

```bash
$core settings validate --head
```

## 6. Start the listener and check

```bash
$core infra install
.agents/skills/opsbot-slack/scripts/opsbot-slack status
```

`infra install` writes and starts the listener's unit,
`opsbot-mybot-monitor-10-slack-listener.service`, beside the watchdog and nudge timers. Run it
from the bot's own login shell: the units carry that shell's `PATH`.

`status` prints one row per piece. Fix every row that is not `ok`; each prints its fix. For
example, run as a Linux user whose slack-axi holds a person's login, it says:

```
differs  identity                   posts as U0123456789 (sam), not bot_user U0000000000
                                    fix: slack-axi auth login --token xoxb-...   (the bot's own token), or set streams.slack.team to the bot's workspace, or streams.slack.config_dir to its own slack-axi store
```

That is the guard working: the bot refuses to post as a person.

## 7. Talk to it

With the session running ([getting started, step 8](../getting-started.md#8-start-the-session)),
DM the bot. 👀 appears within seconds (the listener heard you), ⚙️ once the bot's check has read
the message, and the answer follows in a thread.

To bring it into a channel, `/invite @<bot>` there and @mention it. Once a person tags it in a
thread, it hears everyone in that thread for 90 days. It does not hear a channel thread nobody
tagged it in, unless you list the channel in `streams.slack.watch`, or it has replied in that
thread itself: then the people who write there after its reply get 👀 and ⚙️ as in a tagged
thread (within `listen_to`; `"joined_threads": false` turns this off).

The bot is not told when it is added to a channel. After you invite it to a channel it should
follow, @mention it there and ask, or add the channel's id to `watch` yourself. Messages posted
before the channel is on the list are not recorded; the bot can read them back with
`slack-axi read <channel>`.

The bot posts through one command, `opsbot-slack post`, a file included. It refuses to post as
anyone but the bot, refuses a mention that would notify nobody, and stops two bots answering each
other forever. Ask it for a report, a mock or a chart and it attaches the file in your thread
(`post --file`); it sends only files inside its own checkout, never one that looks like a key or
a token, and a file the screen cannot read (a PDF, an image) goes to a channel outside your team
only when you allow it with `"screen": {"files_external": true}`. `status` has a `files-write`
row: an app made before the manifest asked for `files:write` needs the scope added and the app
reinstalled. Allow it in `.claude/settings.json` by its path:
`Bash(.agents/skills/opsbot-slack/scripts/opsbot-slack post:*)`.

## Options

Each is a key under `streams.slack`, described in the skill's
[README](../../skills/opsbot-slack/README.md) and [SKILL.md](../../skills/opsbot-slack/SKILL.md):

- **Only you, or you and a few trusted people,** may DM it: `listen_to` with `operators` or
  `trusted`.
- **Channels it follows** without being tagged: `watch`.
- **A silent watcher**, one that does not hear the people in a thread it has replied in:
  `"joined_threads": false`.
- **Another of your bots** in the same channel: `peers`.
- **Screening** each draft against a written policy before it goes to an internal or external
  channel: `screen`, with an Anthropic API key of the bot's own.
- **Files** you send it, saved where it can open them: `files`.
- **Files it sends**: `attach` (`max_bytes`, 25 MiB per post; `screen_max_bytes`, the largest
  text file the screen reads), and `screen.files_external`.

## When it does not work

| What you see | Why | Fix |
| --- | --- | --- |
| A cycle is degraded: `no Slack events file at …; is the listener running? (opsbot-core infra status)` | The listener has not run yet | `$core infra install`; then `journalctl --user -u opsbot-mybot-monitor-10-slack-listener` |
| Your own gate word shows `gate_word: present, does not count: not from an operator` | You are not in `streams.slack.operators`, and the message was not in the `escalate_dm` DM | Add your user id (`U…`) to `operators`, commit, and ask again |
| `status`: `app-token missing` | No app-level token file | Step 3, the `xapp-` token |
| The listener will not start | The token file is readable by others | `chmod 600 ~/.config/mybot/slack-app-token` |
| `slack-axi: signed in, but not in bot mode` | slack-axi holds a user token | `slack-axi auth login --token xoxb-...` with the Bot User OAuth Token |
| `identity differs` | slack-axi on this Linux user holds a person's login | Sign the bot's token in, or set `streams.slack.config_dir` to a store of the bot's own |
| `post --file` exits 1 with `SCOPE_MISSING`, or `status` says `files-write missing` | The app was created before the manifest asked for `files:write` | Add `files:write` under the app's bot token scopes, reinstall the app, and log slack-axi in again if Slack gives a new bot token |
| No 👀 on an @mention | The `app_mentions:read` scope or the `app_mention` event is missing, or the bot is not in the channel | Look for `app_mention` lines in the listener's journal; fix the manifest and reinstall the app; `/invite @<bot>` |
| The listener's journal says `nudged after <n>s` for most messages | The session is not arming its own watch | Restart the session with `$core start --continue` |

More are in [troubleshooting](../troubleshooting.md#slack).

## Tested state

Runs in several long-running bots; the listener, the reader and the DM sink ran for days in
them before the skill was made. The kit's own tests use a stand-in for slack-axi and never call
Slack.
