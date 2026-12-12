# opsbots: a kit for running an ops bot

An **ops bot** works for one person, its **operator**. It has its own identity in each chat it
joins (its own Slack app, WhatsApp number or Google account), which anyone there can DM or
@mention. Through it, the bot handles its operator's dealings with one or more teams. Teammates
talk to it directly, but it acts on its operator's authority.

The bot is one long-running Claude Code session. It runs one **cycle** at a time: check every
input (Slack, mail, GitHub…) with a script and no model, act on what is new, record what it
did, then wait for the next wake. Most cycles find nothing and cost one command.

This kit gives that bot:

- a **loop** that survives restarts and context compaction, because its state lives in git;
- a **log** of every cycle, on its own git branch;
- **listeners** that wake it within seconds when someone writes to it;
- **guarded posting**: one post command per channel that can refuse a bad send;
- a **rule card**: one page of rules the bot rereads at every start;
- **routines**: recurring work the bot is reminded of on a schedule, with a record of each run.
  It changes its own routines when its operator asks ([below](#how-the-bot-is-governed)).

It is a set of [agent skills](https://skills.sh/) you install into the bot's own git repo. It is
not a hosted service, a chatbot framework, or a way to run a bot on a person's chat accounts.
You run the bot on your own Linux host, as its own Linux user, with its own accounts.

## Start with your agent

The quickest way in is to hand this to a coding agent (Claude Code or similar) on the machine
you work from. Paste it as is:

```text
I want to set up my own ops bot with the opsbots kit: https://github.com/JarvusInnovations/opsbots

Read the README there first, then docs/getting-started.md, then the guide under docs/surfaces/
for the chat I choose. Then:

1. Ask me, one question at a time: who the bot works for and what it should handle, which chat
   it lives in (Slack, WhatsApp, Google Chat or Discord), which Linux host it will run on, and
   what it must never do without asking me.
2. Tell me what I have to create myself (the bot's Linux user, its chat identity, a private
   git repo) and what you can do for me.
3. Walk me through the quick start in order. Show me each command before it runs. Stop for
   every step that needs root, a sign-in, or an account in my name, and for anything the guide
   marks as not yet tested.
4. Draft the bot's rule card from my answers and show it to me before it is committed.

Do not create accounts, install apps or post anywhere without my go-ahead. If a step fails,
check docs/troubleshooting.md before trying something else.
```

Prefer to read it yourself? Start at [What you need](#what-you-need).

- [What you need](#what-you-need)
- [Quick start](#quick-start): a bot that runs a cycle and answers in Slack (or
  [WhatsApp](docs/surfaces/whatsapp.md), [Google Chat](docs/surfaces/google-chat.md) or
  [Discord](docs/surfaces/discord.md))
- [Capabilities](#capabilities): Slack, WhatsApp, Google, Discord, GitHub, the host, routines, the record, screening, fleets
- [How the bot is governed](#how-the-bot-is-governed)
- [Day two](#day-two) · [Troubleshooting](#troubleshooting) · [Security](#security)
- [Where everything is](#where-everything-is)

```mermaid
flowchart LR
  listeners["Listeners<br/>(Slack, WhatsApp, Google, Discord, GitHub)"] -->|a line in a wake file| session
  timers["systemd timers<br/>(watchdog, nudge)"] -->|nudge types the loop prompt| session
  subgraph session["The bot's Claude Code session"]
    begin["cycle begin<br/>lock, check every stream"] -->|"0: nothing new"| wake["wait for the next wake"]
    begin -->|"10: new, 20: degraded"| act["act: reply, record"]
    act --> finish["cycle end<br/>watermark, log commit, push"]
    finish --> wake
  end
  finish --> repo[("bot repo<br/>program branch + opsbot/log")]
```

## What you need

**For every bot:**

| You need | What it is for |
| --- | --- |
| A Linux host that stays on, with systemd | The watchdog, the nudge and the listeners run as systemd **user** units |
| A Linux user for the bot, with lingering on (`sudo loginctl enable-linger <bot>`) | Its own home for its sign-ins and tokens, apart from yours; units that run when nobody is logged in; and a limit on what it can touch. It can run as a person's user instead, at a cost ([why its own](docs/getting-started.md#1-make-the-bots-user)) |
| git, curl and tar | What the bootstrap itself needs. Everything else it installs for you |
| [asdf](https://asdf-vm.com) | The version manager that holds the bot's tools: node (the kit's commands are node scripts), the GitHub CLI and the AXI tools all come through it, set for the bot's user. The bootstrap installs asdf when it is missing; you install nothing under it by hand |
| [Claude Code](https://code.claude.com/docs), signed in as the bot's user | The session that runs the loop |
| [herdr](https://herdr.dev) | The terminal the session runs in. The nudge restarts a stopped loop by typing into it, and herdr is the only runtime the kit supports so far. A session run elsewhere (tmux, a plain terminal) runs cycles, but nothing restarts a stopped loop; `start` and `infra status` say so. The bootstrap installs it |
| A private git repo for the bot, with an `origin` the bot's user can push to | The bot's program (settings, rule card, scripts) and its record. Its log is pushed to a branch there |

**Per channel, only for the ones you add:**

| Channel | You need | What it is for |
| --- | --- | --- |
| Slack | A workspace where you may create and install an app | The bot's own bot user: it reads DMs and mentions and posts as itself |
| Google | A Google account for the bot; a Google Cloud project where you can make Pub/Sub topics and an OAuth client; a Workspace account for Meet, and for Chat (the only kind the Chat push has run on); a Chat app configured on the project for the bot to send in Chat | Pub/Sub push tells the bot within seconds that mail, a Meet transcript or a Chat message arrived |
| GitHub | A GitHub account for the bot, and `jq` (a root install; the bootstrap prints the command) | Reads issue and pull request activity; merges the bot's own pull requests |
| WhatsApp | A phone number and a phone for the bot, and [whatsapp-axi](https://github.com/JarvusInnovations/whatsapp-axi) | The bot's own WhatsApp account |

Optional: an Anthropic API key of the bot's own, to screen posts; Tailscale, to see the bot's
browser over VNC; Google Chrome, for a signed-in browser; Docker.

## Quick start

This takes you from nothing to a bot that runs cycles and answers you in **Slack**. Slack is the
worked example, and the first control surface to add if your teams use it, because it is the
kit's most complete one and needs no cloud project: an app made from a manifest, and two
tokens. It brings a listener that reacts as soon as you write, a reader, a guarded post
command, and a DM to you when the loop stops. GitHub is a
lighter first input (one `gh` sign-in), but it has no way to tell you when the loop stops.

The full walk-through, with what each step prints, is
[docs/getting-started.md](docs/getting-started.md). The short form:

**1. Make the bot's user** (as root, once):

```bash
sudo useradd --create-home --shell /bin/bash mybot
sudo loginctl enable-linger mybot
sudo -u mybot -i            # every later step runs as the bot's user
```

**2. Install the tools** (as `mybot`, no root). This installs asdf, node, the GitHub CLI, the
AXI tools, Claude Code and herdr, each only when missing:

```bash
curl -fsSL https://raw.githubusercontent.com/JarvusInnovations/opsbots/main/skills/opsbot-host/scripts/bootstrap.sh | bash
source ~/.bashrc
claude                      # sign in once, then /exit
gh auth login               # so the bot's user can clone and push its repo
```

**3. Clone the bot's empty private repo and install the skills:**

```bash
git clone git@github.com:example-org/mybot.git && cd mybot
npx skills add JarvusInnovations/opsbots -s opsbot-core -s opsbot-host -s opsbot-slack -y
```

You should see `Installed 3 skills`. The skills land in `.agents/skills/`, linked from
`.claude/skills/`, and are pinned in `skills-lock.json`. Their commands are not on your `PATH`:
run them as `.agents/skills/<skill>/scripts/<skill>` from the repo root.

**4. Scaffold the bot:**

```bash
.agents/skills/opsbot-core/scripts/opsbot-core init --surface slack
```

`init` writes five files and overwrites none: `opsbot.json` with the few keys a bot needs
([every key explained](docs/getting-started.md#5-check-opsbotjson)), a rule-card stub at
`protocols/rule-card.md`, the two-line `bin/start`, a `CLAUDE.md` with its "Routine
operations" section, and a `.claude/settings.json` that allows the core's command and the Slack
post command. It ends with the next steps, every command by its full path. `--dry-run` shows the
plan first; without `--name`, the bot is named after the repo's directory.

**5. Fill in the rule card and `CLAUDE.md`.** Replace every `TK`. The bot rereads the rule card
at every start, so it holds only what must hold on every turn
([what belongs in it](docs/getting-started.md#4-scaffold-the-bot-and-write-the-rule-card)):

```markdown
# My Bot: rule card

You are My Bot 🤖, an AI, and you say so. You work for Sam, your operator, and handle Sam's
dealings with the example.org support desk team.

1. Answer in the thread a message came from.
2. You draft. A person sends anything in example.org's name.
3. Change nothing outside this repo until the operator writes GOAHEAD for that request.
4. Never post a customer's email address, phone number or account number in a channel.
5. When a check is degraded, tell the operator what could not be read.
```

**6. Commit, validate, and look at the launch line** (the `git add` line is the one `init`
printed):

```bash
git add opsbot.json protocols/rule-card.md bin/start CLAUDE.md .claude/settings.json .agents .claude/skills skills-lock.json
git commit -m "feat: mybot scaffold"
.agents/skills/opsbot-core/scripts/opsbot-core settings validate --head
bin/start --dry-run
```

`settings validate` prints `settings: valid · opsbot.json at HEAD`; it refuses a rule card that
is not committed. `bin/start --dry-run` prints `start: would run` and the `claude` command it
would launch: the model, the compaction window, the hooks and the first prompt. To write the
files by hand instead, see [getting started](docs/getting-started.md#by-hand).

**7. Add a control surface**: the chat where you and your teams talk to the bot. Slack,
WhatsApp, Google Chat and Discord are available, each with its own setup guide:
[Slack](docs/surfaces/slack.md), [WhatsApp](docs/surfaces/whatsapp.md),
[Google Chat](docs/surfaces/google-chat.md), [Discord](docs/surfaces/discord.md) (built and
tested against a stand-in, not yet run against a live server). With Slack, create the
app from the kit's manifest, store its two tokens, and install the scripts.
[The Slack guide](docs/surfaces/slack.md) has every click; the commands are:

```bash
slack-axi auth login --token xoxb-...                    # the Bot User OAuth Token
install -d -m 700 ~/.config/mybot
(umask 077; cat > ~/.config/mybot/slack-app-token)       # paste the xapp- token, Enter, Ctrl-D
.agents/skills/opsbot-slack/scripts/opsbot-slack install
```

`install` copies three scripts into `opsbot.d/` and prints a `streams.slack` block and a `wake`
block. Merge both into `opsbot.json`, fill in `bot_user` and `escalate_dm`, and commit. Then
start the units and check:

```bash
.agents/skills/opsbot-core/scripts/opsbot-core infra install
.agents/skills/opsbot-slack/scripts/opsbot-slack status
```

Every `status` row should say `ok`. A row that does not prints the command that fixes it.

**8. Start the session in herdr.** Run `herdr`. In a pane whose working directory is the bot's
checkout, run:

```bash
bin/start           # calls .agents/skills/opsbot-core/scripts/opsbot-core start
```

The session opens, reads its cold-start pack, and runs `cycle begin`. A quiet cycle ends with a
line like this:

```
cycle: "nothing new · 1 inputs · watermark 2026-12-11T20:10:32Z · next 1740 quiet, working hours (capped at 29 min: a monitor's limit)"
```

**9. Check that it is alive.** DM the bot in Slack. 👀 appears within seconds, ⚙️ once the bot
has read the message, and the answer follows in a thread. From a shell in the checkout:

```bash
.agents/skills/opsbot-core/scripts/opsbot-core            # last cycle, lock, next wake
.agents/skills/opsbot-core/scripts/opsbot-core log tail   # the last cycles
.agents/skills/opsbot-core/scripts/opsbot-core infra status
```

## Capabilities

Slack, WhatsApp, Google Chat (part of the Google skill) and Discord are the **control
surfaces** available today: the chats where the operator and their teams talk to the bot. Each
has a setup guide in [docs/surfaces/](docs/surfaces/). Discord is the newest, and has not yet
run against a live server.

Each skill installs with `npx skills add JarvusInnovations/opsbots -s <skill> -y` in the bot's
repo. Each has a README for the person setting it up and a `SKILL.md` the bot reads. Below,
`opsbot-core` is short for `.agents/skills/opsbot-core/scripts/opsbot-core`, and the same for
each skill's command.

### Slack (`opsbot-slack`)

- **What it gives you:** the bot as its own Slack bot user. A listener reacts 👀 the moment a DM
  or @mention lands and wakes the loop; ⚙️ follows once the bot has read it. Once a person tags
  the bot in a thread, it hears everything in that thread. `opsbot-slack post` is the only way
  it posts: it refuses to post as anyone but the bot, stops two bots answering each other
  forever, and can screen the draft. It DMs you when the loop stops.
- **Add it when:** your teams work in Slack. It is the most complete control surface.
- **Steps:** [docs/surfaces/slack.md](docs/surfaces/slack.md); every option in
  [skills/opsbot-slack/README.md](skills/opsbot-slack/README.md).
- **Check:** `opsbot-slack status`, every row `ok`; then DM the bot.
- **Tested state:** extracted from running bots. The kit's own tests never call Slack.

### WhatsApp (`opsbot-whatsapp`)

- **What it gives you:** the bot as its own WhatsApp account, held by a whatsapp-axi daemon. It
  wakes on a message, sends the blue ticks once it has read it, and posts through a guarded
  command that can screen the draft.
- **Add it when:** the people the bot works with are on WhatsApp. It needs its own number; it
  never uses a person's account.
- **Steps:** [docs/surfaces/whatsapp.md](docs/surfaces/whatsapp.md); every option in
  [skills/opsbot-whatsapp/README.md](skills/opsbot-whatsapp/README.md).
- **Check:** `opsbot-whatsapp status`; then message the bot.
- **Tested state:** the kit's tests use a stand-in for the daemon. A run against a live account
  is not part of its plan's validation.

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
- **Steps:** [docs/surfaces/discord.md](docs/surfaces/discord.md); every option in
  [skills/opsbot-discord/README.md](skills/opsbot-discord/README.md).
- **Check:** `opsbot-discord status`, every row `ok`; then DM the bot.
- **Tested state:** built from Discord's developer documentation and tested against a stand-in
  Gateway and HTTP API. **Never run against a live Discord server**; the guide lists what a
  first live run must confirm.

### Google (`opsbot-google`)

- **What it gives you:** push from Google. The bot hears within seconds that mail reached its
  inbox, that Meet wrote a transcript for a meeting its account organized, or that someone sent
  its Google Chat account a direct message or a mention. Chat can react on receipt and on read,
  as Slack does. Two Gmail readers turn the inbox and sent mail into items. Nothing here sends,
  labels or deletes mail. OpenTofu modules for the cloud objects are included. For Chat the kit
  only wakes the bot and reacts: it reads and answers through gws-axi and a reader you add, with
  no guarded post command.
- **Add it when:** the bot has its own Google account and should hear its mail, meetings or chat.
- **Steps:** for Chat as a control surface, [docs/surfaces/google-chat.md](docs/surfaces/google-chat.md);
  for mail and Meet, [skills/opsbot-google/README.md](skills/opsbot-google/README.md): the cloud
  objects, an OAuth client, `install --source …`, `login`, `ensure`, then `opsbot-core infra install`.
- **Check:** `opsbot-google status --source <source>`; then send the bot an email.
- **Tested state:** Chat push has run against a real Workspace account, and Meet's rule (only
  meetings the account organized) was seen on a running bot. The plans still list details not
  yet confirmed against Google, among them a first Gmail push run against a real mailbox and
  Chat's pacing against a real per-space limit.

### GitHub (`opsbot-github`)

- **What it gives you:** GitHub activity as items: comments, inline review comments with path
  and line, reviews, merges and releases, each person's text whole. A watcher polls with ETags,
  so an idle poll costs nothing, and wakes the loop within about a minute. Optional inputs read
  failed Actions runs and one person's notifications. `opsbot-github merge` merges the bot's own
  pull requests at the reviewed head, or refuses. Its guard ships in the kit: `bin/`, `.github/`
  and the settings files always wait for a person, the kit's own scripts merge only as a
  published release, and a change to the guard reaches every bot as a kit update.
- **Add it when:** the bot follows repos, or opens pull requests of its own.
- **Steps:** [skills/opsbot-github/README.md](skills/opsbot-github/README.md): `gh auth login` as
  the bot's account, `install`, merge the settings, `opsbot-core infra install`.
- **Check:** `opsbot-github status`. Comment on an issue in a watched repo; within about a
  minute the watcher's journal says `1 by people woke the loop`.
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
- **Steps:** [skills/opsbot-host/SKILL.md](skills/opsbot-host/SKILL.md), *How to use it*.
- **Check:** `opsbot-host status` until every row is `ok`.

Membership in the `docker` group is root on the host. Give it only to a bot's own user, on
purpose.

### Routines (`opsbot-core`)

- **What it gives you:** recurring work on a schedule. A definition is `routines/<id>.md`: the
  schedule in TOML frontmatter, the instructions in the body. When one is due, it is one item in
  the check and a line in its cold-start pack. The bot records each run with
  `opsbot-core routines done`, with what it found and whether it finished. A routine is
  satisfied only by a run.
- **Who changes them:** the definitions are the bot's working material: when its operator asks,
  it changes a routine, lands the change itself and says what changed. A run never edits its own
  definition. (Through v0.27.0 the bot proposed a change and a person made it.)
- **Add it when:** the bot owes something every day, week or month.
- **Steps:** copy `.agents/skills/opsbot-core/templates/routines/weekly-backup-check.md` to
  `routines/`, edit it, run `opsbot-core routines validate`, commit. It sets no `since`, so it is
  first due one interval after the commit that adds it; set `since` an interval back to have it
  due at once.
- **Check:** `opsbot-core routines due --all`. The built-in `memory-review` is listed too.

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

### Screening outgoing posts (`opsbot-slack`, `opsbot-whatsapp`, `opsbot-discord`)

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
  readers are all inside your organization.
- **Check:** `opsbot-slack status`: the `screen` and `screen-key` rows say `ok`.

### Several bots, and the mothership

- **Several bots on one host:** give each its own Linux user and repo. Display, VNC and browser
  ports are derived from the user id, so they do not collide. Two of your bots can share a Slack
  channel: list each as the other's peer in `streams.slack.peers`. After six messages in a row
  between bots with no person in between, the post command refuses the next one.
- **The mothership** (`mothership` skill): a separate repo that tracks a fleet. It ships four
  gitsheets configs, `bots`, `hosts`, `incidents` and `lessons`. Copy them to `.gitsheets/` and
  commit them before writing a record. See [skills/mothership/SKILL.md](skills/mothership/SKILL.md).
  The mechanic that examines bots from outside is not built yet.

## How the bot is governed

This is the kit as of v0.28.0. The
first four rules are held by code; the rest are house rules in the cold-start pack the bot
reads at every start.

- **The rule card** is one page, read whole at every start, resume and compaction. It holds what
  must hold on every turn. Adding a rule should retire one.
- **The read gate.** After a start or a compaction, every tool is refused until the bot has read
  its cold-start pack whole: the rule card, the kit's house rules, what it owes, and its last
  48 hours.
- **Guards in code.** The post commands refuse to post as anyone but the bot, refuse a mention
  that would notify nobody, stop bot-to-bot loops, and post nothing when the screen blocks or
  fails. None has an override flag. `opsbot-github merge` refuses a release pull request and any
  head but the reviewed one, and leaves three guarded places to a person: `bin/`, `.github/`, and
  the two files `.claude/settings.json` and `.claude/settings.local.json`. It merges a change to
  the kit's own scripts only when it is exactly a published release, and checks its own copy
  against that release before it runs.
- **Gate words guard actions.** You choose a capital word (`gate_word`). The check marks an item
  that contains it (`gate_word: present`), and marks it `does not count` when its author cannot
  give it, such as another bot. The check never decides. Your rule card says which actions wait
  for the word, and from whom.
- **Changing itself.** The repo is the bot's to evolve. When its operator asks, it changes its
  routines, rule card, `CLAUDE.md`, protocols, skills, `opsbot.json`, `opsbot.d/` and sheets,
  lands the change itself, and says in the operator's channel what changed and why. Three places
  wait for a person's merge, and the merge command and the repo sync refuse them: the scripts in
  `bin/`, the workflows in `.github/`, and the allow rules in `.claude/settings.json` and
  `.claude/settings.local.json`. The rest of `.claude/` (its `CLAUDE.md`, its skills) is the
  bot's. Kit updates land by pull request through the merge command. A change that would have
  it send in the organization's name, spend, delete, change access or deploy still waits for
  the gate word. (Through v0.27.0 the bot proposed changes to
  its rule card and routines and a person made them.)
- **Act by default.** Routine work inside the bot's remit, whose result it can check, is done
  and reported, not asked about.
- **An ask is raised once:** one row in a sheet and one message in your channel, not a line at
  every cycle.
- **Acknowledge before working.** When an answer needs work first, the bot replies in your
  thread at once ("On it: …"). The listener's 👀 is a receipt, not that reply.
- **No time estimates.** The bot never gives a time based on its own guess of how long its work
  will take. It gives a time only when something outside it sets one.
- **Tagged threads.** In a Slack channel the bot hears a thread only after a person @mentions it
  there, or when it started the thread. Then it hears everyone in it. `watch` is the only list
  of channels it reads without being tagged.

The reasons behind each rule are in [specs/principles.md](specs/principles.md).

## Day two

[docs/operations.md](docs/operations.md) has the details. In brief:

- **Update the kit** on purpose, to a named release, for every skill you installed:
  `npx skills add JarvusInnovations/opsbots#v0.27.0 -s opsbot-core -s opsbot-host -s opsbot-slack -y`.
  Refresh the scripts each skill copied into `opsbot.d/` (its `status` says `differs`; then
  `install --force`), run `opsbot-core infra install`, and restart with `opsbot-core start
  --continue`. Read the [release notes](https://github.com/JarvusInnovations/opsbots/releases)
  first: some releases are marked **Breaking**.
- **Read the log:** `opsbot-core log tail`, or `opsbot-core log read cycles --since <time>`.
- **The loop stopped:** the watchdog DMs you. Run `opsbot-core` for the last cycle and the lock,
  then restart the session in herdr with `opsbot-core start --continue`.
- **A check is degraded:** the cycle names the failed input and why. Run that skill's `status`
  and do what it prints.
- **A lock is stuck:** `opsbot-core lock status`; `opsbot-core lock release --abandon` once you
  know its process is gone.
- **The disk fills:** put the worktree root on a data disk (`host.worktrees.root`), then prune
  worktrees, `.scratch/` and the browser's caches.
- **Moving hosts:** stop the old host's units and session first. Only one host may write a
  bot's log.

## Troubleshooting

[docs/troubleshooting.md](docs/troubleshooting.md) is a table of failures seen in running bots,
each with the command that fixes it. Every `status` command in the kit also prints a fix beside
each failing row.

## Security

- **Secrets live in files outside the repo, mode 600, owned by the bot's user:** the Slack
  app-level token (`~/.config/<bot>/slack-app-token`), the Google listener grant
  (`~/.config/<bot>/google-push-token.json`), the screen's API key, the VNC password. The Slack
  listener and the screen refuse a file others can read.
- **Never in the repo, `opsbot.json`, a chat, an issue or the log:** tokens, keys or passwords.
  The post logs keep a hash of each message, never its text.
- **Per-bot identities.** The bot has its own Linux user, Slack bot user, Google account, GitHub
  account and phone number. The post commands check whose token they would post with and refuse
  anyone but the bot. If the bot's Linux user also holds a person's Slack login, set
  `streams.slack.config_dir` to the bot's own slack-axi store.
- **The permissions file.** `.claude/settings.json` in the bot's repo holds its allow rules. Keep
  each rule narrow: one script, whose target is fixed inside it. A person reviews and merges every
  change to it and to `bin/`.
- **Sign-ins are a person's job.** No kit command types a password. A person signs the bot's
  browser in over VNC, and VNC listens on the Tailscale address only.
- **Public repo hygiene.** This kit is public. Keep instance data (names, ids, hosts, numbers) in
  the bot's private repo or a mothership, never in an issue or pull request here.

The full checklist is in [docs/operations.md](docs/operations.md#security-checklist).

## Where everything is

| Path | What |
| --- | --- |
| [skills/opsbot-core/](skills/opsbot-core/) | The loop: cycle, check, log branch, cold start, liveness, routines, memory, records, worktrees ([README](skills/opsbot-core/README.md), [SKILL.md](skills/opsbot-core/SKILL.md)) |
| [skills/opsbot-host/](skills/opsbot-host/) | The bot's Linux user: bootstrap, status, desktop, browser, worktree pool ([README](skills/opsbot-host/README.md), [SKILL.md](skills/opsbot-host/SKILL.md)) |
| [skills/opsbot-slack/](skills/opsbot-slack/) | Slack ([README](skills/opsbot-slack/README.md), [SKILL.md](skills/opsbot-slack/SKILL.md)) |
| [skills/opsbot-google/](skills/opsbot-google/) | Gmail, Meet and Chat push, and the Gmail readers ([README](skills/opsbot-google/README.md), [SKILL.md](skills/opsbot-google/SKILL.md)) |
| [skills/opsbot-github/](skills/opsbot-github/) | GitHub activity, the watch list, the merge command ([README](skills/opsbot-github/README.md), [SKILL.md](skills/opsbot-github/SKILL.md)) |
| [skills/opsbot-whatsapp/](skills/opsbot-whatsapp/) | WhatsApp ([README](skills/opsbot-whatsapp/README.md), [SKILL.md](skills/opsbot-whatsapp/SKILL.md)) |
| [skills/opsbot-discord/](skills/opsbot-discord/) | Discord ([README](skills/opsbot-discord/README.md), [SKILL.md](skills/opsbot-discord/SKILL.md)) |
| [skills/mothership/](skills/mothership/) | Fleet sheets for a mothership repo ([SKILL.md](skills/mothership/SKILL.md)) |
| [docs/](docs/) | [Getting started](docs/getting-started.md), [operations](docs/operations.md), [troubleshooting](docs/troubleshooting.md), and a setup guide per control surface: [Slack](docs/surfaces/slack.md), [WhatsApp](docs/surfaces/whatsapp.md), [Google Chat](docs/surfaces/google-chat.md), [Discord](docs/surfaces/discord.md) |
| [specs/](specs/) | What must be true of the kit: [principles](specs/principles.md), [architecture](specs/architecture.md), [permissions](specs/permissions.md), one spec per skill |
| [plans/](plans/) | Work in flight and done, including what each change left unverified |
| `src/<skill>/` | Source of the bundled CLIs; `bun run build` writes `skills/<skill>/scripts/` |

### Versions and releases

Releases are tagged `vX.Y.Z`, each with notes on the
[releases page](https://github.com/JarvusInnovations/opsbots/releases). `main` holds the latest
release and is what `npx skills add` installs by default. Only the release pull request from
`develop` merges into it. To take an unreleased fix early, name the branch:
`npx skills add JarvusInnovations/opsbots#develop -s opsbot-core -y`.

### Contributing

Work goes to `develop` by pull request. A pull request opened against `main` is moved to
`develop` by a workflow. The kit is spec-driven: change the spec in `specs/` first, then the
code, with a plan file in `plans/` ([CLAUDE.md](CLAUDE.md) says how). Before you push:

```bash
bun install
bun run build        # after changing src/: rebuilds the bundles and the SKILL.md command references
bun run type-check
bun run check        # fails when a bundle or a generated SKILL.md section is stale
bun test
```

Nothing in this repo names a client, a person, a host, a phone number or a running bot. Write
lessons generically ("a support-desk bot").

### License

MIT. The kit is public so that anyone, including volunteer and civic efforts, can use it on the
same terms.
