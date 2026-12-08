/**
 * The bot's own session log (Claude Code's .jsonl), read for the cold-start pack. Three
 * layers with different standing: the operator's messages (verbatim; the highest-authority
 * record of intent), the last tool calls with their results (data), and the bot's last
 * statements (its own claims, to be checked against the record). Nothing here is
 * summarized by a model; the pack is what the model reads.
 */
import { closeSync, existsSync, openSync, readFileSync, readSync, statSync } from "node:fs";
import { loopPromptForms } from "./settings.js";

export interface Ev {
  type: string;
  subtype?: string;
  timestamp: string;
  content: unknown;
  model?: string;
  /** Claude Code's own entry (`isMeta`): a caveat, skill text, hook context; never a person. */
  meta?: boolean;
  /** A compaction summary (`isCompactSummary`), in either content form. */
  summary?: boolean;
  /** `origin.kind` when the entry carries one: `human`, `task-notification`, … */
  origin?: string;
}
interface Part { type: string; text?: string; name?: string; id?: string; input?: unknown; tool_use_id?: string; content?: unknown }

export const COMPACTION_MARK = "This session is being continued from a previous conversation";
const MIDTURN_MARK = "The user sent a new message while you were working:";

/** How much of the log's end the liveness readers load. A session log grows without bound (one
 * bot's passed 600 MB in six weeks), Node cannot hold a file past about 512 MB as one string, and
 * every question asked here is about the last minutes: did the turn end, is a monitor armed. */
export const TAIL_BYTES = 16 * 1024 * 1024;

/**
 * The log's events, oldest first. Reads at most `maxBytes` from the end of the file (the first,
 * partial line of a cut read is dropped); never throws: an unreadable log is no events.
 */
export function readEvents(path: string, maxBytes: number = TAIL_BYTES): Ev[] {
  let text: string;
  try {
    if (!existsSync(path)) return [];
    const size = statSync(path).size;
    if (size <= maxBytes) text = readFileSync(path, "utf8");
    else {
      const buf = Buffer.allocUnsafe(maxBytes);
      const fd = openSync(path, "r");
      try { readSync(fd, buf, 0, maxBytes, size - maxBytes); } finally { closeSync(fd); }
      text = buf.toString("utf8");
      text = text.slice(text.indexOf("\n") + 1);
    }
  } catch { return []; }
  const out: Ev[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      const v = JSON.parse(line);
      if (v && typeof v === "object" && typeof v.type === "string") {
        // a notification that arrives mid-turn is logged first as a queue-operation, with its text
        // at the top level; it becomes a user entry only when the turn takes it
        const e: Ev = { type: v.type, timestamp: String(v.timestamp ?? ""), content: v.message?.content ?? (v.type === "queue-operation" ? v.content : undefined) };
        if (typeof v.subtype === "string") e.subtype = v.subtype;
        if (typeof v.message?.model === "string") e.model = v.message.model;
        if (v.isMeta === true) e.meta = true;
        if (v.isCompactSummary === true) e.summary = true;
        if (typeof v.origin?.kind === "string") e.origin = v.origin.kind;
        out.push(e);
      }
    } catch { /* not an event line */ }
  }
  return out;
}

/** The model of the session's last real reply (synthetic entries are the harness, not a model). */
export function lastModel(evs: Ev[]): string | null {
  for (let i = evs.length - 1; i >= 0; i--) {
    const e = evs[i]!;
    if (e.type === "assistant" && e.model && e.model !== "<synthetic>") return e.model;
  }
  return null;
}

const parts = (c: unknown): Part[] => (Array.isArray(c) ? (c as Part[]) : []);
const partText = (c: unknown): string => (typeof c === "string" ? c : parts(c).map((p) => (p.type === "text" ? p.text ?? "" : "")).join("\n"));

/** Index of the last compaction summary, or -1. */
export function lastCompaction(evs: Ev[]): number {
  for (let i = evs.length - 1; i >= 0; i--) {
    const e = evs[i]!;
    if (e.type === "user" && typeof e.content === "string" && e.content.startsWith(COMPACTION_MARK)) return i;
  }
  return -1;
}

const NOISE = [/^<command-/, /^<local-command/, /hook success/, /^<bash-input>/, /^\[Request interrupted/];

/** The operator's own words since `from`, verbatim: turn-initial messages and mid-turn ones.
 * Claude Code's own entries (meta, a compaction summary, an origin that is not a person) are
 * never the operator's. */
export function humanMessages(evs: Ev[], from = 0): { at: string; text: string }[] {
  const out: { at: string; text: string }[] = [];
  for (const e of evs.slice(Math.max(0, from))) {
    if (e.type !== "user") continue;
    if (e.meta || e.summary || (e.origin !== undefined && e.origin !== "human")) continue;
    if (typeof e.content === "string") {
      const t = e.content.trim();
      if (!t || t.startsWith(COMPACTION_MARK) || NOISE.some((r) => r.test(t))) continue;
      out.push({ at: e.timestamp, text: t });
      continue;
    }
    for (const p of parts(e.content)) {
      if (p.type !== "text" || !p.text) continue;
      const i = p.text.indexOf(MIDTURN_MARK);
      if (i >= 0) {
        const t = p.text.slice(i + MIDTURN_MARK.length).split(/\n\s*This is how Claude Code surfaces/)[0]!.trim();
        if (t) out.push({ at: e.timestamp, text: t });
      }
    }
  }
  return out;
}

/** The last `n` tool calls with the head of their results, oldest first. */
export function toolCalls(evs: Ev[], n: number, from = 0): { at: string; name: string; input: string; result: string }[] {
  const results = new Map<string, string>();
  for (const e of evs.slice(Math.max(0, from))) for (const p of parts(e.content)) if (p.type === "tool_result" && p.tool_use_id) results.set(p.tool_use_id, partText(p.content));
  const calls: { at: string; name: string; input: string; result: string }[] = [];
  for (const e of evs.slice(Math.max(0, from))) {
    if (e.type !== "assistant") continue;
    for (const p of parts(e.content)) {
      if (p.type !== "tool_use") continue;
      const inp = p.input && typeof p.input === "object" ? (p.input as Record<string, unknown>) : {};
      const head = String(inp.command ?? inp.file_path ?? inp.prompt ?? inp.message ?? JSON.stringify(inp)).replace(/\s+/g, " ");
      calls.push({ at: e.timestamp, name: p.name ?? "?", input: head, result: (results.get(p.id ?? "") ?? "(no result recorded)").replace(/\s+/g, " ") });
    }
  }
  return calls.slice(-n);
}

/** The bot's last `n` statements, oldest first: its own claims. */
export function assistantStatements(evs: Ev[], n: number, from = 0): { at: string; text: string }[] {
  const out: { at: string; text: string }[] = [];
  for (const e of evs.slice(Math.max(0, from))) {
    if (e.type !== "assistant") continue;
    for (const p of parts(e.content)) if (p.type === "text" && p.text && p.text.trim()) out.push({ at: e.timestamp, text: p.text.trim() });
  }
  return out.slice(-n);
}

/**
 * Whether the log's last turn has ended. Claude Code writes a `system/turn_duration` entry when a
 * turn ends; one after the last assistant entry means the model is idle, whatever else is still
 * running in the background (a subagent, a monitor). No assistant entry at all is idle too.
 */
export function turnEnded(evs: Ev[]): { ended: true; at: string | null } | { ended: false; since: string } {
  let last = -1;
  for (let i = evs.length - 1; i >= 0; i--) if (evs[i]!.type === "assistant") { last = i; break; }
  if (last < 0) return { ended: true, at: null };
  for (let i = evs.length - 1; i > last; i--) {
    const e = evs[i]!;
    if (e.type === "system" && e.subtype === "turn_duration") return { ended: true, at: e.timestamp || null };
  }
  return { ended: false, since: evs[last]!.timestamp };
}

export interface MonitorCall { at: string; timeoutMs: number; description: string; command: string; ended: boolean }

/**
 * The last Monitor the session armed that matches: a string is a file its command names (the
 * per-file live wake), a function picks by the call's command and description (the schedule
 * monitor, by its description). Returns when, its deadline, its command, and whether the log
 * already shows it ending (its event delivered, its expiry, its stop, `cycle due`). `ended` is
 * read from later user-side text that names the monitor's description together with an ending word.
 */
export function lastMonitorCall(evs: Ev[], match: string | ((call: { command: string; description: string }) => boolean)): MonitorCall | null {
  for (let i = evs.length - 1; i >= 0; i--) {
    const e = evs[i]!;
    if (e.type !== "assistant") continue;
    for (const p of parts(e.content)) {
      if (p.type !== "tool_use" || p.name !== "Monitor") continue;
      const inp = p.input && typeof p.input === "object" ? (p.input as Record<string, unknown>) : {};
      const cmd = String(inp.command ?? "");
      const description = String(inp.description ?? "");
      if (typeof match === "string" ? !cmd.includes(match) : !match({ command: cmd, description })) continue;
      const timeoutMs = typeof inp.timeout_ms === "number" ? inp.timeout_ms : 300_000;
      let ended = false;
      if (description) {
        for (let j = i + 1; j < evs.length && !ended; j++) {
          const u = evs[j]!;
          if (u.type !== "user" && u.type !== "queue-operation") continue;
          const t = partText(u.content);
          if (t.includes(description) && /\b(exited|expired|stopped|ended|event|timed out|killed|cycle due)\b/i.test(t)) ended = true;
        }
      }
      return { at: e.timestamp, timeoutMs, description, command: cmd, ended };
    }
  }
  return null;
}

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + "…" : s);
const hhmm = (ts: string) => (ts.length >= 16 ? ts.slice(11, 16) + "Z" : ts);

/**
 * The pack section. Operator messages first and whole (clipped only past `perMessage`
 * chars), then the last tool calls as data, then the bot's last statements flagged as
 * claims; `since` is the last compaction when there is one, else the whole log.
 */
export function sessionLogSection(path: string, opts: { calls?: number; statements?: number; perMessage?: number; loopPrompt?: string } = {}): string | null {
  const evs = readEvents(path);
  if (evs.length === 0) return null;
  // just after the last compaction; the whole log, its first entry included, when there is none
  const compacted = lastCompaction(evs);
  const start = compacted >= 0 ? compacted + 1 : 0;
  const scope = compacted >= 0 ? "since the last compaction" : "this session";
  // the loop prompt is typed by the nudge and the bot's wakeups, not the operator speaking
  const forms = loopPromptForms(opts.loopPrompt ?? "");
  const human = humanMessages(evs, start).filter((h) => !forms.some((f) => h.text.trim().startsWith(f)));
  const calls = toolCalls(evs, opts.calls ?? 12, start);
  const said = assistantStatements(evs, opts.statements ?? 3, start);
  const pm = opts.perMessage ?? 700;
  const lines: string[] = [];
  lines.push(`From your own session log (${scope}; ${path}). Three layers, different standing:`);
  lines.push(`• The operator's words, verbatim: the highest authority here. ${human.length === 0 ? "(none in this window)" : ""}`);
  for (const h of human) lines.push(`  ${hhmm(h.at)} » ${clip(h.text.replace(/\n+/g, " ⏎ "), pm)}`);
  lines.push(`• Your last ${calls.length} tool calls, as data (what ran, what came back):`);
  for (const c of calls) lines.push(`  ${hhmm(c.at)} ${c.name} ${clip(c.input, 110)} → ${clip(c.result, 110)}`);
  lines.push(`• Your last statements, as your own claims (check them against the record and the results above):`);
  for (const s of said) lines.push(`  ${hhmm(s.at)} “${clip(s.text.replace(/\n+/g, " ⏎ "), 240)}”`);
  return lines.join("\n");
}

/**
 * The pack section read through agent-recall-axi (the published session-log library): its
 * reader knows the log's structure (compaction boundaries, queued mid-turn messages, hook
 * output, subagent logs) where the reader above keys on rendered text. Three layers, each with
 * its own share so one long operator message cannot crowd out the bot's last actions: the
 * operator's messages since the last compaction, newest kept whole, older ones counted with the
 * exact command that prints them; the last tool calls with their status; the bot's last
 * statements. Returns null when the library cannot read the log, so the caller falls back.
 */
export async function sessionLogSectionLib(
  path: string,
  opts: { humanBudget?: number; calls?: number; statements?: number; loopPrompt?: string } = {},
): Promise<string | null> {
  try {
    const lib = await import("agent-recall-axi");
    const session = await lib.openSession(path);
    // Every H-class message of the window, minus the loop prompt (the nudge and the bot's own
    // wakeups type it; it is not the operator speaking), then newest first, whole, to the budget.
    const all = (await lib.humanMessages(session, { window: "last", budget: 0 })).messages;
    const forms = loopPromptForms(opts.loopPrompt ?? "");
    const spoken = forms.length ? all.filter((m) => { const t = String(m.text ?? "").trim(); return !forms.some((f) => t.startsWith(f)); }) : all;
    const budget = opts.humanBudget ?? 2400;
    const kept: typeof spoken = [];
    let used = 0;
    for (let i = spoken.length - 1; i >= 0; i--) {
      const b = Buffer.byteLength(String(spoken[i]!.text ?? ""), "utf8") + 40;
      if (kept.length > 0 && used + b > budget) break;
      kept.unshift(spoken[i]!);
      used += b;
    }
    const hm = { messages: kept, omitted: spoken.length - kept.length, continueTo: kept.length && spoken.length > kept.length ? kept[0]!.id : undefined };
    const calls = await lib.tail(session, opts.calls ?? 10, { kinds: ["call"] });
    const said = await lib.tail(session, opts.statements ?? 3, { kinds: ["assistant"] });
    const id = (e: { id: Parameters<typeof lib.formatId>[0] }) => lib.formatId(e.id);
    const one = (s: string) => s.replace(/\s*\n+\s*/g, " ⏎ ");
    const status = (e: Record<string, unknown>) => {
      const st = e.status as { state?: string; size?: number } | undefined;
      return st?.state ? `${st.state}${typeof st.size === "number" ? ` ${st.size}` : ""}` : "?";
    };
    const s8 = id(hm.messages[0] ?? calls[0] ?? said[0] ?? { id: { session: "", seq: 0 } }).split(":")[0];
    const lines: string[] = [];
    lines.push(`From your own session log (since the last compaction; ${path}), read by agent-recall-axi. Three layers, different standing:`);
    lines.push(`• The operator's words, verbatim: the highest authority here.${hm.messages.length === 0 ? " (none in this window)" : ""}`);
    if (hm.omitted > 0) {
      lines.push(`  ${hm.omitted} earlier message${hm.omitted === 1 ? "" : "s"} not shown here; read them before acting on anything they may have said: npx -y agent-recall-axi human ${path} --window last${hm.continueTo ? ` --to ${lib.formatId(hm.continueTo)}` : ""} --budget 0`);
    }
    for (const m of hm.messages) lines.push(`  ${String(m.t).slice(11, 16)}Z ${id(m)} » ${one(String(m.text ?? ""))}`);
    lines.push(`• Your last ${calls.length} tool calls, as data (what ran, how it came back):`);
    for (const c of calls) {
      const r = c as unknown as Record<string, unknown>;
      const target = one(String(r.target ?? r.text ?? "")).slice(0, 110);
      lines.push(`  ${String(c.t).slice(11, 16)}Z ${id(c)} ${String(r.tool ?? "?")} ${target} → ${status(r)}`);
    }
    lines.push("• Your last statements, as your own claims (check them against the record and the results above):");
    for (const a of said) lines.push(`  ${String(a.t).slice(11, 16)}Z “${one(String(a.text ?? "")).slice(0, 240)}”`);
    lines.push(`  Zoom on any id: npx -y agent-recall-axi show <id> (session ${s8}).`);
    return lines.join("\n");
  } catch {
    return null;
  }
}
