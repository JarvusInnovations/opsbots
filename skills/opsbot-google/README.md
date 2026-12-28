# Wake an ops bot when mail arrives, a meeting transcript is written, or someone messages it in Google Chat

**To read and act on a Google account, you need none of this.** The bot reads Gmail, Calendar,
Docs, Drive, Sheets and Slides through `gws-axi`, which the host bootstrap installs, signed in
with a Google Cloud project and a Desktop OAuth client: no Pub/Sub, no listener, no install.
For the operator's own account, follow [docs/google-account.md](../../docs/google-account.md).
This skill adds what that leaves out: hearing within seconds (push, which needs Pub/Sub), the
Gmail readers that turn mail into items at every check, and one guarded mail send.

For Meet, Google sends the event only for meetings the account organized. A meeting the bot's
account was only invited to produces no event, so the bot never hears of its transcript. Make the
bot's account the organizer of the meetings it should hear about.

This skill makes an ops bot hear, within seconds, that mail reached its Gmail inbox, that
Google Meet wrote a transcript for one of its meetings, or that someone sent its Google account a
direct message or mentioned it in a Google Chat space. Without it, the bot sees these only at its
next scheduled check. With it, Google tells a small listener, the listener writes one line saying
"mail arrived, this many" or "a transcript was written", and the bot's session wakes and looks.

The three parts are independent: install any of them. The Chat part only wakes the bot: the
bot's own chat reader, which already reads its Google Chat at every check, reads the message. The listeners
only listen, and the skill's two Gmail readers (below) only read. The one part that sends mail is
`mail-send` ([step 7](#7-optional-sending-mail)), and only three narrow kinds, to addresses you list. The Gmail
listener cannot read a message: its permission is to see that mail exists, not what it says. The
Meet listener writes the transcript's resource name and nothing else, and the skill's Meet reader
looks up only when and where the meeting was and where the transcript document is. It never
reads the transcript itself; the bot's own tools, with their own credential, do that.

You need: the bot's repo with `opsbot-core` installed; a shell as the bot's Linux user; Node 22.
For the Gmail readers alone: the `gws-axi` CLI signed in as the bot's user to each mailbox
(`gws-axi auth`), nothing more. For a push, also a Google Cloud project you can create Pub/Sub
objects and an OAuth client in, and for Gmail push the skill's readers or an inbox reader of the
bot's own (a `heartbeat.d/` script that turns mail into items). For Meet, a
Google Workspace account (the Meet API's events need one) and its directory id (step 4). For
Chat, a chat reader of the bot's own (a `heartbeat.d/` script) and the account's Chat user id
(step 4).

## 1. The cloud objects

Google publishes a notification to a Pub/Sub topic; the listener pulls it from a subscription.
Per source, you need four things in your project:

1. a topic;
2. permission for Google's push service to publish to it (`roles/pubsub.publisher`), for
   Gmail `serviceAccount:gmail-api-push@system.gserviceaccount.com`, for Meet
   `serviceAccount:meet-api-event-push@system.gserviceaccount.com`, for Chat
   `serviceAccount:chat-api-push@system.gserviceaccount.com`;
3. a pull subscription on that topic;
4. permission for the bot's Google account to pull from it (`roles/pubsub.subscriber` for
   `user:<the bot's address>`).

`templates/infra/gmail/`, `templates/infra/meet/` and `templates/infra/chat/` are OpenTofu modules that make exactly
these, with every name a required input; call the one you need from your own infrastructure
code. `templates/infra/README.md` gives the same lists for making them by hand. If your
organization restricts sharing to its own domain, the publisher grant needs an exception for
Google's account. For Meet and Chat, the topic must be in the project that owns the OAuth client
(step 2).

## 2. The OAuth client

In the Google Cloud console, under APIs and services, enable the **Cloud Pub/Sub API**, plus the
**Gmail API** for Gmail, the **Google Meet REST API** and the **Google Workspace Events API**
for Meet, or the **Google Chat API** and the **Google Workspace Events API** for Chat (Chat needs
no Chat app configured: the listener only reads, as the bot's own account). Then create an OAuth client of type **Desktop app** and download its JSON. Keep it
outside the bot's repo. If the consent screen is in testing, add the bot's account as a test
user.

## 3. Install the scripts

From the bot's repo, with `--source gmail` (the default), `meet`, `chat`, `both` (Gmail and
Meet), `all`, or a list such as `gmail,chat`:

```sh
.agents/skills/opsbot-google/scripts/opsbot-google install --source both
```

It copies the source's two scripts into `opsbot.d/` and prints the blocks for `opsbot.json`. It
never edits `opsbot.json` itself: merge them, fill in your account and the names from step 1,
and for Gmail list the mailboxes the readers read. If the bot has its own inbox reader, name it in
place of `10-gmail-inbox` and delete the kit's readers from `opsbot.d/heartbeat.d/`.

```json
"streams": {
  "gmail": {
    "enabled": true,
    "accounts": [{ "account": "bot@example.com", "sent": true }],
    "privacy": "domain",
    "cap": 50
  },
  "gmail_push": {
    "enabled": true,
    "account": "bot@example.com",
    "project": "example-project",
    "topic": "example-gmail-topic",
    "subscription": "example-gmail-sub"
  },
  "meet_push": {
    "enabled": true,
    "account": "bot@example.com",
    "user_id": "100000000000000000001",
    "project": "example-project",
    "topic": "example-meet-topic",
    "subscription": "example-meet-sub"
  },
  "chat_push": {
    "enabled": true,
    "account": "bot@example.com",
    "user_id": "users/100000000000000000001",
    "project": "example-project",
    "topic": "example-chat-topic",
    "subscription": "example-chat-sub",
    "spaces": "all"
  }
},
"wake": { "files": [
  { "file": "~/.cache/examplebot/gmail-push.jsonl", "inputs": ["15-gmail-push", "10-gmail-inbox"] },
  { "file": "~/.cache/examplebot/meet-push.jsonl", "inputs": ["25-meet-transcripts"] },
  { "file": "~/.cache/examplebot/chat-push.jsonl", "inputs": ["16-chat-push", "20-chat"] }
] }
```

Commit the change.

For Chat, `20-chat` above stands for the bot's own chat reader: name the script that already
reads its Google Chat. A wake then runs that reader at once. `"spaces": "all"` covers every space,
group chat and direct message the account is in. When someone messages the bot for the first
time, that opens a new direct message; the listener hears the account join it and wakes the bot
within seconds (this asks for one more permission, to see the account's memberships; set
`"new_space_events": false` to go without it, and a first message then wakes the bot within two
minutes). Instead, you can list the space ids. A message wakes the bot when it is a direct message to the account or mentions it;
other messages in a space do not, unless `wake_on_every_message` says so. If people type the
bot's name instead of picking the mention, list the names in `mention_names`.

To show people the bot heard them, as the Slack listener does, set `"receipt_emoji": "👀"` (a
reaction as the message wakes the bot) and `"ack_emoji": "⚙️"` (a second one once the bot's check
has read it). Both land on every message that wakes the bot, a reply in a space it hears whole
included, so nobody has to tag the bot to see they were heard; set `"react_to": "addressed"` to
keep them to direct messages and mentions in a busy space. Give the emoji character itself.
Either one asks for one more permission at sign-in, to add reactions; with neither set, the Chat
permissions stay read-only.

The readers (`10-gmail-inbox`, `11-gmail-sent`) never change a mailbox. By default they show a
sender as a name and a domain and never a message's text (`"privacy": "full"` shows addresses and
a short snippet). When a burst brings more than `cap` new threads, the bot gets the oldest `cap`
and the rest at the next check. For readers without the push, install with
`--source gmail-read`.

`install --admin` adds two scripts that do change a mailbox, for when you want the bot's help
with it: `bin/gmail-apply` (apply a gmailctl filter config committed in the repo) and
`bin/gmail-unsubscribe` (one-click unsubscribe from senders you name). Each only shows what it
would do unless run with `--apply`, and the bot runs that only when you tell it to.

## 4. Meet and Chat: the account's ids

The Meet listener subscribes to events for one Google Workspace user, named by its directory id
(a long number), not its address. The skill does not look it up for you. A Workspace admin can
read it:

- with the Admin SDK Directory API, `users.get` with `fields=id`:
  `GET https://admin.googleapis.com/admin/directory/v1/users/bot@example.com?fields=id`
  (the API Explorer on that method's reference page runs it from a browser); or
- in the Admin console, on the user's page: the page's address ends in the id.

Put it in `streams.meet_push.user_id`. `.agents/skills/opsbot-google/scripts/opsbot-google status --source meet` shows the same
instructions while it is missing.

For Chat, `user_id` is the account's Chat user, `users/` and the same id. It is also the sender
of any message the account posted, as the bot's chat reader sees it (`sender.name`).

## 5. Sign the listener in

```sh
.agents/skills/opsbot-google/scripts/opsbot-google login --source both --client ~/client.json
```

Open the printed address in a browser signed in as the bot's account, and allow every
permission. On a machine with no browser, add `--paste`, open the address on any computer, and
when the browser fails to load a `127.0.0.1` page, copy that page's address and paste it into
the terminal.

The grant is saved in `~/.config/<bot>/google-push-token.json`, readable only by the bot's user.
It is the listeners' own, separate from any other tool's sign-in, even one the bot's chat reader
already holds. All sources share the file by default, so sign in for every source you use at once
(`--source both`, or a list such as `gmail,chat`); `login` refuses a sign-in that would drop
another enabled source's permissions, and names the list to use. For Chat it asks to read
messages and spaces (and memberships, unless `new_space_events` is off): it reads a message's
sender and mentions to decide whether to wake the bot, and writes neither. With a reaction set it
also asks to add reactions, and nothing more. If you turn reactions or `new_space_events` on later,
sign in again; `status --source chat` says when the saved permissions are short.

## 6. Start it

```sh
.agents/skills/opsbot-google/scripts/opsbot-google ensure --source both
.agents/skills/opsbot-core/scripts/opsbot-core infra install
.agents/skills/opsbot-google/scripts/opsbot-google status --source both
```

Fix each row that is not `ok`; each prints its fix. Then send the bot an email, or hold a short
meeting the bot's account organized with transcription on: the session wakes within seconds of
the mail, or of Google writing the transcript (usually some minutes after the meeting ends).

## 7. Optional: sending mail

`mail-send` sends three kinds of mail from one mailbox you name, and nothing else: a **forward**
of a message in that mailbox (shaped as Gmail forwards it, attachments kept, with an optional
short note from the bot), a **copy-in** (reply-all adding people on Cc, with the one line
"Copying in <names>"), or a short plain **note**. Every address it adds must be on your `allow`
list in `opsbot.json`. It is a dry run unless the bot passes `--apply`; the kinds you do not mark
`unasked` wait for your gate word; the bot's own words are capped, signed as written by an AI,
and screened when you set a screen; every run goes in the `mail-sends` ledger without its text.

**A shared organization mailbox** (ops@, hello@) is not a person's account, so a bot may use
it, but its mail goes out in the organization's name. You decide whether the bot signs in to it
or gets its own account with delegated access.

1. Add `streams.gmail.send` and declare the ledger. The block, and what each key does, is in the
   Google guide, `docs/surfaces/google-chat.md`, *Sending mail*. Merge it yourself: the bot
   cannot change `streams.gmail.send` through its own merge or sync.
2. Mint the send-only grant, yourself, signed in as the mailbox:

   ```sh
   .agents/skills/opsbot-google/scripts/opsbot-google mail-login --client ~/client.json --paste
   ```

   It asks only for `gmail.send` and `userinfo.email`, checks with Google that the token is the
   mailbox's, and writes `~/.config/<bot>/mail-send-token.json`, mode 600. Otherwise it writes
   nothing.
3. Try a dry run: `.agents/skills/opsbot-google/scripts/opsbot-google mail-send note --to
   <an allowed address> --subject Test --body "A test."` prints the message and sends nothing.

Tested only against a stand-in gws-axi and a stand-in Google: no mail has been sent with the
kit's version yet.

## When something is wrong

The listeners' logs are `journalctl --user -u opsbot-<bot>-monitor-30-gmail-push`,
`…-35-meet-transcripts` and `…-32-chat-push`. When something fails for more than five minutes, the listener writes one
`problem` line and the bot's check reports the `15-gmail-push` or `25-meet-transcripts` input as
failed until it recovers, so a dead push never looks like a quiet inbox or a quiet calendar.
For Chat, `status --source chat` shows one row per space. Google refuses some spaces (seen for a
direct message with a person in another organization); the listener then checks that space for
new messages every 20 seconds instead, and the row says `polled`. That is not a fault. A space it
can neither subscribe nor poll fails the row and the `16-chat-push` input, and messages there reach
the bot at its regular checks. A
`sign-in` problem is reported at once: run `login` again.

No Meet event for a meeting? Check first that the bot's account organized it.

To take the grant back, remove the app's access in the bot's Google account security settings and
delete the token file. The same goes for `mail-send`'s grant, in the mailbox's account.

`mail-send` refusing something says why on its `refused:` line. Exit 3 (`SENT, NOT LOGGED`) means
the mail went out and its ledger record did not: never send it again; append the printed record.
