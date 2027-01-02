# Troubleshooting

Failures seen in running bots, what you see, and the command that fixes it. Run every command
as the bot's user, from its checkout. `$core` stands for
`.agents/skills/opsbot-core/scripts/opsbot-core`; a skill's command is
`.agents/skills/<skill>/scripts/<skill>`.

Start with the status commands. Each prints one row per piece and the fix beside every row
that is not `ok`:

```bash
$core                                                  # last cycle, lock, next wake, failed inputs
$core infra status                                     # the systemd units
$core hook status                                      # the session's hooks
.agents/skills/opsbot-host/scripts/opsbot-host status  # the bot's Linux user
.agents/skills/opsbot-slack/scripts/opsbot-slack status
```

## The loop

| What you see | Why | Fix |
| --- | --- | --- |
| `cycle begin` exits 20: `no heartbeat scripts are installed, so no stream can be read` | The bot has no input yet | Install a channel (`opsbot-slack install`) or add a script to `opsbot.d/heartbeat.d/` |
| `cycle begin` exits 10, and the terminal marks it as an error | The check found new items | Nothing to fix: 0 is nothing new, 10 is new items, 20 is degraded |
| `infra status` prints `escalate: no script in opsbot.d/escalate.d/` | No channel that can reach you is installed (GitHub and Google have no escalation script), so the watchdog cannot tell anyone the loop stopped | Install Slack or WhatsApp (each adds one), or add your own executable to `opsbot.d/escalate.d/`: it gets the message on stdin |
| `infra status` shows a unit as `path-differs` and recommends `infra install` | The unit was written with another `PATH`: by an older kit, which copied the shell's, or before the bot user's login files changed. Its `path` column lists what the install adds (`+`) and drops (`-`); nothing the units need would be lost | `$core infra install` |
| `infra status` says the units differ but `infra install` would refuse, or `infra install` exits 1 with `PATH_LOSS` | A command the units need (`node`, a CLI a hook names on its `requires:` line) resolves now, in the installed units or in your shell, and would not resolve at all on the rendered `PATH` (`host.path_prepend`, then the bot user's login `PATH`). A command that still resolves, to another file, is a note, never this refusal. Usually a version manager (asdf, nvm, pyenv) whose installer put its `PATH` line at the end of `~/.bashrc`, below the interactive guard (`case $- in ... return`), which non-interactive shells and systemd never read. Nothing was written: the units in place keep running | Move that line above the guard: `grep -n 'PATH\|case \$- in' ~/.bashrc` shows both; then `$core infra status`. Where the shell files cannot change, list the directories in `host.path_prepend` in `opsbot.json` (`"host": {"path_prepend": ["~/.asdf/shims"]}`), commit, and rerun. Name the stable directory the refusal names (`~/.asdf/shims`), never a versioned one under `installs/`. If the refusal says `run asdf reshim`, a tool was installed with `npm -g` and has no shim yet: run it as the bot user first. Check what a unit would see with `env -i HOME=$HOME bash -lc 'command -v node'` |
| `infra install --dry-run` or `infra status` warns `DOWNGRADE <command>` | The rendered `PATH` finds the command only as a system copy (such as `/usr/bin/node`) where your shell or the installed units have a managed one (a version manager's). The install goes ahead, but the units may run an older version | Put the directory the warning names (for asdf, `~/.asdf/shims`) on the units' `PATH`: above the interactive guard in `~/.bashrc`, or in `host.path_prepend`; then `$core infra install` again |
| `settings validate` or `infra status` warns that `host.path_prepend` has a versioned install directory | An entry such as `~/.asdf/installs/nodejs/22.12.0/bin` pins the units to one version of the tool; asdf deletes it at the next upgrade, and the units then lose `node` and every CLI installed under it. Kits through v0.34.0 suggested such a directory when the core itself ran under asdf's `node` | Replace it with the shims directory the warning names (`~/.asdf/shims`), or remove it if the bootstrap set up the host (its shims are on the login `PATH` already); commit, then `$core infra install` |
| `infra status` lists `missing: <command>` under `commands` | A command the units need is on no `PATH` it compared, so the unit that runs it will fail | Install the tool for the bot user (`opsbot-host bootstrap` installs the kit's), then `$core infra status` |
| `cycle begin` exits 30: `wait · <who> · next <s>` | Another cycle, a rebase or merge, or `index.lock` holds the checkout | Wait. If it persists: `$core lock status`; finish or abort the git operation; `$core lock release --abandon` once the holder is gone |
| `cycle begin` exits 2, naming `log migrate` | A bot from before v0.17.0 still keeps its log in files | `$core log migrate --dry-run`, then follow the core's SKILL.md, *Moving a bot to the log branch*. A bot more than one release behind updates to the release it names first |
| No cycle for an hour; the watchdog DMs you | The session ended, waits on a prompt, hit a usage limit, or herdr restarted | In its herdr pane: `$core start --continue`. `$core nudge --dry-run` says why the nudge did not wake it |
| The watchdog's page says *stopped at a usage limit*, *stopped at a spend limit*, *needs a new sign-in* or *signed in to a different organization* | The session's screen shows that message; the page quotes it | Do what the page says. The table in [operations](operations.md#usage-limits-spend-limits-and-sign-ins) explains each |
| The watchdog's page opens *The cause changed:* | The same stop now shows a different cause (a limit, then an expired sign-in) | Act on the new cause; the outage is split so each cause is counted |
| `nudge` says `nothing · usage limit, resets …` | It holds until the reset the screen stated | Nothing; after the reset it prompts once |
| `nudge` says `nothing · spend limit: …` or `nothing · sign-in needed: …` | A prompt cannot run until a person raises the limit or runs `/login` | Raise the limit, or `/login` in the pane; then `$core nudge --now` |
| Several bots stop at the same time with a usage limit | They share one sign-in, so one quota | Wait for the reset, or give a bot its own sign-in |
| The reset passed and the bot did not continue; you were told *did not continue automatically* | A user-level prompt hook refused the automatic continue or the loop prompt | Exempt the bot's prompts from the hook ([operations](operations.md#usage-limits-spend-limits-and-sign-ins)); type the loop prompt or run `$core nudge --now` |
| The watchdog names a limit the session is past | The newest matching line is still on the screen and no cycle has run since | Look at the pane; the first cycle ends the episode. Report a misread message in an issue with the screen's last lines |
| The watchdog DMs you "stopped" during setup, before the session was ever started | `infra install` turns the watchdog on with the listener; it pages once after 60 minutes without a cycle, or at its first run when none has run | Start the session in herdr. The first cycle closes the outage |
| The watchdog says `working · working for N minutes without a cycle`, and sends a note | The session has been mid-turn longer than `liveness.working_minutes` (180), usually on a long request, so nothing new is read meanwhile. It is not a stop and no outage is recorded | Look at the session in herdr. Let it finish, or interrupt it if it is stuck; raise `liveness.working_minutes` if such turns are normal for this bot |
| The watchdog paged right after a sleep ended (a kit before this fix) | It counted silence from the last cycle before the sleep | Update the kit: the watchdog now counts from the wake, and treats a held lock and a turn in progress as alive |
| `nudge` says `outcome: cannot` or `agent_not_found` | herdr is not running, or no agent has the name `runtime.agent` and none runs in the checkout | Start the session in herdr, in the checkout; `herdr agent rename <id> mybot` |
| `start` prints `runtime: not inside herdr`, or `infra status` says `the nudge cannot reach it` | The session runs outside herdr (tmux, a plain terminal), or herdr has no agent by `runtime.agent` and none in the checkout. herdr is the only runtime adapter: the session runs cycles, but a stopped loop stays stopped | Start the session in a herdr pane in the checkout: `herdr`, then `$core start --continue` |
| The listener's journal says `nudged after <n>s` for most messages | The session is not arming its own watch at the end of each cycle | Restart with `$core start --continue`; check that `loop.schedule` and the `wake` field in `cycle end` output agree |
| A cycle prints a `session` line | The session was not started by `start`: a model, window or hook differs | `$core start --continue` in the bot's pane |
| Every tool is refused: `Reground first: Read …/reground.md whole` | The read gate after a start or compaction | Normal. The bot reads the file whole, with no offset or limit, and the gate opens |
| A `hook-times` item, or cycles that stall in `cycle.d/begin/` | One begin script is slow or hangs | `$core cycle begin --skip-hook <name>` while you fix it; `$core hooks list` shows every script |
| `log push refused: the remote's opsbot/log is at …; another host may be running this bot` | Two checkouts are writing the same bot's log | Stop one: its session and `$core infra uninstall`. Mark a read-only clone with `git config opsbot.writer false` |
| `start` exits 2: `refused: agent-recall-axi is not found on …` (or `settings validate` names it) | `agent-recall-axi` is required and is not on the `PATH` named: this shell's, which the session would inherit, or the units' (`host.path_prepend`, then the bot user's login `PATH`). Without it the bot cannot read its own past sessions, so it cannot recover what a compaction or restart took | As the bot's user: `npm install -g agent-recall-axi && agent-recall-axi setup hooks --scope user --agent claude`, or `.agents/skills/opsbot-host/scripts/opsbot-host bootstrap`; open a new shell and start again. Installed but only the units' `PATH` lacks it: see the `PATH_LOSS` row above |
| `start` exits 2 on a person's clone | That checkout has `opsbot.writer` set to `false` | Run the bot from its own checkout |
| `infra status` says units `need infra install`, or are stale | `opsbot.json` or `monitor.d/` changed since the units were rendered | `$core infra install` |

## Settings

| What you see | Why | Fix |
| --- | --- | --- |
| `settings validate`: `opsbot.json at HEAD does not exist` | The file is not committed | Commit it; the bot runs the committed file |
| `record.recall[0] (work) cannot run: … Sheet 'work' isn't in the committed tree` | The sheet config is in the working tree only | Commit `.gitsheets/<sheet>.toml`, then validate again |
| Refused: no `gitsheets-axi` 2.15.0 or later | The log branch needs it | Run the bootstrap again (it upgrades an older one), or `npm install -g gitsheets-axi` |
| Refused: `idleCompaction` or `autoMemoryEnabled` in `.claude/settings.json` | The kit sets both itself | Remove those keys from `.claude/settings.json`; use `memory` in `opsbot.json` |
| `git status` shows staged changes under a sheet's folder that you did not make | `gitsheets-axi` commits records without touching the index, so the index still holds the old content | Leave them, or run `$core record refresh` to put them back now; `$core record status` counts them in its `stale` line. `cycle end` puts them back every cycle, and with `repo_sync` `pull` or `sync` so does the next full cycle. Never commit them with `git add -A` |
| A `repo-sync` item: the checkout cannot fast-forward | Uncommitted changes, a person's unpushed commit, or a diverged branch | Commit or discard the change, or push the person's commit; the item names both commits |
| A `repo-sync` item: rebasing dropped changes of yours | Another writer changed the same file under `repo_sync_theirs_paths`, and its version was kept | Read the file as it is now; make the change again on top if it still applies (`git show <commit>` has the old one) |
| `records not pushed: origin/<branch> has commits this checkout does not` | `repo_sync: push` and someone pushed to the bot's branch | Pull in the bot's checkout (`git pull --ff-only`); the next cycle pushes |

## Slack

| What you see | Why | Fix |
| --- | --- | --- |
| The check shows `gate_word: present, does not count: not from an operator` on your own message | With a `gate_word` set, every Slack item from someone who is not an operator is marked so, whatever `listen_to` lets through. You are an operator only when your user id is in `streams.slack.operators`, or in the `escalate_dm` DM. `opsbot-slack status` shows `differs operators` when neither is set (Discord: `operator_user_id` and `operators`) | Add your user id to `streams.slack.operators`, commit, and give the word again |
| Degraded: `no Slack events file at …; is the listener running?` | The listener has not started | `$core infra install`; `journalctl --user -u opsbot-<bot>-monitor-10-slack-listener` |
| `opsbot-slack status`: `app-token missing` | No app-level token file | `install -d -m 700 ~/.config/<bot> && (umask 077; cat > ~/.config/<bot>/slack-app-token)`, paste the `xapp-` token, Ctrl-D |
| The listener will not start: the token file is readable by others | It must be mode 600 | `chmod 600 ~/.config/<bot>/slack-app-token` |
| `slack-axi: signed in, but not in bot mode` | slack-axi holds a user token | `slack-axi auth login --token xoxb-...` with the Bot User OAuth Token |
| `identity differs: posts as <someone>, not bot_user` | slack-axi on this Linux user holds a person's login | Sign the bot's own token in, or set `streams.slack.config_dir` to a store of the bot's own and sign in there: `SLACK_AXI_CONFIG_DIR=<dir> slack-axi auth login --token xoxb-...` |
| `opsbot-slack post` exits 5 | The same check, at post time | As above. Never post another way |
| A post with a file fails with `missing_scope` (`opsbot-slack post --file` exits 1 with `code: SCOPE_MISSING`; `status` shows `files-write missing`) | The app was created before `files:write` was in the manifest | Add `files:write` under **OAuth & Permissions**, bot token scopes (or update the app from the current manifest), reinstall the app, and log `slack-axi` in again if Slack gives a new bot token. The bot says so and asks; it does not deliver the file somewhere else on its own |
| `opsbot-slack post --file` exits 2 with a `files` list | A file rule refused it: outside the checkout, under `.git/`, not a regular file, empty, over `attach.max_bytes`, a snippet that is not text, or on the deny list (a key, token, credentials or env file, by name or by content) | Copy the file into `.scratch/<work>/` and attach that; never send a file the deny list matched |
| `opsbot-slack post --file` exits 3: `files_external is not true` | A file the screen cannot read (a PDF, an image, a text file over `attach.screen_max_bytes`) to a channel outside the team | The bot asks you. Allow such files with `"screen": {"files_external": true}`, or deliver the file yourself |
| No 👀 on an @mention | The `app_mentions:read` scope or the `app_mention` event is missing, or the bot is not in the channel | Check the listener's journal for `app_mention` lines; update the manifest, reinstall the app; `/invite @<bot>` |
| A message in a channel thread is not heard | Nobody tagged the bot in that thread, and it has not replied there | @mention the bot in the thread once; it then hears the whole thread for 90 days. For a whole channel, add it to `watch` |
| The bot replied in a watched thread, but the follow-ups there get no 👀 | `joined_threads` is `false`, or not `true`/`false` (`status` says `differs`); or the sender is someone `listen_to` does not hear (journal: `dropped non-operator <conv> <user> reply`); or the bot's reply came before this kit version, so the listener never saw it join | Set `joined_threads` to `true` or remove it; check `listen_to`. A thread joined before the update counts once the bot replies there again |
| A thread the bot answered once keeps waking it with every reply | It is a joined thread: the people there are heard as addressed | Set `"joined_threads": false` under `streams.slack` for a bot that should only watch |
| `opsbot-slack post` exits 6 (`peer_guard`) | Six bot-to-bot turns with no person, or 20 posts to bots in an hour | A person posts in the thread; tune `peer_turns`, `peer_posts_per_hour` |
| `opsbot-slack post` exits 7 | A mention would notify nobody | Write `<@U…>` in a sentence, not in a list item, heading, table or link |
| `opsbot-slack post` exits 3 or 4 | The screen blocked the draft (3), or failed (4) | 3: rewrite without the passage, or ask the operator. 4: check the `screen-key` row in `status` |
| `status` says a script `differs from the template` | The kit was updated, or the copy was edited | Keep any change you meant, then `opsbot-slack install --force` |

## Google

| What you see | Why | Fix |
| --- | --- | --- |
| A `sign-in` problem, or `15-gmail-push` fails with it | The listener's grant expired or was revoked | `opsbot-google login --source <sources> --client <client.json>`; sign in for every source you use at once |
| A `watch` problem | The topic, or Gmail's right to publish to it | Check the publisher grant (`templates/infra/README.md` in the skill) |
| A `pull` problem | The subscription, or the bot's right to pull from it | Check the subscriber grant |
| A Meet transcript never arrives | Google sends the event only for meetings the bot's account organized | Make the bot's account the organizer; then `opsbot-google status --source meet` |
| A `chat space` row says `polled` | Google refused that space's subscription | Nothing to fix. It is checked every 20 seconds instead |
| No Chat reaction lands | The grant lacks the reaction permission, or the wake entry does not name the bot's reader | `opsbot-google status --source chat`; sign in again with the row's command |
| `10-gmail-inbox` fails | gws-axi is not signed in, or hit a quota | `gws-axi auth` for that account |
| A `resync` line | Google dropped the cursor | The inbox reader reads back further once; nothing else to do |
| A `write` problem | The disk is full | Free disk space ([operations.md](operations.md#when-the-disk-fills)) |
| `mail-send` says `no streams.gmail.send` | Sending is not set up | Add the block it prints, with `mail-sends` in `log.ledgers`, by a pull request you merge |
| `mail-send` says `not in streams.gmail.send.allow` | The address is not allowed, or has a name, brackets or a `+tag` | Send to an allowed address, or add it to `allow` yourself; the bot cannot |
| `mail-send` says `no send token` or `not <mailbox>'s` | The send-only grant is missing, or was minted for another account | `opsbot-google mail-login --client <client.json>`, signed in as the mailbox |
| `mail-send` says `waits for the operator's gate word` | The kind is not marked unasked, or the same mail already went to that person | Type the gate word for that send if you want it sent |
| `mail-send` exits 3, `SENT, NOT LOGGED` | The mail went out; its record did not | Do not resend. Append the printed record with `opsbot-core log append mail-sends` |
| `mail-send` says Gmail `may or may not have taken it` | The connection failed during the send | Look in the mailbox's Sent mail before trying again |

## GitHub

| What you see | Why | Fix |
| --- | --- | --- |
| Input degraded: `not found` | The bot's account cannot see that repo | Give the bot's GitHub account read access, or remove the repo from `streams.github.repos` |
| Input degraded: `more than 10 pages` | The window is too large, usually the first check after a long outage | Narrow the scope in `streams.github` (`repos`, `org`, `involves`); see the skill's SKILL.md, *When something is wrong* |
| Comments arrive only at full checks | The watcher is down, or its wake file is missing from `wake.files` | `opsbot-github status` names which; `$core infra install` |
| The bot does not hear its own repository | The GitHub input is not installed (`settings validate` warns), `origin` is not a GitHub URL (an ssh host alias counts as not), or `streams.github.own_repo` is `false` | `opsbot-github status`, the `own-repo` row; `opsbot-github install` |
| A person's merges or comments on the bot's repo never reach it | `gh` is signed in as that person and the kit took the account for the bot's own | Set `streams.github.operator` to that login; `opsbot-github status`'s `account` row then says shared |
| `gh-version` differs; the watcher or the merge fails on a host | An old system `gh` (`/usr/bin/gh`) comes first on `PATH` | The row's fix: install a current one with asdf and put its shims first |
| `bin/merge-pr` refuses | The pull request touches a guarded path, its checks are not green, or its head moved | A person merges it, or the bot fixes the cause. `--dry-run` prints every check |
| `opsbot-github merge` refuses (exit 2) | The pull request touches `bin/`, `.github/` or a settings file, changes the kit's scripts without being exactly a release, changes `merge` in `opsbot.json`, is a release, its checks are not green, or its head moved | A person merges it, or the bot splits it or fixes the cause. `--dry-run` prints every check |
| `opsbot-github merge` refuses with `required-checks` | A check named in `merge.required_checks` for that repository is missing, pending, or did not succeed on the head (a skipped run does not count). Names match exactly, case included | Wait for the check, or fix it. If the name is wrong (a matrix job's name carries its values, a renamed job), a person fixes `merge.required_checks`; the bot cannot |
| The bot's permission prompt stops on a merge it was allowed | It typed the command by `~/…` or an absolute path, which the allow rule `Bash(.agents/skills/opsbot-github/scripts/opsbot-github merge *)` does not match | Type it from the checkout root as `.agents/skills/opsbot-github/scripts/opsbot-github merge …`; in releases after v0.29.0, every command it prints is in that form |
| `opsbot-github merge` exits 3 | Its own install is not a release by tag, differs from the default branch at origin, or its scripts are not that release's bytes | Reinstall the release by its tag (`npx skills add JarvusInnovations/opsbots#vX.Y.Z ...`), commit on a branch, and merge that by pull request; never edit the kit's scripts |
| `records not pushed: … unless it is a kit release` | The bot committed a kit update (or an edit to the kit's scripts) straight to its branch | Move the commit to a branch and open a pull request; `opsbot-github merge` lands it if it is exactly a release |

## WhatsApp

| What you see | Why | Fix |
| --- | --- | --- |
| Post refused `NOT_CONNECTED` | The phone link is down | `whatsapp-axi doctor --account <account>` |
| The linked device was logged out | The bot's phone was offline for about two weeks | Relink: `whatsapp-axi auth link --phone <number> --account <account>`; keep the phone online |
| `FIRST_CONTACT` | The bot never starts a chat with someone new | The person writes to the bot first |
| `mark failed: <reason>` in the waker's journal | The blue ticks could not be sent | The waker retries three times; nothing to do unless it repeats |

## Discord

Not yet seen in a running bot: the Discord skill has only run against the kit's stand-in. These
are the failures it is built to report; the full table is in the
[Discord guide](surfaces/discord.md#when-it-does-not-work).

| What you see | Why | Fix |
| --- | --- | --- |
| Degraded: `no Discord events file at …; is the listener running?` | The listener has not started | `$core infra install`; `journalctl --user -u opsbot-<bot>-monitor-10-discord-listener` |
| `opsbot-discord status`: `gateway differs parked … 4014` | The Message Content intent is off | Developer Portal, the application's **Bot** page: switch it on; restart the listener |
| `gateway differs parked … 4004` | The token is wrong or was reset | Write the new token to the token file; the parked listener tries again |
| `opsbot-discord post` exits 5 | The token file holds a person's token, or another bot's | Use this bot's token; a bot never posts from a person's account |
| `opsbot-discord post` exits 7 | A typed `@name`, `@everyone`, `@here` or a role | Write a person as `<@id>`; allow the rest in `allow_mentions` |

## The host

| What you see | Why | Fix |
| --- | --- | --- |
| The bot's browser call fails to attach | The browser bridge lost its target | `opsbot-host browser session restart`, then retry once |
| A site's sign-in is gone | The profile's session expired | A person signs in again over VNC; the bot never types credentials |
| `docker` rows say the group is in place but not in this session | Group membership is read at login | `sudo systemctl restart user@<uid>.service`, or reboot |
| `desktop install` refuses | The host has no Tailscale address | Join the host to the tailnet; until then the browser runs headless |
| `opsbot-host status` says "N of M to fix" on a bot with no desktop, browser or worktree pool | Those rows have no off setting | Nothing to fix for a piece chosen off: it shows `missing`. A `differs` row needs its fix. [Capabilities](capabilities.md#the-host-opsbot-host) lists the optional rows |
| The root disk is full | Worktrees and scratch on `/` | [operations.md](operations.md#when-the-disk-fills) |
