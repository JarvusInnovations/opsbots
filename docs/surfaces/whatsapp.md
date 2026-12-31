# WhatsApp: set up the bot's control surface

This guide takes a bot that already runs cycles ([getting started](../getting-started.md),
steps 1 to 6) to one that answers you in WhatsApp. At the end, you message the bot, the blue
ticks show once it has read your message, and the answer follows in the same chat.

The bot joins WhatsApp as its **own account, with its own phone number**. It never uses a
person's account. People message it directly or mention it in a group. It messages you when
its loop stops.

Run every command as the bot's Linux user, from its checkout (`sudo -u mybot -i`, then `cd`
to the repo). `$core` stands for `.agents/skills/opsbot-core/scripts/opsbot-core`.

## What you need

- A phone number for the bot, and a phone to register WhatsApp on with that number. The phone
  must stay on and online now and then: WhatsApp logs out a linked device whose phone has been
  away for about two weeks.

  A second number is enough. A Google Voice number is one good way to get one; a spare SIM or
  an eSIM works too. A virtual number usually works; if WhatsApp's registration refuses it, use
  a SIM. The bot's account can be a second account in the WhatsApp app on your own phone, which
  comes online every day anyway. In order: get the number, register a WhatsApp account on it,
  keep that phone coming online at least every two weeks, then link the bot (step 2).
- The bot's repo with `opsbot-core` installed, and a first cycle run.
- [whatsapp-axi](https://github.com/JarvusInnovations/whatsapp-axi) for the bot's user. The
  host bootstrap does not install it:

  ```bash
  npm install -g whatsapp-axi
  ```

- Lingering on for the bot's user (getting started, step 1): the whatsapp-axi daemon is a
  systemd user service.

## 1. Install the skill

```bash
npx skills add JarvusInnovations/opsbots -s opsbot-whatsapp -y
```

## 2. Link the bot's account

Register WhatsApp on the bot's phone with the bot's number. Then, as the bot's user (the
account name here is `mybot`: lowercase letters, digits and dashes):

```bash
whatsapp-axi account add mybot
whatsapp-axi daemon install mybot
whatsapp-axi auth link --phone +15550100000 --account mybot
```

The last command prints an 8-character code. On the bot's phone, open WhatsApp, go to
**Linked devices**, choose to link with a phone number, and type the code. Once it says
`linked`, restart the daemon once and check that it is connected:

```bash
whatsapp-axi daemon restart mybot
whatsapp-axi daemon status mybot
```

Right after a link, whatsapp-axi's daemon can stay "reconnecting" until it is restarted; the
restart reconnects it from the saved session. The daemon now holds the session and keeps
running after you log out. `whatsapp-axi doctor` checks it.

## 3. Say who the bot answers to

Add yourself as an operator, by your own number in E.164 form:

```bash
whatsapp-axi operators add +15550100001 --confirm --account mybot
```

Adding an operator widens whose messages the bot keeps, so whatsapp-axi asks for `--confirm`.

## 4. Decide what the bot can see

The daemon decides which messages it keeps. That is the account's **scope**, and only you set
it:

- `tagged`, the default: in a group, the bot keeps a message that mentions it, the message such
  a reply quotes, replies down from it, and replies to its own messages.
- `full` for one group: `whatsapp-axi scope set full --chat <group id> --confirm --account mybot`.
- Direct messages are kept from operators only, unless you run
  `whatsapp-axi scope dm-from anyone --confirm --account mybot`.

WhatsApp delivers every group message to every member's devices, the bot's included. The daemon
discards what its scope does not keep without writing it anywhere, but in a `tagged` group it
holds recent discarded messages in memory for up to 48 hours, so it can keep the one a later
mention replies to. People in a group with the bot should know that.
`whatsapp-axi scope show --account mybot` shows what the bot can read.

## 5. Install the scripts

```bash
.agents/skills/opsbot-whatsapp/scripts/opsbot-whatsapp install
```

```
wrote        opsbot.d/monitor.d/20-whatsapp-waker
wrote        opsbot.d/heartbeat.d/25-whatsapp-events
wrote        opsbot.d/escalate.d/20-whatsapp-dm

Merge into opsbot.json yourself (this command never writes it), then commit:

  "streams": {
    "whatsapp": {
      "account": "<the whatsapp-axi account name: whatsapp-axi accounts>",
      "operators": ["<the operator's number in E.164 form, +1555...; as in whatsapp-axi operators list>"],
      "escalate_chat": "<the operator's direct chat: their number, +1555...>",
      "wake_file": "~/.cache/mybot/whatsapp-wake.jsonl"
    }
  },
  "wake": { "files": [{ "file": "~/.cache/mybot/whatsapp-wake.jsonl", "inputs": ["25-whatsapp-events"] }] }
...
Point the account's daemon at the wake file (the operator runs this; install never does):

  whatsapp-axi settings set wake_file /home/mybot/.cache/mybot/whatsapp-wake.jsonl --account <account>
```

The three scripts are the **waker** (always on: it wakes the session when the daemon writes a
line), the **reader** (run at every check: it turns kept messages into items) and the
**escalation sink** (the chat the watchdog uses to tell you the loop stopped).

## 6. Merge the settings and point the daemon at the wake file

Merge both blocks into `opsbot.json`:

- `account`: `mybot`, the name from step 2.
- `operators`: your number, as in `whatsapp-axi operators list`.
- `escalate_chat`: where the bot messages you when its loop stops. Your number works.

If `opsbot.json` already has a `wake.files` list, add the entry to it. Run the printed
`settings set` command with your account name:

```bash
whatsapp-axi settings set wake_file /home/mybot/.cache/mybot/whatsapp-wake.jsonl --account mybot
```

Commit `opsbot.json` and `opsbot.d/`, then:

```bash
$core settings validate --head
```

## 7. Start the waker and check

```bash
$core infra install
.agents/skills/opsbot-whatsapp/scripts/opsbot-whatsapp status
```

`infra install` starts `opsbot-mybot-monitor-20-whatsapp-waker.service`. `status` checks
whatsapp-axi, the account, its daemon and settings, the scripts, `opsbot.json` and the waker's
unit. Fix every row that is not `ok`; each prints its fix.

## 8. Talk to it

With the session running ([getting started, step 8](../getting-started.md#8-start-the-session)),
message the bot from your phone. The session wakes within seconds, the blue ticks show once the
bot has read the message, and the answer follows in the chat.

The bot posts through one command, `opsbot-whatsapp post`. It works out who is in the chat
from WhatsApp's own member list, can screen the draft, stops two bots answering each other
forever, and logs each attempt (a hash, never the text). Allow it in `.claude/settings.json` by
its path: `Bash(.agents/skills/opsbot-whatsapp/scripts/opsbot-whatsapp post:*)`.

The bot never starts a chat with someone new: that person writes to it first.

## Options

Each is described in the skill's [README](../../skills/opsbot-whatsapp/README.md) and
[SKILL.md](../../skills/opsbot-whatsapp/SKILL.md):

- **The trusted circle:** `trusted` and `listen_to: "trusted"`, so the bot hears only you and
  people you list.
- **Screening** each draft against a written policy: `screen`, the same screen command the
  Slack skill ships.
- **Another of your bots** in the same group: `peers`.

## When it does not work

| What you see | Why | Fix |
| --- | --- | --- |
| A post is refused `NOT_CONNECTED` | The phone link is down | `whatsapp-axi doctor --account mybot` |
| `status` says the daemon is `connecting` for some minutes, "stuck" | Most often right after linking: the daemon lost its first connection and stopped retrying | `whatsapp-axi daemon restart mybot` |
| A post is refused `DAEMON_NOT_RUNNING` | The daemon's user service stopped | `whatsapp-axi doctor --account mybot` names the fix |
| The linked device was logged out | The phone was offline for about two weeks | Link again (step 2) and keep the phone online |
| A post is refused `FIRST_CONTACT` | The bot never starts a chat with someone new | The person writes to the bot first |
| `mark failed: <reason>` in the waker's journal | The blue ticks could not be sent | The waker retries three times; act only if it repeats |
| The waker's journal says `nudged after <n>s` for most messages | The session is not arming its own watch | Restart the session with `$core start --continue` |
| A post ends `posted: "unknown"` with `OUTCOME_UNKNOWN` | The send may have gone out | Run the retry the command prints; its `--retry-id` cannot send twice |

The waker's journal is `journalctl --user -u opsbot-mybot-monitor-20-whatsapp-waker`. Every
post attempt is on the log branch: `$core log read posts/whatsapp`.

## Tested state

Runs in long-running bots, and a first-time operator's setup worked first try: pairing, the
waker, the reader and a post. It needs its own number, on a phone that comes online at least
every two weeks. Mentions in groups are less exercised than direct chats. The kit's own tests
use a stand-in for the whatsapp-axi daemon.
