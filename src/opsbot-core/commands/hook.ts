/**
 * hook install | uninstall | status — the Claude Code hooks that make a cold
 * start safe:
 *
 *   SessionStart (every source: startup, resume, compact, clear)
 *       <core> cold-start --write    writes the pack, sets the pending flag
 *   PreToolUse (every tool)
 *       <core> gate check            refuses every tool until the pack is read whole
 *
 * Project scope (the default) writes <repo>/.claude/settings.json with a
 * ${CLAUDE_PROJECT_DIR}-relative command when the skill is vendored in the
 * repo, so the committed file works on every machine. Global scope writes
 * ~/.claude/settings.json with the absolute path. Entries are matched by the
 * marker "opsbot-core", so other tools' hooks are never touched.
 *
 * `start` passes both of these in its --settings object too, unless a settings file already
 * carries one (then that one is left to the file, so it never runs twice): a bot that runs as a
 * person's Unix user, or shares its repo with people's sessions, needs no file at all. The
 * worktree hooks (PreToolUse on Bash → `worktree guard`, WorktreeCreate, WorktreeRemove) are
 * passed by `start` only, never written here. `status` lists all five and where each comes from.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative } from "node:path";
import { computeSessionStartHookRemoval, computeSessionStartHookUpdate, type HookSettings } from "axi-sdk-js";
import { AxiError } from "axi-sdk-js";
import { parseArgs, usageError } from "../args.js";
import { shimPath } from "../invocation.js";
import { findRoot } from "../repo.js";
import { WORKTREE_HOOKS_ENV } from "../treehouse.js";

/** The mark `start` sets when it made sure the session has both cold-start hooks. */
export const KIT_HOOKS_ENV = "OPSBOT_KIT_HOOKS";

/** The three worktree hooks: the event, and what the command runs. */
export const WORKTREE_HOOKS: Array<{ event: string; sub: string }> = [
  { event: "PreToolUse", sub: "worktree guard" },
  { event: "WorktreeCreate", sub: "worktree create-hook" },
  { event: "WorktreeRemove", sub: "worktree remove-hook" },
];

function hasCommand(settings: HookSettings, event: string, sub: string): boolean {
  const groups = (settings.hooks?.[event] ?? []) as PreToolGroup[];
  if (!Array.isArray(groups)) return false;
  return groups.some((g) => (g.hooks ?? []).some((h) => typeof h.command === "string" && h.command.includes(MARKER) && h.command.includes(sub)));
}

function readQuiet(p: string): HookSettings {
  try {
    return existsSync(p) ? (JSON.parse(readFileSync(p, "utf8")) as HookSettings) : {};
  } catch {
    return {};
  }
}

/** The settings files a session in the repo loads hooks from: the project's, its local file, the user's. */
export function hookFiles(root: string): string[] {
  return [join(root, ".claude", "settings.json"), join(root, ".claude", "settings.local.json"), join(homedir(), ".claude", "settings.json")];
}

/** Whether one settings file the session loads carries all three worktree hooks itself. */
export function worktreeHooksInFiles(root: string): boolean {
  return hookFiles(root).some((p) => {
    const s = readQuiet(p);
    return WORKTREE_HOOKS.every((w) => hasCommand(s, w.event, w.sub));
  });
}

/** The two cold-start hooks: the event, what the command runs, and its matcher and timeout. */
export const KIT_HOOKS: Array<{ event: "SessionStart" | "PreToolUse"; sub: string; matcher: string; timeout: number }> = [
  // 60 seconds: the pack reads the session log, and the first read of a long one after a restart
  // has been seen to pass 30, which cancels the hook and leaves the session with no pack.
  { event: "SessionStart", sub: "cold-start --write", matcher: "", timeout: 60 },
  { event: "PreToolUse", sub: "gate check", matcher: "*", timeout: 10 },
];

/** The ask check's Stop hook, passed by `start` only when `console.ask_check` is set. */
export const ASK_HOOK = { event: "Stop", sub: "ask-check --hook", timeout: 30 };

/** The settings file the session loads that carries the ask check's Stop hook, or null. */
export function askHookInFiles(root: string): string | null {
  return hookFiles(root).find((p) => hasCommand(readQuiet(p), ASK_HOOK.event, "ask-check")) ?? null;
}

/** Which of the two cold-start hooks a settings file the session loads already carries. */
export function kitHooksInFiles(root: string): Record<"SessionStart" | "PreToolUse", string | null> {
  const out: Record<"SessionStart" | "PreToolUse", string | null> = { SessionStart: null, PreToolUse: null };
  for (const p of hookFiles(root)) {
    const s = readQuiet(p);
    for (const k of KIT_HOOKS) if (!out[k.event] && hasCommand(s, k.event, k.sub)) out[k.event] = p;
  }
  return out;
}

export const MARKER = "opsbot-core";
export const HOOK_USAGE = "hook install|uninstall|status [--scope project|global] [--dir PATH]";

type Scope = "project" | "global";

interface PreToolGroup {
  matcher?: string;
  hooks?: Array<{ type?: string; command?: string; timeout?: number }>;
}

function settingsPath(scope: Scope, dir: string | null): string {
  if (scope === "global") return join(homedir(), ".claude", "settings.json");
  return join(dir!, ".claude", "settings.json");
}

/** The shim as the hook should call it from this scope. */
export function hookBase(scope: Scope, dir: string | null): string {
  const shim = shimPath();
  if (scope === "project" && dir) {
    const rel = relative(dir, shim);
    if (!rel.startsWith("..") && !rel.startsWith("/")) return `"\${CLAUDE_PROJECT_DIR}/${rel}"`;
  }
  return JSON.stringify(shim);
}

function readSettings(p: string): HookSettings {
  if (!existsSync(p)) return {};
  try {
    return JSON.parse(readFileSync(p, "utf8")) as HookSettings;
  } catch {
    throw new AxiError(`${p} is not valid JSON; not touching it`, "CANNOT_RUN", ["Fix the file by hand, then run hook install again"]);
  }
}

function writeSettings(p: string, s: HookSettings): void {
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, `${JSON.stringify(s, null, 2)}\n`);
}

function upsertPreTool(settings: HookSettings, command: string): [HookSettings, boolean] {
  const updated = structuredClone(settings) as HookSettings & { hooks: Record<string, unknown> };
  updated.hooks ??= {};
  const groups = (Array.isArray(updated.hooks.PreToolUse) ? updated.hooks.PreToolUse : []) as PreToolGroup[];
  for (const g of groups) {
    for (const h of g.hooks ?? []) {
      if (typeof h.command === "string" && h.command.includes(MARKER)) {
        if (h.command === command && h.type === "command" && g.matcher === "*") return [settings, false];
        h.command = command;
        h.type = "command";
        h.timeout = 10;
        g.matcher = "*";
        updated.hooks.PreToolUse = groups;
        return [updated, true];
      }
    }
  }
  groups.push({ matcher: "*", hooks: [{ type: "command", command, timeout: 10 }] });
  updated.hooks.PreToolUse = groups;
  return [updated, true];
}

function removePreTool(settings: HookSettings): [HookSettings, boolean] {
  const updated = structuredClone(settings) as HookSettings & { hooks?: Record<string, unknown> };
  const groups = updated.hooks?.PreToolUse as PreToolGroup[] | undefined;
  if (!Array.isArray(groups)) return [settings, false];
  let changed = false;
  const kept: PreToolGroup[] = [];
  for (const g of groups) {
    const hooks = (g.hooks ?? []).filter((h) => !(typeof h.command === "string" && h.command.includes(MARKER)));
    if (hooks.length !== (g.hooks ?? []).length) changed = true;
    if (hooks.length) kept.push({ ...g, hooks });
  }
  if (!changed) return [settings, false];
  if (kept.length) updated.hooks!.PreToolUse = kept;
  else delete updated.hooks!.PreToolUse;
  return [updated, true];
}

function found(settings: HookSettings, event: string): string | null {
  const groups = (settings.hooks?.[event] ?? []) as PreToolGroup[];
  if (!Array.isArray(groups)) return null;
  for (const g of groups) for (const h of g.hooks ?? []) if (typeof h.command === "string" && h.command.includes(MARKER)) return h.command;
  return null;
}

export function hookCommand(args: string[]): Record<string, unknown> {
  const [sub, ...rest] = args;
  if (sub !== "install" && sub !== "uninstall" && sub !== "status") {
    throw usageError(sub ? `unknown hook subcommand ${sub}` : "hook needs a subcommand", HOOK_USAGE);
  }
  const { flags } = parseArgs(rest, { value: ["scope", "dir"] }, HOOK_USAGE);
  const scope = (flags.scope ?? "project") as Scope;
  if (scope !== "project" && scope !== "global") throw usageError("--scope must be project or global", HOOK_USAGE);
  const dir = scope === "project" ? (typeof flags.dir === "string" ? flags.dir : findRoot()) : null;
  if (scope === "project" && !dir) {
    throw new AxiError("not inside a git checkout, so there is no project to install into", "CANNOT_RUN", [
      "Pass --dir <repo> or --scope global",
    ]);
  }
  const p = settingsPath(scope, dir);
  const base = hookBase(scope, dir);
  const startCmd = `${base} cold-start --write`;
  const gateCmd = `${base} gate check`;
  const current = readSettings(p);

  if (sub === "status") {
    const s = found(current, "SessionStart");
    const g = found(current, "PreToolUse");
    // in this file: installed or differs; in another file the session loads: that file; else start passes it
    const elsewhere = dir ? kitHooksInFiles(dir) : { SessionStart: null, PreToolUse: null };
    const ok = (have: string | null, want: string, event: "SessionStart" | "PreToolUse") =>
      have !== null ? (have === want ? "installed" : "differs") : elsewhere[event] && elsewhere[event] !== p ? `in ${elsewhere[event]}` : "start";
    const inSession = process.env.CLAUDECODE ? (process.env[WORKTREE_HOOKS_ENV] === "on" ? "yes (started by start)" : "no: restart with start --continue") : "not run inside a session";
    const kitInSession = process.env.CLAUDECODE
      ? process.env[KIT_HOOKS_ENV] === "on" ? "yes (started by start)" : "only if a settings file carries them: restart with start --continue"
      : "not run inside a session";
    return {
      hook: { scope, file: p },
      hooks: [
        { event: "SessionStart", state: ok(s, startCmd, "SessionStart"), command: s ?? startCmd },
        { event: "PreToolUse", state: ok(g, gateCmd, "PreToolUse"), command: g ?? gateCmd },
        { event: "Stop (ask check)", state: hasCommand(current, "Stop", "ask-check") ? "installed" : dir && askHookInFiles(dir) ? `in ${askHookInFiles(dir)}` : "start, when console.ask_check is set", command: `${base} ${ASK_HOOK.sub}` },
        ...WORKTREE_HOOKS.map((w) => ({
          event: w.event === "PreToolUse" ? "PreToolUse (Bash)" : w.event,
          state: hasCommand(current, w.event, w.sub) ? "installed" : "start",
          command: `${base} ${w.sub}`,
        })),
      ],
      cold_start_hooks: `start passes each one no settings file carries (state start); this session has them: ${kitInSession}`,
      worktree_hooks: `passed by start in --settings, not written here; this session has them: ${inSession}`,
    };
  }

  if (sub === "install") {
    const [a, c1] = computeSessionStartHookUpdate(current, { marker: MARKER, command: startCmd, timeoutSeconds: KIT_HOOKS[0]!.timeout });
    const [b, c2] = upsertPreTool(a, gateCmd);
    if (!c1 && !c2) return { hook: `already installed in ${p} (no-op)` };
    writeSettings(p, b);
    return { hook: `installed in ${p}`, session_start: startCmd, pre_tool_use: gateCmd };
  }

  const [a, c1] = computeSessionStartHookRemoval(current, MARKER);
  const [b, c2] = removePreTool(a);
  if (!c1 && !c2) return { hook: `not installed in ${p} (no-op)` };
  writeSettings(p, b);
  return { hook: `removed from ${p}` };
}
