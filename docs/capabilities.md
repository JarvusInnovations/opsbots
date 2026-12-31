# Capabilities

What each skill in the kit gives a bot: what it is, when to add it, the steps, and how to check it.
The [README](../README.md) has the one-line tour; the setup guides for each chat are under
[surfaces/](surfaces/).

Slack, WhatsApp, Google Chat (part of the Google skill) and Discord are the **control
surfaces** available today: the chats where the operator and their teams talk to the bot. Each
has a setup guide in [docs/surfaces/](surfaces/). Use the one the operator picks.

Each skill installs with `npx skills add JarvusInnovations/opsbots -s <skill> -y` in the bot's
repo. Each has a README for the person setting it up and a `SKILL.md` the bot reads. Below,
`opsbot-core` is short for `.agents/skills/opsbot-core/scripts/opsbot-core`, and the same for
each skill's command.

### Slack (`opsbot-slack`)

- **What it gives you:** the bot as its own Slack bot user. A listener reacts 👀 the moment a DM
  or @mention lands and wakes the loop; ⚙️ follows once the bot has read it. Once a person tags
  the bot in a thread, it hears everything in that thread. `opsbot-slack post` is the only way
  it posts, a file included (`post --file`): it refuses to post as anyone but the bot, stops two
  bots answering each other forever, can screen the draft and any text file, and never sends a
  file from outside the bot's checkout or one that looks like a secret. It DMs you when the loop
  stops.
- **Add it when:** your teams work in Slack.
- **Steps:** [docs/surfaces/slack.md](surfaces/slack.md); every option in
  [skills/opsbot-slack/README.md](../skills/opsbot-slack/README.md).
- **Check:** `opsbot-slack status`, every row `ok`; then DM the bot.
- **Tested state:** runs in several long-running bots. The kit's own tests never call Slack.

### WhatsApp (`opsbot-whatsapp`)

- **What it gives you:** the bot as its own WhatsApp account, held by a whatsapp-axi daemon. It
  wakes on a message, sends the blue ticks once it has read it, and posts through a guarded
  command that can screen the draft.
- **Add it when:** the people the bot works with are on WhatsApp. It needs its own number, on a
  phone that comes online at least every two weeks.
- **Steps:** [docs/surfaces/whatsapp.md](surfaces/whatsapp.md); every option in
  [skills/opsbot-whatsapp/README.md](../skills/opsbot-whatsapp/README.md).
- **Check:** `opsbot-whatsapp status`; then message the bot.
- **Tested state:** runs in long-running bots, and a first-time operator's setup worked first
  try (pairing, the waker, the reader, a post). Group mentions are less exercised. The kit's
  tests use a stand-in for the daemon.

### Discord (`opsbot-discord`)

- **What it gives you:** the bot as its own Discord bot user, from an application you create. A
  Gateway listener reacts 👀 the moment a DM or @mention lands and wakes the loop; ⚙️ follows once
  the bot has read it. Once a person tags the bot in a thread, it hears everything in that
  thread, as in Slack, and items have the Slack reader's shape. `opsbot-discord post` is the
  only way it posts: it refuses a token that is not the bot's, a typed `@name` that would
  notify nobody, and `@everyone` or role pings you have not allowed; it splits long answers at
  2,000 characters, stops two bots answering each other forever, and can screen the draft. It
  DMs you when the loop stops.
- **Add it when:** your teams or community work in a Discord server. It needs the Message
  Content intent switched on for the application.
- **Steps:** [docs/surfaces/discord.md](surfaces/discord.md); every option in
  [skills/opsbot-discord/README.md](../skills/opsbot-discord/README.md).
- **Check:** `opsbot-discord status`, every row `ok`; then DM the bot.
- **Tested state:** built from Discord's developer documentation and tested against a stand-in
  Gateway and HTTP API. The first live run should confirm what the guide lists.

### Your Google account (`gws-axi`)

- **What it gives you:** the bot reads and acts on the operator's own Google account: Gmail
  search, read and drafts, Calendar, Docs, Drive, Sheets and Slides, as the operator, through
  `gws-axi`. The grant comes from a Google Cloud project the operator owns, so no third party
  holds it. Mail stays a draft the operator sends; the rule card says what else waits for the
  gate word.
- **Add it when:** the operator wants help with their own mail, calendar or documents. It needs
  no skill install and no Pub/Sub: a project, the APIs, a consent screen and a Desktop OAuth
  client.
- **Steps:** [docs/google-account.md](google-account.md). The setup agent or the running bot
  walks the operator through it, over chat if need be.
- **Check:** `gws-axi auth accounts` lists the account; `gws-axi calendar events --today`.
- **Tested state:** a first-time operator with a personal Gmail account did every step through
  a running bot, over chat. The kit's tests do not cover it: it is `gws-axi` alone.

### Google (`opsbot-google`)

- **What it gives you:** reading the operator's account needs none of this skill (above). This
  skill adds push from Google. The bot hears within seconds that mail reached its
  inbox, that Meet wrote a transcript for a meeting its account organized, or that someone sent
  its Google Chat account a direct message or a mention. Chat can react on receipt and on read,
  as Slack does. Two Gmail readers turn the inbox and sent mail into items. No listener or reader
  sends, labels or deletes mail. One guarded command, `mail-send`, sends three kinds of mail
  from a mailbox you name to addresses you allow: a forward, a copy-in (reply-all adding people),
  or a short note signed as AI. It is a dry run unless told to send, and kinds you have not
  marked unasked wait for your gate word. OpenTofu modules for the cloud objects are included. For Chat the kit
  only wakes the bot and reacts: it reads and answers through gws-axi and a reader you add, with
  no guarded post command.
- **Add it when:** the bot should hear mail, meetings or chat within seconds, or read new mail
  into its check. The push needs Pub/Sub objects in the project; the Gmail readers alone
  (`install --source gmail-read`) need only the `gws-axi` sign-in.
- **Steps:** for Chat as a control surface, [docs/surfaces/google-chat.md](surfaces/google-chat.md);
  for mail and Meet, [skills/opsbot-google/README.md](../skills/opsbot-google/README.md): the cloud
  objects, an OAuth client, `install --source …`, `login`, `ensure`, then `opsbot-core infra install`.
  For sending mail, the guide's *Sending mail* section: `streams.gmail.send`, then you run
  `opsbot-google mail-login` once, signed in as the mailbox.
- **Check:** `opsbot-google status --source <source>`; then send the bot an email. For
  `mail-send`, a dry run (`mail-send note --to <allowed address> --subject test --body test`).
- **Tested state:** Chat push runs in a long-running bot on Workspace; it needs a Chat app,
  and sending has no guarded post in the kit. Meet's rule (only
  meetings the account organized) was seen on a running bot. The plans still list details not
  yet confirmed against Google, among them a first Gmail push run against a real mailbox and
  Chat's pacing against a real per-space limit. `mail-send` is distilled from two bots that send
  this way in production, but the kit's version is tested only against a stand-in gws-axi and a
  stand-in Google: no mail has been sent with it.

### GitHub (`opsbot-github`)

Part of every bot's install, with `opsbot-core` and `opsbot-host`.

- **What it gives you, with no settings:** the bot hears its own repository, the one `origin`
  names: pull requests and issues opened, closed, merged and reopened, comments, reviews and
  review requests, each with who did it, and the default branch or one of its own pull requests
  failing its checks. A watcher wakes the loop within about a minute. What the bot did itself
  (its comments, pushes, its own merges) is not reported back to it; its pull request merged by
  someone else is. `streams.github.own_repo: false` turns this off.
- **And when you name more:** GitHub activity as items: comments, inline review comments with path
  and line, reviews, merges and releases, each person's text whole. A watcher polls with ETags,
  so an idle poll costs nothing, and wakes the loop within about a minute. Optional inputs read
  failed Actions runs and one person's notifications. `opsbot-github merge` merges the bot's own
  pull requests at the reviewed head, or refuses. Its guard ships in the kit: `bin/`, `.github/`
  and the settings files always wait for a person, the kit's own scripts merge only as a
  published release, and a change to the guard reaches every bot as a kit update.
- **Add it when:** always. Name other repos, an organization or a watch list when the bot follows
  more than its own.
- **Steps:** [skills/opsbot-github/README.md](../skills/opsbot-github/README.md): `gh auth login` as
  the bot's account, `install`, the `wake.files` entry it prints, `opsbot-core infra install`.
- **Check:** `opsbot-github status`: `own-repo` names the repository and `account` says it is the
  bot's own. Comment on an issue in the bot's repository; within about a minute the watcher's
  journal says `1 by people woke the loop`.
- **Tested state:** extracted from four running bots' scripts. The kit's tests use a stand-in
  for `gh` and GitHub's API.

### The host (`opsbot-host`)

- **What it gives you:** the bootstrap above; `status`, one row per piece the bot's user needs,
  each with its fix; a virtual desktop with VNC bound to the Tailscale address only, so a person
  can sign the bot's browser in; **the one browser**, a signed-in Chrome on its own profile that
  the bot drives through `chrome-devtools-axi`; the **worktree pool**, every git worktree leased
  from [treehouse](https://github.com/kunchenguid/treehouse) under one root, which can sit on a
  data disk; and Docker rows when the bot's user is in the `docker` group.
- **Add it when:** always, for `bootstrap` and `status`. The rest when the bot needs a browser,
  builds code, or the root disk is small.
- **Steps:** [skills/opsbot-host/SKILL.md](../skills/opsbot-host/SKILL.md), *How to use it*.
- **Check:** `opsbot-host status` until every row is `ok`, except the rows of pieces the bot
  does not use.

`status` has no setting to mark a piece as chosen off, so a bot without a desktop, a browser or
a worktree pool reads "N of M to fix" for good. These rows are optional:

- **The desktop:** `unit xvfb`, `unit openbox`, `unit x11vnc`, `vnc password`.
- **The browser:** `chrome`, `browser mcp`, `tool chrome-devtools-axi`, and the `env DISPLAY`
  and `env CHROME_DEVTOOLS_AXI_…` rows.
- **The worktree pool:** `treehouse`, `treehouse config`, `treehouse resolves`, the
  `worktree …` rows and the `env TREEHOUSE_ROOT` rows.
- **Tools for channels the bot does not use:** `tool gws-axi` without Google, `tool slack-axi`
  without Slack, `tool jq` without GitHub.

Docker is the one piece with an off setting: `"host": {"docker": false}` in `opsbot.json` drops
the docker rows.

A piece chosen off shows `missing`, with `not installed`, `absent` or `not on PATH`. A row that
says `differs` is never "chosen off": that piece was set up and no longer matches. Every other
row is needed by every bot. Write down in the bot's setup notes which pieces were chosen off,
so the next person reading `status` knows.

Membership in the `docker` group is root on the host. Give it only to a bot's own user, on
purpose.

### Routines (`opsbot-core`)

- **What it gives you:** recurring work on a schedule. A definition is `routines/<id>.md`: the
  schedule in TOML frontmatter, and a body naming the skill that holds the procedure. When one is due, it is one item in
  the check and a line in its cold-start pack. The bot records each run with
  `opsbot-core routines done`, with what it found and whether it finished. A routine is
  satisfied only by a run.
- **Who changes them:** the definitions are the bot's working material: when its operator asks,
  it changes a routine, lands the change itself and says what changed. A run never edits its own
  definition. (Through v0.27.0 the bot proposed a change and a person made it.)
- **Add it when:** the bot owes something every day, week or month.
- **Steps:** write the workflow's skill first if it has none (below). Copy
  `.agents/skills/opsbot-core/templates/routines/weekly-backup-check.md` to `routines/`, set the
  schedule and the skill it names, run `opsbot-core routines validate`, commit. It sets no `since`, so it is
  first due one interval after the commit that adds it; set `since` an interval back to have it
  due at once.
- **Check:** `opsbot-core routines due --all`. The built-in `memory-review` is listed too.

### Skills and specs (`opsbot-core`)

- **What it gives you:** one place for each workflow's procedure. The rules
  ([architecture](../specs/architecture.md#skills-and-specs)):
  1. A recurring workflow has one concise skill, the only source of truth for its steps. A
     standing rule about it goes in that skill: not in memory, a chat reply, a routine or a
     spec.
  2. A spec about a skill holds what stays constant (its place, scope, gates, what it must
     cover, how it is written and updated), links to the skill and never repeats its steps.
  3. `SKILL.md` tells the workflow end to end. Detail one step needs goes in
     `references/<topic>.md`, and the step says when to load it.
  4. Gates stay in `SKILL.md`. A core workflow with real nuance may be long.
  5. For a project the bot works on, the bot's skill says how the bot works on it; the
     project's own repo describes the project.
  6. Where the rules run out, the skill says "not defined".
- **Who changes them:** the bot, when its operator asks, as for routines. Every bot reads the
  short form in its cold-start pack (*Changing yourself*), and the `CLAUDE.md` that `init` writes
  names it.
- **Add it when:** a piece of work recurs, or an operator states a standing rule about one.
- **Steps:** copy `.agents/skills/opsbot-core/templates/skill/` to `.claude/skills/<name>/`
  (`SKILL.md` with frontmatter, the workflow as steps or a decision tree that loads
  `references/criteria.md` where it applies, *Gates*, *Not defined*). Copy
  `templates/specs/skill.md` to `specs/skills/<name>.md` and fill in what stays constant. Fill
  every `TK`, delete the template comments, commit.
- **Check:** load the skill alone and follow it: every step should be doable from `SKILL.md`
  and the references it names at that step; the spec should have no steps.

### Memory and records (`opsbot-core`)

- **What it gives you:** Claude Code's auto memory kept in the repo (`memory/`), committed with
  the cycles and reviewed every 7 days. **Records**: rows in
  [gitsheets](https://www.npmjs.com/package/gitsheets) (`.gitsheets/<sheet>.toml`) for what must
  outlive a compaction. Each sheet has a **recall** that puts its open rows back in front of the
  bot at a cold start, at the end of a cycle, or when the person they are about writes.
- **Add it when:** from the first day. A bot with no record forgets what it was doing.
- **Steps:** copy `templates/sheets/work.toml` (or `promises.toml`) from the core skill to
  `.gitsheets/` and commit it. Add its recall to `record.recall` in `opsbot.json` (the line is
  in the file's header comment), commit, and run `opsbot-core settings validate --head`.
- **Check:** `opsbot-core record status`. A sheet no recall names is flagged.

### Screening outgoing posts (`opsbot-slack`, `opsbot-whatsapp`, `opsbot-discord`, `opsbot-google`)

- **What it gives you:** before a post goes to an internal or external conversation, one model
  call sees only the draft, the kind of audience and your written policy, and passes or blocks
  it. A block means nothing is posted. Posts to your own DM with the bot are never screened.
- **Add it when:** the bot holds anything that must not reach a channel with guests or another
  company in it.
- **Steps:** copy `templates/screen/screen` from the Slack skill to `bin/slack-screen`, and copy
  and adapt the two `policy-*.md` files. Put an Anthropic API key **of the bot's own** in a file
  only its user can read, and name the file in `streams.slack.screen.key_file`:
  `install -d -m 700 ~/.config/mybot && (umask 077; cat > ~/.config/mybot/anthropic-api-key)`.
  The settings block is in the Slack skill's `SKILL.md`, *Posting*. For Discord the same block
  goes under `streams.discord.screen`, with `internal_channels` naming the channels whose
  readers are all inside your organization. For `opsbot-google mail-send` it goes under
  `streams.gmail.send.screen`: mail to addresses at the mailbox's own domain is `internal`, any
  other `external`. Without a screen setting nothing is screened, for any of them.
- **Check:** `opsbot-slack status`: the `screen` and `screen-key` rows say `ok`.

## Through the installed tools

The host bootstrap installs these for the bot's user. What they can do, the bot can do once the
tool is signed in, with no skill of the kit's. Before you answer "can it do X", run
`<tool> --help`: each lists its commands, and which are not built yet.

| Tool | What it gives the bot |
| --- | --- |
| `gws-axi` | A Google account: Gmail (search, read, drafts, labels; it never sends), Calendar (events, free/busy, create, answer), Docs, Drive, Sheets, Slides, Chat and Meet transcripts. For the operator's own account, [google-account.md](google-account.md) |
| `gh` and `gh-axi` | GitHub: issues, pull requests, runs, releases, repos, search |
| `slack-axi` | Slack as the bot: channels, DMs, threads, search, files, reactions |
| `gitsheets-axi` | Structured records in the bot's repo: query, upsert, check |
| `chrome-devtools-axi` | A browser the bot drives: open, click, fill, read, screenshot. It needs a Chrome on the host ([the host](#the-host-opsbot-host)) |
| `agent-recall-axi` | The bot's own past sessions: search and read them back |
| Claude Code and herdr | The session itself, and the terminal it runs in |

## Advanced: several bots

Most people run one bot and can skip this section.

- **Several bots on one host:** give each its own Linux user and repo. Display, VNC and browser
  ports are derived from the user id, so they do not collide. Two of your bots can share a Slack
  channel: list each as the other's peer in `streams.slack.peers`. After six messages in a row
  between bots with no person in between, the post command refuses the next one.
- **A mothership** (`mothership` skill, early): a separate repo that tracks a fleet. It ships four
  gitsheets configs, `bots`, `hosts`, `incidents` and `lessons`. Copy them to `.gitsheets/` and
  commit them before writing a record. See [skills/mothership/SKILL.md](../skills/mothership/SKILL.md).
  The mechanic that examines bots from outside is not built yet.

## Not in the kit yet

Things operators have asked for that the kit does not do today. Check this list and the
[open issues](https://github.com/JarvusInnovations/opsbots/issues) before building one into a
bot: ask the maintainers first, because a local fix diverges from the kit and is lost or
conflicts at the next update.

- **One bot in two Slack workspaces.** A bot has one Slack stream and one listener, for one
  workspace.
- **Attaching a file in Google Chat.** The kit has no guarded post for Google Chat, so a bot
  there says it cannot attach and asks where to deliver the file.
- **A boot-time unit for the multiplexer.** herdr's server does not come back after a reboot
  unless something on the host starts it; until a person or the setup agent starts it and
  resumes the session, the watchdog pages "stopped"
  ([operations](operations.md#after-the-host-reboots)).
- **Phone health data** (steps, sleep, heart rate). The phone platforms have no server-side
  API for it; it needs an export the person sets up on the phone first, to somewhere the bot
  can read.
- **Being told when the bot is added to a Slack channel.** The listener gets no event for it.
  To follow a channel, a person adds its id to `streams.slack.watch`, or @mentions the bot there
  so it hears the request; a routine can also list the bot's channels with `slack-axi channels`
  and add the new ones.
