# Running a bot: day two

What to do once a bot is running: updating the kit, reading its log, and what to do when
something stops. Run every command as the bot's user, from its checkout. `$core` stands for
`.agents/skills/opsbot-core/scripts/opsbot-core`; set it with
`core=.agents/skills/opsbot-core/scripts/opsbot-core`.

For a failure you can name, go straight to [troubleshooting.md](troubleshooting.md).

## Updating the kit

A bot runs a released kit and moves to the next release on purpose.

1. **Read the release notes** on the [releases page](https://github.com/JarvusInnovations/opsbots/releases),
   for every release between yours and the new one. Some are marked **Breaking** and say what
   to do first. Your current version is the `ref` (or the `commit`) in `skills-lock.json`.
2. **Install the new release for every skill you have**, named by its tag, in one command:

   ```bash
   npx skills add JarvusInnovations/opsbots#v0.27.0 -s opsbot-core -s opsbot-host -s opsbot-github -s opsbot-slack -y
   ```

   `skills-lock.json` then records `"ref": "v0.27.0"` for each. Include `opsbot-github` even if
   the bot did not have it: it is part of every bot's install now (next step).
3. **Refresh the scripts the skills copied into `opsbot.d/`.** Those are copies, so an update
   does not change them. Each channel skill's `status` compares them with the new templates:

   ```
   differs  escalate.d/10-slack-dm     differs from the template
                                       fix: opsbot-slack install --force   (after keeping any change you meant)
   ```

   Keep any change you made on purpose, then run `install --force` for that skill. A
   `bin/merge-pr` installed from the GitHub skill is deprecated: move to `opsbot-github merge`
   (below) rather than refresh it.

   **The bot's own repository.** From the release that made `opsbot-github` standard, every
   bot hears its own repository with no setting. After updating, run the GitHub skill's
   install once, even on a bot that never had GitHub set up:

   ```bash
   .agents/skills/opsbot-github/scripts/opsbot-github install    # --force where status said differs
   .agents/skills/opsbot-github/scripts/opsbot-github status
   ```

   What changes: new check items for the repository `origin` names (pull requests and issues
   opened, closed, merged and reopened; comments, reviews and review requests; the default
   branch failing its checks), and the watcher wakes the loop for them within a minute. The
   bot's own comments, pushes and merges are no longer reported back to it, nor do they wake it.
   If `gh` is signed in as a person rather than an account of the bot's own, set
   `streams.github.operator` to that login first, so that person's actions are kept
   (`status`'s `account` row says which the kit took it for). To turn the own repository off,
   set `streams.github.own_repo` to `false`. `settings validate` warns while the skill is
   installed and its input is not.
4. **Bring your `CLAUDE.md` up to the templates.** It is your own, so an update never edits it.
   `$core init --dry-run` writes nothing and names each section your `CLAUDE.md` lacks, with the
   template to paste from `.agents/skills/opsbot-core/templates/claude/`. The section *What is in
   your context, and how to get back what is not* (`context.md`) came with the pack's "Look
   before you ask" section: paste it after *Routine operations*. The same release made
   `agent-recall-axi` required, and `start` refuses without it: when `opsbot-host status` marks
   it missing, run the host bootstrap before you restart.
5. **Check and commit on a branch, then merge by pull request:** `$core settings validate`, then
   commit `.agents/`, `.claude/`, `skills-lock.json`, `opsbot.d/` and `CLAUDE.md` on a branch and
   open a pull request. The bot merges it itself with `opsbot-github merge`, which lands a change
   to the kit's scripts only when it is exactly the release the lock names; the repo sync never
   pushes that commit straight to the default branch. A pull request that also touches `bin/`,
   `.github/` or `.claude/settings.json` waits for a person.
6. **Re-render the units** (`$core infra install`) and restart the session in its herdr pane
   with `$core start --continue`, so it carries the new hooks and settings. If `infra status`
   prints a `warnings` line about a versioned directory in `host.path_prepend` (such as
   `~/.asdf/installs/nodejs/<version>/bin`, which older kits' refusals suggested), replace it
   with the shims directory the warning names, or remove it on a bootstrapped host, before you
   install: the next Node upgrade deletes the versioned one.
7. Watch the next few cycles: `$core log tail`.

To try an unreleased fix, use `#develop` in place of the tag, and go back to a tag once it is
released.

## Reading the log

The loop's log is on the branch `opsbot/log`, never checked out. Read it with the core:

```bash
$core log tail                         # the last 10 cycles; --n 50 for more
$core log read cycles --since 2026-12-11T00:00:00Z
$core log read outages
$core log read posts/slack             # every post attempt: class, screen verdict, a hash of the text
$core outage list
```

Each cycle line has an outcome: `nothing-new`, `new`, `degraded`, `finished`, `outage` or
`outage-end`. A run of quiet cycles is one commit whose trailers carry the watermark, so it adds
no lines.

The listeners log to the journal:

```bash
journalctl --user -u opsbot-mybot-monitor-10-slack-listener
```

Each wake there says how the session was woken: `woken by monitor` (the session woke itself),
`nudged after <n>s` (the listener had to type the prompt), or `gave up`. Frequent nudges mean
the session is not arming its own watch: restart it with `start --continue`.

## When the loop stops

The watchdog tells you once, through `opsbot.d/escalate.d/`, when no cycle has logged for
`liveness.watchdog_minutes` (60). The nudge tries first: every 10 minutes it types the loop
prompt into an idle session that has been quiet for `nudge_minutes`.

What the watchdog counts as alive, so it does not page you for a bot that is working:

- **After a sleep.** Silence counts from the wake, not from the last cycle before the sleep, so
  the bot gets the full 60 minutes after it wakes. Time asleep is never recorded as an outage.
- **A cycle in progress.** A cycle that holds the checkout is alive (`alive · a cycle holds the
  checkout since …`). A hold whose process is gone, or older than `lock_max_minutes`, is not.
- **A long turn.** A session that is mid-turn (on your own long request, say) is alive up to
  `liveness.working_minutes` (180). Past that the watchdog says `working · working for N
  minutes without a cycle` and sends you one note, marked `OPSBOT_ESCALATE_LEVEL=note` for
  the escalation scripts, not a page. No outage is recorded. If the turn ends and still no
  cycle runs, the next watchdog run pages as for a stop.

A page (`OPSBOT_ESCALATE_LEVEL=urgent`) records a `stopped` outage from the start of the
silence: after a wake, from the wake.

1. `$core` shows the last cycle, the lock and the next wake.
2. `$core nudge --dry-run` says what the nudge would do and why (`outcome: refused`,
   `cannot`…).
3. Look at the session in herdr (`herdr`, then its pane). Common causes: the session ended, it
   waits on a permission prompt, Claude Code hit a usage limit, or herdr restarted.
4. Restart it in its pane: `$core start --continue`. It resumes the session that last ran a
   cycle, reads its pack, and carries on.
5. Record a known cause the watchdog did not name, if you want it in the log:
   `$core outage record plan-limit --note "usage limit until 3 p.m."` (or `sign-in`).

### Usage limits, spend limits and sign-ins

When the loop stops, the watchdog reads the last lines of the session's screen. If they show a
usage limit, a spend limit or an expired sign-in, the page says so, quotes the line, and says
what to do. You get one page per stop, and a second only if the cause changes (a usage limit
followed by an expired sign-in, say). The outage is recorded as `plan-limit` (both limits) or
`sign-in`, so `$core log read outages` can be counted by cause. `infra status`'s `runtime`
line shows the same cause while it is on the screen.

| The page says | What it means | What to do |
| --- | --- | --- |
| *stopped at a usage limit … The limit resets \<time\>* | The session's usage limit ran out. The reset is in the bot's timezone; a day with no time means the screen gave only the day | Wait. After the reset the nudge types the loop prompt once, with no page. If the session is still stopped 15 minutes later (`liveness.limit_recheck_minutes`), the nudge tells you once |
| *… and the session is set to continue automatically then* | Claude Code will continue on its own at the reset | Wait. The nudge types nothing; 15 minutes after the reset it tells you once if no cycle ran |
| *The screen states no reset time* | The message gave no time the kit could read | `/usage` in the bot's pane shows it. Type the loop prompt after the reset, or run `$core nudge --now` |
| *stopped at a spend limit* | A monthly spend limit was reached (the organization's, or the account's own) | Raise the limit (an organization's is raised by its admin), then type the loop prompt in the pane or run `$core nudge --now` |
| *needs a new sign-in* | The session's sign-in expired or was refused | Run `/login` in the bot's pane, signed in to the organization the bot runs under, then `$core nudge --now` |
| *is signed in to a different organization* | Someone signed in to another organization in the bot's session or on its account | Run `/login` and sign in to the bot's own organization. The thinking the session wrote before the switch cannot be used under the other sign-in; it is not deleted, and returns when you sign back in |
| *is still stopped after its usage limit reset* (from the nudge) | The nudge prompted after the reset and no cycle ran, or the session sits at a dialog it cannot type into | Look at the pane: answer the dialog, check `/usage`, then type the loop prompt or run `$core nudge --now` |
| *did not continue automatically after its usage limit reset* (from the nudge) | The automatic continue did not run, or something refused it | See the prompt hook below; then type the loop prompt or run `$core nudge --now` |

Three things to know:

- **Bots on one sign-in share one quota.** Every session signed in to the same account draws
  on the same usage limit, so bots that share a sign-in stop together, and each one's watchdog
  pages you. If one bot's work matters more, give it a sign-in of its own.
- **A prompt hook can block the continue.** A user-level `UserPromptSubmit` hook (in
  `~/.claude/settings.json`) that refuses or holds prompts after the prompt cache has gone cold
  also catches the automatic continue after a reset, and the nudge's loop prompt, since both
  arrive after a long idle. Let the bot's own prompts through: skip the hook when the
  environment has `OPSBOT_KIT_HOOKS=on` (the kit sets it in every session `start` launches), or
  when the prompt is the bot's loop prompt (it contains `cycle begin`).
- **Signing in to another organization discards the session's thinking.** Claude Code cannot
  use thinking written under one organization after a sign-in to another. The session goes on,
  slower and with less context. Sign the bot's session in to its own organization only.

## After the host reboots

The kit's units are systemd user units, and lingering starts them at boot with nobody logged
in: the listeners, the watchdog and the nudge come back on their own. herdr's server does not:
the kit has no boot-time unit for it, so after a reboot there is no session for the nudge to
type into. The nudge then finds no session (`infra status` prints the `runtime` line saying so),
and the watchdog pages "stopped" once no cycle has logged for 60 minutes.

To bring it back, start herdr's server as the bot and resume the session in a pane with
`bin/start --continue` ([starting the session in herdr](agent-bootstrap.md#starting-the-session-in-herdr)),
or from your own terminal: `sudo -u mybot -i herdr`, then `cd ~/mybot && bin/start --continue`.
Then check that a cycle runs.

## When a check is degraded

`cycle begin` exits 20 and names each failed input with its reason. It never reports "nothing
new" over an input it could not read. Each failed input carries `tell`: the bot says so in your
channel only on `yes`, once the input has failed `check.tell_after` checks in a row (2 by
default). A single failed read, usually a timeout, is logged and read again at the next check,
which is soon, since a degraded check never sleeps. Failures of the core's own (the log cannot
be written, no stream is installed) are told at once. Set `"check": {"tell_after": 1}` in
`opsbot.json` to hear about every failure.

1. Read the reason. A channel's reason usually names its fix (`is the listener running?`).
2. Run that skill's `status` (`opsbot-slack status`, `opsbot-google status --source gmail`, …)
   and do what each failing row prints.
3. `$core check --peek` runs every input again without recording anything, to confirm the fix.

## When a lock is stuck

Only one cycle writes at a time. `cycle begin` refuses while another holds the checkout and
prints `wait · <who> · next <seconds>`, exit 30. A lock is taken over on its own when its
process is dead or it is older than `lock_max_minutes`.

```bash
$core lock status               # who holds it: pid, session, since when
$core lock release              # refuses a lock another live process holds
$core lock release --abandon    # releases it anyway: only once you know that process is not a cycle
```

A rebase, merge or `index.lock` in the checkout also holds it. Finish or abort the git
operation (`git rebase --abort`, `git merge --abort`) and the next cycle runs.

A `cycle.d/begin/` script that hangs holds every cycle. While you fix it, run the cycle
without it: `$core cycle begin --skip-hook <name>`. The skip is said and logged.

## When the disk fills

A full disk shows as listener `write` problems, failed inputs and failed commits.

- **Scratch.** The bot writes throwaway files under `.scratch/` in its checkout. Clear finished
  folders; leave `.scratch/opsbot-core/` alone.
- **Worktrees.** `$core worktrees` lists the pool, stray worktrees, temporary clones and stray
  processes. `$core worktrees --prune` removes the strays that are safe to remove; it never
  stops a process. `$core worktree return <path>` gives a leased worktree back.
- **A data disk.** Put the worktree root there: set `"host": {"worktrees": {"root":
  "/mnt/data/mybot"}}` in `opsbot.json`, have root run
  `sudo install -d -o mybot -g mybot -m 700 /mnt/data/mybot`, then
  `.agents/skills/opsbot-host/scripts/opsbot-host worktrees install` and `$core start
  --continue`. `opsbot-host status` shows the root's filesystem and free space.
- **The browser.** `.agents/skills/opsbot-host/scripts/opsbot-host browser session prune` lists
  caches Chrome rebuilds; add `--apply` (with Chrome stopped) to remove them. It never touches
  logins or cookies.

## Compaction and cold start

A session's context is summarized when it passes the compaction window (`loop.autocompact`, or
the mode's default: 750k for a strategist, 300k for a dispatcher). After that, and after every
start, resume or `/clear`, the bot must read `.scratch/opsbot-core/reground.md` whole before any
other tool. The pack holds the rule card, the kit's house rules, what the bot owes (from
`opsbot.d/wake.d/` and the record's recalls) and its last 48 hours.

- To see what the bot will read: `$core cold-start`.
- Idle compaction is off: `start` turns it off, since a bot idles between cycles by design.
- What the bot must still know after a compaction belongs in a record with a recall, never only
  in the session. `$core record status` shows each sheet and whether anything recalls it.
- If a cycle prints a `session` field, the running session was launched some other way and
  lacks a setting (a model, a window, a hook). Restart it with `$core start --continue`.

## Moving to another host

The repo carries the bot's program, its record and its log, so a new host needs the repo and
the sign-ins.

1. On the old host: stop the session, then `$core infra uninstall` so the listeners and timers
   stop. The log branch is pushed at every `cycle end`; only the current hour's run of quiet
   cycles may exist on the old host alone.
2. On the new host: make the bot's user, run the bootstrap, and sign in again (`claude`, `gh`,
   each channel's tokens and sign-ins; the token files in `~/.config/<bot>/` do not travel in
   the repo). If the bot's repo has a file listing what lives outside it (the agent-led setup
   suggests `protocols/host.md`), work down that list.
3. Clone the repo, run `$core settings validate --head`, `$core infra install` (a host the
   bootstrap set up needs no `host.path_prepend`), and start the
   session with `$core start`. A new host has no session to resume, so the bot starts cold and
   regrounds from its pack.

Never run the same bot on two hosts at once. Only one checkout may write a bot's log: a refused
push of `opsbot/log` means another host is running it, and the check reports that as a failure.
A clone you keep for reading (a person's checkout of the bot's repo) should say so:
`git config opsbot.writer false`. `start` refuses to run there.

## Security checklist

- [ ] The bot runs as its own Linux user, with lingering on.
- [ ] Every token and key is in a file under `~/.config/<bot>/`, mode 600, owned by the bot's
      user, and outside the repo: the Slack app-level token, the Google listener grant, the
      screen's API key, the VNC password.
- [ ] Nothing secret is in the repo, `opsbot.json`, `.claude/settings.json`, a chat, an issue or
      a commit message.
- [ ] The bot has its own chat account or app (Slack bot user, WhatsApp number, Google Chat
      account or Discord application), GitHub account and Claude Code sign-in.
      `opsbot-slack status` shows `identity` as `ok`.
- [ ] Any of the operator's own accounts the bot is signed in to (`gws-axi auth accounts`) is
      one the operator chose, and the rule card says what the bot may do there.
- [ ] The screen, if used, has an API key of the bot's own, never a person's Claude Code login.
- [ ] `.claude/settings.json` allow rules each name one script or command. A person reviews
      every change to it and to `bin/`.
- [ ] The `docker` group is given only to a bot that must run containers.
- [ ] VNC listens on the Tailscale address only (`desktop install` refuses anything wider).
- [ ] The bot's repo is private. Issues and pull requests on this public kit carry no names,
      ids, hosts or numbers from your deployment.

## Merging the bot's own pull requests

`opsbot-github merge` is the one way a bot merges its own pull requests. It ships in the kit, so
every bot runs the same guard, and a change to the guard reaches every bot as a kit update.

- `opsbot-github merge <pr> --dry-run` prints every check and the head to pass; `--head <sha>`
  merges, as a merge commit, only at that head. The bot types it from its checkout root as
  `.agents/skills/opsbot-github/scripts/opsbot-github merge …`, the form the allow rule matches,
  and every command it prints is in that form.
- `merge.required_checks` in `opsbot.json` names checks that must be present and pass by name
  (`{"*": ["test"]}`, or per repository). It is part of `merge`, so only a person changes it;
  use it, not a hook, for a test job the bot must never merge without.
- It always refuses `bin/`, `.github/`, `.claude/settings.json` and `.claude/settings.local.json`;
  the kit's scripts and `skills-lock.json` unless the pull request is exactly a kit release; a
  change to `merge` in `opsbot.json`; and release pull requests.
- Exit 3 means its own install failed its check: reinstall the release by its tag
  (`npx skills add JarvusInnovations/opsbots#vX.Y.Z ...`) and land that by pull request.

**Moving a bot to it**, once per bot, in one pull request a person merges: install the kit by
its release tag; add `Bash(.agents/skills/opsbot-github/scripts/opsbot-github merge *)` to the
allow rules in `.claude/settings.json`; set `merge` in `opsbot.json` if the bot merges in other
repos, for other authors, must ignore a check or must require one by name; delete `bin/merge-pr` (or its own merge script)
and its allow rule; and change the rule card and `CLAUDE.md`'s *Routine operations* to name the
command. The opsbot-github README has the details.
