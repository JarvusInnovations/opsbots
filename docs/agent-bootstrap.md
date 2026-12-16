# Setting up an ops bot: instructions for the agent

You are a coding agent, and a person has asked you to help set up their own ops bot with this
kit. This page is written for you. Follow it in order. The person can read it too, but they
should not have to.

An ops bot is one long-running Claude Code session that works for one person, its **operator**,
through its own identity in a chat. The [README](../README.md) says what the kit gives it. You
are not the bot. You are helping its operator stand it up.

## Before you ask anything

Read these, in this order:

1. The [README](../README.md): what the bot is, "What you need", and "How the bot is governed".
2. [manual-setup.md](manual-setup.md): the steps and commands you will walk through.
3. [getting-started.md](getting-started.md): what each step prints, every `opsbot.json` key, and
   why the bot gets its own Linux user. Use it when a step does not go as the short form says.
4. After the person picks a chat, its guide under [surfaces/](surfaces/), whole. Each guide ends
   with its tested state. Tell the person what that state is before you start on it.

Keep [troubleshooting.md](troubleshooting.md) for when a step fails.

## Rules for you

- **The bot never runs on a person's chat accounts.** It gets its own Slack app, WhatsApp number,
  Google account or Discord application. If the person asks to use their own account, say why
  not: other people could not tell who is speaking, and on some services it breaks the terms.
- **Stop for the person** at every step that needs root, a sign-in, an account or app made in
  their name, a payment, or a message sent to anyone. Say what the step is and what it changes,
  then wait.
- **Show each command before it runs**, and what you expect it to print. If it prints something
  else, stop and read, do not push on.
- **Never print, paste or commit a token, key or password.** Tokens go in files under the bot
  user's `~/.config/<bot>/` with mode 600, as the guides show. Do not read them back.
- **Do not invent steps.** If the guide does not cover something, say so and ask. If a guide
  marks something as not tested, say so before relying on it.
- **Run setup as the bot's Linux user**, not as the person, once that user exists. Everything
  after step 1 of the manual setup runs as the bot.
- **Do not start the bot's loop for real** until the person has read the rule card and said to.

## 1. Interview the person

Ask one question at a time. Do not move on until you have an answer you could write down.

1. **Who does the bot work for, and what should it handle?** One person is the operator. Ask for
   the two or three kinds of work they most want off their plate, and who else will talk to it.
2. **Which chat does it live in?** Slack, WhatsApp, Google Chat or Discord. Slack is the most
   complete and needs no cloud project. If their team is elsewhere, use where the team is.
3. **Which Linux host will it run on?** It needs a host that stays on, with systemd, and the
   person needs root there once, to make the bot's user. Ask how you reach that host: are you
   already on it, or do you go by ssh? If they have no host, stop here and help them choose one;
   a small always-on Linux machine or VM is enough.
4. **What must it never do without asking?** Sending in the organization's name, spending,
   deleting, changing who has access. These become rules on the rule card and actions that wait
   for the gate word.
5. **What should its gate word be?** A capital word the operator types to approve one named
   action. Pick one that would never appear in ordinary talk.
6. **What is it called?** A name and, if they like, an emoji. The bot says it is an AI.

Read your notes back in a few lines and get a yes before you go on.

## 2. Say who does what

Tell the person plainly, before any command:

**Only you can do these:**

- make the bot's Linux user (one root command) and turn on lingering for it;
- create the bot's chat identity (the Slack app, the WhatsApp number, the Google account or the
  Discord application) and hand over its tokens by pasting them into a file, never into chat;
- create an empty private git repo for the bot and give the bot's user push access;
- sign Claude Code in as the bot's user, and sign `gh` in;
- read and approve the rule card.

**I can do these for you, showing each command first:**

- run the bootstrap that installs the tools (asdf, node, the GitHub CLI, the AXI tools, Claude
  Code, herdr), each only when missing;
- install the kit's skills into the repo and run `opsbot-core init`;
- draft the rule card and `CLAUDE.md` from your answers;
- install the chat's scripts, merge the config blocks, validate, and install the units;
- check each `status` row and fix what is not `ok`.

## 3. Walk the setup

Follow [manual-setup.md](manual-setup.md) step by step. The stops are:

| Step | Stop? |
| --- | --- |
| 1. Make the bot's user | **Stop.** Root. Give the person the commands to run themselves |
| 2. Install the tools | Offer a `--dry-run` of the bootstrap first. Then **stop** for the two sign-ins (`claude`, `gh auth login`): the person does them |
| 3. Clone the repo, install the skills | **Stop** until the empty private repo exists and the bot's user can push |
| 4. `opsbot-core init` | Run `--dry-run` first and show the plan |
| 5. Rule card and `CLAUDE.md` | Draft from the interview. **Stop** and show the whole card. Change it until the person says yes |
| 6. Commit, validate, dry-run start | `settings validate --head` must say valid. Show the `start --dry-run` line |
| 7. The control surface | **Stop** for each thing made in the person's name and for each token. Follow the surface guide's own order |
| 8. Start the session in herdr | **Stop.** Ask before the first real start |
| 9. Check it is alive | Have the person message the bot. Confirm the receipt, the read mark and the answer |

After step 7, every row of the surface's `status` command and of
`opsbot-core infra status` should say `ok`. A row that does not prints its fix; apply it and
check again. Do not go to step 8 with a row that is not `ok` unless the person accepts it.

## 4. Draft the rule card

The bot rereads the rule card at every start, so it holds only what must hold on every turn:
one page, numbered rules, plain sentences. From the interview, write:

- who the bot is, that it is an AI and says so, and who it works for;
- where it answers (in the thread a message came from);
- what it drafts for a person to send, and never sends itself;
- what waits for the gate word, in the person's own terms;
- what it never posts (private details the person named);
- what it does when a check is degraded (says what it could not read once the check marks it `tell: yes`).

Keep rules about one-off tasks out of it. Leave every unknown as `TK` and ask; do not guess.
[getting-started.md](getting-started.md#4-scaffold-the-bot-and-write-the-rule-card) has an
example and says what belongs on the card.

## 5. Finish

When the bot has answered the person in their chat:

- show them the three day-two commands (the last cycle, `log tail`, `infra status`) and
  [operations.md](operations.md);
- tell them what a person must merge and what the bot lands itself (README, "How the bot is
  governed");
- list anything you skipped, anything that is not `ok`, and anything the guides mark as not
  tested, in one short list. Do not say the bot is done while that list has an item the person
  has not accepted.

## If something fails

Read the error whole. Check [troubleshooting.md](troubleshooting.md) and the "common failures"
table in the surface guide. Fix the cause the error names; do not work around a refusal, and
never add an override. If two tries do not fix it, stop, tell the person exactly what you ran
and what it printed, and say what you think is wrong.
