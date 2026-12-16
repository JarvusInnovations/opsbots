# How the bot is governed

This is the kit as of v0.29.0. The
first four rules are held by code; the rest are house rules in the cold-start pack the bot
reads at every start.

- **The rule card** is one page, read whole at every start, resume and compaction. It holds what
  must hold on every turn. Adding a rule should retire one.
- **The read gate.** After a start or a compaction, every tool is refused until the bot has read
  its cold-start pack whole: the rule card, the kit's house rules, what it owes, and its last
  48 hours.
- **Guards in code.** The post commands refuse to post as anyone but the bot, refuse a mention
  that would notify nobody, stop bot-to-bot loops, and post nothing when the screen blocks or
  fails. None has an override flag. `opsbot-github merge` refuses a release pull request, any
  head but the reviewed one, and a missing or failed check that `merge.required_checks` names, and leaves three guarded places to a person: `bin/`, `.github/`, and
  the two files `.claude/settings.json` and `.claude/settings.local.json`. It merges a change to
  the kit's own scripts only when it is exactly a published release, and checks its own copy
  against that release before it runs.
- **Gate words guard actions.** You choose a capital word (`gate_word`). The check marks an item
  that contains it (`gate_word: present`), and marks it `does not count` when its author cannot
  give it. In Slack, Discord and WhatsApp that is everyone who is not an operator (`operators`,
  and in Slack anyone in the `escalate_dm` DM; in Discord `operator_user_id` too), on every path
  a message can reach the bot by, and it is never widened by who may talk to the bot: another
  bot, a stranger in a DM, a colleague in a thread. An empty operator list names no one. The
  check never decides. Your rule card says which actions wait for the word, and from whom.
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
- **Where a rule goes.** Each recurring workflow has one concise skill, the only home of its
  steps and gates; a standing rule about it goes there, not in memory, a routine or a spec. A
  spec about a skill holds only what stays constant and links to it. Where the rules run out,
  the skill says "not defined". See
  [capabilities](capabilities.md#skills-and-specs-opsbot-core).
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

The reasons behind each rule are in [specs/principles.md](../specs/principles.md).
