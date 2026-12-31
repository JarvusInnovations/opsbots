# Manual setup: the short form

This is the setup by hand, step by step, with the commands. It is the path an agent follows when
you start from the prompt in the [README](../README.md#quick-start-for-humans); read it if you would rather
type the steps yourself. For what each step prints and why, see the full walk-through in
[getting-started.md](getting-started.md).

This takes you from nothing to a bot that runs cycles and answers you in **Slack**. Slack is the
worked example; with another chat, follow its guide at step 7 and the rest is the same. In
Slack it is an app made from a manifest, and two tokens. It brings a listener that reacts as
soon as you write, a reader, a guarded post command, and a DM to you when the loop stops.
GitHub is a lighter first input (one `gh` sign-in), but it has no way to tell you when the loop
stops.

The full walk-through, with what each step prints, is
[docs/getting-started.md](getting-started.md). The short form:

**1. Make the bot's user** (as root, once):

```bash
sudo useradd --create-home --shell /bin/bash mybot
sudo loginctl enable-linger mybot
sudo -u mybot -i            # every later step runs as the bot's user
```

From a shell that belongs to root or to you, such as an agent's session, run the bot's steps
through `sudo` instead. For one command in the checkout:
`sudo -u mybot -i bash -c 'cd ~/mybot && <command>'`. For a script:
`sudo -u mybot -i bash -s < steps.sh`. Anything root creates under the bot's home must belong
to the bot: `sudo install -d -o mybot -g mybot -m 700 /home/mybot/.config/mybot`.

**2. Install the tools** (as `mybot`, no root). This installs asdf, node, the GitHub CLI, the
AXI tools, Claude Code and herdr, each only when missing. It always installs `agent-recall-axi`
and its session hook, which are required: a bot that cannot read its own past sessions cannot
recover what a compaction or restart took, and `start` refuses without it.

```bash
curl -fsSL https://raw.githubusercontent.com/JarvusInnovations/opsbots/main/skills/opsbot-host/scripts/bootstrap.sh | bash
source ~/.bashrc
claude                      # sign in once, then /exit
gh auth login               # as the bot's own GitHub account, so it can clone and push its repo
gh auth status              # names the bot's account, not yours
```

The bot's GitHub account is a machine user: a GitHub account with its own email address, invited
to your organization or added to the bot's repo with write access. Do not sign `gh` or Claude
Code in with your own account or another bot's: its commits and comments would carry that
identity, two copies of one Claude Code sign-in can sign each other out, and they share usage
limits.

**3. Clone the bot's empty private repo and install the skills:**

```bash
git clone git@github.com:example-org/mybot.git && cd mybot
npx skills add JarvusInnovations/opsbots#vX.Y.Z -s opsbot-core -s opsbot-host -s opsbot-github -s opsbot-slack -y
```

`vX.Y.Z` is the latest release on the
[releases page](https://github.com/JarvusInnovations/opsbots/releases). Installing by tag pins
the bot to a release, as [updating the kit](operations.md#updating-the-kit) expects. The
installer's security summary labels `opsbot-host` high risk, because it downloads installers
and writes systemd units. That is expected. You should see `Installed 4 skills`. The skills land in `.agents/skills/`, linked from
`.claude/skills/`, and are pinned in `skills-lock.json`. Their commands are not on your `PATH`:
run them as `.agents/skills/<skill>/scripts/<skill>` from the repo root.

**4. Scaffold the bot:**

```bash
.agents/skills/opsbot-core/scripts/opsbot-core init --surface slack
```

`init` writes five files and overwrites none: `opsbot.json` with the few keys a bot needs
([every key explained](getting-started.md#5-check-opsbotjson)), a rule-card stub at
`protocols/rule-card.md`, the two-line `bin/start`, a `CLAUDE.md` with its "Routine
operations", "What is in your context" and "Skills and specs" sections, and a `.claude/settings.json` that allows the core's command and the Slack
post command. It ends with the next steps, every command by its full path. `--dry-run` shows the
plan first; without `--name`, the bot is named after the repo's directory.

Then let the bot hear its own repository. One command, no settings:

```bash
.agents/skills/opsbot-github/scripts/opsbot-github install
```

It copies three scripts into `opsbot.d/`: the input that reads the repository `origin` names
(pull requests and issues opened, closed, merged and reopened; comments, reviews, review
requests; the default branch failing its checks), the watcher that wakes the loop within a
minute when a person acts there, and a section of the start pack. It prints one `wake.files`
entry; merge it into `opsbot.json` in step 6. The watcher's unit comes with `infra install` in
step 7. The bot's own comments, pushes and merges are not reported back to it.

`init` writes `loop.mode` as `dispatcher`: the `opus` model, for a bot that mostly watches and
matches what arrives to known procedures. For a bot you will talk with all day, that links
many streams and makes fresh decisions, set it to `strategist` (the `fable` model) before you
commit. Choose from the work, not from the host's memory or the cost
([the two modes](../specs/principles.md#the-loops-class-follows-its-work-strategist-or-dispatcher)).

**5. Fill in the rule card and `CLAUDE.md`.** Replace every `TK`. The bot rereads the rule card
at every start, so it holds only what must hold on every turn
([what belongs in it](getting-started.md#4-scaffold-the-bot-and-write-the-rule-card)):

```markdown
# My Bot: rule card

You are My Bot 🤖, an AI, and you say so. You work for Sam, your operator, and handle Sam's
dealings with the example.org support desk team.

1. Answer in the thread a message came from.
2. Until a send command is set up, you draft and a person sends anything in example.org's name.
3. Change nothing outside this repo until the operator writes GOAHEAD for that request.
4. Never post a customer's email address, phone number or account number in a channel.
5. When a check says to tell (`tell: yes` on a failed input), tell the operator what could not be read.
```

**6. Commit, validate, and look at the launch line** (the `git add` line is the one `init`
printed):

```bash
git add opsbot.json protocols/rule-card.md bin/start CLAUDE.md .claude/settings.json opsbot.d .agents .claude/skills skills-lock.json
git commit -m "feat: mybot scaffold"
.agents/skills/opsbot-core/scripts/opsbot-core settings validate --head
bin/start --dry-run
```

`settings validate` prints `settings: valid · opsbot.json at HEAD`; it refuses a rule card that
is not committed. `bin/start --dry-run` prints `start: would run` and the `claude` command it
would launch: the model, the compaction window, the hooks and the first prompt. To write the
files by hand instead, see [getting started](getting-started.md#by-hand).

**7. Add a control surface**: the chat where you and your teams talk to the bot. Slack,
WhatsApp, Google Chat and Discord are available, each with its own setup guide:
[Slack](surfaces/slack.md), [WhatsApp](surfaces/whatsapp.md),
[Google Chat](surfaces/google-chat.md), [Discord](surfaces/discord.md). Use the one you
picked. With Slack, create the
app from the kit's manifest, store its two tokens, and install the scripts.
[The Slack guide](surfaces/slack.md) has every click; the commands are:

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
.agents/skills/opsbot-github/scripts/opsbot-github status
```

Every `status` row should say `ok`. A row that does not prints the command that fixes it.
`slack-axi doctor` warns that `search:read` is missing: a bot token cannot have that scope, and
nothing needs fixing.

`infra install` also turns on the watchdog. It sends you one "stopped" DM when no cycle has
logged for 60 minutes, or at its first run, within 10 minutes, when no cycle has ever run.
Start the session (step 8) soon after, or expect that one DM. The first cycle closes it.

**8. Start the session in herdr.** From your own terminal on the host (a setup agent can
instead start it in a headless herdr server: [agent-bootstrap.md](agent-bootstrap.md#starting-the-session-in-herdr)):

```bash
sudo -u mybot -i herdr
```

In the pane, run:

```bash
cd ~/mybot
bin/start           # calls .agents/skills/opsbot-core/scripts/opsbot-core start
```

The session opens, reads its cold-start pack, and runs `cycle begin`. A quiet cycle ends with a
line like this:

```
cycle: "nothing new · 1 inputs · watermark 2026-12-11T20:10:32Z · next 1740 quiet, working hours (capped at 29 min: a monitor's limit)"
```

`cycle begin` exits non-zero when there is something to say, and the terminal may show that as
an error:

| Exit | Meaning |
| --- | --- |
| 0 | Nothing new |
| 10 | New items: the bot works them. Not an error |
| 20 | Degraded: an input could not be read, such as before the listener's first run |

Leave the session running and detach. From another shell, as the bot, `infra status` (step 9)
prints a `runtime` line: `herdr · session found (pane …): the nudge can reach it`.

**9. Check that it is alive.** DM the bot in Slack. 👀 appears within seconds, ⚙️ once the bot
has read the message, and the answer follows in a thread. From a shell in the checkout:

```bash
.agents/skills/opsbot-core/scripts/opsbot-core            # last cycle, lock, next wake
.agents/skills/opsbot-core/scripts/opsbot-core log tail   # the last cycles
.agents/skills/opsbot-core/scripts/opsbot-core infra status
```
