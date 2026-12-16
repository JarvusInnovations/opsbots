# Skill: opsbot-host

> The skill is [`SKILL.md`](../../skills/opsbot-host/SKILL.md), with its
> [README](../../skills/opsbot-host/README.md) for a person: they say how the work is done.
> This spec holds what stays constant and the contract the code is built to.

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

## Before it runs (root's steps)

A few steps need root and come before this CLI runs, once, by someone with sudo: the bot's
user with a home and bash, lingering for it, the operator's sudo rule to act as it, its `docker`
group where Docker is installed and `host.docker` is not `false`, and a worktree root on another
disk when there is one. The commands are in the skill
([SKILL.md § Before it runs: root's steps](../../skills/opsbot-host/SKILL.md#before-it-runs-roots-steps)).
Then the operator works as the bot (`sudo -u <bot> -i`), clones the bot's repo, and runs this
CLI from the checkout.

**The docker group is root on the host.** A member of `docker` can start a container that
mounts `/` and write anything as root. A bot's dedicated user gets it on purpose, so the bot
can build and test in containers; `host.docker: false` turns the step and its `status` rows
off for a host where a bot must not have it. Group membership is read at login: a running
session, and the user manager of a lingering user, keep their old groups until they start
again (`sudo systemctl restart user@<uid>.service`, which stops the bot's user services, or a
reboot), so `status` tells the group database from the groups the current session has.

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
| `worktrees.root` | the treehouse root for every worktree the bot uses: an absolute path, `~/` allowed; the pool directory is `<root>/.treehouse/`, and each pool `<root>/.treehouse/<repo>-<hash>/<n>/<repo>` (treehouse's own layout) | `~` (so the pools are in `~/.treehouse/`, treehouse's default) |
| `docker` | `false` turns off the docker-group step and its `status` rows | `true` |
| `path_prepend` | directories put first on the `PATH` of every unit `opsbot-core infra install` writes, for a host whose shell files cannot carry them above `.bashrc`'s interactive guard; read and checked by the core ([The units' PATH](opsbot-core.md#the-units-path)). Name a stable directory such as `~/.asdf/shims`, never a versioned one, which goes stale on the next upgrade | none |

Derived from the uid so two bots on one host differ without configuration; a bot set up
before this skill pins its existing numbers here. `opsbot-core settings validate` accepts
`host` as an object and does not look inside, as with `streams`, except `host.worktrees`,
which the core reads too (`worktree get`, `start`): it refuses a root that is not absolute
after `~` is expanded, uses `$` variables, is the bot's checkout or inside it, or is inside a
volatile place (`/tmp`, `/var/tmp`, `/dev/shm`, `/run`, `/proc`, `/sys`, or the system temp
directory). It also checks `host.path_prepend`, which the core reads for the units' `PATH`: a list of
strings, each absolute or under `~/`, with no `:`, whitespace, `%`, `$`, quote or backslash; an entry that is a version manager's versioned install directory (`~/.asdf/installs/nodejs/<version>/bin`) is a warning naming the shims directory instead, never a refusal. The `browser` keys are checked by `browser session` itself: a bad one stops that
command with exit 2 and leaves the rest of the CLI working.

## Commands

| Command | Does | Exit |
| --- | --- | --- |
| *(none)* | home: the bot, its effective numbers and where each came from, a one-line status count | 0 |
| `status` | one row per piece: lingering, session retention, node, each tool (`gitsheets-axi` with its version, `differs` below 2.15.0, which the log branch needs; `agent-recall-axi` marked `required`, its fix installing it and its session hook, and a `recall hook` row for that hook in the user's `~/.claude/settings.json`), `jq` (which `opsbot-github` needs; installing it needs root, so its fix is the root command, `as root: apt install -y jq`), the three desktop units (present, matching the render, active), the VNC password, a Chrome or Chromium on PATH, the browser packages and MCP path, the environment in each of its three places, and the repo settings `env` block leaving the browser session's own variables alone (`differs` when it sets `CHROME_DEVTOOLS_AXI_AUTO_CONNECT`, `_HEADED`, `_USER_DATA_DIR` or `_SESSION`); the worktree rows ([Worktrees](#worktrees-treehouse)); with `docker` not `false`, the docker rows ([Docker](#docker)); `ok` · `missing` · `differs` with the command that fixes it | 0 all ok · 1 something to fix |
| `worktrees install [--dry-run]` | treehouse at the pinned version, the pool directory, and the root in every place treehouse reads it ([Worktrees](#worktrees-treehouse)); prints the root-only step when the root's directory cannot be made by the bot's user | 0 · 1 a step failed · 2 bad setting |
| `bootstrap [--dry-run] [--tools "a b"\|none] [--node <version>] [--no-herdr]` | runs `scripts/bootstrap.sh`: a fresh Linux user up to a session that can start. In order, each only when missing: the PATH block at the top of `~/.bashrc`; asdf (the latest release binary into `~/.local/bin`); node (the flag, else the repo's `.tool-versions`, else the latest 22; a system node does not count); the GitHub CLI; the npm tools (`gh-axi`, `gws-axi`, `slack-axi`, `gitsheets-axi`, `chrome-devtools-axi` by default; the last drives a Chrome already on the machine; a `gitsheets-axi` older than 2.15.0 is upgraded to the latest), and `agent-recall-axi` always, whatever `--tools` says (`none` and a list that leaves it out included: it is required, see *Rules*); Claude Code and herdr from their own installers; session-log retention (`cleanupPeriodDays` 36500 merged into the user's `~/.claude/settings.json`, every other key kept; unreadable JSON stops the step); `agent-recall-axi`'s SessionStart hook at user scope, always (`agent-recall-axi setup hooks --scope user --agent claude`), so every session on the machine starts with the user's session history in reach; the herdr agent skill for the user (`npx skills add -g ogulcancelik/herdr --skill herdr`: that one skill, not the others in its repository); the repo's skills when `skills-lock.json` names one that is missing. Prints one row per piece (`ok`, `added`, `would`; `jq` is probed and, when missing, is a `root` row naming the root-only install command, which bootstrap never runs) and, last, the sign-ins only a person can do, preceded by the root-only commands still to run | 0 · 1 a step failed (a rerun continues) · 2 bad flag, run as root, or `curl`/`git`/`tar` missing |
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

## Worktrees (treehouse)

Every git worktree a bot uses comes from one pool, managed by
[treehouse](https://github.com/kunchenguid/treehouse) (MIT), under the one root
`host.worktrees.root` names. The core hands them out (`opsbot-core worktree get`, see
`opsbot-core.md`, *Worktrees*); this skill puts the tool and the root in place.

**The pinned version.** `TREEHOUSE_VERSION` in the host source names one release (v3.1.8),
with the SHA-256 of its Linux `amd64` and `arm64` archives as published in that release's
`checksums.txt`, copied into the source. `worktrees install` downloads
`https://github.com/kunchenguid/treehouse/releases/download/v<version>/treehouse-v<version>-linux-<arch>.tar.gz`,
refuses it unless its hash is the one in the source, and puts the `treehouse` binary in
`~/.local/bin` (where bootstrap puts asdf). Never the project's `install.sh`, which installs
whatever is latest. A `treehouse` whose `--version` is another version is replaced. Upgrading is
a kit change: a pull request that moves the version and both hashes together, after reading the
release's notes; then every bot gets it at its next `worktrees install`. Treehouse's own
`treehouse update` is never used, and `TREEHOUSE_NO_UPDATE_CHECK=1` is set wherever the root
is, so it does not check for one either. `OPSBOT_TREEHOUSE_URL` replaces the download URL (tests use a
`file://` copy of the archive); the hash check still applies.

**The root is authoritative.** Treehouse resolves its root from, highest first: the `--root`
flag, the `TREEHOUSE_ROOT` environment variable, `root` in a repo's own `treehouse.toml`,
`root` in `~/.config/treehouse/config.toml`, else `~` (its pools in `~/.treehouse/`). A repo's
`treehouse.toml` replaces the user config whole (only its hooks are kept), so the user config
alone is not enough. So the root goes in every place treehouse can be reached from:

- the core passes `--root` on every treehouse call it makes;
- `start` puts `TREEHOUSE_ROOT` (and `TREEHOUSE_NO_UPDATE_CHECK=1`) in the session's
  `--settings` `env` and its process environment, so every Bash call of the loop has it;
- `worktrees install` writes both to `~/.config/environment.d/20-opsbot-worktrees.conf` for
  systemd user units, and above the interactive guard in `.bashrc` in their own block, for the
  operator's shell and any agent's Bash tool;
- and `root = "<absolute root>"` in `~/.config/treehouse/config.toml` (only that key is set;
  every other line is kept), for a treehouse run where none of the above reached.

Treehouse's root takes `$VAR` but not `~`, so every place gets the absolute path.

**What `worktrees install` does**, each step only when needed, each printed (`ok`, `added`,
`would`):

1. treehouse at the pinned version, as above.
2. The root directory: made by the bot's user (mode 700) when its parent is writable;
   otherwise the root-only command is printed (`sudo install -d -o <bot> -g <bot> -m 700
   <root>`) and the step fails, and the rest still runs. A root owned by another user is
   refused.
3. The pool directory `<root>/.treehouse`: made with mode 700, or tightened to 700 when the
   bot's user owns it (treehouse itself makes it 755).
4. The environment in its two files and the user config, as above.

**Status rows.**

| Row | ok when |
| --- | --- |
| `treehouse` | on `PATH` in the bot's shell and `treehouse --version` is the pinned version (`differs` otherwise, with the version found) |
| `worktree root` | the root exists and the bot's user owns it; the detail is the root and where it came from (`opsbot.json` or `default`) |
| `worktree pool dir` | `<root>/.treehouse` exists, the bot's user owns it, mode 700 |
| `worktree filesystem` | always shown: the mount point, filesystem type and free space under the root. `differs` when the root is on the same filesystem as `/` while another mounted data filesystem (a real block filesystem, not `/boot` and not a system mount) has a directory for this user (`<mount>/<user>` or `<mount>/home/<user>`, owned by the user): it names that directory as the place to put the root. No path is hard-coded |
| `treehouse config` | `~/.config/treehouse/config.toml` sets `root` to the absolute root |
| `env TREEHOUSE_ROOT (environment.d)`, `env TREEHOUSE_ROOT (.bashrc)` | each sets the absolute root (the `.bashrc` one above the interactive guard), and `TREEHOUSE_NO_UPDATE_CHECK=1` beside it |
| `treehouse resolves` | the root treehouse would use, worked out by its own precedence from the bot's interactive shell in the checkout (its `TREEHOUSE_ROOT`, the checkout's `treehouse.toml`, the user config, the default), equals the setting; the detail names the source. `differs` otherwise |

## Docker

With `host.docker` not `false`, `status` has three rows: `docker` (the CLI on `PATH` in the
bot's shell), `docker group` (the bot's user is in `docker` in the group database, `id -nG
<user>`, and in the groups of the shell `status` runs in, `id -nG`: in the first and not the
second is `differs`, with the restart that fixes it), and `docker access` (`docker info`
succeeds as the bot's user). A missing one prints the root-only fix: `sudo usermod -aG docker
<user>`, then a new login, and for a lingering user `sudo systemctl restart user@<uid>.service`.
The CLI never runs either; adding a user to a group needs root.

## Rules

- Bootstrap is a shell script, not part of the bundle's logic, because a fresh machine has no
  node to run the bundle with. The repo is public, so the script can be piped from `main`; the
  CLI command runs the same file. It is for any user who will do agent work on the machine,
  not only a bot's: nothing in it reads `opsbot.json`.
- Bootstrap never signs in to an account and never asks for root. What needs either is printed.
- Every command this CLI and the bootstrap print names the kit's commands by their real path
  ([architecture](../architecture.md#the-composition)); `opsbot-core` is found beside this
  skill, in the skills directory both are installed in.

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
  non-interactive shells. A value in one place and not the others is `differs`. The worktree
  root is the exception for the first place: `start` passes it in its `--settings` object,
  because it comes from `opsbot.json` and so needs no change a person must merge.
- Session logs are the bot's full-resolution memory (the cold-start pack and agent-recall-axi
  read them), so a bot keeps them as long as its operator does; pruning is `missing`, not a
  preference.
- `agent-recall-axi` is required, not one of the optional tools: a bot that cannot read its own
  past sessions cannot recover what a compaction or a restart took. Bootstrap installs it and
  its session hook whatever `--tools` says, `status` marks it required, and `opsbot-core start`
  refuses to start a session without it ([opsbot-core](opsbot-core.md#commands)).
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
