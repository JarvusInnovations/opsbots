# Google Chat: set up the bot's control surface

This guide takes a bot that already runs cycles ([getting started](../getting-started.md),
steps 1 to 6) to one that answers you in Google Chat. At the end, you send the bot a direct
message, 👀 appears within seconds, ⚙️ once the bot has read it, and the answer follows in the
same conversation.

The bot uses its **own Google account**, which people DM or @mention in Chat like a colleague.

**What the kit does and does not provide:**

| Piece | Provided by |
| --- | --- |
| Hearing a DM or a mention within seconds, and waking the session | the kit: `opsbot-google`, `--source chat` |
| The 👀 and ⚙️ reactions | the kit, the same listener |
| Reading the message | **you**: a short reader script (step 6 gives one) and [gws-axi](https://github.com/JarvusInnovations/gws-axi) `chat messages` |
| Sending the answer | **you**: `gws-axi chat send`. It has no guard: no check that it posts as the bot, no screen, no stop on two bots answering each other. It sends at once and cannot delete what it sent |
| Telling you the loop stopped | **you**: an `escalate.d/` script (step 9 gives one), or another surface's |

Run every command as the bot's Linux user, from its checkout (`sudo -u mybot -i`, then `cd`
to the repo). `$core` stands for `.agents/skills/opsbot-core/scripts/opsbot-core` and
`$google` for `.agents/skills/opsbot-google/scripts/opsbot-google`. The examples use the
account `bot@example.com` and the project `example-project`.

## What you need

- A Google Workspace account for the bot, in the organization whose people will talk to it.
  The Chat push has run only against a Workspace account.
- A Google Cloud project where you can enable APIs, create Pub/Sub objects and an OAuth
  client. Someone who can configure a Chat app on that project, for sending (step 4).
- The account's Workspace directory id. A Workspace admin can read it (step 5).
- The bot's repo with `opsbot-core` installed, and a first cycle run.
- `gws-axi`, which the host bootstrap installs.

## 1. Install the skill

```bash
npx skills add JarvusInnovations/opsbots -s opsbot-google -y
```

## 2. Make the cloud objects

In the project, enable the **Cloud Pub/Sub API**, the **Google Chat API** and the
**Google Workspace Events API**. Then make four objects:

1. a Pub/Sub topic;
2. a grant on it of `roles/pubsub.publisher` to
   `serviceAccount:chat-api-push@system.gserviceaccount.com`, so Chat can publish there;
3. a pull subscription on that topic;
4. a grant on the subscription of `roles/pubsub.subscriber` to `user:bot@example.com`, so the
   bot's account can pull.

`.agents/skills/opsbot-google/templates/infra/chat/` is an OpenTofu module that makes exactly
these, with every name a required input. `templates/infra/README.md` beside it lists the same
steps for the console. The topic must be in the project that owns the OAuth client (next
step). If your organization limits sharing to its own domain, the publisher grant needs an
exception for Google's account.

## 3. Make the OAuth client

In the project, under **APIs and services**, create an OAuth client of type **Desktop app** and
download its JSON. Keep it outside the bot's repo, for example `~/.config/mybot/client.json`,
mode 600. If the consent screen is in testing, add `bot@example.com` as a test user.

## 4. Configure a Chat app, for sending

Hearing needs no Chat app. Sending through `gws-axi chat send` does: members see the message
as sent by the bot's account, with the Chat app's name beside it. In the Google Cloud console,
open the Google Chat API's configuration page for the project and give the app a name, an
avatar and a description.

## 5. Sign the bot's account in to gws-axi

gws-axi is how the bot reads and sends. Its sign-in is separate from the listener's (step 8).
Run the guided setup until it says it is complete, then sign in as the bot's account:

```bash
gws-axi auth setup --project example-project --credentials-json ~/.config/mybot/client.json
gws-axi auth login --account bot@example.com
gws-axi chat spaces --account bot@example.com      # the bot's conversations
```

While the consent screen is in testing, Google expires the sign-in after 7 days.
`gws-axi auth publish` walks through publishing it, which lifts that limit.

## 6. Add a chat reader

The listener only wakes the bot; it never turns a message into an item. Your **reader** does,
at every check. This one reads the listener's own wake lines (which name the conversation and
the message, never a word of the text) and leaves the reading of the message to the bot. Save
it as `opsbot.d/heartbeat.d/20-chat` and make it executable:

```js
#!/usr/bin/env node
// A first Google Chat reader: one item per message line the Chat listener wrote.
// It never reads a message's words; the bot reads them with gws-axi.
const fs = require("fs"), os = require("os");
const cfg = JSON.parse(fs.readFileSync(process.env.OPSBOT_CONFIG, "utf8"));
const file = (cfg.streams?.chat_push?.wake_file ?? `~/.cache/${process.env.OPSBOT_NAME}/chat-push.jsonl`)
  .replace(/^~(?=\/)/, os.homedir());
if (!fs.existsSync(file)) process.exit(0);
const since = process.env.OPSBOT_SINCE ? Date.parse(process.env.OPSBOT_SINCE) : 0;
for (const line of fs.readFileSync(file, "utf8").split("\n")) {
  if (!line.trim()) continue;
  let w;
  try { w = JSON.parse(line); } catch { continue; }
  if (w.type !== "message" || Date.parse(w.recorded_at) < since) continue;
  console.log(JSON.stringify({
    key: `chat:${w.space}:${w.message.split("/").pop()}`,
    at: w.recorded_at,
    conv: w.space,
    kind: w.reason === "dm" ? "dm" : "group",
    from: "google-chat",
    text: `A ${w.reason} in ${w.space}. Read it: gws-axi chat messages ${w.space} --since -1h --fields thread`,
  }));
}
```

A check then shows each new message as an item:

```
check: "new · 2 new · 1 inputs · watermark 2026-12-11T22:11:17Z (not advanced)"
items[2]{n,input,key,at,conv,kind,from,text}:
  1/2,20-chat,"chat:spaces/AAAAexample:abc.def","2026-12-11T22:11:16Z",spaces/AAAAexample,DM,google-chat,"A dm in spaces/AAAAexample. Read it: gws-axi chat messages spaces/AAAAexample --since -1h --fields thread"
```

This reader sees only what the listener heard. A message the push missed (a listener that was
down, a space whose subscription failed) reaches the bot only once someone writes again. A
fuller reader would also list recent messages with `gws-axi chat messages` at each check.

## 7. Install the listener and merge the settings

```bash
$google install --source chat
```

It copies the listener (`opsbot.d/monitor.d/32-chat-push`) and its health input
(`opsbot.d/heartbeat.d/16-chat-push`) and prints a block to merge. Merge it into
`opsbot.json`, with your values, the reader's name in the `wake` entry, and the two reactions:

```json
"streams": {
  "chat_push": {
    "enabled": true,
    "account": "bot@example.com",
    "user_id": "users/100000000000000000001",
    "project": "example-project",
    "topic": "example-chat-topic",
    "subscription": "example-chat-sub",
    "spaces": "all",
    "receipt_emoji": "👀",
    "ack_emoji": "⚙️"
  }
},
"wake": { "files": [
  { "file": "~/.cache/mybot/chat-push.jsonl", "inputs": ["16-chat-push", "20-chat"] }
] }
```

- `user_id` is `users/` and the account's Workspace directory id (a long number). A Workspace
  admin reads it in the Admin console, on the user's page (the page's address ends in it), or
  with the Admin SDK Directory API's `users.get` and `fields=id`.
- `"spaces": "all"` covers every space, group chat and DM the account is in, and a first DM
  wakes the bot within seconds.
- The reactions land on every message that wakes the bot. Set `"react_to": "addressed"` to keep
  them to DMs and mentions in a busy space.

If `opsbot.json` already has a `wake.files` list, add the entry to it. Commit `opsbot.json` and
`opsbot.d/`, then run `$core settings validate --head`.

## 8. Sign the listener in, and start it

The listener has its own grant: to read messages and spaces, see the account's memberships,
pull from Pub/Sub, and add reactions. Open the printed address in a browser signed in as the
bot's account and allow every permission:

```bash
$google login --source chat --client ~/.config/mybot/client.json
```

On a host with no browser, add `--paste`: open the address on any computer, and when the
browser fails to load a `127.0.0.1` page, paste that page's address into the terminal. The
grant is saved in `~/.config/mybot/google-push-token.json`, mode 600. If the bot also uses the
Gmail or Meet push, sign in for every source at once (`--source gmail,chat`).

Then make the subscriptions, start the listener and check:

```bash
$google ensure --source chat
$core infra install
$google status --source chat
```

`status` prints one row per piece, with one `chat space spaces/<id>` row per conversation. Fix
every row that is not `ok`; each prints its fix.

## 9. Tell the bot how to read and answer

Nothing in the kit tells the bot how to use Chat, so write it down. A protocol file the rule
card points at works, for example `protocols/google-chat.md`:

```markdown
# Google Chat

- Read a conversation: `gws-axi chat messages <space> --since -1h --fields thread --account bot@example.com`.
- Answer in the thread the message came from:
  `gws-axi chat send <space> --thread <thread id> --body-file <draft> --request-id <key> --account bot@example.com`.
  Use a new `--request-id` for each message; a retry with the same one posts nothing.
- A send goes out at once and cannot be deleted. Check the conversation id before you send.
```

and one line in the rule card: `In Google Chat, read and answer as protocols/google-chat.md says.`
Allow reading in `.claude/settings.json` (`Bash(gws-axi chat messages:*)`). Think before you
allow sending the same way: a rule for `gws-axi chat send:*` lets the bot send to any
conversation its account is in without asking, and the kit's rule is to keep every allow
narrow ([permissions](../../specs/permissions.md)).

The watchdog tells you the loop stopped through `opsbot.d/escalate.d/`, which receives the
message on stdin. If Chat is the bot's only surface, add a script there, for example
`opsbot.d/escalate.d/30-chat-dm`, executable:

```bash
#!/usr/bin/env bash
exec gws-axi chat send --with you@example.com - --account bot@example.com
```

Commit both.

## 10. Talk to it

With the session running ([getting started, step 8](../getting-started.md#8-start-the-session)),
send the bot's account a direct message. 👀 appears within seconds, ⚙️ once the bot's check has
read the line, and the answer follows. In a space, add the bot's account and @mention it.

## Sending mail (optional)

This part works with or without Chat. `$google mail-send` lets the bot send three kinds of mail
from one mailbox, and nothing else:

- **forward**: one message in the mailbox, as Gmail's web UI forwards it, attachments and inline
  images kept, with an optional short note from the bot above it;
- **copy-in**: a reply-all on a thread's latest message that adds people on Cc, with the one line
  "Copying in <names>" and the message quoted;
- **note**: a new short plain-text message.

Every address it adds must be on a list you keep (`allow`): exact addresses, and whole domains
if you want. It is a dry run unless the bot passes `--apply`. The bot's own words (a note, a
forward's note) are capped, followed by a line saying an AI wrote them, and screened when you
set a screen. Threads with a label you name (`keep_labels`) are never forwarded or copied in.
Each run is recorded in a ledger with ids, addresses, sizes and hashes, never the text.

**Whose mailbox.** The bot never chats as a person. In its operator's own account it works
with the operator's grant ([the Google account stage](../google-account.md)), and mail it writes
there stays a draft the operator sends. A shared organization mailbox (an ops@ or a hello@) is not a person's account, but mail from it goes out
in the organization's name, to people who read it as the organization speaking. So you decide:
the bot signs in to the shared mailbox itself, or it gets its own account with delegated access
to it. Either way, `account` below is the address the mail comes from, and the kinds you mark
`unasked` are mail the bot may send in that name without asking you each time.

1. **Settings.** Add to `opsbot.json`, and declare the ledger:

   ```json
   "streams": { "gmail": { "send": {
     "account": "ops@example.org",
     "from_name": "Example Ops",
     "allow": ["pat@example.org", "@example.org"],
     "names": { "pat@example.org": "Pat Doe" },
     "kinds": { "forward": { "unasked": false }, "copy-in": { "unasked": false }, "note": { "unasked": false } },
     "keep_labels": ["Held", "Finance"]
   } } },
   "log": { "ledgers": { "mail-sends": ["kind", "mode", "outcome"] } }
   ```

   A kind with `"unasked": false` waits for your `gate_word`: the bot passes `--gate-word` only
   after you typed it for that send. `names` gives the names a copy-in says ("Copying in Pat
   Doe"); an address without one cannot be copied in. Every other key (`aliases`,
   `keep_addresses`, `attribution`, the caps, `token_file`, `screen`) is in the skill's
   [SKILL.md](../../skills/opsbot-google/SKILL.md#sending-mail-mail-send). Run
   `$core settings validate`. Merge this change yourself: the bot's own merge command and its
   repo sync refuse any change to `streams.gmail.send`, so the bot cannot widen whom it mails.

2. **The allow rule.** Add `Bash(.agents/skills/opsbot-google/scripts/opsbot-google mail-send *)`
   to `.claude/settings.json` `permissions.allow`, by a pull request you merge.

3. **The send-only grant.** The send uses its own token, which can send mail and read the
   account's address, nothing else. Use a *Desktop app* OAuth client in a project with the Gmail
   API enabled (the one from step 3 works). Run this yourself, as the bot's Linux user, and sign
   in as the mailbox:

   ```bash
   $google mail-login --client ~/client.json --paste
   ```

   It prints a URL. Open it signed in as `ops@example.org` and allow. The browser then fails to
   load a `127.0.0.1` page; paste that page's address. The command asks Google whose token it
   got and writes nothing unless it is the mailbox's. It writes
   `~/.config/mybot/mail-send-token.json`, mode 600. The bot never runs this step and never
   reads the file. Reads still go through `gws-axi`, signed in to the same mailbox
   (`gws-axi auth`).

4. **Try it without sending.** A dry run needs no token:

   ```bash
   $google mail-send note --to pat@example.org --subject "Test" --body "A test from the bot."
   ```

   It prints the exact message, `Unasked:` and `Screen:`, and sends nothing.

To have the sent reader mark the bot's own sends, set `streams.gmail.own_send_log` to
`"ledger:mail-sends"`.

**Tested state.** `mail-send` comes from two bots that send this way in production, but the
kit's version has been tested only against a stand-in `gws-axi` and a stand-in Google: no mail
has been sent with it, and `mail-login` has not been run against Google. The shape of
`gws-axi`'s raw read is taken from those bots.

## When it does not work

| What you see | Why | Fix |
| --- | --- | --- |
| `mail-send` refuses an address | It is not in `allow`, or has a name, brackets, quotes, spaces or a `+tag` not listed exactly | Use the bare allowed address, or add it to `allow` yourself |
| `mail-send` says `no send token` or `not <mailbox>'s` | The send-only grant is missing or was minted for another account | Step 3 of *Sending mail* again, signed in as the mailbox |
| A `sign-in` problem, or `16-chat-push` fails with it | The listener's grant expired or was revoked | `$google login --source chat --client …` again |
| `status`: the `wake.files` row `differs` | The entry names `16-chat-push` alone, so a wake would run no reader | Add your reader's name to the entry's `inputs` |
| A `chat space` row says `polled` | Google refused that conversation's subscription (seen for a DM with a person in another organization) | Nothing to fix: the listener checks it every 20 seconds instead |
| No reaction lands | The grant lacks the reaction permission, or the wake entry does not name the reader | `$google status --source chat`; sign in again with the row's command |
| `gws-axi chat send` fails | No Chat app is configured on the project, or a mentioned person is not in the conversation (`MENTION_NOT_MEMBER`) | Step 4; mention only members |
| gws-axi stops working after a week | The consent screen is in testing | `gws-axi auth publish`, then sign in again |

The listener's journal is `journalctl --user -u opsbot-mybot-monitor-32-chat-push`. More in
[troubleshooting](../troubleshooting.md#google) and the skill's
[README](../../skills/opsbot-google/README.md).

## Tested state

The push runs in a long-running bot on a Workspace account. It needs a Workspace account and a
Chat app on the project, and sending is `gws-axi chat send`: the kit has no guarded post for
Chat. Findings from the first live run (a first DM that did not wake the bot, a conversation
Google refused, reactions) and one from live use after it (a message in a space the bot hears
whole woke it but got no reaction) were fixed in the kit. The kit's tests use a stand-in for
Google. Not yet confirmed against Google: the reactions' pacing under a
real per-conversation limit, and some details of the first-DM subscription. The reader in step 6
was run against the core with sample wake lines, not against a live account. The `escalate.d/`
script and the gws-axi commands were checked against `gws-axi --help`, not run.
