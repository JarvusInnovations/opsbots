# Getting started: your first ops bot

This page takes you from an empty Linux host to a bot that runs cycles, answers you in its
chat, and tells you when it stops. The chat here is Slack; WhatsApp and Google Chat have
their own guides ([step 7](#7-choose-a-control-surface)). Each step says what to run and what you should see. The output
shown was copied from a real run; times, paths and ids will differ on yours.

The examples use a bot named `mybot` with the repo `example-org/mybot`. Use your own names.

If you have not yet, read [What you need](../README.md#what-you-need).

## Words used on this page

- **Operator**: the one person the bot works for, usually you. The bot acts on the operator's
  authority. Teammates can talk to it, but they cannot approve what only the operator may.
- **Control surface**: the chat where the operator and their teams talk to the bot, such as
  Slack. The bot has its own identity there, which people can DM and @mention.
- **Cycle**: one turn of the loop. `cycle begin` checks every input; the bot acts on what is
  new; `cycle end` records it.
- **Input** or **stream**: one source the bot reads, such as Slack. Each is a script in
  `opsbot.d/heartbeat.d/` that prints one JSON line per new item.
- **Listener**: an always-on process for a stream. It notices a message within seconds, writes
  one line to a **wake file**, and so wakes the session.
- **Cold-start pack**: the file the bot must read whole after every start, resume or
  compaction, before it may use any other tool. It opens with the **rule card**.
- **Compaction**: Claude Code summarizes a session's context when it grows past a set size.
  Detail is lost; the pack and the record bring it back.
- **Log branch**: `opsbot/log`, a git branch never checked out, where the loop writes every
  cycle.

## 1. Make the bot's user

The bot runs as a Linux user of its own, not as you. That user gives it:

- **Its own home for its secrets.** Its sign-ins and tokens (Claude Code, slack-axi, gws-axi,
  `gh`, the files under `~/.config/mybot/`) live there, readable only by that user. You do not
  lend it yours, and it cannot read yours.
- **Its own setup.** Its own Claude Code sign-in, git identity and `~/.bashrc`. Its own systemd
  user units (the watchdog, the nudge, the listeners), which keep running with nobody logged in
  because the user lingers.
- **A clear blast radius.** What the bot can read and change is what that user can, and no
  more. Adding it to the `docker` group is the one way to widen that to the whole host.
- **Room for more bots.** Each bot is its own user, so two bots on one host share no sign-in
  or state. Their desktop, VNC and browser ports are derived from the user id, so they do not
  collide.
- **Clear attribution.** Its processes, its journal (`journalctl --user`), its files and its
  commits all carry its name.

A bot can run as a person's own Linux user, and some bots have started that way, for example
on someone's workstation while trying it out. The kit allows it. You give up the points above:
the bot can reach everything that person can (their SSH keys, their `gh` login, their
browser), it shares their Claude Code sign-in, and the bootstrap edits their `~/.bashrc` and
`~/.claude/settings.json`. If slack-axi on that user holds the person's own login, set
`streams.slack.config_dir` to a store of the bot's own; `opsbot-slack status` checks that the
bot posts as itself either way. A second bot on the same user needs its desktop and browser
ports set under `host` in `opsbot.json`. Moving the bot to its own user later means signing
every account in again.

Run as a user with sudo, once per bot:

```bash
sudo useradd --create-home --shell /bin/bash mybot
sudo loginctl enable-linger mybot            # its user units run while nobody is logged in
```

Optional, also as root:

```bash
echo 'you ALL=(mybot) NOPASSWD: ALL' | sudo tee /etc/sudoers.d/mybot-operator   # you can become the bot without a password
sudo usermod -aG docker mybot                                                  # only if the bot must run containers: this is root on the host
sudo install -d -o mybot -g mybot -m 700 /mnt/data/mybot                       # only for a worktree root on a data disk
sudo apt install xvfb openbox x11vnc                                           # only for the VNC desktop
```

For a signed-in browser the bot needs Google Chrome; on Ubuntu the `chromium` package is a snap
that a service user cannot run reliably. See the host skill's
[SKILL.md](../skills/opsbot-host/SKILL.md#before-it-runs-roots-steps).

Then become the bot. Every later step runs as `mybot`:

```bash
sudo -u mybot -i
```

An agent whose session belongs to root or to you runs the bot's steps through `sudo` too. For
one command in the checkout: `sudo -u mybot -i bash -c 'cd ~/mybot && <command>'`. For a
script: `sudo -u mybot -i bash -s < steps.sh`. A directory root makes in the bot's home must
belong to the bot: `sudo install -d -o mybot -g mybot -m 700 /home/mybot/.config/mybot`.

## 2. Install the tools

One script installs what a session needs, each piece only when it is missing, with no root:

```bash
curl -fsSL https://raw.githubusercontent.com/JarvusInnovations/opsbots/main/skills/opsbot-host/scripts/bootstrap.sh | bash
```

To see what it would do first, add `-s -- --dry-run` after `bash`. It prints one line per step,
`ok` (already there), `added` (installed now) or `would` (under `--dry-run`):

```
would  PATH               prepend to ~/.bashrc: export PATH="$HOME/.local/bin:${ASDF_DATA_DIR:-$HOME/.asdf}/shims:$PATH"
ok     asdf               asdf version v0.18.0 (revision 2114f1e)
ok     node               v22.22.3
ok     gitsheets-axi      2.16.0
ok     claude             2.1.345 (Claude Code)
ok     herdr              herdr 0.9.1
...
```

`agent-recall-axi` is required, so the bootstrap installs it and its session hook even with
`--tools none`: a bot that cannot read its own past sessions cannot recover what a compaction or
restart took. The bot searches its own past sessions with it, and `start` refuses to launch a
session that cannot find it.

Open a new shell, or `source ~/.bashrc`, so the tools are on your `PATH`. Then do the sign-ins
only a person can do:

```bash
claude              # sign in once, then /exit
gh auth login       # as the bot's own GitHub account, so it can clone and push its repo
gh auth status      # names the bot's account
```

The bot's GitHub account is a machine user: a GitHub account of its own, with its own email
address, invited to your organization or added to the bot's repo with write access. Its Claude
Code sign-in is its own too. Borrowing yours or another bot's, even for a day, has costs: its
commits and comments carry that identity, two copies of one Claude Code sign-in can sign each
other out when one renews, and the two share usage limits. If you do borrow, note it as
something to undo.

The bootstrap checks for `jq`, which the GitHub skill needs, but never installs it: that needs
root. When it is missing, the bootstrap prints a `root   jq` row and, at the end, the command for
a person with sudo: `sudo apt install -y jq`. `opsbot-host status` has a `tool jq` row too.

## 3. Make the repo and install the skills

Create an empty **private** repo for the bot on your git host, and give the bot's GitHub
account write access to it. Then clone it and install the skills:

```bash
git clone git@github.com:example-org/mybot.git
cd mybot
npx skills add JarvusInnovations/opsbots#vX.Y.Z -s opsbot-core -s opsbot-host -s opsbot-github -s opsbot-slack -y
```

`vX.Y.Z` is the latest release on the
[releases page](https://github.com/JarvusInnovations/opsbots/releases). Installing by tag pins
the bot to that release, and [updating the kit](operations.md#updating-the-kit) moves it on.

`opsbot-slack` is for the control surface this page uses. With WhatsApp or Google Chat, leave
it out; that surface's guide installs its own skill. `opsbot-github` is in every bot's install:
with it the bot hears the bot hears its own repository.

`npx skills` shows a security summary. It labels `opsbot-host` high risk, because it downloads
installers and writes systemd units; that is what it is for. Then:

```
◇  Installed 4 skills ───────────────────────────────────╮
│  ✓ ./.agents/skills/opsbot-core                        │
│  ✓ ./.agents/skills/opsbot-host                        │
│  ✓ ./.agents/skills/opsbot-github                      │
│  ✓ ./.agents/skills/opsbot-slack                       │
│    symlinked: Claude Code                              │
```

What you now have:

- `.agents/skills/<skill>/`: each skill, with its `SKILL.md`, its README, its command in
  `scripts/` and the files it copies from in `templates/`.
- `.claude/skills/<skill>`: links, so Claude Code finds the skills.
- `skills-lock.json`: which commit of the kit each skill came from.

The kit's commands are **not on your `PATH`**. Run them from the repo root by their path. On
this page `$core` stands for the core's command. Set it in your shell to save typing:

```bash
core=.agents/skills/opsbot-core/scripts/opsbot-core
$core          # with no settings yet:
```

```
bot: no valid opsbot.json in this repo
help[2]: "Run `/home/mybot/mybot/.agents/skills/opsbot-core/scripts/opsbot-core init` to write a minimal opsbot.json, the rule card and bin/start, then commit them (or copy the skill's templates/opsbot.json, fill it in, and commit it)",...
```

## 4. Scaffold the bot and write the rule card

One command writes the files every bot starts with. See what it would do first:

```bash
$core init --surface slack --dry-run
```

Then run it without `--dry-run`:

```
init: wrote 5 · skipped 0 · bot mybot · surface slack
root: /home/mybot/mybot
wrote[5]: opsbot.json,protocols/rule-card.md,bin/start,CLAUDE.md,.claude/settings.json
next[7]: 1. Replace every TK in /home/mybot/mybot/protocols/rule-card.md and /home/mybot/mybot/CLAUDE.md,"2. cd /home/mybot/mybot && git add opsbot.json protocols/rule-card.md bin/start CLAUDE.md .claude/settings.json .agents .claude/skills skills-lock.json && git commit -m \"feat: mybot scaffold\"",3. /home/mybot/mybot/.agents/skills/opsbot-core/scripts/opsbot-core settings validate --head,4. /home/mybot/mybot/.agents/skills/opsbot-core/scripts/opsbot-core start --dry-run,...
```

| File | What it is |
| --- | --- |
| `opsbot.json` | The loop's settings, with only the keys a new bot needs ([step 5](#5-check-opsbotjson)) |
| `protocols/rule-card.md` | The rule card, with `TK` where you fill in (below) |
| `bin/start` | Two lines that run `$core start` with any flags you give it |
| `CLAUDE.md` | A "Routine operations" section: what is inside the bot's boundary. The bot reads it, and so does Claude Code's auto permission mode. Replace its `TK`s too |
| `.claude/settings.json` | `autoCompactEnabled: true` and allow rules for the core's command and, with `--surface slack`, `whatsapp` or `discord`, that skill's guarded `post`. A person reviews every change to this file ([permissions](../specs/permissions.md)) |

`init` never overwrites a file. In a repo that already has some of them, it lists each under
`skipped`, and an existing `opsbot.json` keeps its own names and rule-card path. Without
`--name`, the bot is named after the repo's directory (`mybot` here). `--surface` is `slack`,
`whatsapp`, `google-chat`, `discord` or `none` (the default); it picks the allow rule and the last steps.

One of the next steps lets the bot hear its own repository, with no settings:
`.agents/skills/opsbot-github/scripts/opsbot-github install`. It copies the GitHub input, its
watcher and a start-pack section into `opsbot.d/`, names the repository it found from `origin`,
and prints one `wake.files` entry for `opsbot.json`. From then on, a pull request or issue
opened, merged, commented on or reviewed there, or the default branch failing its checks, is a
check item, and the watcher wakes the loop for it within a minute. What the bot itself did is
not reported back to it. Commit `opsbot.d/` with the rest.

### The rule card

The rule card is one page the bot reads whole at every start, resume and compaction, before
anything else. Because it is read every time, it is the most expensive place to put a rule.
It holds only what must hold on **every** turn:

- **Who the bot is:** its name and mark, that it is an AI, who its operator is (the person it
  works for), and which teams it deals with on the operator's behalf.
- **Where it answers**, and what it never sends itself.
- **What waits for the gate word**, and from whom.
- **What must never go out**: the few kinds of data that must not reach a channel.
- **What to do when it cannot see**: a degraded check is said out loud.

What does **not** belong there:

- How to write, the console, the record, looking before you ask, delegation, worktrees, promised
  times: the kit's own sections of the pack carry these and update with the kit.
- Procedures for one kind of work: put them in a skill or a protocol file the card points at.
- Facts (people, accounts, decisions): put them in records.

`init` wrote a stub at `protocols/rule-card.md`. Replace every `TK` in it. Filled in, it reads
like this:

```markdown
# My Bot: rule card

You are My Bot 🤖, an AI, and you say so. You work for Sam, your operator, and handle Sam's
dealings with the example.org support desk team. Sam's DM with you is where you escalate.

1. Answer in the thread a message came from.
2. Until a send command is set up, you draft and a person sends anything in example.org's name.
3. Change nothing outside this repo until the operator writes GOAHEAD for that request.
4. Never post a customer's email address, phone number or account number in a channel.
5. When a check is degraded, tell the operator what could not be read.
```

Rule 2 is the first-stage rule. When the bot is allowed to send, after the gate word or through
a send command, that rule replaces rule 2. Never keep both.

Keep it to a page. When you add a rule, retire one. A rule that keeps being broken earns a
guard in code; a rule only one kind of work needs moves out to that work's skill.

A bot may also have a short personality file, `specs/persona.md`: a name, a mark, two
paragraphs of backstory at most, and where the character may and may not show. The shape is in
[specs/persona.md](../specs/persona.md). It is optional.

## 5. Check `opsbot.json`

`opsbot.json` holds every loop setting, in one place. The bot reads it as committed at `HEAD`,
so what runs is what was reviewed. `init` wrote this (your time zone is the host's). Change
`display_name` to how the bot names itself, such as `My Bot`:

```json
{
  "name": "mybot",
  "display_name": "mybot",
  "mark": "🤖",
  "timezone": "America/New_York",
  "rule_card": "protocols/rule-card.md",
  "gate_word": "GOAHEAD",
  "loop": { "mode": "dispatcher", "schedule": "monitor" },
  "runtime": { "adapter": "herdr", "agent": "mybot" },
  "repo_sync": "sync"
}
```

| Key | Required | What it does |
| --- | --- | --- |
| `name` | yes | The bot's short name: lowercase letters, digits and dashes. It names the systemd units (`opsbot-mybot-…`), the cache and config folders (`~/.cache/mybot/`, `~/.config/mybot/`) and the session (`bot:mybot`) |
| `display_name` | no | How the bot names itself in its loop prompt. Default: `name` |
| `mark` | yes | The emoji that marks the bot. Its own GitHub posts are told apart by it |
| `timezone` | no | IANA time zone for working hours, night hours and every time shown to people. Default: `UTC` |
| `rule_card` | no | Path of the rule card in the repo. It opens the cold-start pack |
| `gate_word` | no | A word in capital letters. The check flags it when an item contains it, and your rule card says what it approves. It counts only from an operator: in Slack list your user id in `streams.slack.operators` (or give it in the `escalate_dm` DM); from anyone else the check marks it `does not count`. `opsbot-google mail-send` holds the kinds of mail you have not marked unasked until the bot passes it |
| `streams.slack.joined_threads` | no | `true` (default): once the bot has replied in a Slack thread nobody tagged it into, the people who write there afterwards get 👀 and ⚙️ and wake it at once, as in a tagged thread, within `listen_to`. `false`: a silent watcher. The other Slack keys are in the [Slack guide](surfaces/slack.md#options) |
| `streams.gmail.send` | no | Only for `opsbot-google mail-send`: the mailbox it sends from, the addresses it may add (`allow`), which kinds go unasked. Like `merge`, a change to it is a person's merge. The keys are in the [Google guide](surfaces/google-chat.md#sending-mail-optional) |
| `loop.mode` | no | `strategist` (default) or `dispatcher`. A **strategist** is talked with all day and connects many streams; it runs on the `fable` model with a 750k-token compaction window. A **dispatcher** mostly watches and matches what arrives to known procedures; it runs on `opus` with a 300k window. Start a new bot as a dispatcher and switch once its logs show otherwise ([why](../specs/principles.md#the-loops-class-follows-its-work-strategist-or-dispatcher)) |
| `loop.schedule` | no | How the session waits for its next cycle. `monitor`: it arms one bounded watch at the end of each cycle, which ends when a wake file gains a line or the next cycle is due; every wait is at most 29 minutes. `self` (default): it schedules its own wakeup with `/loop`. `monitor` is needed for `sleep` |
| `runtime.adapter` | no | `herdr`, the only runtime so far |
| `runtime.agent` | yes | The name the nudge looks for in herdr. If no agent has that name, the nudge uses the one agent whose working directory is the bot's checkout |
| `repo_sync` | no | `pull` (default): each full cycle fast-forwards a clean checkout that is behind. `sync`: also pushes the bot's own commits (its records and memory files). `push`: only pushes. `never`: leaves the checkout alone |
| `repo_sync_fast` | no | `true`: the sync also runs on fast cycles, for a repository another app commits to (default `false`) |
| `repo_sync_theirs_paths` | no | With `sync`: path prefixes where that other app's version wins a conflict; the bot is told which of its changes was dropped |

Everything else has a working default. The full list, with comments, is the core's
[`templates/opsbot.json`](../skills/opsbot-core/templates/opsbot.json); every key is described in
the core's [SKILL.md](../skills/opsbot-core/SKILL.md#settings-opsbotjson). Keys you are likely
to change later: `cadence` (how long to wait between cycles, by time of day), `liveness` (when
the watchdog and nudge act), `memory`, `record`, `references`, `sleep`.

### By hand

Everything `init` writes, you can write yourself; the files are the same:

- `opsbot.json`: copy `.agents/skills/opsbot-core/templates/opsbot.json` (every key, each with a
  comment) to the repo root and cut it down, or write the block above.
- The rule card: copy `templates/rule-card.md` to the path `rule_card` names. `settings
  validate` refuses a `rule_card` that is not committed.
- `bin/start`: copy `templates/bin/start` and make it executable.
- `CLAUDE.md`: paste `templates/claude/routine-operations.md`, `templates/claude/context.md` and
  then `templates/claude/skills-and-specs.md` into it. In a repo that already has a `CLAUDE.md`, this
  is the step `init` leaves to you.
- `.claude/settings.json`: copy `templates/claude/settings.json` and add a rule per command the
  bot runs every cycle.

## 6. Commit, validate and dry-run

```bash
git add opsbot.json protocols/rule-card.md bin/start CLAUDE.md .claude/settings.json opsbot.d .agents .claude/skills skills-lock.json
git commit -m "feat: mybot scaffold"
$core settings validate --head
```

```
settings: valid · opsbot.json at HEAD
```

`--head` checks the committed file, which is what the bot runs. Without it, `settings validate`
checks the working copy, and a rule card that is not committed yet is only a note. A `rule_card`
that names a file `HEAD` does not have is refused:

```
settings: invalid · opsbot.json at HEAD · 1 problem
problems[1]: "rule_card \"protocols/rule-card.md\" does not exist at HEAD (it is in the working tree: commit it); run `/home/mybot/mybot/.agents/skills/opsbot-core/scripts/opsbot-core init` to write a stub there, or write the card and commit it"
```

Now see how the session would be launched:

```bash
bin/start --dry-run
```

```
start: would run
cwd: /home/mybot/mybot
argv[10]: claude,"--permission-mode",auto,"--model",opus,"--settings","{\"autoCompactEnabled\":true,\"idleCompaction\":false,...}","--name","bot:mybot","mybot cycle. Follow the opsbot-core skill: start with `.agents/skills/opsbot-core/scripts/opsbot-core cycle begin`."
```

`start` passes everything the bot needs in one `--settings` object: the compaction window,
idle compaction turned off, auto memory kept in the repo's `memory/`, the cold-start hooks, the
worktree hooks. The last argument is the **loop prompt**, which the nudge types again when the
loop stops.

You can run a cycle by hand now, before any session exists:

```bash
$core cycle begin
```

```
check: degraded · 1 failed · 0 new · 0 inputs · watermark none (not advanced)
failed[1]{input,error}:
  heartbeat.d,"no heartbeat scripts are installed, so no stream can be read"
```

That is correct: the bot has no input yet, and the kit never reports "nothing new" over
something it could not read. Exit code `20` means **degraded**. Close the cycle:

```bash
$core cycle end --records 0 --degraded
```

```
cycle: "finished · 0 records · watermark none (held: degraded) · not pushed: no remote named origin"
next: "600 quiet, working hours"
```

The first cycle created the log branch, `opsbot/log`. (`not pushed: no remote named origin`
appears only in a checkout with no `origin`.) The exit codes of `cycle begin` are:

| Exit | Meaning |
| --- | --- |
| 0 | Nothing new. The cycle is already logged and the lock released |
| 10 | New items: the digest follows. The bot works them, then runs `cycle end` |
| 20 | Degraded: the failed inputs are named. The bot tells the operator, then runs `cycle end --degraded` |
| 30 | Another writer holds the checkout. Wait and try again |
| 2 | Cannot run (no settings, or an old bot that must run `log migrate` first) |

A terminal shows any exit but 0 as an error. Only 2 means the setup is wrong. 10 means there is
work, 20 is the kit saying what it could not read, and 30 means wait.

## 7. Choose a control surface

The **control surface** is the chat where you and your teams talk to the bot. The bot joins it
with an identity of its own (its own app, number or account) that people can DM and @mention.
It hears you there, answers there, and tells you there when its loop stops. Pick the one your
teams already use; a bot can have more than one.

| Surface | Skill | Setup guide | What the kit gives it | Tested state |
| --- | --- | --- | --- | --- |
| Slack | `opsbot-slack` | [surfaces/slack.md](surfaces/slack.md) | Listener with 👀 and ⚙️, reader, guarded post command, screening, a DM to you when the loop stops | Runs in several long-running bots. The kit's tests never call Slack |
| WhatsApp | `opsbot-whatsapp` | [surfaces/whatsapp.md](surfaces/whatsapp.md) | Its own number through a whatsapp-axi daemon: waker, reader, blue ticks on read, guarded post command, screening, a message to you when the loop stops | Runs in long-running bots; a first-time operator's setup worked first try. Needs a phone that comes online every two weeks; group mentions less exercised |
| Google Chat | `opsbot-google` | [surfaces/google-chat.md](surfaces/google-chat.md) | Wakes on a DM or mention within seconds, with 👀 and ⚙️. Reading and sending go through gws-axi and a reader you add; no guarded post, no escalation script | The push runs in a long-running bot on Workspace. Needs a Chat app; no guarded post |
| Discord | `opsbot-discord` | [surfaces/discord.md](surfaces/discord.md) | Its own bot user: Gateway listener with 👀 and ⚙️, tagged-thread hearing, reader in Slack's item shape, guarded post command (mentions, 2,000-character split, loop guard), screening, a DM to you when the loop stops | Built from Discord's documentation and tested against a stand-in. The first live run should confirm what the guide lists |

This page uses **Slack**. Follow [the Slack guide](surfaces/slack.md) through its step 6, the
status check, then come back here for step 8. With another surface, follow its guide instead;
the rest of this page is the same.

Each guide ends with `$core infra install`, which writes systemd user units to
`~/.config/systemd/user/` and enables them. With Slack:

| Unit | What it does |
| --- | --- |
| `opsbot-mybot-watchdog.timer` | Every 10 minutes: if no cycle has logged for 60 minutes (counted from the wake after a sleep), and no cycle holds the checkout and the session is not mid-turn, tells you once, through `opsbot.d/escalate.d/` |
| `opsbot-mybot-nudge.timer` | Every 10 minutes, offset by 5: if the loop has been quiet for 50 minutes (35 with `schedule: monitor`) and the session is idle, types the loop prompt into it |
| `opsbot-mybot-monitor-10-slack-listener.service` | The Slack listener, always on. Each surface has its own listener unit |

Run `$core infra install --dry-run` first to read every unit. The units carry the bot user's
login `PATH`, whichever shell runs `infra install`: what `bash -l` gives, plus what `~/.bashrc`
sets **above** its interactive guard (the `case $- in ... return` near its top). The bootstrap
puts its tools there. A line below the guard is not seen: on a machine set up by hand, a
version manager's installer (asdf, nvm, pyenv) usually appends its `PATH` line at the end of
`~/.bashrc`, so the units would not find the `node` and CLIs it provides. `infra install`
checks every command the units need before it writes and refuses, naming the directory, when
one you can run now would not be found at all (one found as another file is a note; a system
copy in place of a version manager's is a loud `DOWNGRADE` warning): move that line above the guard, or list the directory in
`host.path_prepend` in `opsbot.json`. A host the bootstrap set up needs neither. For asdf the
directory is `~/.asdf/shims`, which is what the refusal names; never put a versioned directory
such as `~/.asdf/installs/nodejs/<version>/bin` there, since the next Node upgrade removes it
(`settings validate` and `infra status` warn if you do). `$core infra status` marks a unit with any other `PATH`
`path-differs`, with what an install would add and drop, and warns when
`opsbot.d/escalate.d/` holds no script, since the watchdog then cannot reach you.

Until the listener has run once, a cycle reports its input as failed:

```
check: degraded · 1 failed · 0 new · 1 inputs · watermark none (not advanced)
failed[1]{input,error}:
  20-slack-events,"exit 1: no Slack events file at /home/mybot/.cache/mybot/slack-events.jsonl; is the listener running? (opsbot-core infra status)"
```

Once it runs, a quiet cycle ends with exit 0.

The watchdog starts with the listener, and nothing holds it back until the session runs. It
DMs you once when no cycle has logged for 60 minutes, or at its first run, within 10 minutes,
when no cycle has ever run. Start the session soon after `infra install`, or expect that one
DM. The first cycle closes the outage it recorded.

## 8. Start the session

The session must run inside **herdr**, so the nudge can reach it. From your own terminal on
the host (a setup agent can instead start it in a headless herdr server, as
[agent-bootstrap.md](agent-bootstrap.md#starting-the-session-in-herdr) shows):

```bash
sudo -u mybot -i herdr
```

In the pane, run:

```bash
cd ~/mybot
bin/start
```

`bin/start` is the two lines `init` wrote; it runs `$core start` with any flags you give it:

```bash
#!/usr/bin/env bash
exec "$(dirname "$0")/../.agents/skills/opsbot-core/scripts/opsbot-core" start "$@"
```

What happens next:

1. Claude Code opens with the loop prompt as its first message.
2. The start hook writes the cold-start pack to `.scratch/opsbot-core/reground.md` and blocks
   every tool until the bot has read that file whole.
3. The bot reads the pack (the rule card, the kit's house rules, what it owes, its recent log)
   and runs `cycle begin`.
4. With `schedule: monitor`, it ends each cycle by arming one bounded watch. A message on its
   control surface wakes it within seconds; otherwise the next cycle is due within 29 minutes.

You can detach from herdr and log out. The session keeps running. From another shell, as the
bot, `$core infra status` confirms that the kit can reach it:

```
runtime: herdr · session found (pane …): the nudge can reach it
```

The nudge finds the session by `runtime.agent`, or as the one agent running in the checkout.
To give the pane the name, run `herdr agent list` to find its id and `herdr agent rename <id>
mybot`. Other terminal multiplexers, such as tmux, work for running the session, but the nudge
cannot reach it there: herdr is the only runtime the kit supports. `start` says so when it runs
outside herdr, and `infra status` prints a `runtime` line saying whether the nudge can find the
session.

After a restart of the host or of herdr, resume the same session rather than a new one:

```bash
bin/start --continue
```

## 9. Check that it is alive

DM the bot in Slack. 👀 appears within seconds (the listener heard it), ⚙️ once the bot's check
has read it, then the answer in a thread. On WhatsApp or Google Chat, each guide's last step
says what you should see.

From a shell in the checkout:

```bash
$core
```

```
bot: 🤖 mybot
last_cycle: "nothing-new · 2026-12-11T20:27:20Z (0 min ago)"
lock: free
next_wake: 180 arrived in the last 15 minutes
failed_inputs: 0
open_outages: 0
```

```bash
$core log tail          # the last 10 cycles
$core infra status      # every unit, installed and active
$core hook status       # the hooks the session has, and where each comes from
```

A healthy bot shows `failed_inputs: 0`, a `last_cycle` within the last half hour, and every
unit active in `infra status`.

## 10. Your own input (optional)

Any executable in `opsbot.d/heartbeat.d/` is an input. It prints one JSON line per item and
exits 0; no output means nothing new; a non-zero exit fails that input, and its first line on
stderr is the reason. The core drops items whose `key` it has seen. This one reads text files
from `inbox/`:

```js
#!/usr/bin/env node
// One item per text file in inbox/: a first input that needs no account.
const fs = require("fs"), path = require("path");
const dir = path.join(process.env.OPSBOT_ROOT, "inbox");
if (!fs.existsSync(dir)) process.exit(0);
for (const f of fs.readdirSync(dir).filter((n) => n.endsWith(".txt"))) {
  const file = path.join(dir, f);
  console.log(JSON.stringify({
    key: `inbox:${f}`,
    at: fs.statSync(file).mtime.toISOString(),
    conv: "inbox",
    kind: "dm",
    from: "operator",
    text: fs.readFileSync(file, "utf8").trim(),
  }));
}
```

Save it as `opsbot.d/heartbeat.d/05-inbox`, make it executable, commit it, add a file to
`inbox/`, and run `$core cycle begin`. It exits 10 with the item:

```
check: "new · 1 new · 2 inputs · watermark 2026-12-11T20:10:32Z (not advanced)"
items[1]{n,input,key,at,conv,kind,from,text}:
  1/1,05-inbox,"inbox:today.txt","2026-12-11T20:25:29.048Z",inbox,DM,operator,What is on the list for today?
```

Close it with `$core cycle end --records 0`. The next `cycle begin` does not show it again.
`$core hooks list` shows every script at every point of the loop.

## 11. What to set up next

- **A record.** Copy `.agents/skills/opsbot-core/templates/sheets/work.toml` to `.gitsheets/`,
  commit it, then add its recall to `opsbot.json`:

  ```json
  "record": { "recall": [
    { "sheet": "work", "filter": "status=open", "at": "cold-start", "title": "In progress" }
  ] }
  ```

  Commit, then `$core settings validate --head` and `$core record status`. A recall on a sheet
  that is not committed yet is refused: commit the sheet first.
- **Skills.** Each recurring workflow the bot runs gets one skill, the only home of its steps
  and gates. Copy `.agents/skills/opsbot-core/templates/skill/` to `.claude/skills/<name>/`
  and, for what stays constant about it, `templates/specs/skill.md` to
  `specs/skills/<name>.md`. See [capabilities](capabilities.md#skills-and-specs-opsbot-core).
- **Routines.** Copy `templates/routines/weekly-backup-check.md` to `routines/`. It is an
  example with no `since`, so it counts from the commit that adds it: first due one interval
  after that commit, not the moment you copy it. Change the schedule and name the skill it
  runs (the steps live in the skill, not the routine), then `$core routines validate`.
- **Permissions.** `init` wrote `.claude/settings.json` with allow rules for the core and the
  Slack post command, each by its own path, so they need no approval:

  ```json
  { "permissions": { "allow": [
    "Bash(.agents/skills/opsbot-core/scripts/opsbot-core:*)",
    "Bash(.agents/skills/opsbot-slack/scripts/opsbot-slack post:*)"
  ] } }
  ```

  Add one rule for each script you put in `bin/`. Keep every rule narrow. A person reviews and merges every change to this file. See
  [specs/permissions.md](../specs/permissions.md). (Its `permissions render` command is planned,
  not built.)
- **CLAUDE.md.** Keep its "Routine operations" section (from `init`, or
  `templates/claude/routine-operations.md`) true as the bot gains accounts, channels and
  scripts: it says what is inside the bot's boundary, and Claude Code's auto permission mode
  reads it.
- **More control surfaces**: [WhatsApp](surfaces/whatsapp.md),
  [Google Chat](surfaces/google-chat.md), [Slack](surfaces/slack.md),
  [Discord](surfaces/discord.md).
- **More inputs**: Gmail and Meet transcripts ([Google](../skills/opsbot-google/README.md));
  other repos, an organization, a watch list and failed runs on
  [GitHub](../skills/opsbot-github/README.md) (its own repository it already hears).
- **The host**: `.agents/skills/opsbot-host/scripts/opsbot-host status`, then the desktop, the
  browser and the worktree pool ([SKILL.md](../skills/opsbot-host/SKILL.md#how-to-use-it)).
  Each is optional, and `status` has no setting to mark one off, so a bot without them reads
  "N of M to fix" for good. [Capabilities](capabilities.md#the-host-opsbot-host) lists the
  optional rows and how to tell "chosen off" from "missing".
- **Running it**: [operations.md](operations.md) and [troubleshooting.md](troubleshooting.md).
