/**
 * The single source of truth for what opsbot-host is and does: the home view, `--help` and the
 * generated region of skills/opsbot-host/SKILL.md all derive from this.
 */
import type { CommandGroup, CommandRef } from "../opsbot-core/reference.js";

export const DESCRIPTION =
  "The host floor under an ops bot's loop, run as the bot's Linux user: what is installed and what is missing, the virtual desktop with VNC on the tailnet, the headless browser bridge with its environment in every place it must be, the worktree pool's root and its tool, and the docker group";

export const COMMAND_GROUPS: CommandGroup[] = [
  {
    group: "Status",
    commands: [
      { usage: "status", summary: "One row per piece (lingering, session retention, node, each tool with gitsheets-axi's version (differs below 2.15.0, which the log branch needs), agent-recall-axi marked required and its session hook, jq (opsbot-github needs it; its fix is the root command), the desktop units, the VNC password, Chrome, the browser MCP, the environment in repo settings, environment.d and .bashrc; treehouse's version, the worktree root, its pool directory, its filesystem and free space (differs when it shares / while a data disk has a directory for this user), the root in the user config, environment.d and .bashrc, and the root treehouse itself resolves; with host.docker not false, Docker, the docker group in the database and in this session, and docker info): ok, missing or differs, with the command that fixes it. Exit 1 while anything is to fix." },
    ],
  },
  {
    group: "Install",
    commands: [
      { usage: "bootstrap [--dry-run] [--tools \"a b\"|none] [--node <version>] [--no-herdr]", summary: "A fresh Linux user up to a session that can start, with no root: ~/.local/bin and the asdf shims on PATH above .bashrc's interactive guard, asdf, node (the repo's pinned version, else the latest 22; a system node does not count), the GitHub CLI, the AXI tools (gh-axi, gws-axi, slack-axi, gitsheets-axi, chrome-devtools-axi unless --tools names others; a gitsheets-axi older than 2.15.0 is upgraded), agent-recall-axi and its session hook for the user always, whatever --tools says (a bot cannot recover what a compaction took without it, and opsbot-core start refuses), Claude Code, herdr and its agent skill (user-wide: npx skills add -g ogulcancelik/herdr --skill herdr), and the repo's skills from skills-lock.json. Checks jq and, when it is missing, prints its root-only install. Installs only what is missing and prints the root-only commands and the sign-ins only a person can do. It is scripts/bootstrap.sh, plain bash, so a machine with no node yet pipes it from the repo; for a bot's user or a person's fresh VM alike." },
      { usage: "desktop install [--dry-run]", summary: "Xvfb, Openbox and x11vnc as user units on the bot's display, VNC bound to the tailnet address only, a VNC password generated once into ~/.config/<bot>/vnc-password. Idempotent; --dry-run prints every file whole and every command." },
      { usage: "sessions keep [--dry-run]", summary: "Set cleanupPeriodDays to 36500 in the bot's user-level ~/.claude/settings.json, every other key untouched, so Claude Code stops pruning its session logs after 30 days: they are its full-resolution memory." },
      { usage: "worktrees install [--dry-run]", summary: "treehouse at the kit's pinned version (the release archive, its SHA-256 checked against the kit, into ~/.local/bin), the root host.worktrees.root names (default ~) and its pool directory <root>/.treehouse at mode 700, and the root in every place treehouse reads it: ~/.config/treehouse/config.toml (root only, the rest kept), environment.d and above .bashrc's interactive guard, with TREEHOUSE_NO_UPDATE_CHECK=1. A root whose parent this user cannot write prints the root-only command. Idempotent; --dry-run prints every file whole." },
      { usage: "browser install [--dry-run]", summary: "chrome-devtools-axi and chrome-devtools-mcp under the bot's node when missing; the bridge port, MCP path and DISPLAY into environment.d and above .bashrc's interactive guard; prints the .claude/settings.json env block for the operator to commit (never writes it)." },
    ],
  },
  {
    group: "The one browser",
    commands: [
      { usage: "browser session status", summary: "Read-only, one row per check with its fix: the profile directory (host.browser.profile_dir) exists, the display answers, the bridge's pid file names a live bridge on bridge_port, its deep health check passes, a Chrome holds exactly --user-data-dir=<profile>, and that Chrome descends from the bridge. Exit 0 usable, 1 not." },
      { usage: "browser session start [url]", summary: "Nothing when usable. Otherwise stops a stale bridge, clears the profile's lock only when it names this host and no process holds the profile, and opens url (http(s) or about:blank; default host.browser.start_url) in a headed Chrome on the profile and display. Judged by the session's state afterwards, not by the open's exit." },
      { usage: "browser session stop", summary: "Stops the bridge, then sends SIGTERM to a Chrome on the profile only when it carries both automation flags the bridge sets; never SIGKILL. A Chrome a person opened on the profile is left alone and reported (exit 1)." },
      { usage: "browser session restart [url]", summary: "Stop, then start." },
      { usage: "browser session prune [--apply]", summary: "Lists the profile's regenerable caches (a fixed list plus host.browser.prune_extra) and the bytes each holds; --apply removes them, refused while a Chrome holds the profile. Never cookies, logins, local storage, IndexedDB or sessions; never follows a link." },
    ],
  },
];

export function commandReferenceText(invocation: string): string {
  return COMMAND_GROUPS.map((g) => `${g.group}:\n${g.commands.map((c) => `  ${invocation} ${c.usage}\n      ${c.summary}`).join("\n")}`).join("\n\n");
}

export function commandHelp(command: string, invocation: string): string | undefined {
  const hits: CommandRef[] = COMMAND_GROUPS.flatMap((g) => g.commands).filter((c) => c.usage.split(/[ |]/)[0] === command);
  return hits.length ? `${hits.map((c) => `usage: ${invocation} ${c.usage}\n  ${c.summary}`).join("\n\n")}\n` : undefined;
}
