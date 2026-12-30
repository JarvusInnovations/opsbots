# Your Google account: let the bot work on your mail, calendar and documents

This stage lets the bot read and act on **your own Google account**: Gmail, Calendar, Docs,
Drive, Sheets and Slides. It goes through [gws-axi](https://github.com/JarvusInnovations/gws-axi),
which the host bootstrap already installed for the bot's user. The bot works as you, in your
account, with a grant from a Google Cloud project **you** own, so no third party holds it.

This is separate from the bot's own identity. The bot still chats and signs in as itself, never
as you. Here it works on your data, and the rule card says how far it may go.

A setup agent can walk you through it, or the running bot can, later, over chat. The steps are
the same. Every sign-in is yours: the agent or bot prepares it, sends you a link, and finishes
it from what you send back.

Run every command as the bot's Linux user (`sudo -u mybot -i`). The examples use the account
`you@example.com` and the project `example-project`.

## 1. What you get

Through `gws-axi`, as you:

| Service | Reads | Writes |
| --- | --- | --- |
| Gmail | search, read, labels, drafts | drafts, labels, archive. It never sends: you send a draft from Gmail |
| Calendar | events, search, free/busy | create, update, delete, answer an invitation |
| Docs | read, find, comments, revisions | create, write a tab, append, replace text, comment |
| Drive | search, list, get, permissions, download | upload, folders, move, rename, trash, share with named people |
| Sheets | read, query, one cell, comments | update, append, create, tabs, charts, comment |
| Slides | the deck, one slide, a summary, comments | comment, hide and show slides |

`gws-axi <service> --help` lists every command, and which ones are not built yet.

You need: a Google account (a personal Gmail account works; see [step 5](#5-which-accounts-work)),
and the right to create a Google Cloud project with it. No Pub/Sub, no listener, no skill to
install.

## 2. The project and the OAuth client

`gws-axi auth setup` guides you through this a step at a time. **Run it, do what it says, and
run it again until it reports that setup is complete.** In order:

1. **A project.** Create one in the [Google Cloud console](https://console.cloud.google.com),
   or pick one you have, then:

   ```bash
   gws-axi auth setup --project example-project
   ```

   With `gcloud` installed and signed in, `--create-project <id>` creates it instead.

2. **The APIs.** Enable the ones `auth setup` names (Gmail, Calendar, Docs, Drive, Sheets,
   Slides), then: `gws-axi auth setup --confirm-step apis_enabled`.

3. **The consent screen.** User type **External**, publishing status **Testing**. Then:
   `gws-axi auth setup --confirm-step consent_screen`.

4. **The OAuth client.** In the console, create an OAuth client of type **Desktop app** and
   download its JSON. Put it where the bot's user can read it, outside the bot's repo, then:

   ```bash
   gws-axi auth setup --credentials-json ~/.config/mybot/client.json
   ```

5. **You as a test user.** On the consent screen's test users, add `you@example.com`. Then:

   ```bash
   gws-axi auth setup --test-user you@example.com
   gws-axi auth setup --confirm-step test_user_added
   ```

6. Run `gws-axi auth setup` once more. It says what is left, or that setup is complete.

## 3. Sign in, from a host with no browser

The bot's host has no browser of yours, so the sign-in is done in two halves:

```bash
gws-axi auth login --account you@example.com --no-wait
```

This prepares the sign-in and returns at once. The agent or bot sends you the sign-in link it
prints. Open it, sign in as `you@example.com`, and allow. The prepared sign-in lasts 30 minutes.

Then one of these, whichever fits:

- **Your browser is on another machine, or a phone** (the usual case). After you allow, the
  browser fails to load a page at `http://127.0.0.1:<port>/callback?...`. That is expected.
  Copy that page's whole address and send it to the agent or bot. It finishes with:

  ```bash
  gws-axi auth login --callback-url 'http://127.0.0.1:<port>/callback?state=…&code=…'
  ```

- **Your browser can reach the host's `127.0.0.1`** (for example through an ssh tunnel). Before
  you click, the agent runs, in a separate command:

  ```bash
  gws-axi auth login --wait
  ```

  It listens for up to 9 minutes.

Check it: `gws-axi auth accounts` lists `you@example.com`. `gws-axi calendar events --today`
reads your day.

**Where the grant lives.** In the bot user's `~/.config/gws-axi/`, never in the repo. The files
must be readable only by the bot's user: `find ~/.config/gws-axi -type f ! -perm 600` should
print nothing. Nobody prints or pastes them, the bot included.

**Pin the account.** So the bot's session always works in your account, add this to the top of
the bot user's `~/.bashrc`, beside the `PATH` block the bootstrap wrote, and restart the
session (`bin/start --continue`):

```bash
export GWS_AXI_ACCOUNT=you@example.com
```

With the pin set, `gws-axi` uses that account for every command and refuses an `--account` for
a different one. If the same Linux user is also signed in to the bot's own Google account (for
Google Chat), do not pin: have the bot pass `--account` on every command instead.

## 4. The 7-day limit

While the consent screen is in **Testing**, Google ends the sign-in after 7 days, and
`gws-axi` stops working until you sign in again. To lift that:

```bash
gws-axi auth publish             # walks through publishing the consent screen
gws-axi auth publish --confirm   # after you clicked PUBLISH APP in the console
```

Then sign in again ([step 3](#3-sign-in-from-a-host-with-no-browser)). Until you publish, a
weekly sign-in works too; the bot says when `gws-axi` stops reading.

## 5. Which accounts work

- **A personal Gmail account** works this way.
- **A Google Workspace account** works unless its admin blocks apps that are not on the
  organization's list. If the sign-in says the app is blocked, the admin can allow your OAuth
  client in the Admin console (Security, API controls).

## 6. What the bot may do there

Put one rule for it on the rule card, in your words. For example:

> You may read TK's (the operator's) mail, calendar, documents and drive, and draft. Sending
> mail, answering invitations, and creating, sharing or editing anything others can see in
> TK's name wait for the gate word, unless TK marked that kind as standing.

The setup agent, or the bot, asks you which of those kinds you want **standing**, done without
the gate word each time: for example, answering invitations from your own team, or editing
documents only you read. Each standing kind goes on the card by name. Mail is always a draft
you send from Gmail: `gws-axi` does not send.

## 7. How this fits with the rest of opsbot-google

- **Reading and acting** through `gws-axi`, as above, needs only the project and the OAuth
  client. This is the cheap path, and most of what an assistant needs.
- **Hearing mail within seconds** (the Gmail push) and **Google Chat as the bot's control
  surface** additionally need Pub/Sub objects in the project. They are separate, optional and
  later: [skills/opsbot-google/README.md](../skills/opsbot-google/README.md) and
  [surfaces/google-chat.md](surfaces/google-chat.md).
- **The Gmail readers** (`install --source gmail-read`) turn new mail into items at every
  check, over this same `gws-axi` sign-in, with no Pub/Sub.
- **`mail-send`** is the kit's one guarded mail send: three narrow kinds, from a mailbox you
  name, to addresses you list. It has its own send-only grant.

## Tested state

A first-time operator with a personal Gmail account went through every step here with a
running bot, over chat: the project, the APIs, the consent screen, the Desktop client,
`auth setup` until complete, and the sign-in finished from the failed loopback address. The
kit's own tests do not cover this stage: it is `gws-axi` alone. The commands above were checked
against `gws-axi --help` (version 0.42.0).
