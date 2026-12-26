# Architecture

The operating model every ops bot built on this kit shares, synthesized in October 2026
from two running bots (a campaign bot and a support-desk bot) and the retired festival
bot before them. Where the two running bots did the same thing differently, this file
picks one and says why. Instance details stay in each bot's own repo and its mothership.

## The composition

A bot is a repo. The kit installs into it as skills; the bot's own specs, sheets, rule
card and channel configuration are its own.

| Layer | Owned by | Examples |
| --- | --- | --- |
| The loop | `opsbot-core` | check, cycle-begin/end, next-delay, cold-start, lock, outage accounting, watchdog + nudge units |
| The record | `opsbot-record` | the shared sheets: requests (incl. promises), deliveries, decisions, limitations, proposals; the rules they follow |
| The voice | `opsbot-persona` | the rule-card template, the mark, acknowledge-first, the refusal list a send guard is built from |
| The channels | `opsbot-<channel>` | one adapter per surface: read, send guard, listener, reaction ack; the first is [`opsbot-slack`](skills/opsbot-slack.md) (listener, reader, reaction ack, escalation, and a post command that classifies the destination and screens the draft; the send guard's other refusals not yet); the second is [`opsbot-whatsapp`](skills/opsbot-whatsapp.md), on a whatsapp-axi daemon that does the listening; the third is [`opsbot-google`](skills/opsbot-google.md), push from Gmail, Meet and Chat, the Gmail readers, and one guarded mail send; the fourth is [`opsbot-github`](skills/opsbot-github.md), GitHub activity as items, an ETag watcher, and a guarded merge command; the fifth is [`opsbot-discord`](skills/opsbot-discord.md), Slack's shapes on the Discord Gateway (listener, reader, reaction ack, escalation, and a guarded post command) |
| Delivery | `opsbot-deliver` | hand a file to a person and prove they can open it |
| The bot's own | the bot's repo | its specs, its principal's sheets (people, accounts, clips…), its rule card's contents, its tools in `bin/` |

No skill's command is on `PATH`: each lives in its skill's `scripts/` directory
(`.agents/skills/<skill>/scripts/<skill>` in a bot's repo). So every command the kit prints
(a next step, a status row's fix, a usage line, a hint in an error) and every command in a
skill's README names the command by its real path, never the bare name. A script computes the
path from its own location (a sibling skill's from the skills directory they share), with the
home directory shown as `~`, as the core's own help does. Why: a newcomer pastes what the kit
prints; a bare `opsbot-core infra install` fails with "command not found" at the first step
that matters. Tools that are on `PATH` (`gh`, `slack-axi`, `gitsheets-axi`, `jq`) stay bare.

One exception: a command that runs only from a bot's installed checkout (it refuses itself
anywhere else) and that the bot runs under a narrow allow rule the kit documents prints every
command line it gives the bot in the form that rule matches: relative to the checkout's root,
typed from that root. Today that is `opsbot-github merge`, whose rule is
`Bash(.agents/skills/opsbot-github/scripts/opsbot-github merge *)`; it names the core the same
way (`.agents/skills/opsbot-core/scripts/opsbot-core`, which the core's rule
`Bash(.agents/skills/opsbot-core/scripts/opsbot-core:*)` matches). Why: a bot pastes the next
step the command prints; a `~/…` or absolute path misses the rule and stops on a permission
prompt, or goes to the classifier, for the one command the rule was written for. Such a command
always knows the root, because its own check resolved it, so the relative form is always right
where it runs. Every other command keeps the real path. Not every command
that has an allow rule, because the core also runs outside bot checkouts (on the host, from a
mothership, by a person), where a repo-relative path is wrong.

A mothership is a repo with the `mothership` skill: the fleet sheets and, later, the
mechanic. Many motherships; each tracks its own fleet.

## Skills and specs

A bot's repo has two kinds of writing about its work: skills, which say how a piece of work
is done, and specs, which say what must stay true of it. The operators settled how they
divide the work, for every bot on the kit:

1. **One workflow, one skill.** A recurring workflow is governed by one concise skill. The
   skill is the only source of truth for its procedure (the SOP). A standing rule about a
   workflow goes in that skill: not in a memory note, a chat reply, a routine definition or a
   spec.
2. **A spec about a skill holds what stays constant** while the skill changes day to day: its
   place in the system, its scope (what is in, what is out), its constraints and gates, what
   it must cover, how it is written and structured, and how it is used and updated. It links
   to the skill and never repeats its steps.
3. **`SKILL.md` tells the workflow end to end,** so an agent understands it by loading that
   file alone. Detail needed only while a step runs (criteria, formats, checklists) lives in
   `references/<topic>.md`. The workflow's steps or decision tree say explicitly when to load
   each reference, at the point where it applies, never only in a closing list of links.
4. **Gates stay in `SKILL.md`.** A rule that decides whether or when something may be done
   stays in `SKILL.md`, never in a reference. A core workflow with real nuance may be long.
5. **A project the bot works on has two homes.** The bot's own skill says how the bot works
   on that project; the project repo's own specs and skills describe the project itself.
   Neither copies the other.
6. **Where the rules run out, the skill says "not defined"** rather than guessing.

| What | Where, in a bot's repo |
| --- | --- |
| a workflow's procedure and its gates | `.claude/skills/<name>/SKILL.md` |
| detail one step needs | `.claude/skills/<name>/references/<topic>.md`, loaded at that step |
| what stays constant about a skill | `specs/skills/<name>.md`, linking to the skill |
| when a recurring workflow runs | `routines/<id>.md`: the schedule, and the skill it runs |
| a rule that holds on every turn, whatever the work | the rule card |

A spec that is also a contract for code (a command's flags and exit codes, a file's format,
a refusal a guard enforces, text a test reads verbatim) holds that contract in full: the code
and its tests are built to it, and that is not repeating a skill's steps. What a person or the
bot does with the command (when to run it, what to decide from its output) is procedure, and
belongs in the skill.

`opsbot-core` ships a skill template and a matching spec template, and the `CLAUDE.md` that
`init` writes names these rules ([opsbot-core](skills/opsbot-core.md#scaffolding-a-bot-init)).
The pack carries their short form to every bot at every start (*Changing yourself*,
[opsbot-core](skills/opsbot-core.md#changing-yourself)).

> Why: a procedure written in two places is two procedures within a week. Steps kept in a
> skill, a routine body, a spec and a memory note at once are each edited when they happen to
> be in front of the session, and the bot follows whichever it read last. One home for the
> steps, and a spec that holds only what does not change, leave nothing to reconcile.

## The loop

One long-lived agent session in the bot's repo, running a self-paced cycle. A **cycle**
is: begin → check → act or say nothing new → end → compute the next wake. The idle path
is one script call and one line of output; the model is not involved until the check
says there is something to do.

```
listener ──wake──▶ ┌──────────────────────────────────────┐
timer ────wake──▶  │ cycle-begin  (lock, outage check)     │
                   │ check        (every stream, no model) │──0──▶ log, commit, next-delay
                   │ act          (the model; records)     │
                   │ cycle-end    (watermark, commit)      │
                   └──────────────────────────────────────┘
watchdog ──────────▶ escalates when no cycle has logged within the limit
```

### Begin

- Refuses to run while another writer holds the checkout: a rebase, merge or other git
  operation in progress, an `index.lock`, or the cycle lock held by a live process. The
  lock lives in the git directory, holds `{pid, session, started}`, is taken with
  noclobber, and is abandoned only when its process is dead, it is older than the
  configured maximum, or it belongs to this session. Taking over an abandoned lock is
  recorded as an outage.
- Records a `stopped` outage when no cycle has logged within the limit.
- Runs the check.

### Check

One script sweeps **every** stream the bot listens to and reports what is new since the
watermark, without the model. "Whole or not at all."

- Streams are declared in the bot's settings with a posture. The script sweeps everything
  the adapter can see (every conversation a bridge holds, every inbox folder) so a new
  conversation appears without configuration; a new one is reported as needing a posture,
  and its contents are not read until it has one.
- State is committed, on the bot's log branch (`opsbot/log`, never checked out;
  [the log branch](behaviors/log-branch.md)): a typed seen-key set (`chat:<conv>:<msg>`,
  `mail:<id>`, `log:<service>:<id>`), one UTC watermark (a trailer of the newest log commit),
  and any baselines. Nothing lives only in a cache directory. Why:
  [0004](decisions/0004-loop-log-on-its-own-branch.md).
- One watermark, read with a lookback margin; seen keys stop the margin from
  double-reporting.
- Exit codes: `0` nothing new (the script itself logs, commits and advances the
  watermark); `10` something new (digest printed; ids recorded as seen at report time;
  watermark held); `20` degraded (named failed inputs, then whatever could be read); `2`
  cannot run.
- A degraded input never produces "nothing new." The window stays open, and the operator
  is told once the input has failed `check.tell_after` checks in a row (2 by default; the
  core's own failures at once).
- Output is full bodies, never slices; every message tagged with its conversation and
  `GROUP` or `DM`; an unmapped sender stays unnamed; a gate word is flagged as present
  but not judged here.
- Settings and records are read at `HEAD`, so what runs is what was reviewed.

### Act

The model reads the digest and does the work: records touched through the sheet tool,
replies through the send guard, deliveries through the deliver guard, escalations
through the escalation tool. Anything longer than a cycle is acknowledged first.

### End

- Pins the watermark to the time of this cycle's check, not to "now," so a message that
  arrived mid-cycle is seen next cycle. Refuses a future time, a backwards move, or a
  cycle with no check since the lock was taken. A degraded cycle leaves the watermark
  alone.
- Appends one line to the cycle log: `{at, outcome, inputs, new, failed, watermark}`
  with `outcome ∈ nothing-new | new | degraded | finished | outage | outage-end`.
- Commits the log and watermark with `--only`, with trailers, and pushes. Records written
  during the cycle are one commit per sheet.
- Prints the closing line, the due promises, and `next <seconds> <reason>`.

### Next wake

A separate script reads the cycle log and the bot's cadence table and returns seconds and
a reason. The table is per bot; the defaults:

| Condition | Wake |
| --- | --- |
| something arrived in the last 15 minutes | 3 min |
| something within the last hour | 10 min |
| quiet, working hours (per bot) | 10 min |
| quiet, otherwise | 30 min |
| night (per bot) | 45 min |
| hard cap | 45 min, under the one-hour cache TTL |

The wake is scheduled by the session's own self-pacing call with the loop prompt
verbatim; the prompt carries the operator's cold-cache suffix where one is in use. There
is one clock. The bot never creates a cron or a second loop; the nudge restarts the one
loop.

A bot may instead set `loop.schedule` to `monitor`. Then the session arms one bounded
monitor at the end of every cycle: it exits when a stream's wake file grows or when the
next cycle is due, and either way wakes the session with one short line. The delay is
capped at 29 minutes, inside the harness's 30-minute monitor limit. The loop prompt is a
plain message, since a wake that re-enters a slash command re-reads its whole body. It is
still one clock, and the nudge is still what restarts a loop that stopped.

## Cold start and compaction

A SessionStart hook on `startup | resume | compact | clear` writes the reground pack to a
file inside the bot's checkout (under `.scratch/`, kept out of git through `info/exclude`) and
sets a pending flag; a PreToolUse gate refuses every other tool until the pack
has been read whole. The pack, in order, within a size budget the tests hold:

1. the rule card, whole
2. what is owed: fixes not yet told, open requests with the bot's next move (overdue
   first), due promises, open escalations
3. a 48-hour summary of the cycle log: counts, longest gap, last degraded, outages
4. "memory before this point is untrusted; open the source before saying", which covers
   the auto-memory files the session loaded too

Not inline hook output alone, because truncated hook output went unread.

Auto memory, the notes Claude Code keeps between sessions, lives in the bot's repo and is
committed with its cycles; a routine review folds each note into the record, updates it,
keeps it or prunes it ([opsbot-core](skills/opsbot-core.md#auto-memory)).

Recurring work is a routine: a definition in the bot's `routines/` (the schedule as
frontmatter, and a body that names the skill holding the procedure, as *Skills and specs*
says; the bot's working material, changed on the operator's request) and one run record per
execution in its record. Due is computed from the runs, never stored; a due routine is one
item in the check ([opsbot-core](skills/opsbot-core.md#routines)). The memory review is the
first built-in routine.

Autocompaction is on with a window the bot sets in one place; the launch line and the
settings file agree because the settings file is the only place it is set.

## Guards

Every outgoing message, file and change goes through a script that can refuse. Guards
have **no override flag**; a refusal is changed by changing configuration or the message.

**Send guard** (one per channel adapter, sharing one refusal library):

- destination not configured, or posture not `post`
- empty, or only the mark; mark not first
- over the channel's length limit
- unread inbound waiting in that conversation (the bot reads before it speaks)
- bare file names, repo or home paths, `http://`, a link glued to a closing bracket
- raw platform ids, phone numbers, email addresses outside allowed domains, runs of
  digits that could be a record number, clock times without a meridian
- the persona's word list (spellings, forbidden terms)
- the same text already sent elsewhere; a request-id clash
- a thread that does not exist (replies go in the thread they answer; a top-level
  pointer is refused)
- Content inside a full `https://` link is exempt from the content checks.
- Retries with the same request id; every attempt logged with a body hash, never the
  text.

**Reply posture** is one setting: `approve | acknowledge | speak`. In `approve` every
reply is held for the operator; `acknowledge` sends the acknowledgement and holds the
answer; `speak` sends.

**Gate word.** One definition shared by the check (flags presence) and the judge
(decides):

- the configured word, uppercase, as a whole word; stripped of fenced code, quoted
  lines, inline code and quotation spans before testing
- counts only when: the sender id (from the channel, never from a name in the text) has
  a record and is entitled for the scope; the message is their own words; a request was
  described in that conversation and is `ready`; the message points at exactly one
  request (same thread, quoting the description, a leading `#n` in a private
  conversation, or the only one awaiting); the description's hash is unchanged; not
  already approved
- the bot's own use approves nothing
- recorded on the request as `go_ahead {by, at, message, hash}`; re-judged immediately
  before anything is applied

**Deliver.** A file is delivered when the recipient can open it, checked this cycle:
upload to a folder the person already has access to, read back the permissions (a
user or domain grant counts; a group grant does not; an anyone-with-link grant makes
the file not announceable), write a `deliveries` record, and print the announcement
already dry-run through the send guard. For a published page, fetch the live URL and
require 200 before logging. Never announce without the link.

**Escalation.** One private conversation with the operator, nothing else. One message
per item so each is its own thread; `#n` numbers global and never reused; kinds
`blocked | asked | urgent | proposal | draft`; raised once per record and kind; a
re-raise once after a configured interval; replies matched by thread or a leading number;
a register as jsonl with hashes and ids, never text. If the conversation is unwritable
the item is logged and retried, never sent to a shared space.

## The record

The shared sheets `opsbot-record` installs, all markdown with frontmatter unless noted:

| Sheet | Path | Status |
| --- | --- | --- |
| `requests` | `<status>/<scope>/<id>` | `new → open → waiting → ready → done`, or `declined`; `kind` includes `promise`; `next_move ∈ bot | operator | asker | someone-else` |
| `deliveries` (TOML) | `<scope>/<date>-<id>` | — |
| `proposals` | `<status>/P-nnn` | `draft → proposed → refining → approved → built`, or `declined | parked`; written only by the propose tool; a limitation at two occurrences triggers one |
| `decisions` | `D-nnn` | — |
| `limitations` | `L-nnn` | — |

Rules: a record changes when its state changes; status is a folder; one sweep, one commit
per sheet; pointers not copies; people by id; `open_question` on every markdown sheet;
written through the sheet tool; ids for life. Promises are requests, so due-ness is
computed by the cycle, never remembered. A bot's principal-specific sheets (people,
accounts, clips, tasks) are its own.

## Staying alive

- **Listener.** An always-on process per channel that needs one: watches for a mention,
  a reply to the bot, or a gate word; reacts with the bot's mark within seconds (the
  acknowledgement no model is needed for); appends one line per event to a wake file; the
  session's own bounded monitor on that file is the live wake, and the listener's `nudge
  --now` is the backstop that survives the session. The monitor exits on the first arrival
  or at a deadline no later than the loop's next wake, so it cannot re-arm itself into a
  loop (the failure the first bots paid for); the nudge covers a session that never armed.
  Slack's listener is [`opsbot-slack`](skills/opsbot-slack.md)'s: it reacts once on
  arrival and again only when the check has reported the item, so the second reaction means
  read.
- **Unit environment.** The units run as the bot's user with the `PATH` of that user's
  login environment, read when they are rendered, after any directories `host.path_prepend`
  names, never the `PATH` of the shell that ran `infra install`: run from a person's shell
  (`sudo -u <bot>` without `-i`, or a session that set its own paths), the units would carry
  that person's directories. `infra install` checks the commands the units need before it
  writes and refuses a render that would lose one the installed units or its own shell can
  find ([The units' PATH](skills/opsbot-core.md#the-units-path)).
- **Watchdog** (system timer, every 10 minutes): if no cycle has logged within the limit,
  escalates once per outage with what it can see (rebase, lock held, agent missing),
  records the outage, and records its end when cycles resume. Not an in-session cron or
  monitor, because about 100 hours were lost to loops that re-armed themselves.
- **Nudge** (system timer, offset from the watchdog): if the loop is quiet past the
  threshold, no lock is held, it has not nudged recently, and the runtime reports the
  agent idle, it re-issues the loop prompt. The nudge is the only thing that restarts the
  loop. It trusts the runtime's `working` only when the bot's own session log agrees that a
  turn is open; a title spinner over finished turn with background work is not a reason
  to hold a wake.
- **Runtime adapter.** The session must be addressable (a named agent in a multiplexer)
  for the nudge to work. The adapter is one setting; the first one is herdr.

## Settings

One committed file per bot holds: the mark; the gate word; conversations with postures
(`post | answer | read | ignore | notify`) and the escalation conversation; streams and
their adapters; the cadence table with working and night hours; the reply posture; the
autocompact window; the repo-sync policy (`pull`, the default: `cycle begin` fast-forwards a
clean checkout that is behind, since nothing of the loop's is in the working tree; `never` to
leave it alone); the runtime adapter and agent name; the
loop prompt. Nothing about the account the bot speaks from is scattered through scripts.

A bot installs a released kit. The kit's default branch is `main`, which only its release
PR from `develop` writes to, so `npx skills add` and `npx skills update` give a bot the last
release and it moves to the next one deliberately. An operator who wants an unreleased fix
names `#develop`.

## Divergences resolved

| Mechanism | Campaign bot | Support-desk bot | Kit | Why |
| --- | --- | --- | --- | --- |
| Check | one script per stream, each its own exit code | one script, all streams | one script | one degraded verdict; the model never has to read seven results |
| Intake state | per-stream seen files in a cache dir | committed under `logs/intake/` | committed, on a log branch of its own | survives a user or machine move; auditable; the cache-only state was what the identity migration lost; on its own branch, no cycle commit lands on the program branch |
| Cadence | inside the check | a separate script reading the log | separate | testable; the table is config |
| Cycle close | a stamp with free text, watermark = now | `cycle-end`, watermark = check start | `cycle-end` | closes the mid-cycle-arrival gap; the summary stays as an optional field |
| Lock | prose | git-dir lock with abandonment rules | lock | "one committing agent" failed in practice |
| Compaction | pack file + deny-until-read gate | inline hook output under a size budget | gate + budget + broad matcher | the gate exists because truncated hook output went unread |
| Send override | `--force` | none | none | an escape hatch gets used under load |
| Gate word | regex + prose | shared definition + ten-condition judge + record | judge | a quoted or ambiguous word must not approve anything |
| Escalation register | a prose section | numbered jsonl with re-raise and matching | jsonl | due-ness and replies computed |
| Promises | a prose "owes" block | requests of kind promise, `--due-now` | requests | the cycle shows what is due |
| Proposals | none | sheet + two-occurrence trigger | sheet | the self-change gate |
| Liveness | in-session cron or monitor | system watchdog + nudge | system timers | ~100 hours lost to loops that re-armed themselves |
| Fast wake | listener with reaction ack + session monitor | none (site probe only) | listener → bounded session monitor, nudge as backstop | instant ack without the model; the monitor wakes through background work, the nudge survives the session |
| Launch | bare session | named agent in a multiplexer | named agent | the nudge needs an address |
| Repo sync | pull on clean, warn on stop | never pull | a setting | depends on how many humans commit |
| Postures | five, incl. `answer` and `notify` | `post | read-only | ignore` | five | the richer set covers both |

## Deliberately per-bot

Persona and rule-card contents; which principal sheets exist; which channels are
installed; the cadence hours; the gate word; whether other humans commit to the repo;
every tool in `bin/` written for a particular ask.

## Drift this synthesis found

Recorded so the extraction fixes it rather than copying it: an autocompact window set in
two places with two values; a timer interval documented at one value and installed at
another; a listener described in a spec and present in no script; a heartbeat cited and
defined nowhere; a stale clone whose listener unit is inactive. Each is the same lesson:
a value set in one place, read everywhere.
