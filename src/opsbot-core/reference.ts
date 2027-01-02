/**
 * The single source of truth for what opsbot-core is and what it does. The
 * home view, `--help`, and the generated region of skills/opsbot-core/SKILL.md
 * all derive from this, so they cannot disagree.
 */

export const DESCRIPTION =
  "The ops-bot loop: one cycle at a time (lock, check every stream, act, end), the cycle log, outage accounting, cadence, cold start with a read-gate, and the watchdog and nudge that keep it alive";

export interface CommandRef {
  usage: string;
  summary: string;
}

export interface CommandGroup {
  group: string;
  commands: CommandRef[];
}

export const COMMAND_GROUPS: CommandGroup[] = [
  {
    group: "The cycle",
    commands: [
      {
        usage: "cycle begin [--full] [--skip-hook <name>]...",
        summary:
          "Refuse while another writer holds the checkout (exit 30, `wait · … · next <s>`); take the lock; with `repo_sync: pull` or `sync` on a full cycle (and on a fast one with `repo_sync_fast: true`) fast-forward a clean checkout that is behind (one that cannot is a `repo-sync` item), and with `sync` push the checkout's own commits, rebased onto origin when both moved and every one stays under `repo_sync_paths` (else one item, nothing changed; a conflict wholly under `repo_sync_theirs_paths` keeps origin's files, drops the bot's change to them, and is one item naming each file and commit); a commit of the checkout's own touching `bin/`, `.github/`, `.claude/settings.json` or `.claude/settings.local.json` is never pushed by `sync` or `push` (one item keyed `repo-sync:guarded:<commit>`, nothing changed); with `push` only push them, never pulling (a refusal because origin moved is one item saying a person must pull); record outages; run `cycle.d/begin/`; run the check. A wake from a wake file whose `wake.files` entry names its inputs (`{file, inputs}`) runs a fast check: only those inputs, the last full check's window, the watermark left alone, only `cycle.d/begin/` scripts named `*.fast`, and a `fast` field naming the inputs, when the next full check is due and whether `repo_sync_fast` ran the repository sync; a quiet deadline, a full check older than `check.full_minutes` (10; 0 turns fast checks off), a failed last check or `--full` runs the full check. Exit 0 nothing new (lock released), 10 new, 20 degraded (lock kept until `cycle end`). With `wake.files` set, a `wake` field says whether the live-wake monitor is armed and prints the call that arms it. With `loop.schedule: monitor`, on 0 and 30 the `wake` field holds the schedule monitor's state and the one Monitor call to make now. With `sleep` set, a nothing-new begin that finds the loop quiet for `after_minutes` prints a `sleep` field in place of `wake`: arm nothing, end the turn. A begin that finds `.git/opsbot-sleep` removes it and logs the wake. `--skip-hook <name>` (repeatable) runs the cycle without that `cycle.d/begin/` script, says so on the first line and records `skipped_hooks`; an unknown name exits 2. Each begin script's time rides the cycle's record (`hooks`); one over 60% of the script limit on three cycles in a row is a `hook-times` item.",
      },
      {
        usage: "check [--no-commit]",
        summary:
          "Run every `opsbot.d/heartbeat.d/` script and the core's `routines` input (one item per due routine occurrence), record seen keys, log, commit. With an `item` recall, a new item whose `from` or `conv` equals a row's `match` field carries those rows in a `recall` field. Exit 0 nothing new · 10 new (digest) · 20 degraded (failed inputs named) · 2 cannot run.",
      },
      {
        usage: "cycle end --records N [--degraded] [--summary TEXT]",
        summary:
          "Pin the watermark to this cycle's check time (refuses a future time, a backwards move, or no check since the lock); run `cycle.d/end/`; log `finished`; commit, push, release (first putting back the record paths gitsheets-axi left behind in the index, whatever `repo_sync` is) (with `repo_sync: sync` or `push`, the checkout's own unpushed commits are synced or pushed as at `cycle begin`, and the closing line says `records pushed` or `records not pushed: <why>`); print `next <s> <reason>` (or, when a wake file gained lines since this cycle's check, `arrived: <n> on <file>` and `next 0 arrived` with no `wake` field: run `cycle begin` again at once) and, with `wake.files` set, the `wake` field with the monitor's deadline bounded by that next wake. With `loop.schedule: monitor`, the `wake` field holds the one schedule Monitor call (exits on a wake-file line or `cycle due`), and nothing else schedules the next cycle. With `sleep` set, a `sleep` field may replace `wake`, as at `cycle begin`. Each `cycle-end` recall with rows prints them in a `recall` field (a recall that cannot run is one line there). When the memory review is due, one `memory` line says so with the command to run, and a `routines` field names each other due routine; neither blocks the cycle.",
      },
      {
        usage: "check --peek",
        summary:
          "Run every heartbeat script and the `routines` input as a check does (each script also gets `OPSBOT_PEEK=1`) and print the count of new items per input. Records, logs and commits nothing; the watermark and seen keys are untouched, so the next check sees the same items. Exit 0 · 10 · 20 · 2 as `check`.",
      },
      {
        usage: "wake wait --until <epoch seconds>",
        summary:
          "The schedule monitor's poller, run by the one `Monitor` call `cycle begin` and `cycle end` print and by nothing else. From the line counts the last check recorded, polls every 2 s; prints the new lines of any wake file (each prefixed with the file's basename, cut to 300 characters, at most 20) or `cycle due` when the time passes, and exits 0. Refuses a time more than 1800 s ahead (exit 2).",
      },
      {
        usage: "wake backstop --key <key> --at <ISO time> [--grace <seconds>] --reason <text>",
        summary:
          "The listeners' one wake routine, so no listener carries its own; a listener runs it detached, one at a time, and logs its line. Waits `--grace` (default 20 s) for a check begun after `--at` or the key seen on the log branch; waits out a cycle already running and looks again; skips the wait while the bot is asleep; then runs `nudge --now`, again every 10 s, until its outcome is `woke` or `cooldown`, a newer check begins, the key is seen, or 30 minutes pass. Prints one line, `backstop:` with `woken by monitor`, `nudged after <n>s`, `nudged after cycle`, `already woken`, `asleep: nudged` or `gave up`, and exits 0; its progress notes go to stderr. Exit 2 on a missing key, time or reason.",
      },
      { usage: "next-delay", summary: "Seconds until the next cycle and why, from the cycle log and the cadence table. With `loop.schedule: monitor`, never over 1740 (29 min), and the reason says when that cap applied." },
    ],
  },
  {
    group: "Cold start",
    commands: [
      {
        usage: "start [--continue] [--dry-run] [-- <extra claude args>]",
        summary:
          "Refuse (exit 2, with the install commands) when `agent-recall-axi` is not found on this shell's `PATH`, which the session inherits, or on the units' `PATH`: a bot that cannot read its own past sessions cannot recover what a compaction or a restart took; `--dry-run` refuses the same way. Otherwise launch the bot's Claude Code session with the flags opsbot.json implies: permission mode (default auto), model, autocompact window, autocompact forced on, idle compaction forced off (`idleCompaction: false`), auto memory in the repo (`autoMemoryDirectory` set to `memory.dir` as an absolute path, created when missing; off with `memory: false`), the worktree hooks (`worktree guard` on Bash, `worktree create-hook` and `remove-hook` for Claude Code's own worktrees) with `TREEHOUSE_ROOT` set to `host.worktrees.root`, the cold-start hooks (`cold-start --write` and `gate check`, each unless a settings file carries it), `SLACK_AXI_CONFIG_DIR` from `streams.slack.config_dir`, the session named `loop.session_name` (default `bot:<name>`), and `loop.prompt` as the first message. `--continue` resumes the session that last ran a cycle here, by id, else by that name. Sets `git config opsbot.writer true` where unset; refuses a checkout where it is false. Outside herdr (no `HERDR_ENV`), says on stderr, and as a `runtime` field with `--dry-run`, that the nudge cannot reach the session, then starts anyway. A bot's `bin/start` shim calls this.",
      },
      {
        usage: "cold-start [--write]",
        summary:
          "Print the reground pack: the rule card, the kit's sections (house style, the console and the record, issue and pull request references with the bot's tags, look before you ask, mentions and attention, promised times, delegation, worktrees, changing yourself, what the session log says, the live wake to arm), each `wake.d/` section, then each `cold-start` recall's rows (both inside the wake budget), the last 48 hours of the cycle log (with one line when the memory review is due and a few naming the other due routines), the untrusted-memory line; the routines section rides when the bot has a routine definition. `--write` also makes sure `.scratch/` exists and is git-excluded, writes the pack to `.scratch/opsbot-core/reground.md`, sets the pending flag and records the session log's path for `cycle` and `nudge`.",
      },
      {
        usage: "gate check",
        summary: "PreToolUse body: exit 0 when nothing is pending or this call reads the pack whole; otherwise deny (exit 2).",
      },
    ],
  },
  {
    group: "State",
    commands: [
      { usage: "lock status | lock release [--abandon]", summary: "Show the writer lock, or release it (another live process's only with `--abandon`)." },
      {
        usage: "outage record <kind> [--note TEXT] [--started ISO] [--ended ISO] | outage end | outage list",
        summary: "Record, close or list outages: failed-turn, refused, plan-limit, sign-in, session-ended, stopped.",
      },
      { usage: "log tail [--n N]", summary: "The last N cycle-log lines (default 10)." },
      { usage: "log append <ledger> | posts/<channel>", summary: "Append the JSON record(s) on stdin to a ledger declared in `log.ledgers` (each must carry its declared fields) or to a channel's post log. Inside a cycle it rides the cycle's commit; outside, it is its own commit. Never the working tree." },
      { usage: "log state get <name> [--json-out PATH] | log state set <name>", summary: "Read a baseline, or replace it with the JSON object on stdin (a name declared in `log.state`, carrying its declared fields). An unchanged value writes nothing." },
      { usage: "log read <sheet> [--since ISO] [--filter CLAUSE]... [--repo PATH|REMOTE] [--branch NAME] [--json-out PATH | --ndjson]", summary: "Records of `cycles`, `seen`, `outages`, `routines`, `posts/<channel>` or `ledgers/<name>`, oldest first, staged ones included; `--since` walks only the days from then on; `--repo` fetches another bot's log branch (`opsbot/log`, or `--branch`) into a private copy under the git directory and reads it. `--ndjson` prints every record, one JSON object per line and nothing else (none prints nothing), for a shell caller." },
      { usage: "log seen <key>", summary: "Exit 0 when the key was reported to the session (from the log branch and what is staged for it), 1 when not: the listeners ask this." },
      { usage: "log writer", summary: "Exit 0 when this checkout writes the bot's log, 1 when not: `git config opsbot.writer` when set (`start` and `infra install` set it to true where unset), else whether the loop has run a cycle here. The log client library asks this before an append." },
      { usage: "log migrate [--dry-run] [--assign PATH=ledger[:NAME]|state[:NAME]|ignore|keep]...", summary: "Move a bot from the old log files to the log branch, once: every line of the kit's log files, the files the old settings listed, the post logs and the routine runs become records of the branch in one commit (each keeping its own time; a line it cannot place is a record of ledger `unparsed`), and `opsbot/log-migrate` is prepared from HEAD with one commit that removes those files and the settings only they needed and sets `log.branch`. Nothing on the current branch or in the working tree changes; it prints what to push and the pull request to open. `--dry-run` prints the counts per file and sheet and writes nothing. Stops (exit 1, nothing written) until every tracked file under `logs/` no setting names, and every data file a hook names, is assigned with `--assign`. Refuses (exit 2) a bot whose cycle log shows a release older than the one before this, naming the release to update to first." },
    ],
  },
  {
    group: "The record",
    commands: [
      {
        usage: "record status",
        summary:
          "Each sheet in `.gitsheets/` with the recalls that name it (`record.recall` in `opsbot.json`) and its open-row count by each recall's filter (`today` resolved in `timezone`); a sheet no recall names is flagged, and a recall that cannot run (a missing sheet, a failing query) says why. A `stale` line counts the record paths `git status` shows as staged changes that would undo their own commit (gitsheets-axi commits without updating the checkout) and names what puts them back. Runs `gitsheets-axi query` (or `OPSBOT_GITSHEETS_AXI`) and writes nothing.",
      },
      {
        usage: "record refresh",
        summary:
          "Put back to `HEAD`, in the index and the working tree, the record paths gitsheets-axi left behind (each holds what an earlier commit holds, so nothing is lost), and print them; anything else, a person's edit included, is left alone. `cycle end` does the same every cycle.",
      },
    ],
  },
  {
    group: "Memory",
    commands: [
      {
        usage: "memory status",
        summary:
          "The repo's auto-memory directory (`memory.dir`): memory files, their bytes, the `MEMORY.md` index's size, the oldest unreviewed file's age, the last review, and whether one is due (`review_days` after the last run of the `memory-review` routine, or, never reviewed, after the oldest file).",
      },
      {
        usage: "memory review --begin | memory review --done [--note TEXT]",
        summary:
          "`--begin` snapshots the directory under `.git/` and prints the worksheet: one row per file (name, frontmatter `type`, bytes, age, changed since the last review), the protocol, and the path of `references/memory-review.md`. `--done` diffs against the snapshot, records a run of the `memory-review` routine and logs `memory-review` with `kept`, `updated`, `removed` (folded or pruned) and `added`; say in `--note` what was folded where.",
      },
      {
        usage: "memory import <path> [--dry-run]",
        summary:
          "Copy memory files from another directory (Claude Code's default location) into `memory.dir`: never overwrites (a different file of the same name is a reported clash), merges `MEMORY.md` index lines without duplicates, reads nothing but `<path>`. The next cycle commits them.",
      },
    ],
  },
  {
    group: "Routines",
    commands: [
      {
        usage: "routines [due [--all]]",
        summary:
          "The routines due now (definitions in `routines.dir` at HEAD, plus the built-in `memory-review` while memory is on): id, title, schedule, since when, last run. `--all` lists every routine with its state, last run, next due time and source. Exit 1 when a definition or run record is invalid (named).",
      },
      { usage: "routines view <id>", summary: "One routine: schedule, source (a file at HEAD, or built in), state, last run, and its instructions (the definition's body, which names the skill to load)." },
      { usage: "routines history <id>", summary: "The routine's runs in order with outcome, days since the one before and any missed stretch or slots; then the time since the last and whether it is due." },
      {
        usage: "routines done <id> --notes TEXT [--outcome done|partial|skipped|blocked] [--checked ITEM]... [--handed-to WHO] [--at ISO]",
        summary:
          "Record one run on the log branch's `routines` sheet (`routines/<routine>/YYYY/MM/DD/<hhmmss>-<hash>`), committed with the next log commit; prints when the routine is next due. Refuses an unknown or inactive routine, empty notes, an unknown outcome or a future `--at`. Never touches the definitions.",
      },
      {
        usage: "routines validate [--head]",
        summary:
          "Parse every definition (working tree, or HEAD) and run record and name each problem: unparseable file, unknown key, bad or mismatched id, duplicate id, bad cadence, both or neither of interval and slot, a slot without days, bad time, day or `since`.",
      },
    ],
  },
  {
    group: "Worktrees",
    commands: [
      {
        usage: "worktree get [--branch <name>] [--base <branch>] [--label <text>] [--repo <path>] [--no-fetch]",
        summary:
          "The one way to get a git worktree: lease one from the treehouse pool under `host.worktrees.root` for this checkout or the repository at `--repo`, on a new branch with `--branch` (else a detached HEAD at the base), held as `<bot>:<label>`. Prints the path and the lease id, and records the lease in `.git/`. Exit 1 when treehouse is missing or fails.",
      },
      {
        usage: "worktree return <path|lease id> [--force]",
        summary:
          "Give a leased worktree back to the pool, only when nothing would be lost: refuses (exit 1, the lease kept) when it has uncommitted changes, commits on no remote branch or a running process, and names them. `--force` discards uncommitted changes and lets treehouse stop the processes there; it still refuses commits that a reset would orphan. The branch is kept.",
      },
      {
        usage: "worktree guard | create-hook | remove-hook",
        summary:
          "Hook bodies `start` passes in its --settings: `guard` (PreToolUse on Bash) refuses a command that runs `git worktree add`, naming `worktree get`; `create-hook` (WorktreeCreate) leases a pool worktree for Claude Code's own isolation (`isolation: \"worktree\"`, `--worktree`, EnterWorktree) and prints its path; `remove-hook` (WorktreeRemove) returns it only when nothing would be lost, else exits 1 and keeps it.",
      },
      {
        usage: "worktrees [--prune] [--json-out <path>]",
        summary:
          "Fetch origin in each repository the bot has leased from, then list the pool (each slot's status, branch, holder, since when, processes, and `return it` when a leased slot's branch merged or is gone), the strays (every other worktree: branch, merged or gone, uncommitted files, unpushed commits, lock, age, whether --prune removes it), temp clones of the bot's repositories in `/tmp`, `/var/tmp`, `$TMPDIR` or `.scratch/` (with whether they are safe to remove), and every process of this user running from a stray, a clone or `.scratch/`. `--prune` removes the safe strays and runs `treehouse prune --yes` on the pool; it never removes a clone and never stops a process. `--json-out` writes the full lists to a file.",
      },
    ],
  },
  {
    group: "Liveness (run by system timers)",
    commands: [
      { usage: "watchdog [--dry-run]", summary: "Silence counts from the later of the last cycle and the last wake from sleep. Past `watchdog_minutes`: a cycle holding the checkout is alive; a session mid-turn is alive up to `working_minutes`, then noted to the operator once (level `note`, no outage); otherwise tell the operator once per outage through `escalate.d/` (level `urgent`) and record a `stopped` outage from the start of the silence. When the session's screen shows a usage limit, a spend limit or an expired sign-in, the page names it (the line, the reset in the bot's timezone, what to do), the outage is `plan-limit` or `sign-in`, and a second page comes only when the cause changes. Stands down while the bot sleeps." },
      {
        usage: "nudge [--now [--reason TEXT]] [--dry-run]",
        summary: "Re-issue `loop.prompt` to the named agent when the loop is quiet, unlocked, past cooldown and idle. `--now` (for listeners) skips the quiet test. A `working` agent whose own session log shows its turn ended (background work only) is prompted anyway, with a note. While the bot sleeps only `--now` acts, and it wakes it. While the session's screen shows a limit or sign-in message it prompts nothing; after a stated usage-limit reset it prompts once (never with \"set to continue automatically\"), and tells the operator once when the session is still stopped `limit_recheck_minutes` (15) later. Every reply ends with `outcome:`, the word to test (the prose is for people): `woke` or `nudged` when the prompt was typed, `cooldown` when another nudge typed it moments ago or is typing it now (one nudge at a time holds the marker), `refused` for any other reason not to (lock, mid-turn, blocked, asleep, quiet, a limit), `cannot` (exit 1) when the runtime failed, `dry-run`.",
      },
      {
        usage: "sleep tick [--dry-run]",
        summary:
          "The sleep timer's tick (only with `sleep` set; a no-op while awake). Going down: types `/compact` once the session is idle. Asleep: wakes it with `<loop.prompt> (woken: <reason>)` on an operator message (a typed prompt; a slash command such as a hand-typed `/compact`, and the timer's own keystrokes, are not one), a wake-file line, the due time, `max_minutes`, or a `check --peek` exit of 10 or 20. A wake no `cycle begin` answers within `watchdog_minutes` is told once through `escalate.d/`. Exit 1 when the runtime or the operator could not be reached.",
      },
      {
        usage: "infra install|uninstall|status [--dry-run]",
        summary: "Render the watchdog and nudge timers, one unit per `monitor.d/` script, and with `sleep` set the sleep timer, from `opsbot.json`, each service with `host.path_prepend` then the bot user's login `PATH` (`bash -l` plus what `~/.bashrc` exports above its interactive guard), whichever shell runs it. Before writing it checks every command the units need (shebang interpreters, `requires:` lines, `git`, `herdr`, the shim's `node`) and refuses (exit 1, nothing written) only when one the installed units or this shell can find would not resolve at all, naming the directory and the fix (for a version manager such as asdf, its `shims` directory, never a versioned install); one that resolves to another file is a `changed` note (`now …, was …`), and a system copy in place of a managed install a loud `DOWNGRADE` warning, neither a refusal; `--dry-run` prints the same check. `status` names stale units, a service whose `PATH` differs (`path-differs`, with the directories install would add and drop), a `commands` field, and recommends `install` only when it would not refuse; also the sleep state, an `escalate` warning when `opsbot.d/escalate.d/` holds no script, and a `runtime` line: whether the runtime adapter (herdr, the only one) finds the bot's session, or that the nudge cannot reach it; and a `warnings` field for each versioned install directory in `host.path_prepend` (it goes stale on the tool's next upgrade), naming the shims directory to use instead.",
      },
    ],
  },
  {
    group: "Setup",
    commands: [
      {
        usage: "init [--name <bot>] [--surface slack|whatsapp|google-chat|discord|none] [--dry-run]",
        summary:
          "Scaffold a bot in this checkout, empty or not: a minimal `opsbot.json` (`name` from `--name` or the directory, the host's time zone, a dispatcher on the schedule monitor, herdr, `repo_sync: sync`), the rule-card stub at the path it names, the two-line `bin/start`, `CLAUDE.md` with the \"Routine operations\", \"What is in your context\" and \"Skills and specs\" sections, and a `.claude/settings.json` allowing the core's command (and with `--surface slack`, `whatsapp` or `discord` its guarded `post`). Never overwrites a file: each that exists is listed under `skipped` (with an existing `opsbot.json`, its names and `rule_card` are used). Prints the next steps, every file and command by its full path, among them the GitHub skill's `install`, so the bot hears its own repository. `--dry-run` writes nothing. Exit 2 outside a git checkout, or on a bad name or surface.",
      },
      {
        usage: "hook install|uninstall|status [--scope project|global] [--dir PATH]",
        summary: "Register the SessionStart (`cold-start --write`) and PreToolUse (`gate check`) hooks in a settings file; project scope by default. Optional: without it `start` passes both. `status` lists all five hooks, where each comes from (this file, another settings file, or `start`), and whether this session has them.",
      },
      { usage: "ask-check [--hook] [--transcript PATH]", summary: "With `console.ask_check` set: a question or an offer to the operator in the last reply, with no open ask in `console.ask_check.sheet` named in its paragraph. As the Stop hook `start` passes (`--hook`, hook JSON on stdin) it blocks the stop once with what to do; it lets through (and records in the kit ledger `console-asks`) a stop already held, a sentence flagged the turn before, or a bot with no ask sheet, and never blocks a turn a person typed in. Without `--hook` it prints the flagged sentences, exit 1 when any. Its own errors are one line on stderr, exit 0." },
      { usage: "hooks list [--point P]", summary: "Every script that will run at each lifecycle point, in order, with its source." },
      { usage: "settings validate [--head]", summary: "Refuse a missing `opsbot.json` (naming `init`); a `rule_card` that names a file `HEAD` does not have (without `--head`, one only in the working tree is a note: commit it), naming `init`; an `opsbot.json` with an unknown key, a missing required key, a cadence over the cap, or a `memory.dir` or `routines` directory outside the repo; a `.claude/settings.json` that sets `autoMemoryEnabled`, `idleCompaction` to anything but `false`, or an `autoMemoryDirectory` other than `memory.dir` (the same directory, relative or absolute, is accepted, so a session `start` did not launch shares the bot's memory); any invalid routine definition; and a `record.recall` entry with an unknown key, an `at` other than `cold-start`, `cycle-end` or `item`, a filter that is not gitsheets-axi clauses, a sheet missing from `.gitsheets/`, or a query that fails; and a log branch (`log.branch`, default `opsbot/log`) that names the branch checked out, or no `gitsheets-axi` 2.15.0 or later to write it; `log.ledgers` or `log.state` that is not names with lists of field names; `repo_sync` other than `pull`, `sync`, `push` or `never`, and `repo_sync_paths` that is not a list of repo-relative path prefixes, or that is or holds `bin/`, `.github/`, `.claude` itself or a settings file (`.claude/CLAUDE.md` and `.claude/skills` are allowed); `repo_sync_fast: true` with `repo_sync: never`; `repo_sync_theirs_paths` without `repo_sync: sync`, or with a prefix not under `repo_sync_paths` (as set or as derived); and, naming `log migrate`, every setting only the old log files needed (the list of files each cycle committed, `routines.runs_dir`, and `repo_sync` `pull-on-clean` or `never-pull`); and a `references.repos` tag that is not capital letters and digits, a repository that is not `owner/repo`, or a repository named twice; and no `agent-recall-axi` on this `PATH`, which `start` refuses without. A valid file with an explicit `loop.prompt` that differs from the standard prompt the kit would build gets a `notes` line saying so (not a refusal). An entry of `host.path_prepend` that is a version manager's versioned install directory gets a `warnings` line naming the shims directory to use instead (not a refusal). `opsbot-github` installed without `opsbot.d/heartbeat.d/20-github` gets a `warnings` line naming its `install`: the bot does not hear its own repository (not a refusal)." },
    ],
  },
];

/** The flat command reference, for --help. */
export function commandReferenceText(invocation: string): string {
  return COMMAND_GROUPS.map((g) => {
    const items = g.commands.map((c) => `  ${invocation} ${c.usage}\n      ${c.summary}`).join("\n");
    return `${g.group}:\n${items}`;
  }).join("\n\n");
}

/** Per-command help: every usage line whose first word is the command. */
export function commandHelp(command: string, invocation: string): string | undefined {
  const hits: CommandRef[] = [];
  for (const g of COMMAND_GROUPS) {
    for (const c of g.commands) {
      if (c.usage.split(/[ |]/)[0] === command) hits.push(c);
    }
  }
  if (hits.length === 0) return undefined;
  return `${hits.map((c) => `usage: ${invocation} ${c.usage}\n  ${c.summary}`).join("\n\n")}\n`;
}
