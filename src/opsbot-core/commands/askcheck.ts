/**
 * ask-check [--hook] [--transcript <jsonl>] — "record first, never ask in the terminal" as a
 * Stop hook (specs/skills/opsbot-core.md, The console, and the record: *The ask check*).
 *
 * Reads the last reply of the session transcript. A sentence that ends in `?` or holds a tell
 * ("should I", "want me to", "let me know", …), outside code blocks, `>` quotes, inline code and
 * quoted words, passes only when its paragraph names an open ask in `console.ask_check.sheet`.
 *
 * As the Stop hook (`--hook`, the hook JSON on stdin): a hit prints
 * `{"decision":"block","reason":…}` once. It never loops: with `stop_hook_active`, or the same
 * sentence flagged the turn before, the stop goes through and one record is appended to the kit
 * ledger `console-asks`. It never blocks a turn in which a person typed in the session, or a bot
 * with no ask sheet (that is recorded too). Off (exit 0, silent) without `console.ask_check`.
 * Every error of its own is one line on stderr and exit 0: the check never stops a session by
 * failing.
 *
 * Without --hook: prints each flagged sentence; exit 1 when any, else 0.
 */
import { closeSync, existsSync, fstatSync, openSync, readFileSync, readSync } from "node:fs";
import { setExit } from "../args.js";
import { compileTells, flagged, replies } from "../askcheck.js";
import { findRoot } from "../repo.js";
import { queryRecall, sheetConfig } from "../record.js";
import { loopPromptForms, trySettings, type AskCheck } from "../settings.js";
import { appendKitLedger } from "./logbranch.js";

export const ASK_LEDGER = "console-asks";
const TAIL = 4 * 1024 * 1024;

function tail(path: string): string {
  const fd = openSync(path, "r");
  try {
    const size = fstatSync(fd).size;
    const n = Math.min(size, TAIL);
    const buf = Buffer.alloc(n);
    readSync(fd, buf, 0, n, size - n);
    const text = buf.toString("utf8");
    return n < size ? text.slice(text.indexOf("\n") + 1) : text;
  } finally {
    closeSync(fd);
  }
}

function readStdin(): string {
  if (process.stdin.isTTY) return "";
  try {
    return readFileSync(0, "utf8");
  } catch {
    return "";
  }
}

const note = (msg: string): string => {
  process.stderr.write(`ask-check: ${msg}\n`);
  return "";
};

/** The open asks' ids, read once per run. Null when the sheet is missing (no ask sheet). */
function openIds(root: string, a: AskCheck, timezone: string): Set<string> | null {
  if (sheetConfig(root, a.sheet) === null) return null;
  const q = queryRecall(root, { sheet: a.sheet, filter: a.open, at: "cold-start", title: "asks", fields: null, limit: 100_000 }, Date.now(), timezone);
  if ("error" in q) throw new Error(q.error);
  return new Set(q.rows.map((r) => r[a.id_field]).filter((v) => v !== undefined && v !== null).map((v) => String(v)));
}

export function blockReason(a: AskCheck, hits: string[]): string {
  const quoted = hits.slice(0, 3).map((h) => `"${h}"`).join("; ");
  return `Your reply puts a question or an offer to ${a.operator} in the terminal with no open ask behind it: ${quoted}. `
    + `The terminal is a log, not a channel. File it as a row of the ${a.sheet} sheet, say it in ${a.operator}'s channel with the post command, `
    + "and restate the reply naming the ask by its id. If it was not for them, say it as a statement.";
}

function letThrough(root: string, rec: Record<string, unknown>): void {
  try {
    appendKitLedger(root, ASK_LEDGER, [rec]);
  } catch (e) {
    note(`the let-through record was not written (${String((e as Error).message ?? e).split("\n")[0]}): ${JSON.stringify(rec)}`);
  }
}

export function askCheckCommand(args: string[]): string {
  try {
    return run(args);
  } catch (e) {
    setExit(0);
    return note(`${String((e as Error)?.message ?? e).split("\n")[0]}; not checked`);
  }
}

function run(args: string[]): string {
  setExit(0);
  let hook = false;
  let transcript: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const [k, inline] = args[i]!.split("=", 2) as [string, string | undefined];
    if (k === "--hook") hook = true;
    else if (k === "--transcript") transcript = inline ?? args[++i];
    else return note(`unknown flag ${args[i]}; not checked`);
  }
  let input: Record<string, unknown> = {};
  if (hook || !transcript) {
    const raw = readStdin().trim();
    if (raw) {
      try {
        input = (JSON.parse(raw) as Record<string, unknown>) ?? {};
      } catch {
        return note("the hook input is not JSON; not checked");
      }
    }
  }
  const root = findRoot();
  if (!root) return note("not inside a git checkout; not checked");
  const s = trySettings(root);
  if (!s) return note("opsbot.json is missing or invalid; not checked");
  const a = s.console.ask_check;
  if (!a) return ""; // off
  const path = transcript ?? (typeof input.transcript_path === "string" ? input.transcript_path : "");
  if (!path) return note("no transcript given; not checked");
  if (!existsSync(path)) return note(`no transcript at ${path}; not checked`);

  const { last, previous, operatorTyped } = replies(tail(path), loopPromptForms(s.loop.prompt));
  if (!last) return "";
  const tells = compileTells(a.tells);
  const session_id = typeof input.session_id === "string" ? input.session_id : undefined;
  const ids = openIds(root, a, s.timezone);
  const isOpen = (id: string) => !!ids && ids.has(id);
  const hits = flagged(last, isOpen, { tells, pattern: a.id_pattern });
  if (!hook) {
    setExit(hits.length ? 1 : 0);
    return hits.join("\n");
  }
  if (!hits.length) return "";
  // a person typed in this turn: an answer to them in the terminal is a conversation, not an ask
  if (operatorTyped) return "";
  if (ids === null) {
    letThrough(root, { session_id, let_through: `no ask sheet (.gitsheets/${a.sheet}.toml)`, sentences: hits });
    return "";
  }
  const before = new Set(previous ? flagged(previous, isOpen, { tells, pattern: a.id_pattern }) : []);
  const repeat = hits.some((h) => before.has(h));
  if (input.stop_hook_active === true || repeat) {
    letThrough(root, { session_id, let_through: input.stop_hook_active === true ? "stop_hook_active" : "flagged the turn before", sentences: hits });
    return "";
  }
  return JSON.stringify({ decision: "block", reason: blockReason(a, hits) });
}
