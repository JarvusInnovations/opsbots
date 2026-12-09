/**
 * "Record first, never ask in the terminal" as a check (specs/skills/opsbot-core.md, The
 * console, and the record: *The ask check*). Pure: reads a transcript's text and says which
 * sentences of the last reply put a question or an offer to the operator without naming an open
 * ask in the same paragraph, and whether the operator was typing in this turn.
 */

/** The tells: an offer or a question in words, even with no question mark. */
export const DEFAULT_TELLS = [
  "\\bsay so if\\b",
  "\\blet me know\\b",
  "\\b(?:say|tell me|give me)\\b.{0,80}?\\band I(?:'|’)ll\\b",
  "\\bwant me to\\b",
  "\\bshould I\\b",
  "\\bshall I\\b",
  "\\bwould you like me to\\b",
  "\\bneed (?:your )?input\\b",
];

const FENCE = /^\s*(```|~~~)/;
const ITEM = /^\s*(?:[-*+]|\d+[.)])\s+/;

/** Paragraphs of a markdown message, without code blocks or `>` quotes. A list item, a heading
 * and a table row are each their own paragraph. */
export function paragraphs(text: string): string[] {
  const out: string[] = [];
  let cur: string[] = [];
  let fence: string | null = null;
  const flush = () => {
    if (cur.length) out.push(cur.join(" "));
    cur = [];
  };
  for (const line of String(text).split("\n")) {
    const f = line.match(FENCE);
    if (fence) {
      if (f && f[1] === fence) fence = null;
      continue;
    }
    if (f) {
      flush();
      fence = f[1]!;
      continue;
    }
    if (/^\s*>/.test(line) || !line.trim()) {
      flush();
      continue;
    }
    const own = /^\s*#{1,6}\s/.test(line) || /^\s*\|/.test(line);
    if (ITEM.test(line) || own) flush();
    cur.push(line.replace(ITEM, "").trim());
    if (own) flush();
  }
  flush();
  return out;
}

/** The bot's own words only: inline code, link targets and URLs out, the stops inside quoted
 * words dropped, emphasis marks removed. */
export function plain(p: string): string {
  return p
    .replace(/`[^`]*`/g, " ")
    .replace(/\]\([^)]*\)/g, "]")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/"[^"\n]*"|“[^”\n]*”/g, (q) => q.replace(/[.!?]/g, ""))
    .replace(/[*_]{1,3}/g, "");
}

/** Sentences of a paragraph, split after . ! ? and a space. */
export function sentences(p: string): string[] {
  return p.split(/(?<=[.!?]["')\]]*)\s+/).map((s) => s.trim()).filter(Boolean);
}

/**
 * The ask ids a paragraph names. Without a pattern: `#190`, `ask 190`, `asks 190, 191 and 192`;
 * `PR #7`, `issue #8` and `pull #9` are not asks. With one (a regular expression from the
 * settings), each match's first capture group that matched.
 */
export function cited(p: string, pattern: string | null = null): string[] {
  const ids = new Set<string>();
  if (pattern) {
    for (const m of p.matchAll(new RegExp(pattern, "gi"))) {
      const id = m.slice(1).find((g) => g !== undefined && g !== "");
      if (id) ids.add(id);
    }
    return [...ids];
  }
  for (const m of p.matchAll(/(\b(?:PR|issue|pull)\s*)?#(\d+)\b/gi)) if (!m[1]) ids.add(m[2]!);
  for (const m of p.matchAll(/\basks?\s+#?(\d+)((?:\s*(?:,|and|&|or)\s*#?\d+)*)/gi)) {
    ids.add(m[1]!);
    for (const k of (m[2] || "").matchAll(/\d+/g)) ids.add(k[0]);
  }
  return [...ids];
}

export function compileTells(tells: string[]): RegExp[] {
  return tells.map((t) => new RegExp(t, "i"));
}

/** A question (ends in ?) or an offer (holds a tell). */
export function isAsk(s: string, tells: RegExp[]): boolean {
  return /\?["')\]]*$/.test(s) || tells.some((t) => t.test(s));
}

/** The sentences of a reply that ask or offer and name no open ask in their paragraph. */
export function flagged(text: string, isOpen: (id: string) => boolean, opts: { tells: RegExp[]; pattern?: string | null }): string[] {
  const hits: string[] = [];
  for (const p of paragraphs(text)) {
    const asks = sentences(plain(p)).filter((s) => isAsk(s, opts.tells));
    if (!asks.length) continue;
    if (cited(p, opts.pattern ?? null).some((id) => isOpen(id))) continue;
    hits.push(...asks);
  }
  return hits;
}

interface Entry {
  type: string;
  isMeta?: boolean;
  isCompactSummary?: boolean;
  origin?: { kind?: string };
  message?: { id?: string; content?: unknown };
}
interface Block { type?: string; text?: string }

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return (content as Block[]).filter((b) => b && b.type === "text" && typeof b.text === "string").map((b) => b.text!).join("\n\n");
}

/** A prompt: a user entry with text of its own (a tool result is not one). */
function isPrompt(e: Entry): boolean {
  if (e.type !== "user") return false;
  const c = e.message?.content;
  if (typeof c === "string") return c.trim() !== "";
  return Array.isArray(c) && (c as Block[]).some((b) => b && b.type === "text");
}

const COMPACTION_MARK = "This session is being continued from a previous conversation";
const MIDTURN_MARK = "The user sent a new message while you were working:";
const NOISE = [/^<command-/, /^<local-command/, /hook success/, /^<bash-input>/, /^\[Request interrupted/, /^<system-reminder>/, /^<task-notification>/];

/** Whether a user entry is a person typing: not Claude Code's own, not the loop's prompt or a
 * wake built on it, not a notification. */
function typedByPerson(e: Entry, loopForms: string[]): boolean {
  if (e.isMeta || e.isCompactSummary) return false;
  if (e.origin?.kind !== undefined && e.origin.kind !== "human") return false;
  const c = e.message?.content;
  const texts: string[] = [];
  if (typeof c === "string") texts.push(c);
  else for (const b of (Array.isArray(c) ? c : []) as Block[]) {
    if (b?.type !== "text" || !b.text) continue;
    const i = b.text.indexOf(MIDTURN_MARK);
    texts.push(i >= 0 ? b.text.slice(i + MIDTURN_MARK.length).split(/\n\s*This is how Claude Code surfaces/)[0]! : b.text);
  }
  return texts.some((raw) => {
    const t = raw.trim();
    if (!t || t.startsWith(COMPACTION_MARK) || NOISE.some((r) => r.test(t))) return false;
    return !loopForms.some((f) => f && t.startsWith(f));
  });
}

/**
 * The last reply of a transcript (JSONL text), the reply that ended the turn before it, and
 * whether a person typed in the last turn (its opening prompt, or a message sent mid-turn). A
 * reply is the text of the last assistant message after the last prompt; a message written in
 * several entries (one per block, the same message id) is joined. Lines that do not parse are
 * skipped.
 */
export function replies(jsonl: string, loopForms: string[] = []): { last: string | null; previous: string | null; operatorTyped: boolean } {
  const es: Entry[] = [];
  for (const line of String(jsonl).split("\n")) {
    if (!line.trim()) continue;
    try {
      const v = JSON.parse(line);
      if (v && typeof v === "object" && typeof v.type === "string") es.push(v as Entry);
    } catch { /* a cut or foreign line */ }
  }
  const lastReply = (end: number): { text: string | null; start: number } => {
    let i = end - 1;
    while (i >= 0 && !isPrompt(es[i]!) && !(es[i]!.type === "assistant" && textOf(es[i]!.message?.content))) i--;
    if (i < 0 || isPrompt(es[i]!)) return { text: null, start: i < 0 ? 0 : i };
    const id = es[i]!.message?.id;
    const parts: string[] = [];
    let j = i;
    for (; j >= 0 && !isPrompt(es[j]!); j--) {
      if (es[j]!.type !== "assistant") continue;
      if (id ? es[j]!.message?.id !== id : j !== i) break;
      const t = textOf(es[j]!.message?.content);
      if (t) parts.unshift(t);
    }
    return { text: parts.join("\n\n"), start: j + 1 };
  };
  const last = lastReply(es.length);
  if (last.text === null) return { last: null, previous: null, operatorTyped: false };
  let k = last.start - 1;
  while (k >= 0 && !isPrompt(es[k]!)) k--;
  // the turn: from its opening prompt to the end; a person's text anywhere in it counts
  const operatorTyped = k >= 0 && es.slice(k).some((e) => e.type === "user" && isPrompt(e) && typedByPerson(e, loopForms));
  const previous = k > 0 ? lastReply(k).text : null;
  return { last: last.text, previous, operatorTyped };
}
