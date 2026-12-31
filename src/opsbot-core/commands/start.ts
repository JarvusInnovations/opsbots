/**
 * start — launch the bot's Claude Code session with the flags opsbot.json implies, so no
 * operator (or herdr agent definition) has to remember them. Builds:
 *
 *   claude --permission-mode <loop.permission_mode>  (default auto)
 *          [--model <loop.model>]
 *          --settings '{"autoCompactEnabled":true,"idleCompaction":false,"autoMemoryEnabled":true,
 *                       "autoMemoryDirectory":"<root>/<memory.dir>","env":{"CLAUDE_CODE_AUTO_COMPACT_WINDOW":"<tokens>",
 *                       "OPSBOT_IDLE_COMPACTION":"off"}}'
 *                                                       (compaction can never be off for a bot, and idle
 *                                                       compaction always is: a bot idles by design, between
 *                                                       cycles and asleep, and has its own window and sleep.
 *                                                       Claude Code has no environment variable for idle
 *                                                       compaction alone, so OPSBOT_IDLE_COMPACTION is the
 *                                                       kit's own mark that start set it, which session drift
 *                                                       reads from inside the session. The window
 *                                                       is the env var, the one control Claude Code honors:
 *                                                       the --autocompact flag and autoCompactWindow were
 *                                                       ignored on two bots, the env var works on a third.
 *                                                       Auto memory lives in the repo, committed with the
 *                                                       cycles; with memory: false it is off, as
 *                                                       autoMemoryEnabled false plus
 *                                                       CLAUDE_CODE_DISABLE_AUTO_MEMORY=1. Claude Code takes
 *                                                       one --settings value, so it is all one object)
 *                                                       (the same object carries the worktree hooks:
 *                                                       PreToolUse on Bash → `worktree guard`,
 *                                                       WorktreeCreate/WorktreeRemove → `worktree
 *                                                       create-hook`/`remove-hook`, and in its env
 *                                                       TREEHOUSE_ROOT, TREEHOUSE_NO_UPDATE_CHECK and
 *                                                       the mark OPSBOT_WORKTREE_HOOKS=on. Claude Code
 *                                                       adds --settings hooks to the settings files'
 *                                                       hooks; it does not replace them)
 *                                                       (and the two cold-start hooks, SessionStart →
 *                                                       `cold-start --write` and PreToolUse on every
 *                                                       tool → `gate check`, each one no settings file
 *                                                       the session loads carries already, with the
 *                                                       mark OPSBOT_KIT_HOOKS=on; so a bot needs no
 *                                                       hook in a file, and one that has them there
 *                                                       never runs them twice)
 *                                                       (and, with console.ask_check set, a Stop
 *                                                       hook → `ask-check --hook`, unless a file
 *                                                       carries it)
 *                                                       (and the bot's stream environment:
 *                                                       SLACK_AXI_CONFIG_DIR from
 *                                                       streams.slack.config_dir)
 *          [--resume <id | name>]                      (with --continue: resume the session that last
 *                                                       ran a cycle here, by id; when none is
 *                                                       recorded, by loop.session_name)
 *          --name <loop.session_name>                  (bot:<name> by default)
 *          [extra args after --]
 *          "<loop.prompt>"                             (the first message, so the loop starts)
 *
 * First it refuses (exit 2) when agent-recall-axi is not on this process's PATH (which the session
 * inherits) or on the units' rendered PATH: without it the bot cannot read its own past sessions.
 *
 * --dry-run prints the argv instead of running it. Otherwise execs claude with inherited
 * stdio and exits with its code. A bot's repo carries a two-line bin/start shim that calls this.
 */
import { MODE_MODEL, type LoopMode } from "../settings.js";
import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { memoryDir } from "../memory.js";
import { encode } from "@toon-format/toon";
import { parseArgs, setExit } from "../args.js";
import { findRoot } from "../repo.js";
import { trySettings } from "../settings.js";
import { readLoopSession } from "../state.js";
import { absoluteInvocation, siblingInvocation } from "../invocation.js";
import { rootFrom, TREEHOUSE_ENV, WORKTREE_HOOKS_ENV } from "../treehouse.js";
import { markWriter, writerOf } from "./logbranch.js";
import { ASK_HOOK, KIT_HOOKS, KIT_HOOKS_ENV, askHookInFiles, kitHooksInFiles } from "./hook.js";
import { streamEnvOf } from "../settings.js";
import { resolveOn } from "../unitpath.js";
import { unitPathValue } from "./infra.js";
import { runtimeFor } from "../runtime.js";
import { readStartRecord, startLine, trustCheckout, watchStart, writeStartRecord, type StartRecord } from "../startcheck.js";

/** start's watch, in ms (test-only overrides): every 2 s, for 2 min, resending after 30 s idle. */
function envMs(name: string, dflt: number): number {
  const v = process.env[name];
  return v && /^\d+$/.test(v) ? Number(v) : dflt;
}

const USAGE = "start [--continue] [--dry-run] [--status] [-- <extra claude args>]";

/** What `start` says when it is not inside herdr, the only runtime adapter: herdr sets HERDR_ENV in
 * every pane. The session still starts; only the nudge (and the backstop and the sleep timer, which
 * type through the same adapter) cannot reach it. */
export function runtimeNotice(env: NodeJS.ProcessEnv = process.env): string | null {
  if (env.HERDR_ENV) return null;
  return "not inside herdr (HERDR_ENV is not set): the session will run cycles, but the nudge cannot reach it, so a stopped loop waits for a person to restart it. herdr is the only runtime the kit supports: run `herdr`, then start the session in one of its panes";
}

/** The one tool a session cannot run without: step 2 of the pack's *Look before you ask*, and
 * the only way back to what a compaction or a restart took. */
export const RECALL = "agent-recall-axi";
export const RECALL_INSTALL = `npm install -g ${RECALL} && ${RECALL} setup hooks --scope user --agent claude`;

/** Null when agent-recall-axi resolves on both PATHs: the one the session inherits (start's own)
 * and the units' rendered one (specs/skills/opsbot-core.md, *The units' PATH*); else the refusal,
 * naming each PATH that lacks it, with the install commands. */
export function recallRefusal(sessionPath: string, unitPath: string): { error: string; help: string[] } | null {
  const lacks: string[] = [];
  if (!resolveOn(RECALL, sessionPath)) lacks.push("this shell's PATH, which the session inherits");
  if (!resolveOn(RECALL, unitPath)) lacks.push("the units' PATH (host.path_prepend, then the bot user's login PATH)");
  if (!lacks.length) return null;
  return {
    error: `refused: ${RECALL} is not found on ${lacks.join(", nor on ")}. It is required: a bot that cannot read its own past sessions cannot recover what a compaction or a restart took`,
    help: [
      `Install it and its session hook as the bot's user: ${RECALL_INSTALL}`,
      `Or run \`${siblingInvocation("opsbot-host")} bootstrap\`, which installs both`,
      "Then open a new shell (or `source ~/.bashrc`) and start again",
    ],
  };
}

/** "750k" → 750000, "1m" → 1000000, a bare number as is; null when unset or unreadable. */
export function autocompactTokens(v: string | null): number | null {
  if (!v) return null;
  const m = String(v).trim().toLowerCase().match(/^(\d+(?:\.\d+)?)\s*([km]?)$/);
  if (!m) return null;
  const n = Number(m[1]) * (m[2] === "m" ? 1_000_000 : m[2] === "k" ? 1_000 : 1);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : null;
}

/** The auto-memory part of the one --settings object: the repo's directory, or off. Undefined
 * (a caller that does not say) adds nothing. */
export function memorySettings(memory: string | false | undefined): { settings: Record<string, unknown>; env: Record<string, string> } {
  if (memory === undefined) return { settings: {}, env: {} };
  if (memory === false) return { settings: { autoMemoryEnabled: false }, env: { CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" } };
  return { settings: { autoMemoryEnabled: true, autoMemoryDirectory: memory }, env: {} };
}

/** What start sets in every session's environment besides the window and memory: the kit's mark
 * that idle compaction is off (Claude Code itself is told by `idleCompaction: false`). */
export const IDLE_COMPACTION_ENV = "OPSBOT_IDLE_COMPACTION";
export const START_ENV: Record<string, string> = { [IDLE_COMPACTION_ENV]: "off" };

/** The worktree hooks `start` passes, each running the core by its absolute path
 * (specs/skills/opsbot-core.md, Worktrees). */
export function worktreeHooks(core: string): Record<string, unknown> {
  const cmd = (sub: string, timeout: number) => ({ type: "command", command: `${core} worktree ${sub}`, timeout });
  return {
    PreToolUse: [{ matcher: "Bash", hooks: [cmd("guard", 10)] }],
    WorktreeCreate: [{ hooks: [cmd("create-hook", 300)] }],
    WorktreeRemove: [{ hooks: [cmd("remove-hook", 120)] }],
  };
}

/** The two cold-start hooks `start` passes, each running the core by its absolute path, less the
 * ones a settings file the session loads already carries (`skip`). */
export function kitHooks(core: string, skip: Partial<Record<"SessionStart" | "PreToolUse", unknown>> = {}): Record<string, unknown[]> {
  const out: Record<string, unknown[]> = {};
  for (const k of KIT_HOOKS) {
    if (skip[k.event]) continue;
    out[k.event] = [{ matcher: k.matcher, hooks: [{ type: "command", command: `${core} ${k.sub}`, timeout: k.timeout }] }];
  }
  return out;
}

/** Hook objects merged event by event: the groups of each, in order. */
export function mergeHooks(...parts: Array<Record<string, unknown>>): Record<string, unknown[]> {
  const out: Record<string, unknown[]> = {};
  for (const p of parts) for (const [ev, groups] of Object.entries(p)) out[ev] = [...(out[ev] ?? []), ...(groups as unknown[])];
  return out;
}

/** The env the worktree part of `start` sets: the root, no update check, and the mark. */
export function worktreeEnv(root: string): Record<string, string> {
  return { TREEHOUSE_ROOT: root, ...TREEHOUSE_ENV, [WORKTREE_HOOKS_ENV]: "on" };
}

export function startArgv(s: { loop: { prompt: string; autocompact: string | null; model: string | null; permission_mode: string; mode?: LoopMode; session_name?: string } }, opts: { cont: boolean; extra: string[]; loopSession?: string | null; memory?: string | false; worktrees?: { root: string; core: string }; kit?: { core: string; skip: Partial<Record<"SessionStart" | "PreToolUse", unknown>>; ask?: boolean }; env?: Record<string, string> }): string[] {
  const argv = ["claude", "--permission-mode", s.loop.permission_mode];
  // loop.model wins; else the mode's class (strategist → fable, dispatcher → opus)
  const model = s.loop.model ?? (s.loop.mode ? MODE_MODEL[s.loop.mode] : null);
  if (model) argv.push("--model", model);
  const window = autocompactTokens(s.loop.autocompact);
  const mem = memorySettings(opts.memory);
  const wt = opts.worktrees;
  const kit = opts.kit;
  const env = { ...(window ? { CLAUDE_CODE_AUTO_COMPACT_WINDOW: String(window) } : {}), ...mem.env, ...START_ENV, ...(wt ? worktreeEnv(wt.root) : {}), ...(kit ? { [KIT_HOOKS_ENV]: "on" } : {}), ...(opts.env ?? {}) };
  const ask = kit?.ask ? { [ASK_HOOK.event]: [{ hooks: [{ type: "command", command: `${kit.core} ${ASK_HOOK.sub}`, timeout: ASK_HOOK.timeout }] }] } : {};
  const hooks = mergeHooks(kit ? kitHooks(kit.core, kit.skip) : {}, ask, wt ? worktreeHooks(wt.core) : {});
  // idleCompaction false: a bot idles by design and must never be compacted for it
  argv.push("--settings", JSON.stringify({ autoCompactEnabled: true, idleCompaction: false, ...mem.settings, env, ...(Object.keys(hooks).length ? { hooks } : {}) }));
  // The main session carries a name (loop.session_name, bot:<name> by default): set when it
  // is created, shown in the picker and the terminal title, and how it is found again.
  // Resuming: by id when a cycle has recorded one (exact); else by that name. Never "the most
  // recent session in the directory": a person's session opened in the bot's checkout would be
  // that. A name that matches nothing, or more than one session, opens Claude Code's picker,
  // which the operator sees; that is the loud failure, not a wrong session.
  const name = s.loop.session_name;
  if (opts.cont) argv.push(...(opts.loopSession ? ["--resume", opts.loopSession] : name ? ["--resume", name] : ["--continue"]));
  if (name) argv.push("--name", name);
  argv.push(...opts.extra);
  argv.push(s.loop.prompt);
  return argv;
}

export async function startCommand(args: string[]): Promise<string | Record<string, unknown>> {
  const sep = args.indexOf("--");
  const own = sep >= 0 ? args.slice(0, sep) : args;
  const extra = sep >= 0 ? args.slice(sep + 1) : [];
  const { flags } = parseArgs(own, { bool: ["continue", "dry-run", "status"] }, USAGE);
  setExit(0);
  const root = findRoot();
  if (!root) { setExit(1); return { error: "not inside a git checkout", help: ["Run from the bot's repo"] }; }
  // the last start's outcome, for a setup agent that started the session headless
  if (flags.status) {
    const rec = readStartRecord(root);
    return rec ? { start: rec } : { start: "no record: start has not run in this checkout" };
  }
  const s = trySettings(root);
  if (!s) { setExit(1); return { error: "opsbot.json is missing or invalid", help: ["Run `settings validate`"] }; }
  // auto memory in the repo (memory.dir as an absolute path), or off with memory: false
  const memory = memoryDir(root, s) ?? false;
  // the worktree root (settings that loaded have a valid one; the checkout test is the one left)
  const wt = { root: rootFrom(s.worktrees.root ?? undefined, root).root, core: absoluteInvocation() };
  // a checkout marked never to write the log is a person's clone: the loop does not run there
  const w = writerOf(root);
  if (w.set && !w.writer) {
    setExit(2);
    return { error: `refused: this checkout is not the bot's (${w.why})`, help: ["Run start in the bot's own checkout, or `git config --unset opsbot.writer` here if this is it"] };
  }
  // agent-recall-axi on the session's PATH and the units': without it the bot cannot recover
  // what a compaction took, so no session starts (a dry run says the same)
  const recall = recallRefusal(process.env.PATH ?? "", unitPathValue(s));
  if (recall) { setExit(2); return recall; }
  const streamEnv = streamEnvOf(s);
  const kit = { core: wt.core, skip: kitHooksInFiles(root), ask: !!s.console.ask_check && !askHookInFiles(root) };
  const argv = startArgv(s, { cont: flags["continue"] === true, extra, loopSession: readLoopSession(root), memory, worktrees: wt, kit, env: streamEnv });
  const notice = runtimeNotice();
  if (flags["dry-run"]) {
    const t = trustCheckout(root, { dry: true });
    return { start: "would run", cwd: root, ...(notice ? { runtime: notice } : {}), trust: t.trust === "skipped" ? `skipped: ${t.why}` : `${t.trust} (${t.file})`, argv };
  }
  if (notice) process.stderr.write(`start: ${notice}\n`);
  // the workspace trust dialog would hold the first prompt: mark the checkout trusted first
  const t = trustCheckout(root);
  if (t.trust === "set") process.stderr.write(`start: marked this checkout trusted for Claude Code (projects["${root}"].hasTrustDialogAccepted in ${t.file}), so the trust dialog does not hold the first prompt\n`);
  else if (t.trust === "skipped") process.stderr.write(`start: did not mark this checkout trusted for Claude Code: ${t.why}\n`);
  // the first memory write needs its directory
  if (memory) mkdirSync(memory, { recursive: true });
  // the checkout the loop runs in is the one that writes the log (an explicit value is kept)
  markWriter(root);
  // the env vars also go into the process environment: certain to be read at startup
  const window = autocompactTokens(s.loop.autocompact);
  const env: NodeJS.ProcessEnv = { ...process.env, ...(window ? { CLAUDE_CODE_AUTO_COMPACT_WINDOW: String(window) } : {}), ...memorySettings(memory).env, ...START_ENV, ...worktreeEnv(wt.root), [KIT_HOOKS_ENV]: "on", ...streamEnv };
  // an inherited switch must not turn off the memory opsbot.json turns on
  if (memory) delete env.CLAUDE_CODE_DISABLE_AUTO_MEMORY;
  return launchAndWatch(root, s, argv, env, !notice || !!process.env.OPSBOT_RUNTIME_FAKE);
}

/** Run claude as a child in this terminal and, inside herdr, watch that the loop began
 * (specs/skills/opsbot-core.md, *Confirming the loop began*). Exits with claude's code, or 3 when
 * claude exited 0 and the loop was never confirmed. */
async function launchAndWatch(root: string, s: NonNullable<ReturnType<typeof trySettings>>, argv: string[], env: NodeJS.ProcessEnv, observable: boolean): Promise<string | Record<string, unknown>> {
  const launch = Date.now();
  const child = spawn(argv[0]!, argv.slice(1), { cwd: root, stdio: "inherit", env });
  let exited = false;
  const done = new Promise<{ code: number | null; error?: Error }>((resolve) => {
    child.on("error", (error) => { exited = true; resolve({ code: null, error }); });
    child.on("exit", (code, signal) => { exited = true; resolve({ code: code ?? (signal ? 128 : 1) }); });
  });
  // the terminal's Ctrl-C reaches claude itself; start must outlive it to report
  const ignore = () => {};
  process.on("SIGINT", ignore);
  let rec: StartRecord;
  if (observable) {
    rec = await watchStart({
      root,
      agent: s.runtime.agent,
      prompt: s.loop.prompt,
      rt: runtimeFor(s),
      launch,
      tickMs: envMs("OPSBOT_START_TICK_MS", 2000),
      limitMs: envMs("OPSBOT_START_LIMIT_MS", 120_000),
      settleMs: envMs("OPSBOT_START_SETTLE_MS", 30_000),
      exited: () => exited,
    });
  } else {
    rec = { at: new Date().toISOString(), outcome: "unverified", why: "not inside herdr: there is no runtime to watch the session with" };
    writeStartRecord(root, rec);
  }
  const r = await done;
  process.off("SIGINT", ignore);
  if (r.error) { setExit(1); return encode({ error: `could not start claude: ${r.error.message}`, help: ["Is `claude` on PATH for this user?"] }); }
  if (rec.outcome !== "confirmed" && rec.outcome !== "unverified") process.stderr.write(`${startLine(rec)}\n`);
  setExit(r.code !== 0 ? (r.code ?? 1) : rec.outcome === "confirmed" || rec.outcome === "unverified" ? 0 : 3);
  return "";
}
