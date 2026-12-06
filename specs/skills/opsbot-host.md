# Skill: opsbot-host

The floor the loop stands on: everything a bot's Linux user needs before `opsbot-core start`
can run, as one CLI the operator runs as that user. Core is the loop; this is the host. It
never needs root and never logs into an account.

## Installs

```
skills/opsbot-host/
  SKILL.md                  when to run it, the root steps that come first, the command reference
  scripts/opsbot-host       bash shim (executable)
  scripts/opsbot-host.mjs   committed self-contained bundle
  scripts/bootstrap.sh      plain bash; runs before node exists; also `opsbot-host bootstrap`
```

## Before it runs (root's three steps, in the skill's README section)

```sh
sudo useradd --create-home --shell /bin/bash <bot>
sudo loginctl enable-linger <bot>          # user services and timers run while logged out
echo '<operator> ALL=(<bot>) NOPASSWD: ALL' | sudo tee /etc/sudoers.d/<bot>-operator
```

Then the operator works as the bot (`sudo -u <bot> -i`), clones the bot's repo, and runs this
CLI from the checkout.

## Settings (`opsbot.json` → `host`)

| Key | Meaning | Default |
| --- | --- | --- |
| `display` | the Xvfb display number | `100 + uid % 100` |
| `vnc_port` | x11vnc's port, bound to the host's tailnet address only | `5900 + uid % 100` |
| `bridge_port` | `CHROME_DEVTOOLS_AXI_PORT`, the headless browser bridge | `9300 + uid % 100` |
| `resolution` | the virtual screen | `1920x1080x24` |
| `browser.profile_dir` | the one browser's Chrome profile (`--user-data-dir`); `~/` is the bot's home | `~/.config/<bot>-chrome` |
| `browser.cache_dir` | where Chrome keeps that profile's disk cache | `~/.cache/<path of the profile under ~/.config>`; for a profile outside `~/.config`, none (Chrome keeps the cache inside the profile) |
| `browser.start_url` | the page `browser session start` opens when given none; `http(s)` or `about:blank` | `about:blank` |
| `browser.prune_extra` | more regenerable cache paths for `prune`, relative to the profile | none |

Derived from the uid so two bots on one host differ without configuration; a bot set up
before this skill pins its existing numbers here. `opsbot-core settings validate` accepts
`host` as an object and does not look inside, as with `streams`. The `browser` keys are
checked by `browser session` itself: a bad one stops that command with exit 2 and leaves the
rest of the CLI working.

## Commands

| Command | Does | Exit |
| --- | --- | --- |
| *(none)* | home: the bot, its effective numbers and where each came from, a one-line status count | 0 |
| `status` | one row per piece: lingering, session retention, node, each tool (`gitsheets-axi` with its version, `differs` below 2.15.0, which the log branch needs), the three desktop units (present, matching the render, active), the VNC password, a Chrome or Chromium on PATH, the browser packages and MCP path, the environment in each of its three places, and the repo settings `env` block leaving the browser session's own variables alone (`differs` when it sets `CHROME_DEVTOOLS_AXI_AUTO_CONNECT`, `_HEADED`, `_USER_DATA_DIR` or `_SESSION`); `ok` · `missing` · `differs` with the command that fixes it | 0 all ok · 1 something to fix |
| `bootstrap [--dry-run] [--tools "a b"\|none] [--node <version>] [--no-herdr]` | runs `scripts/bootstrap.sh`: a fresh Linux user up to a session that can start. In order, each only when missing: the PATH block at the top of `~/.bashrc`; asdf (the latest release binary into `~/.local/bin`); node (the flag, else the repo's `.tool-versions`, else the latest 22; a system node does not count); the GitHub CLI; the npm tools (`gh-axi`, `gws-axi`, `slack-axi`, `gitsheets-axi`, `agent-recall-axi`, `chrome-devtools-axi` by default; the last drives a Chrome already on the machine; a `gitsheets-axi` older than 2.15.0 is upgraded to the latest); Claude Code and herdr from their own installers; session-log retention (`cleanupPeriodDays` 36500 merged into the user's `~/.claude/settings.json`, every other key kept; unreadable JSON stops the step); `agent-recall-axi`'s SessionStart hook at user scope, when that tool is in the set (`agent-recall-axi setup hooks --scope user --agent claude`), so every session on the machine starts with the user's session history in reach; the herdr agent skill for the user (`npx skills add -g ogulcancelik/herdr --skill herdr`: that one skill, not the others in its repository); the repo's skills when `skills-lock.json` names one that is missing. Prints one row per piece (`ok`, `added`, `would`) and, last, the sign-ins only a person can do | 0 · 1 a step failed (a rerun continues) · 2 bad flag, run as root, or `curl`/`git`/`tar` missing |
| `desktop install [--dry-run]` | writes the three user units (Xvfb, Openbox, x11vnc bound to the tailnet address), generates a VNC password into `~/.config/<bot>/vnc-password` (0600) and `~/.vnc/passwd` once and never again, reloads and enables them | 0 · 1 |
| `sessions keep [--dry-run]` | sets `cleanupPeriodDays` to 36500 in the bot's user-level `~/.claude/settings.json`, every other key untouched, so Claude Code stops pruning its session logs after its 30-day default; refuses a file that is not a JSON object | 0 · 2 |
| `browser install [--dry-run]` | installs `chrome-devtools-axi` and `chrome-devtools-mcp` under the bot's node when missing, writes the browser and display environment to `~/.config/environment.d/` and above the interactive guard in `~/.bashrc`, and prints the `.claude/settings.json` `env` block for the operator to commit | 0 · 1 |
| `browser session status` | read-only; one row per check, each `ok`, `missing` or `differs` with its fix: the profile directory exists; the display answers on its X socket; the bridge's pid file names a live bridge process of this user on `bridge_port`; the bridge's deep health check (`/health?deep=1`) answers 200; a main Chrome process carries exactly `--user-data-dir=<profile>`; that Chrome descends from the bridge | 0 usable · 1 not usable · 2 refused (wrong user, bad setting) |
| `browser session start [url]` | nothing when already usable. Otherwise: refuses when the profile is missing or the display is down; stops a stale bridge and the Chrome it launched; clears the profile's lock files only when the lock names this host and no process holds the profile; then opens `url` (default `browser.start_url`). Judged by the session's state afterwards, not by the open command's exit, since a slow first page fails the open with Chrome up and attached | 0 usable · 1 refused or failed · 2 bad url, wrong user |
| `browser session stop` | stops the bridge through the browser tool, then sends SIGTERM to a Chrome on the profile only when it carries both flags the bridge launches with (`--remote-debugging-pipe` and `--enable-automation`); never SIGKILL. A Chrome without them is a person's: left alone and reported | 0 · 1 something still holds the profile |
| `browser session restart [url]` | stop, then start | as start |
| `browser session prune [--apply]` | lists the regenerable caches in the profile and cache directory with the bytes each holds; `--apply` removes them, refused while a Chrome holds the profile | 0 · 1 refused · 2 |

## The one browser (`browser session`)

A bot that needs a signed-in browser gets exactly one: a headed Chrome on its own profile,
on its own display, driven by the browser tool's bridge on its own port. A person signs it in
over VNC once and the sign-in survives restarts. `browser session` is the only way it is
started, stopped or cleaned; the bot never sets the browser tool's variables or runs its
`start`/`stop` itself.

- **The bot's own user only.** Every subcommand refuses unless the process's uid is the owner
  of the bot's checkout (the repo root `findRoot` returns). The checkout is cloned as the
  bot's user, so its owner is the one fact on disk that names that user without a setting.
- **A scrubbed environment.** It runs `chrome-devtools-axi` with every `CHROME_DEVTOOLS_AXI_*`
  variable removed, then sets only `CHROME_DEVTOOLS_AXI_PORT` (`bridge_port`),
  `CHROME_DEVTOOLS_AXI_HEADED=1` and `CHROME_DEVTOOLS_AXI_USER_DATA_DIR` (the profile). Two
  inherited ones are kept on purpose: `CHROME_DEVTOOLS_AXI_MCP_PATH` (where the MCP server
  is installed) and `CHROME_DEVTOOLS_AXI_BRIDGE_TIMEOUT_MS`. Auto-connect above all is
  removed: with it set the tool ignores the profile and attaches to whatever Chrome it finds.
  `DISPLAY` is always `:<display>` from the settings; an inherited one is ignored.
- **Which Chrome is the bot's.** The main process (no `--type=`) of a `chrome`,
  `google-chrome`, `google-chrome-stable`, `chromium` or `chromium-browser` executable owned
  by this user, read from `/proc`. It is the bot's to stop only when it carries both
  automation flags; it is attached only when it descends from the bridge process.
- **The bridge** is the browser tool's default session: its pid file is
  `~/.chrome-devtools-axi/bridge.pid` (`{pid, port}`), and the process's command line names
  `chrome-devtools-axi-bridge`.
- **The display** is up when its socket `/tmp/.X11-unix/X<display>` accepts a connection.
- **The lock.** Chrome's `SingletonLock` is a symlink to `<host>-<pid>`. It is cleared, with
  `SingletonCookie` and `SingletonSocket`, only when the host is this one, that pid is not a
  live process holding the profile, and no Chrome holds the profile. A lock naming another
  host is refused: the profile may be on a shared disk in use elsewhere.
- **Only `http://`, `https://` or `about:blank`** is ever opened by `start`.
- **Prune's list is fixed.** In each profile directory (`Default`, `Profile <n>`, `System
  Profile`, `Guest Profile`) of the profile and the cache directory: `Cache`, `Code Cache`,
  `GPUCache`, `DawnGraphiteCache`, `DawnWebGPUCache`. At the profile's top: `GrShaderCache`,
  `ShaderCache`, `GraphiteDawnCache`, `GPUPersistentCache`, `component_crx_cache`,
  `extensions_crx_cache`, `optimization_guide_model_store`, `BrowserMetrics`,
  `BrowserMetrics-spare.pma`, and `Crash Reports/{attachments,completed,new,pending}`. Plus
  `browser.prune_extra`, which may not name a profile directory itself, climb out with `..`,
  be absolute, or pass through anything that holds a sign-in or site data (cookies, `Network`,
  `Login Data`, `Web Data`, `Local Storage`, `Session Storage`, `IndexedDB`, `Sessions`,
  `Local State`, `Preferences`, `Service Worker`, `File System`, `Storage`, `databases`,
  `Sync Data`, `Extension State`, `Extensions`, `Bookmarks`, `History`). Each target is
  checked component by component with `lstat`: a symlink anywhere below the base skips it,
  and its real path must sit inside the profile or cache directory. Removal never follows a
  link. The dry run is the default.

## Rules

- Bootstrap is a shell script, not part of the bundle's logic, because a fresh machine has no
  node to run the bundle with. The repo is public, so the script can be piped from `main`; the
  CLI command runs the same file. It is for any user who will do agent work on the machine,
  not only a bot's: nothing in it reads `opsbot.json`.
- Bootstrap never signs in to an account and never asks for root. What needs either is printed.

- Idempotent: a file whose content already matches is not rewritten, a password that exists is
  never regenerated, a package that is installed is not reinstalled; every command prints what
  it changed and what it left.
- `--dry-run` prints every file it would write, whole, and every command it would run, and
  changes nothing.
- The repo's `.claude/settings.json` is the permission surface: this CLI never writes it. It
  prints the `env` block; the operator commits it in a PR a person merges. `status` checks it,
  because that block is the only place that reaches the loop however it was launched.
- The environment goes in three places, each for its own reader: the repo settings for Claude
  sessions, `environment.d` for systemd units, `.bashrc` above the interactive guard for
  non-interactive shells. A value in one place and not the others is `differs`.
- Session logs are the bot's full-resolution memory (the cold-start pack and agent-recall-axi
  read them), so a bot keeps them as long as its operator does; pruning is `missing`, not a
  preference.
- Probes run in the bot's own interactive shell (`bash -ic`), because that is what the
  operator's `sudo -u <bot> -i` session and an agent's Bash tool see; asdf shims are usually
  set in `.bashrc`.
- `environment.d` is read as systemd reads it, every `*.conf` in lexical order; a value set in
  any of them counts.
- VNC listens on the tailnet address only, never `0.0.0.0`; `desktop install` refuses when no
  tailnet address is found.

## Principles

**Inherited:**

- [A bot cannot grant itself anything](../permissions.md) — the settings file stays the
  operator's; the CLI prints, never writes, the block that reaches the loop.
