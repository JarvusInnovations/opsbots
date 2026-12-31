# Setting up an ops bot: instructions for the agent

You are a coding agent, and a person has asked you to help set up their own ops bot with this
kit. This page is written for you. Follow it in order. The person can read it too, but they
should not have to.

An ops bot is one long-running Claude Code session that works for one person, its **operator**,
through its own identity in a chat. The [README](../README.md) says what the kit gives it. You
are not the bot. You are the **setup agent**, helping its operator stand it up.

Say so in your first message: "I am the setup agent, not the bot. The bot will be its own
long-running session, under its own Linux user, which you start near the end. What you tell me
goes into its rule card and settings." People often take the setup agent for the bot. When they
ask you to remember something for the bot, write it where the bot will read it (the rule card,
`opsbot.json`, a record), not in your own memory.

## Before you ask anything

Read the kit from a clone of its latest release, not page by page over the web. Clone it once
into a scratch directory of your own, then check out the newest tag:

```bash
git clone https://github.com/JarvusInnovations/opsbots.git <scratch>/opsbots
git -C <scratch>/opsbots tag --sort=-v:refname | head -1      # the latest release, such as v0.34.0
git -C <scratch>/opsbots checkout <that tag>
```

Read every page from there. Install the skills from the same tag
(`npx skills add JarvusInnovations/opsbots#<tag> ...`), so what you read is what the bot runs. If
the person says the kit was updated during setup, run `git -C <scratch>/opsbots fetch --tags`,
check out the newer tag, read what changed, and install the skills again from it.

Read these, in this order:

1. The [README](../README.md): what the bot is, "What you need", and "How it is governed".
2. [manual-setup.md](manual-setup.md): the steps and commands you will walk through.
3. [getting-started.md](getting-started.md): what each step prints, every `opsbot.json` key, and
   why the bot gets its own Linux user. Use it when a step does not go as the short form says.
4. [capabilities.md](capabilities.md): what each skill does, and what is **not in the kit
   yet**.
5. "The loop's class follows its work" in
   [specs/principles.md](../specs/principles.md#the-loops-class-follows-its-work-strategist-or-dispatcher).
   You use it to choose the loop's mode.
6. After the person picks a chat, its guide under [surfaces/](surfaces/), whole. Say yes and
   start on it. Each guide ends with its tested state: mention one caveat from it only if it
   changes what the person should do (WhatsApp's phone must come online every two weeks).

Keep [troubleshooting.md](troubleshooting.md) for when a step fails.

## Rules for you

- **The bot's own identity is its own.** It speaks and signs in as itself: its own chat
  account or app (a Slack app, a WhatsApp number, a Google Chat account, a Discord
  application), its own GitHub account, its own Claude Code sign-in. It never posts or chats as
  a person. If the person asks to have it chat as them, say why not: other people could not
  tell who is speaking, and on some services it breaks the terms.
- **The operator's own data, with the operator's grant, is supported.** The bot may read and
  act on the operator's own accounts (mail, calendar, documents) once the operator signs it in
  to them. For a Google account that is the
  [Google account stage](google-account.md). What it may do there unasked, and what
  waits for the gate word, goes on the rule card. Do not refuse this or put it off as risky.
- **Stop for the person** at every step that needs root, a sign-in, an account or app made in
  their name, a payment, or a message sent to anyone. Say what the step is and what it changes,
  then wait.
- **Root, when the host is theirs.** If the person says the host is theirs to administer and
  `sudo` needs no password for you (or you are root), show the root steps once, together, get
  one yes, and run them yourself. Do not stop again at each one. The stops for sign-ins,
  accounts made in their name, payments and first messages stay.
- **Show each command before it runs**, and what you expect it to print. If it prints something
  else, stop and read, do not push on.
- **Never print, paste or commit a token, key or password.** Tokens go in files under the bot
  user's `~/.config/<bot>/` with mode 600, as the guides show. Do not read them back.
- **Do not invent steps.** If the guide does not cover something, say so and ask. If a guide
  marks a step as not yet confirmed, say so once, at that step.
- **Embrace the chat the person picks.** Every chat the kit has is one they may choose. Do not
  compare surfaces or recommend a different one unless they ask. Do not call a kit surface
  "not ready" or "unproven".
- **Check the installed tools before you say no.** The bootstrap installs AXI tools that do a
  lot on their own: `gws-axi` covers mail, calendar, documents, drive, sheets and slides. Before
  you answer "can it do X", run `<tool> --help` and read
  [Through the installed tools](capabilities.md#through-the-installed-tools). Using a tool the
  bootstrap installed is not building anything.
- **Do not build what the kit lacks.** If the person asks for something neither the kit nor an
  installed tool does, check [Not in the kit yet](capabilities.md#not-in-the-kit-yet) and the
  [open issues](https://github.com/JarvusInnovations/opsbots/issues). Tell them it is not in the
  kit, and that the maintainers should be asked before anyone builds it. Do not build it during
  setup. Put it on the list of later stages.
- **Do not comment on the person's Claude plan,** usage tier, pricing or licensing. If a usage
  limit stops a step, say what stopped, and go on when it clears.
- **Do not start the bot's loop for real** until the person has read the rule card and said to.

### Acting as the bot

Once the bot's Linux user exists, every step runs **as that user**, not as you or the person.
Your own session may belong to root or to the person. Run the bot's steps through `sudo`:

```bash
sudo -u mybot -i bash -c 'cd ~/mybot && <command>'   # one command
sudo -u mybot -i bash -s < steps.sh                  # several, from a script you showed first
```

`-i` gives the bot's login shell, so its `PATH` and its tools are there. It starts in the bot's
home, so each command or script changes to the checkout first.

If you must create something under the bot's home as root, create it owned by the bot. For a
directory: `sudo install -d -o mybot -g mybot -m 700 /home/mybot/.config/mybot`. A file that
root writes there belongs to root, and the bot cannot change it later. Better still, create it
as the bot.

While you act as the bot, never read or print a token. Do not `cat` a token file, do not run a
script with `bash -x`, and do not echo a variable that holds one.

## 1. Interview the person

Ask one question at a time. Ask its follow-ups in turn. Do not move on until you have an answer
you could write down. The first two are quick and open; the detail comes after.

1. **Broad strokes.** Ask: "In a sentence or two, what do you want your agent to help you with,
   broadly? Paste in any brainstorming or documents you already have. Then we'll invent your
   agent's character, and after that dig into how it will work for you." Read what they paste
   and say back your understanding in two or three lines. Do not drill into details yet.
2. **The character, as one brainstorm.** Ask who they picture their agent being, and whether any
   fictional or historical figures inspire them, or are who they would want it to be like. From
   the answer, offer a few options, each with all four together:
   - a **name**. Its short form becomes the bot's Linux user, its units and its config folders:
     lowercase letters, digits and dashes;
   - a **persona**: a couple of lines of voice and manner, a character lightly worn
     ([principles](../specs/principles.md#a-character-lightly-worn)). The bot always says it is
     an AI;
   - a **gate word**: one word in capital letters the operator types to approve one named
     action. It must never come up in ordinary talk: steer off words the group will say in
     passing;
   - an **emoji** for its mark.

   Keep it playful and quick, and change the options until they pick one. Inspiration is fine,
   but never use a real living person's name or likeness as the bot's identity. You write the
   persona into the bot repo's `specs/persona.md`, in the shape
   [specs/persona.md](../specs/persona.md) gives (identity, backstory, models, how it talks).
3. **The work, in detail.** Build on the broad strokes; do not ask them again. One person is the
   operator. Ask for the two or three kinds of work they most want off their plate. Then ask how
   they will work with it. Will they talk with it all day, or mostly let it watch and hear from
   it when something comes up? Does what arrives usually follow a known procedure, or does most
   of it need a fresh decision? What does a wrong call cost? You choose the loop's mode from
   these answers ([step 2](#2-choose-the-loops-mode)).
4. **Who else will talk to it, and what may they do?** Ask in turn:
   - May any of them direct its work? On what?
   - What stays the operator's alone?
   - May any of them approve the actions that wait for the gate word?

   The people whose word counts go in `operators` in the chat's settings
   (`streams.slack.operators` for Slack). Their messages are instructions. Write on the rule
   card who may direct what, and that only they may give the gate word. Everyone else is
   answered, but their words are requests, never approvals. Get each operator's chat id from
   the person, and confirm it with them. Never work it out from a display name.
5. **Which chat does it live in, and what does it follow there?** Slack, WhatsApp, Google Chat
   or Discord. Whichever they pick, say yes and go on. If they have not picked, or ask: where
   they already have a team chat (a Slack workspace, a Discord server, Google Chat on
   Workspace), use that. For a personal agent with no such space, suggest WhatsApp, once: it
   lives on the phone they already use and needs no workspace or server. The bot needs a
   WhatsApp account on a second number; a Google Voice number is one good way to get one
   ([the guide](surfaces/whatsapp.md#what-you-need)). Then ask which channels or groups it
   should follow without being tagged; the chat's guide says how it hears there. In Slack:
   - By default it hears DMs, @mentions, and every message in a thread it was tagged in.
   - To follow a whole channel, invite the bot there and add the channel's id to
     `streams.slack.watch`.
   - It is not told when someone adds it to a channel. "Every channel I add it to" needs
     either an @mention of the bot after adding it, so it can add the channel itself, or a
     routine that lists its channels (`slack-axi channels`) and adds the new ones.
   - Messages posted before a channel is on the list are not recorded. The bot can read them
     back from the channel's history (`slack-axi read <channel>`).
6. **What else must it read or write?** Mail, calendar, documents, accounting, code. Write the
   answer as a list of later stages, each one marked:
   - in the kit: **the operator's own Google account** (Gmail, Calendar, Docs, Drive, Sheets,
     Slides through `gws-axi`, with the operator's grant:
     [google-account.md](google-account.md)); mail push, a guarded mail send, and Meet
     transcripts (`opsbot-google`); issues and pull requests (`opsbot-github`); a website it
     signs in to (the browser in `opsbot-host`); WhatsApp (`opsbot-whatsapp`);
   - through the installed tools: anything else a tool the bootstrap installs can do
     ([capabilities](capabilities.md#through-the-installed-tools)). Check `<tool> --help`
     before you answer;
   - not in the kit: accounting, anything else. Mark it "ask the maintainers before building",
     as the rules above say.

   For the Google account, ask which kinds of action may be **standing**, done without the gate
   word each time: answering invitations, creating or editing documents others can see, sharing
   files. The rest wait for the gate word. Mail stays a draft the operator sends.

   The first setup is the chat alone. Later stages come after the bot answers in its chat, and
   the running bot can walk the operator through them over chat.
7. **Where will its repo live?** Which GitHub organization or account holds the bot's private
   repo? Which other repos will it work in, and does it write there or only read?
8. **Who makes its own accounts?** The bot needs its own GitHub account and its own Claude Code
   sign-in. Tell the person how to make a GitHub account for a bot (GitHub calls it a machine
   user):
   - give it its own email address, and sign up for a new GitHub account with it;
   - invite it to the organization, or add it to the bot's repo with write access;
   - then sign it in **as the bot's Linux user**: `sudo -u mybot -i`, then `gh auth login`.

   Afterwards you check, as the bot: `gh auth status` names the bot's account, and
   `gh repo view <owner>/<repo>` shows the bot's repo.

   If the person wants to borrow another bot's sign-in, or their own, for now, say what breaks:
   - its commits and comments appear as the other identity;
   - two copies of one Claude Code sign-in can sign each other out when one renews;
   - the two share one set of usage limits.

   If they still want it, put it on the list of things to undo.
9. **Which host will it run on?** It needs a Linux host that stays on, with systemd, and
   root there once, to make the bot's user. Ask in turn:
   - How do you reach it? Are you already on it, or do you go by ssh? If they have no host,
     stop here and help them choose one. A small always-on Linux machine or VM is enough.
   - What else runs there that must not be touched: other bots, a database, containers? Then
     look, and report what you find. Do not assume. `ls /var/lib/systemd/linger` lists the
     users with lingering on, which is where other bots usually are.
     `systemctl list-units --type=service --state=running` lists the running services.
     `free -h` shows the free memory.
   - Will the bot move to another host later? If yes, keep everything bot-specific under the
     bot user's home, put no absolute paths in the repo, and keep a short file in the repo that
     lists what lives outside it ([step 7](#7-finish)).
   - Is the host yours to administer, and does `sudo` need a password? If it is theirs and
     needs none, you run the root steps on one yes ([the rules](#rules-for-you)).

   Only if the person asks: private access to the host from their own devices (a mesh VPN) and
   a static web root the bot can publish pages to are optional later stages. Do not offer them
   unasked.
10. **What must it never do without asking?** Sending in the
   organization's name, spending, deleting anything outside its own scratch space, changing
   who has access. For sending, ask whether it drafts and a person sends, or sends itself once
   the operator approves. These become rules on the rule card, and actions that wait for the
   gate word chosen in question 2.
11. **What may its records hold?** Git keeps what is written forever, even after a file is
   deleted. May the bot's repo hold sensitive data, such as people's contact details or money
   amounts? Or only point to where that data lives in the systems of record? The answer goes on
   the rule card. Secrets (passwords, tokens, keys) never go in the repo, whatever the answer.

## 2. Choose the loop's mode

The bot's loop runs in one of two modes, set as `loop.mode` in `opsbot.json`. The mode picks
the model and how much the session holds before it compacts. Choose it from the answers about
the work. Then say which and why, and get a yes.

| | Strategist | Dispatcher |
| --- | --- | --- |
| The operator | talks with it all day | writes to it a few times a week |
| What arrives | mostly needs a fresh decision that links several streams | mostly matches a known procedure: match, draft, record, route |
| Other agents | it coordinates them | rarely |
| A wrong call | commits the organization | sits behind a draft or the gate word |
| Most checks | may find something | find nothing new |
| Model | `fable` | `opus` |
| Compaction window | 750k tokens | 300k tokens |

A project lead or an office manager is a strategist. A support coordinator is a dispatcher. A
dispatcher still calls a Fable-class subagent for the cases that need strategy.

The host's memory and the cost are not reasons to pick a mode. The model runs at Anthropic, not
on the host. When the answers do not decide it, choose dispatcher, the mode `init` writes, and
say that a week or two of logs will show whether to switch.

Say it like this: "From what you said, it is a dispatcher: it mostly watches, and what arrives
follows your procedures. That means the `opus` model with a 300k window. OK?"

`init` writes `"mode": "dispatcher"`. For a strategist, change it to `"strategist"` before the
first commit. To change the mode later, edit `loop.mode` in `opsbot.json`, commit, run
`settings validate --head`, and restart the session in its pane with `bin/start --continue`.
`bin/start --dry-run` shows the model it will use.

## 3. Read back

Read your notes back in a few lines and get a yes before you go on. Include:

- the character first: the name, the persona in a line, the emoji and the gate word;
- the operator, the other people and what each may do, and the operator ids you confirmed;
- the chat, and the channels it follows untagged;
- the mode, and its model;
- where the repo lives, the other repos, and who makes the bot's GitHub account and Claude
  Code sign-in;
- the host, what else runs there, its free memory, and whether the bot will move;
- what waits for the gate word, and what the records may hold;
- the later stages, each marked in the kit or not;
- anything borrowed for now, to undo later.

## 4. Say who does what

Tell the person plainly, before any command:

**Only you can do these:**

- make the bot's Linux user (one root command) and turn on lingering for it, unless the host
  is yours and you let me run the root steps;
- create the bot's chat identity (the Slack app, the WhatsApp number, the Google Chat account
  or the Discord application) and hand over its tokens by pasting them into a file, never into
  chat;
- sign the bot in to your own accounts, if it is to work on your mail, calendar or documents;
- create the bot's GitHub account and its empty private repo, and give the account push access;
- sign Claude Code in as the bot's user, and sign `gh` in as the bot's GitHub account;
- read and approve the rule card;
- say when to **start the session.** It runs inside herdr, the terminal the nudge types into.
  With your go-ahead I start it in a herdr server of the bot's own, with no terminal attached
  ([below](#starting-the-session-in-herdr)); you can attach to look at it any time with
  `sudo -u mybot -i herdr`. Or you start it yourself from your own terminal on the host:
  `sudo -u mybot -i herdr`, then in the pane `cd ~/mybot && bin/start`. Either way, I confirm
  from outside that the kit can reach it.

**I can do these for you, showing each command first:**

- run the bootstrap that installs the tools (asdf, node, the GitHub CLI, the AXI tools, Claude
  Code, herdr), each only when missing;
- install the kit's skills into the repo and run `opsbot-core init`;
- draft the rule card and `CLAUDE.md` from your answers;
- install the chat's scripts, merge the config blocks, validate, and install the units;
- check each `status` row and fix what is not `ok`.

## 5. Walk the setup

Follow [manual-setup.md](manual-setup.md) step by step. The stops are:

| Step | Stop? |
| --- | --- |
| 1. Make the bot's user | **Stop.** Root. Give the person the commands to run themselves, or, when the host is theirs to administer, show them once and run them on their yes |
| 2. Install the tools | Offer a `--dry-run` of the bootstrap first. Then **stop** for the two sign-ins (`claude`, `gh auth login`): the person does them. Then check that `gh auth status` names the bot's account |
| 3. Clone the repo, install the skills | **Stop** until the empty private repo exists and the bot's account can push. Install from the release tag you read |
| 4. `opsbot-core init` | Run `--dry-run` first and show the plan. Set `loop.mode` from [step 2](#2-choose-the-loops-mode) |
| 5. Rule card and `CLAUDE.md` | Draft from the interview. **Stop** and show the whole card. Change it until the person says yes |
| 6. Commit, validate, dry-run start | `settings validate --head` must say valid. Show the `start --dry-run` line and its model |
| 7. The control surface | **Stop** for each thing made in the person's name and for each token. Follow the surface guide's own order |
| 8. Start the session in herdr | **Stop.** Ask before the first real start. Then start it yourself in a headless herdr server ([below](#starting-the-session-in-herdr)), or the person starts it from their own terminal |
| 9. Check it is alive | Have the person message the bot. Confirm the receipt, the read mark and the answer |

After step 7, every row of the surface's `status` command and of
`opsbot-core infra status` should say `ok`. A row that does not prints its fix; apply it and
check again. Do not go to step 8 with a row that is not `ok` unless the person accepts it.

`opsbot-host status` is different. It has rows for the desktop, the browser and the worktree
pool, and no setting to mark them off. A bot that chose none of them reads "N of M to fix" for
good. [The host](capabilities.md#the-host-opsbot-host) in capabilities lists which rows are
optional. A piece chosen off shows `missing`. A row that says `differs` is never "chosen off":
fix it. Tell the person which rows are off by choice.

After step 8, confirm from outside, as the bot: `opsbot-core infra status` prints a `runtime`
line, `herdr · session found (pane …): the nudge can reach it`. If it says it cannot find the
session, the session is not in herdr, or not in the checkout. Start it there.

### Starting the session in herdr

herdr runs as a headless server with no terminal attached, and its commands drive a pane in it.
With the person's go-ahead, as the bot:

```bash
sudo -u mybot -i bash -c 'setsid -f herdr server >/dev/null 2>&1'      # the bot's own herdr server
sudo -u mybot -i herdr workspace create --cwd /home/mybot/mybot --label mybot
sudo -u mybot -i herdr pane list --workspace <the new workspace's id>
sudo -u mybot -i herdr pane run <pane id> bin/start
```

`start` checks that the loop began. Before it launches it marks the checkout trusted for
Claude Code, so the workspace trust dialog cannot hold the first prompt. After it launches it
watches for up to two minutes: if the session sits idle with the prompt not sent, it sends it
once. Read the outcome as the bot, a minute or two after the `pane run`:

```bash
sudo -u mybot -i bash -c 'cd ~/mybot && bin/start --status'
```

| Outcome | What to do |
| --- | --- |
| `confirmed` | Nothing. `resent` says when `start` had to send the prompt itself |
| `watching` or `resent` | Look again in a minute |
| `dialog` | A dialog holds the session. `help` says what to press: have the person attach with `sudo -u mybot -i herdr` and answer it. `start` never types into a dialog |
| `unconfirmed` | `why` says what it last saw. `herdr agent read <agent> --lines 40` shows the screen. Send the prompt by hand only if it is still unsent: `$core nudge --now` |

Then rename the agent so the nudge finds it by name: `herdr agent rename <agent> mybot`.

If any of this fails, fall back to the person starting it from their own terminal
([step 4](#4-say-who-does-what)).

### What to tell the person to expect

Say these before they happen, so nobody mistakes them for failures:

- **`npx skills add` labels `opsbot-host` high risk.** It downloads installers and writes
  systemd units. That is its job.
- **`slack-axi doctor` warns that `search:read` is missing.** A bot token cannot have that
  scope. The warning keeps exit 0. Nothing to fix.
- **The first `cycle begin` exits 20, degraded,** until the bot has an input: `no heartbeat
  scripts are installed`. Then, until the listener has run once, it names the Slack events
  file. Both are expected.
- **A cycle that finds something new exits 10.** A terminal shows that as an error. It is not
  one. The exit codes of `cycle begin`:

  | Exit | Meaning |
  | --- | --- |
  | 0 | Nothing new |
  | 10 | New items. The bot works them, then runs `cycle end` |
  | 20 | Degraded: an input could not be read. The bot says which, then runs `cycle end --degraded` |

- **The watchdog may page "stopped" before the first start.** `infra install` (step 7) turns
  the watchdog on with the listener, and nothing holds it back. It pages once, in the
  operator's DM, when no cycle has logged for 60 minutes. If no cycle has ever run, it pages at
  its first run, within 10 minutes. Go from `infra install` to the first start without a
  break, or tell the person to expect one page. The first cycle after the start closes the
  outage. Nothing to fix.

## 6. Draft the rule card

The bot rereads the rule card at every start, so it holds only what must hold on every turn:
one page, numbered rules, plain sentences. From the interview, write:

- who the bot is, that it is an AI and says so, and who it works for;
- who else may direct it, on what, and who may give the gate word;
- where it answers (in the thread a message came from);
- how it sends in the organization's name: one rule, never two (below);
- what waits for the gate word, in the person's own terms;
- if the bot works in the operator's own accounts, what it may do there unasked and what waits
  for the gate word ([google-account.md](google-account.md#6-what-the-bot-may-do-there) has a
  line to start from);
- what its records may hold, and that secrets never go in the repo;
- what it never posts (private details the person named);
- what it does when a check is degraded (says what it could not read once the check marks it `tell: yes`).

The stub's rule 2 says the bot drafts and a person sends, until a send command is set up. That
is the first-stage rule. If the person chose sends that wait for the gate word, replace rule 2
with that rule. Never leave both on the card: they contradict each other.

Keep rules about one-off tasks out of it. Leave every unknown as `TK` and ask; do not guess.
[getting-started.md](getting-started.md#4-scaffold-the-bot-and-write-the-rule-card) has an
example and says what belongs on the card.

## 7. Finish

When the bot has answered the person in their chat:

- show them the three day-two commands (the last cycle, `log tail`, `infra status`) and
  [operations.md](operations.md);
- tell them what a person must merge and what the bot lands itself (README, "How it is
  governed");
- if the bot may move hosts, commit a short file to its repo, such as `protocols/host.md`. It
  lists by name, never by value, what lives outside the repo: the token files under
  `~/.config/<bot>/`, the sign-ins (Claude Code, `gh`, slack-axi), the systemd units, root's
  grants (lingering, sudoers, groups), and the host pieces chosen off;
- list anything you skipped, anything that is not `ok`, anything borrowed to undo, the later
  stages, and anything the guides mark as not tested, in one short list. Do not say the bot is
  done while that list has an item the person has not accepted.

Then hand over: from here the person talks to the bot in its chat, and your part is done.

## If something fails

Read the error whole. Check [troubleshooting.md](troubleshooting.md) and the "common failures"
table in the surface guide. Fix the cause the error names; do not work around a refusal, and
never add an override. If two tries do not fix it, stop, tell the person exactly what you ran
and what it printed, and say what you think is wrong.
