---
name: opsbot-host
description: >-
  Set up and check the Linux user an ops bot runs as: what is installed and what is missing
  (lingering, node, Claude Code, herdr, the AXI tools), the virtual desktop with VNC bound to
  the tailnet, and the headless browser bridge with its port, MCP path and DISPLAY in every
  place they must be (repo settings, environment.d, .bashrc). Use when standing up a new bot's
  host user, moving a bot to another machine, when a bot's browser or desktop will not start, to check, start, stop or prune the bot's one
  signed-in browser (`browser session`),
  when `chrome-devtools-axi` reaches the wrong browser, or when asked what a bot's host is
  missing. Also use to bring up any fresh Linux user or VM for agent work (asdf, node, the
  GitHub CLI, the AXI tools, Claude Code, herdr) with one script and no root. Triggers: "set up
  the bot's user", "bootstrap the host", "set up a fresh VM", "new dev box", "install the
  tools on this machine", "VNC for the bot", "headed browser for the bot", "host status",
  "browser session", "start the browser", "the one browser", "opsbot-host".
---

# opsbot-host

The floor under the loop. `opsbot-core` runs the bot's cycles; this skill makes sure the Linux
user it runs as has everything the cycles reach for, and says plainly what is missing.

Run it **as the bot's user, from the bot's repo checkout** (`sudo -u <bot> -i`, then `cd` to
the checkout). The repo's `opsbot.json` names the bot and may pin its numbers under `host`.

## Before it runs: root's steps

The CLI never needs root. These steps come first, run once by someone with sudo:

```sh
sudo useradd --create-home --shell /bin/bash <bot>
sudo loginctl enable-linger <bot>          # user services and timers run while logged out
echo '<operator> ALL=(<bot>) NOPASSWD: ALL' | sudo tee /etc/sudoers.d/<bot>-operator
sudo usermod -aG docker <bot>              # only where Docker is installed and host.docker is not false
sudo install -d -o <bot> -g <bot> -m 700 /mnt/data/<bot>   # only for a worktree root on a data disk
```

**The docker group is root on the host.** Anyone in it can start a container that mounts `/`
and change anything as root. Give it to a bot's own user on purpose, so the bot can build and
test in containers, and never to a user that does not need it. Set `"host": {"docker": false}`
on a host where the bot must not have it; `status` then drops the docker rows. Group membership
is read at login: the bot's running session, and the user manager of a lingering user, keep
their old groups until they start again (`sudo systemctl restart user@<uid>.service` stops and
restarts the bot's user services; a reboot also works). `status` says when the group is in
place but this session does not have it yet.

The desktop also needs the packages: `sudo apt install xvfb openbox x11vnc`. The browser
needs a Chrome or Chromium on `PATH`; `status` has a row for it. On Ubuntu the `chromium`
package is a snap that a service user cannot run reliably, so install Google Chrome's own
package:

```sh
curl -fsSLo /tmp/chrome.deb https://dl.google.com/linux/direct/google-chrome-stable_current_amd64.deb
sudo apt install -y /tmp/chrome.deb && rm /tmp/chrome.deb
```

Logging the bot
into its accounts (Claude, Google, Slack, GitHub) is the operator's, by hand: those are the
bot's credentials, and no command here touches them. So is signing it in to the operator's own
Google account, with the operator's grant
([docs/google-account.md](../../docs/google-account.md)); the bot can walk the operator through
that over chat.

## A fresh user or VM: bootstrap

One script takes a new Linux user to a session that can start. It is plain bash, because it
has to run before node exists, and it needs no root. On a machine with nothing yet:

```sh
curl -fsSL https://raw.githubusercontent.com/JarvusInnovations/opsbots/main/skills/opsbot-host/scripts/bootstrap.sh | bash
```

Add `-s -- --dry-run` after `bash` to see what it would do first. With the skill already
installed it is `scripts/bootstrap.sh`, or `scripts/opsbot-host bootstrap`. Run it from the
repo the user will work in when there is one: it then uses the repo's pinned node
(`.tool-versions`) and restores its skills (`skills-lock.json`).

It installs, each only when missing: `~/.local/bin` and the asdf shims on `PATH` (at the top
of `.bashrc`, above the interactive guard, so non-interactive shells get them too), asdf, node,
the GitHub CLI, the AXI tools (`gh-axi`, `gws-axi`, `slack-axi`, `gitsheets-axi`,
`chrome-devtools-axi`; `--tools "a b"` names others, `--tools none` skips them),
`agent-recall-axi` and its session hook for the user (`setup hooks --scope user`) whatever
`--tools` says (it is required: a bot that cannot read its own past sessions cannot recover
what a compaction or a restart took, and `opsbot-core start` refuses without it), Claude
Code, session-log retention (`cleanupPeriodDays` 36500 in the user's `~/.claude/settings.json`,
since Claude Code otherwise deletes session logs after 30 days), and herdr with its agent skill installed for the user
(`npx skills add -g ogulcancelik/herdr --skill herdr`; `--no-herdr` skips both). The browser tool drives a Chrome that is
already on the machine; installing Chrome itself needs root. A node that came with the system does not count: global installs
under it need root. A rerun installs nothing and says so.

It works the same for a bot's user and for a person setting up their own VM; nothing in it is
about bots. It signs in to nothing. It ends by listing the sign-ins only a person can do:
`claude`, `gh auth login`, and the Google and Slack tools if that user reads them. Needs
`curl`, `git` and `tar`, which a root user installs if the image lacks them.

## The numbers

Each bot gets its own display, VNC port and browser bridge port, so two bots on one host
never collide. They come from `opsbot.json`:

```json
"host": { "display": 101, "vnc_port": 5902, "bridge_port": 9226 }
```

Absent keys derive from the uid (`100 + uid % 100`, `5900 + …`, `9300 + …`). A bot set up by
hand before this skill pins what it already uses, so `status` compares against reality.

## The desktop and VNC

A bot's browser runs headless, and that is enough for reading pages. The desktop exists for
the two times a person has to see the browser: signing the bot in to a site by hand (a
password, a passkey, a second factor the bot must never hold), and watching what the bot's
browser is doing when a page misbehaves.

`desktop install` writes three user services, started at boot because the user lingers:

| Unit | What it runs | Why |
| --- | --- | --- |
| `xvfb` | `Xvfb :<display> -screen 0 1920x1080x24 -nolisten tcp` | a screen that exists with no monitor attached |
| `openbox` | Openbox on that display | a window manager, so browser windows can be moved, resized and brought forward |
| `x11vnc` | `x11vnc -display :<display> -forever -shared -listen <tailnet-ip> -rfbport <vnc_port> -rfbauth ~/.vnc/passwd` | shares the screen, to the tailnet only, behind a password |

- **Tailnet only.** x11vnc listens on the machine's Tailscale address and nothing else, so
  the screen is never on a public interface. A host with no tailnet address gets no desktop:
  `desktop install` refuses rather than bind wider. Such a host runs the browser headless,
  and sign-ins that need a screen wait until it joins the tailnet.
- **A password as well.** macOS Screen Sharing will not connect to a VNC server that has
  none. `desktop install` generates one once into `~/.config/<bot>/vnc-password` (mode 0600)
  and never regenerates it. The operator reads it from there.
- **One display per user.** Each bot's display, VNC port and bridge port come from
  [the numbers](#the-numbers), so several bots and a person can share a host and each VNC
  port shows one user's screen.

To connect from a Mac on the tailnet: Finder, Go, Connect to Server, `vnc://<host>:<vnc_port>`,
then the password. Any VNC client works the same way.

The browser a person signs in over VNC is the bot's one browser, run by
`browser session` (below). Do not set the browser tool's headed or user-data-dir variables in
the `env` block for it: `browser session start` sets them for its own launch, on its own
profile, and `status` says `differs` when the env block sets them.

## The one browser

A bot that works on signed-in sites gets exactly one browser: a headed Chrome on its own
profile (`~/.config/<bot>-chrome` unless `host.browser.profile_dir` says otherwise), on its own
display, driven by the browser bridge on `bridge_port`. A person signs it in over VNC once,
and the sign-in lasts across restarts because it lives in the profile.

```sh
scripts/opsbot-host browser session status    # exit 0 when usable; else one row per failing check, with its fix
scripts/opsbot-host browser session start     # launches it if it is not usable; does nothing if it is
chrome-devtools-axi newpage <url>
```

The rules, for the bot:

- **Check before you open.** Run `browser session status` before opening anything. When it
  is not usable, run `browser session start`. A plain `chrome-devtools-axi` call then reaches
  that Chrome.
- **On an attach error, restart once.** If the bridge says the attached target has gone away,
  or any other attach error, run `browser session restart` and retry once.
- **Never launch a Chrome any other way.** Never set the browser tool's variables
  (`CHROME_DEVTOOLS_AXI_AUTO_CONNECT`, `_SESSION`, `_HEADED`, `_USER_DATA_DIR`) and never run
  `chrome-devtools-axi start` or `stop` directly. With auto-connect set, the tool ignores the
  profile and attaches to whatever Chrome it finds.
- **If the sign-in is gone, or start still fails, say so and wait.** Tell the operator in the
  bot's usual channel. A person signs back in over VNC. The bot never types a person's
  credentials.
- **Work in your own tab and close it.** Open it with `newpage <url>`, close it with
  `closepage <id>` when done. Leave other tabs alone.
- **Read first, name every button, and submit nothing without the owner's word.** Everything
  the browser opens acts as the account it is signed in to. Find out what an unlabeled button
  does before clicking it. Reading is routine; anything that submits, registers, pays,
  uploads or changes an account waits for the owner's word naming that step.

What the session command guarantees:

- It runs only as the bot's own user, the owner of the bot's checkout.
- It runs the browser tool with every `CHROME_DEVTOOLS_AXI_*` variable removed except the MCP
  path and the bridge timeout, then sets the port, headed mode and the profile, and `DISPLAY`
  from the settings whatever the shell had.
- `start` clears Chrome's profile lock only when the lock names this host and nothing holds
  the profile. `stop` sends SIGTERM only to a Chrome carrying the flags the bridge launches
  with; a Chrome a person opened on the profile is left alone and reported. Nothing is ever
  SIGKILLed.
- `prune` frees disk from a fixed list of caches Chrome rebuilds, dry run by default, and
  refuses `--apply` while Chrome runs. It never touches cookies, logins, local storage,
  IndexedDB or sessions, and never follows a link.

Settings, under `host` in `opsbot.json`:

```json
"host": { "browser": { "profile_dir": "~/.config/<bot>-chrome", "start_url": "about:blank", "prune_extra": [] } }
```

`cache_dir` is derived (`~/.cache/` plus the profile's path under `~/.config`) and may be set.
`prune_extra` adds cache paths relative to the profile; one that names site data is refused.

A new bot: the operator creates the profile once (`mkdir -m 700 ~/.config/<bot>-chrome`),
runs `browser session start`, connects over VNC and signs the bot in by hand.

## Worktrees

Every git worktree the bot uses comes from one pool, managed by
[treehouse](https://github.com/kunchenguid/treehouse), under one root:

```json
"host": { "worktrees": { "root": "/mnt/data/<bot>" } }
```

The root is absolute (`~/` allowed) and defaults to `~`. Treehouse keeps its pools in
`<root>/.treehouse/`, one per repository. Put the root on a data disk when `/` is short of
space: `status` shows the root's filesystem and free space, and says `differs` when the root
shares `/` while a data disk already has a directory for this user. It refuses a root inside
the checkout, in `/tmp` or another place that does not keep its contents.

`worktrees install` sets it up:

- **treehouse at the kit's pinned version.** It downloads that release's archive from GitHub,
  checks its SHA-256 against the hash the kit carries, and puts `treehouse` in `~/.local/bin`.
  It never runs the project's install script and never uses `treehouse update`. A new version
  comes with a kit update that moves the version and its hashes together; run `worktrees
  install` again after it.
- **The root and its pool directory**, mode 700. When the root's parent is not writable by the
  bot (a data disk), it prints the root-only command above and the rest still runs.
- **The root in every place treehouse reads it**: `~/.config/treehouse/config.toml` (only the
  `root` line; anything else there is kept), `~/.config/environment.d/` for systemd units, and
  above `.bashrc`'s interactive guard, each with `TREEHOUSE_NO_UPDATE_CHECK=1`. The bot's session
  gets `TREEHOUSE_ROOT` from `opsbot-core start`, not from `.claude/settings.json`, so nothing here
  needs a person to merge. A repo's own `treehouse.toml` would replace the user config, and
  `TREEHOUSE_ROOT` is set because it outranks that file.

`status` then shows the root treehouse itself would use from the checkout and says `differs`
when it is not the setting. The bot gets and returns worktrees with `opsbot-core worktree get`
and `worktree return`; the core's skill has the rules.

## How to use it

0. On a new user, `bootstrap` first (above), then `sessions keep`.
1. `scripts/opsbot-host status` first. Every row is `ok`, `missing` or `differs`, and each
   fix is a command. Exit 1 means something is to fix.
2. `desktop install --dry-run`, read what it would write, then `desktop install`.
3. `browser install --dry-run`, then `browser install`. It prints the `.claude/settings.json`
   `env` block: that file is the bot's permission surface, so this CLI never writes it. The
   operator merges the block and commits it in a PR. It matters most of the three places:
   it is the only one that reaches the loop however the session was launched, and without it
   a browser call from the bot reaches the default bridge, which on a shared host is someone
   else's browser.
4. `worktrees install --dry-run`, then `worktrees install` ([Worktrees](#worktrees)); then
   restart the bot's session with `opsbot-core start --continue`.
5. `status` again until it says all ok.
6. For a bot that needs a signed-in browser: create the profile, `browser session start`,
   and sign it in over VNC ([the one browser](#the-one-browser)).

Everything is idempotent. A password that exists is never regenerated (it lives in
`~/.config/<bot>/vnc-password`, mode 0600); a file that already matches is left alone.

## Command reference

<!-- BEGIN GENERATED: command-reference -->

### Status

- `scripts/opsbot-host status` — One row per piece (lingering, session retention, node, each tool with gitsheets-axi's version (differs below 2.15.0, which the log branch needs), agent-recall-axi marked required and its session hook, jq (opsbot-github needs it; its fix is the root command), the desktop units, the VNC password, Chrome, the browser MCP, the environment in repo settings, environment.d and .bashrc; treehouse's version, the worktree root, its pool directory, its filesystem and free space (differs when it shares / while a data disk has a directory for this user), the root in the user config, environment.d and .bashrc, and the root treehouse itself resolves; with host.docker not false, Docker, the docker group in the database and in this session, and docker info): ok, missing or differs, with the command that fixes it. Exit 1 while anything is to fix.

### Install

- `scripts/opsbot-host bootstrap [--dry-run] [--tools "a b"|none] [--node <version>] [--no-herdr]` — A fresh Linux user up to a session that can start, with no root: ~/.local/bin and the asdf shims on PATH above .bashrc's interactive guard, asdf, node (the repo's pinned version, else the latest 22; a system node does not count), the GitHub CLI, the AXI tools (gh-axi, gws-axi, slack-axi, gitsheets-axi, chrome-devtools-axi unless --tools names others; a gitsheets-axi older than 2.15.0 is upgraded), agent-recall-axi and its session hook for the user always, whatever --tools says (a bot cannot recover what a compaction took without it, and opsbot-core start refuses), Claude Code, herdr and its agent skill (user-wide: npx skills add -g ogulcancelik/herdr --skill herdr), and the repo's skills from skills-lock.json. Checks jq and, when it is missing, prints its root-only install. Installs only what is missing and prints the root-only commands and the sign-ins only a person can do. It is scripts/bootstrap.sh, plain bash, so a machine with no node yet pipes it from the repo; for a bot's user or a person's fresh VM alike.
- `scripts/opsbot-host desktop install [--dry-run]` — Xvfb, Openbox and x11vnc as user units on the bot's display, VNC bound to the tailnet address only, a VNC password generated once into ~/.config/<bot>/vnc-password. Idempotent; --dry-run prints every file whole and every command.
- `scripts/opsbot-host sessions keep [--dry-run]` — Set cleanupPeriodDays to 36500 in the bot's user-level ~/.claude/settings.json, every other key untouched, so Claude Code stops pruning its session logs after 30 days: they are its full-resolution memory.
- `scripts/opsbot-host worktrees install [--dry-run]` — treehouse at the kit's pinned version (the release archive, its SHA-256 checked against the kit, into ~/.local/bin), the root host.worktrees.root names (default ~) and its pool directory <root>/.treehouse at mode 700, and the root in every place treehouse reads it: ~/.config/treehouse/config.toml (root only, the rest kept), environment.d and above .bashrc's interactive guard, with TREEHOUSE_NO_UPDATE_CHECK=1. A root whose parent this user cannot write prints the root-only command. Idempotent; --dry-run prints every file whole.
- `scripts/opsbot-host browser install [--dry-run]` — chrome-devtools-axi and chrome-devtools-mcp under the bot's node when missing; the bridge port, MCP path and DISPLAY into environment.d and above .bashrc's interactive guard; prints the .claude/settings.json env block for the operator to commit (never writes it).

### The one browser

- `scripts/opsbot-host browser session status` — Read-only, one row per check with its fix: the profile directory (host.browser.profile_dir) exists, the display answers, the bridge's pid file names a live bridge on bridge_port, its deep health check passes, a Chrome holds exactly --user-data-dir=<profile>, and that Chrome descends from the bridge. Exit 0 usable, 1 not.
- `scripts/opsbot-host browser session start [url]` — Nothing when usable. Otherwise stops a stale bridge, clears the profile's lock only when it names this host and no process holds the profile, and opens url (http(s) or about:blank; default host.browser.start_url) in a headed Chrome on the profile and display. Judged by the session's state afterwards, not by the open's exit.
- `scripts/opsbot-host browser session stop` — Stops the bridge, then sends SIGTERM to a Chrome on the profile only when it carries both automation flags the bridge sets; never SIGKILL. A Chrome a person opened on the profile is left alone and reported (exit 1).
- `scripts/opsbot-host browser session restart [url]` — Stop, then start.
- `scripts/opsbot-host browser session prune [--apply]` — Lists the profile's regenerable caches (a fixed list plus host.browser.prune_extra) and the bytes each holds; --apply removes them, refused while a Chrome holds the profile. Never cookies, logins, local storage, IndexedDB or sessions; never follows a link.

<!-- END GENERATED: command-reference -->
