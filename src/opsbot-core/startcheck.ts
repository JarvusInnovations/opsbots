/**
 * After `start` launches the session: confirm the loop began, resend the prompt at most once,
 * and say plainly when a dialog holds it (specs/skills/opsbot-core.md, *Confirming the loop
 * began*). Also the one thing done before the launch: mark the checkout trusted in Claude Code's
 * state file, the documented way, so the workspace trust dialog cannot hold the first prompt.
 *
 * `decide` is the whole policy, a pure function of what was seen; `watchStart` feeds it from the
 * runtime adapter and the checkout every tick, and acts on what it says. Kept apart from the
 * nudge and the runtime's own classification on purpose.
 */
import { existsSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { cycleBegunSince } from "./backstop.js";
import { gitPath } from "./repo.js";
import { readEvents } from "./transcript.js";
import { sessionPointer } from "./commands/coldstart.js";
import type { AgentStatus, RuntimeAdapter } from "./runtime.js";

// ------------------------------------------------------------------ trust, before the launch

/** Claude Code's own state file: `$CLAUDE_CONFIG_DIR/.claude.json`, else `~/.claude.json`. */
export function claudeStateFile(env: NodeJS.ProcessEnv = process.env): string {
  return env.CLAUDE_CONFIG_DIR ? join(env.CLAUDE_CONFIG_DIR, ".claude.json") : join(env.HOME || homedir(), ".claude.json");
}

export type Trust =
  | { trust: "already"; file: string }
  | { trust: "set" | "would set"; file: string }
  | { trust: "skipped"; file: string; why: string };

/**
 * Mark `root` trusted (`projects[root].hasTrustDialogAccepted: true`) when the state file exists,
 * parses as an object and does not already say so. Never creates the file, never touches another
 * key, leaves an unreadable file alone. `dry` writes nothing.
 */
export function trustCheckout(root: string, opts: { dry?: boolean; env?: NodeJS.ProcessEnv } = {}): Trust {
  const file = claudeStateFile(opts.env);
  if (!existsSync(file)) return { trust: "skipped", file, why: "no Claude Code state file yet (sign Claude Code in as this user first)" };
  let state: unknown;
  try { state = JSON.parse(readFileSync(file, "utf8")); } catch { return { trust: "skipped", file, why: "the state file does not parse; left alone" }; }
  if (!state || typeof state !== "object" || Array.isArray(state)) return { trust: "skipped", file, why: "the state file is not an object; left alone" };
  const s = state as Record<string, unknown>;
  const projects = s.projects && typeof s.projects === "object" && !Array.isArray(s.projects) ? (s.projects as Record<string, unknown>) : {};
  const cur = projects[root] && typeof projects[root] === "object" && !Array.isArray(projects[root]) ? (projects[root] as Record<string, unknown>) : {};
  if (cur.hasTrustDialogAccepted === true) return { trust: "already", file };
  if (opts.dry) return { trust: "would set", file };
  const next = { ...s, projects: { ...projects, [root]: { ...cur, hasTrustDialogAccepted: true } } };
  const tmp = `${file}.opsbot-${process.pid}`;
  try {
    writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, { mode: statSync(file).mode & 0o777 });
    renameSync(tmp, file);
  } catch (e) {
    return { trust: "skipped", file, why: `could not write it: ${e instanceof Error ? e.message.split("\n")[0] : String(e)}` };
  }
  return { trust: "set", file };
}

// ------------------------------------------------------------------ the policy

/** The workspace trust dialog's wording, as Claude Code shows it (any one line matches). */
const TRUST_DIALOG = [/is this a project you created or one you trust/i, /do you trust the files in this folder/i, /yes, i trust this folder/i];
export const TRUST_HELP = "the workspace trust dialog is open: attach with `herdr` (as the bot's user) and choose \"Yes, I trust this folder\" (Enter). start marks the checkout trusted before it launches; this shows when it could not";

/** A known dialog in the pane's text, or null. */
export function dialogIn(text: string): "trust" | null {
  return TRUST_DIALOG.some((re) => re.test(text)) ? "trust" : null;
}

/** Whether the prompt sits typed in the input: its first words in the pane's last few lines. */
export function promptTyped(text: string, prompt: string): boolean {
  const head = prompt.replace(/\s+/g, " ").trim().slice(0, 40);
  if (!head) return false;
  const tail = text.split("\n").slice(-12).join(" ").replace(/\s+/g, " ");
  return tail.includes(head);
}

export interface Seen {
  /** ms since the launch */
  elapsed: number;
  /** a cycle begun since the launch, a turn taken, or a user message since the launch */
  evidence: string | null;
  /** the runtime's view; null when it could not find the session */
  status: AgentStatus | null;
  findError?: string;
  pane: string;
}

export interface Watch {
  resent: boolean;
  idleSince: number | null;
}

export type Step =
  | { act: "confirmed"; why: string }
  | { act: "dialog"; dialog: "trust" | "other"; help: string }
  | { act: "resend"; how: "enter" | "prompt" }
  | { act: "wait"; why: string };

/** One tick's decision. Never resends twice, into a turn, or into a dialog. */
export function decide(seen: Seen, w: Watch, prompt: string, settleMs: number): Step {
  if (seen.evidence) return { act: "confirmed", why: seen.evidence };
  if (seen.status === null) return { act: "wait", why: `the runtime cannot find the session${seen.findError ? ` (${seen.findError})` : ""}` };
  if (seen.status === "working") return { act: "confirmed", why: "the prompt was taken: a turn is running" };
  if (seen.status === "done") return { act: "confirmed", why: "the prompt was taken: a turn ran" };
  const d = dialogIn(seen.pane);
  if (d === "trust") return { act: "dialog", dialog: "trust", help: TRUST_HELP };
  if (seen.status === "blocked") return { act: "dialog", dialog: "other", help: "a dialog is open in the session: attach with `herdr` (as the bot's user), answer it, and the check resends the prompt if it is still not sent" };
  if (seen.status !== "idle") return { act: "wait", why: `the runtime cannot tell what the session is doing (${seen.status})` };
  if (w.resent) return { act: "wait", why: "idle after the one resend" };
  if (w.idleSince === null || seen.elapsed - w.idleSince < settleMs) return { act: "wait", why: "idle; waiting for the prompt to be taken" };
  return { act: "resend", how: promptTyped(seen.pane, prompt) ? "enter" : "prompt" };
}

// ------------------------------------------------------------------ the record

export type StartRecord = { at: string; outcome: "watching" | "confirmed" | "dialog" | "resent" | "unconfirmed" | "unverified"; why: string; resent?: string; dialog?: string; help?: string };

export function startRecordFile(root: string): string {
  return gitPath(root, "opsbot-start");
}

export function writeStartRecord(root: string, r: StartRecord): void {
  try { writeFileSync(startRecordFile(root), `${JSON.stringify(r)}\n`); } catch { /* a convenience */ }
}

export function readStartRecord(root: string): StartRecord | null {
  try { return JSON.parse(readFileSync(startRecordFile(root), "utf8")) as StartRecord; } catch { return null; }
}

// ------------------------------------------------------------------ the evidence

/** Something in the checkout or the session log that says the loop began since `launch`. */
export function loopEvidence(root: string, launch: number, log: string | undefined): string | null {
  // files written since the launch only: a lock or a session id left from before says nothing
  const since = (name: string) => { try { return statSync(gitPath(root, name)).mtimeMs >= launch; } catch { return false; } };
  if (since("opsbot-cycle.lock")) return "a cycle is running";
  if (since("opsbot-loop-session")) return "a cycle began";
  try { if (cycleBegunSince(root, launch)) return "a cycle began"; } catch { /* no log branch yet */ }
  const path = log ?? sessionPointer(root)?.transcript_path;
  if (path) {
    const taken = readEvents(path).some((e) => e.type === "user" && !e.meta && Date.parse(e.timestamp) >= launch);
    if (taken) return "the prompt was taken: the session log has it";
  }
  return null;
}

// ------------------------------------------------------------------ the watch

export interface WatchDeps {
  root: string;
  agent: string;
  prompt: string;
  rt: RuntimeAdapter;
  launch: number;
  tickMs: number;
  limitMs: number;
  settleMs: number;
  /** resolves when the session exits: the watch stops */
  exited: () => boolean;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

/** Watch until confirmed, the limit, or the session's exit; returns the final record. */
export async function watchStart(d: WatchDeps): Promise<StartRecord> {
  const now = d.now ?? Date.now;
  const sleep = d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const w: Watch = { resent: false, idleSince: null };
  const at = () => new Date(now()).toISOString();
  let rec: StartRecord = { at: at(), outcome: "watching", why: "the session is starting" };
  writeStartRecord(d.root, rec);
  let last = rec.why;
  let resentHow: string | undefined;
  while (!d.exited()) {
    const elapsed = now() - d.launch;
    const found = d.rt.get(d.agent);
    const log = found.ok ? found.log : undefined;
    const read = found.ok && d.rt.read ? d.rt.read(d.agent, 40) : null;
    const seen: Seen = {
      elapsed,
      evidence: loopEvidence(d.root, d.launch, log),
      status: found.ok ? found.status : null,
      ...(found.ok ? {} : { findError: `${found.code}: ${found.message}` }),
      pane: read && read.ok ? read.text : "",
    };
    if (seen.status === "idle") { if (w.idleSince === null) w.idleSince = elapsed; } else w.idleSince = null;
    const step = decide(seen, w, d.prompt, d.settleMs);
    const extra = { ...(resentHow ? { resent: resentHow } : {}) };
    if (step.act === "confirmed") {
      rec = { at: at(), outcome: "confirmed", why: step.why, ...extra };
      writeStartRecord(d.root, rec);
      return rec;
    }
    if (step.act === "dialog") {
      last = step.help;
      rec = { at: at(), outcome: "dialog", why: step.dialog === "trust" ? "the workspace trust dialog holds the prompt" : "a dialog holds the prompt", dialog: step.dialog, help: step.help, ...extra };
      writeStartRecord(d.root, rec);
    } else if (step.act === "resend") {
      w.resent = true;
      w.idleSince = null;
      const r = step.how === "enter" && d.rt.keys ? d.rt.keys(d.agent, ["enter"]) : d.rt.prompt(d.agent, d.prompt);
      resentHow = step.how === "enter" && d.rt.keys ? "pressed Enter on the typed prompt" : "typed the prompt";
      if (!r.ok) resentHow += ` (the runtime said ${r.code}: ${r.message})`;
      last = `idle with the prompt not sent; ${resentHow}`;
      rec = { at: at(), outcome: "resent", why: last, resent: resentHow };
      writeStartRecord(d.root, rec);
    } else {
      last = step.why;
    }
    if (elapsed >= d.limitMs) break;
    await sleep(d.tickMs);
  }
  if (d.exited()) last = `the session exited before the loop was confirmed (last seen: ${last})`;
  rec = {
    at: at(),
    outcome: "unconfirmed",
    why: last,
    ...(resentHow ? { resent: resentHow } : {}),
    ...(rec.dialog ? { dialog: rec.dialog } : {}),
    help: rec.help ?? "attach with `herdr` (as the bot's user) and look at the session; send the loop prompt once by hand if it sits unsent (`opsbot-core nudge --now`)",
  };
  writeStartRecord(d.root, rec);
  return rec;
}

/** The record as one line for stderr. */
export function startLine(r: StartRecord): string {
  return `start: loop ${r.outcome}: ${r.why}${r.help && r.outcome !== "confirmed" ? `. ${r.help}` : ""}`;
}
