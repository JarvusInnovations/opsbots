# opsbots: a kit for running an ops bot

An **ops bot** works for one person, its **operator**. It has its own identity in each chat it
joins (its own Slack app, WhatsApp number or Google Chat account), which anyone there can DM or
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
  It changes its own routines when its operator asks ([below](#how-it-is-governed)).

It is a set of [agent skills](https://skills.sh/) you install into the bot's own git repo. It is
not a hosted service, a chatbot framework, or a way to run a bot on a person's chat accounts.
You run the bot on your own Linux host, as its own Linux user, with its own accounts. It can
also work on your own mail, calendar and documents once you sign it in to them.

## Quick start for humans

Two agents take part. You paste the prompt below into a **setup agent**: a coding agent that
interviews you, walks the steps with you, and is done when the bot runs. The **bot** is a
different, long-running Claude Code session under its own Linux user, started near the end
on your go-ahead. What you tell the setup agent goes into the bot's rule card and settings.

```mermaid
flowchart LR
  you["You"] -->|answers, sign-ins, yes| setup["Setup agent<br/>(this prompt)"]
  setup -->|user, repo, rule card, settings| bot["The bot's own session"]
  you -->|go-ahead to start it| bot
```

**Where to paste it:** a coding agent (Claude Code or similar) running on the host the bot will
live on, or one that reaches it by ssh, as a user who can use sudo there, in a new empty
folder. Step 1 needs root once, to make the bot's user.

**Have ready** (the interview asks for each):

- a sentence or two on what you want it to help with, and any notes or documents you have
  ([interview](docs/agent-bootstrap.md#1-interview-the-person), question 1);
- ideas for its character: who you picture it being, a name, an emoji, a gate word
  (question 2);
- who may direct it (question 4);
- which chat, and the rights to create an app there; for a personal agent with no team chat,
  WhatsApp and a second number (question 5);
- where its private repo will live (question 7);
- an email address for the bot's own accounts: GitHub, and its Claude Code sign-in (question 8);
- the host (question 9).

**What happens, in order:**

1. The interview: what it is for, its character, then the detail, one question at a time.
2. Your yes on its summary.
3. The bot's Linux user (one root command: yours, or the agent's on a host you administer)
   and its tools.
4. The bot's sign-ins to Claude Code and GitHub, which you do.
5. The repo and the rule card, which you approve.
6. The chat app, which you create, and its tokens.
7. The bot's session starts in herdr: the agent starts it on your go-ahead, or you do.
8. A test message to the bot.
9. The setup agent hands over, with a list of open items.

Paste this as is:

```text
I want to set up my own ops bot with the opsbots kit: https://github.com/JarvusInnovations/opsbots

Clone that repository into a scratch directory and check out its latest release tag. Read
docs/agent-bootstrap.md there first and follow it. It tells you what to ask me, what I must do
myself, the order of the steps, and where to stop.

Do not create accounts, install apps or post anywhere without my go-ahead.
```

To do it by hand instead: [manual setup](docs/manual-setup.md) is the short form with the
commands, and [getting started](docs/getting-started.md) is the full walk-through with what
each step prints.

## How it runs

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

Listeners and timers wake the session. Each cycle checks every input with a script and no model,
acts only on what is new, records what it did on the log branch, and waits. Because the state
lives in git, a restart or a context compaction loses nothing.

## What you need

**For every bot:**

| You need | What it is for |
| --- | --- |
| A Linux host that stays on, with systemd | The watchdog, the nudge and the listeners run as systemd **user** units |
| A Linux user for the bot, with lingering on (`sudo loginctl enable-linger <bot>`) | Its own home for its sign-ins and tokens, apart from yours; units that run when nobody is logged in; and a limit on what it can touch. It can run as a person's user instead, at a cost ([why its own](docs/getting-started.md#1-make-the-bots-user)) |
| git, curl and tar | What the bootstrap itself needs. Everything else it installs for you |
| [asdf](https://asdf-vm.com) | The version manager that holds the bot's tools: node (the kit's commands are node scripts), the GitHub CLI and the AXI tools all come through it, set for the bot's user. The bootstrap installs asdf when it is missing; you install nothing under it by hand |
| [Claude Code](https://code.claude.com/docs), signed in as the bot's user | The session that runs the loop |
| [agent-recall-axi](https://www.npmjs.com/package/agent-recall-axi), with its session hook | Required: a bot that cannot read its own past sessions cannot recover what a compaction or restart took. The bot searches its own past sessions with it, and `start` refuses without it. The bootstrap installs it and its hook, whatever `--tools` says |
| [herdr](https://herdr.dev) | The terminal the session runs in. The nudge restarts a stopped loop by typing into it, and herdr is the only runtime the kit supports so far. A session run elsewhere (tmux, a plain terminal) runs cycles, but nothing restarts a stopped loop; `start` and `infra status` say so. The bootstrap installs it |
| A private git repo for the bot, with an `origin` the bot's user can push to | The bot's program (settings, rule card, scripts) and its record. Its log is pushed to a branch there |
| A GitHub account for the bot, `gh` 2.50.0 or later signed in as it, and `jq` (a root install; the bootstrap prints the command) | The bot hears its own repository on GitHub: pull requests and issues opened, merged, commented on, and its checks failing. The same account merges its own pull requests |

**Per channel, only for the ones you add:**

| Channel | You need | What it is for |
| --- | --- | --- |
| Slack | A workspace where you may create and install an app | The bot's own bot user: it reads DMs and mentions and posts as itself |
| Your Google account | A Google Cloud project of yours with a Desktop OAuth client. No Pub/Sub | The bot reads and acts on your Gmail, Calendar, Docs, Drive, Sheets and Slides through `gws-axi`, with your grant ([guide](docs/google-account.md)) |
| Google push and Chat | A Google account for the bot; a Google Cloud project where you can make Pub/Sub topics and an OAuth client; a Workspace account for Meet, and for Chat (the only kind the Chat push has run on); a Chat app configured on the project for the bot to send in Chat | Pub/Sub push tells the bot within seconds that mail, a Meet transcript or a Chat message arrived |
| GitHub, beyond its own repo | Read access for the bot's account to the other repos | Issue and pull request activity in other repos, an organization or a watch list; failed Actions runs |
| WhatsApp | A phone number and a phone for the bot, and [whatsapp-axi](https://github.com/JarvusInnovations/whatsapp-axi) | The bot's own WhatsApp account |

Optional: an Anthropic API key of the bot's own, to screen posts; Tailscale, to see the bot's
browser over VNC; Google Chrome, for a signed-in browser; Docker.

## What it can do

Every bot gets the first three: `opsbot-core`, `opsbot-host` and `opsbot-github`. Each of the
rest is a skill you add when you need it. [docs/capabilities.md](docs/capabilities.md) has what
each one is, when to add it, the steps and how to check it.

| Skill or tool | Gives the bot |
| --- | --- |
| `opsbot-core` | The loop, the log, routines, memory and records, the cold-start pack, the worktree pool |
| `opsbot-host` | Its Linux user set up: tools, a desktop and a signed-in browser, status checks |
| `opsbot-github` | Its own repository heard with no setting: pull requests and issues opened, merged, commented on and reviewed, and failing checks, within a minute. A guarded merge of its own pull requests. Other repos, an organization and a watch list when you name them |
| `opsbot-slack` | Slack as itself: a listener, a reader, a guarded post command, a DM when the loop stops ([guide](docs/surfaces/slack.md)) |
| `opsbot-whatsapp` | Its own WhatsApp number ([guide](docs/surfaces/whatsapp.md)) |
| `gws-axi` (installed by the bootstrap) | Your own Google account: mail, calendar, documents, drive, sheets, slides ([guide](docs/google-account.md)) |
| `opsbot-google` | Gmail, Meet and Chat pushes, the Gmail readers, and one guarded mail send ([guide](docs/surfaces/google-chat.md)) |
| `opsbot-discord` | Discord as its own application ([guide](docs/surfaces/discord.md)) |

Outgoing posts can be screened against a written policy by a separate model call before they
are sent, with the bot's own API key.

## How it is governed

- **A rule card**: one page the bot rereads at every start, resume and compaction.
- **Guards in code, with no override:** it posts only as itself, never to nobody, never in a
  loop with another bot, and nothing at all when the screen blocks.
- **Its identity and your data are two things.** It chats and signs in as itself, never as a
  person. In your own accounts, signed in with your grant, it does what the rule card allows,
  and what others would see in your name waits for the gate word.
- **A gate word** you choose approves one named action: sending in your organization's name,
  spending, deleting, changing access, deploying.
- **It evolves its own repo** when you ask: routines, rule card, protocols, skills, settings.
  Three places wait for a person's merge: `bin/`, `.github/`, and the two files
  `.claude/settings.json` and `.claude/settings.local.json`.
- **It acts by default** on routine work it can check, says so once, and acknowledges a request
  before it starts work on it.

[docs/governance.md](docs/governance.md) has each rule and where it is enforced.

## Advanced: several bots

Most people run one bot and can skip this. When you run several, each gets its own Linux user
and repo, and two of them can share a channel as peers without looping. A separate repo, a
**mothership**, can keep track of the fleet: the `mothership` skill ships sheets for bots,
hosts, incidents and lessons. It is early: the part that examines bots from outside is not
built yet. [docs/capabilities.md](docs/capabilities.md#advanced-several-bots) has both.

## Read more

| For | Read |
| --- | --- |
| Setting up with an agent | [docs/agent-bootstrap.md](docs/agent-bootstrap.md) |
| Setting up by hand | [docs/manual-setup.md](docs/manual-setup.md), then [docs/getting-started.md](docs/getting-started.md) for every step in full |
| Each chat | [Slack](docs/surfaces/slack.md) · [WhatsApp](docs/surfaces/whatsapp.md) · [Google Chat](docs/surfaces/google-chat.md) · [Discord](docs/surfaces/discord.md) |
| Your mail, calendar and documents | [docs/google-account.md](docs/google-account.md) |
| What each skill does | [docs/capabilities.md](docs/capabilities.md), and each skill's own README under [skills/](skills/) |
| Running it day to day | [docs/operations.md](docs/operations.md): updating the kit, reading the log, a stopped loop, a stuck lock, moving hosts |
| When something fails | [docs/troubleshooting.md](docs/troubleshooting.md) |
| Secrets and identities | [docs/security.md](docs/security.md) |
| The repo, releases and contributing | [CONTRIBUTING.md](CONTRIBUTING.md) |
| What must be true of the kit | [specs/](specs/) |

Releases are on the [releases page](https://github.com/JarvusInnovations/opsbots/releases).
[MIT licensed](LICENSE).
