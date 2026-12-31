/**
 * What the session's screen says (specs/skills/opsbot-core.md, What the session's screen says).
 *
 * The watchdog, the nudge and `infra status` read the session's last screen lines through the
 * runtime and classify them against the known Claude Code messages in MESSAGES: a usage limit
 * (with its reset time when the screen states one), a spend limit, or a sign-in. Anything else
 * is `unknown-dialog`: the decision the watchdog made before this file existed.
 *
 * A new message is one new row in MESSAGES and one fixture in tests/screen.test.ts.
 */
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { gitPath, humanTime, parseIso } from "./repo.js";
import type { OutageKind } from "./state.js";

export type ScreenKind = "usage-limit" | "spend-limit" | "sign-in";

export interface MessageRow {
  kind: ScreenKind;
  /** Tested against one screen line, with curly apostrophes made straight. */
  pattern: RegExp;
  /** `other-organization`: the session was signed in to a different organization. */
  detail?: "other-organization";
  /** One message as a session printed it; tests/screen.test.ts classifies each. */
  example: string;
}

/**
 * The known messages. Order matters: the first row that matches a line wins, so the spend
 * limits come before the usage limits ("hit your monthly spend limit" is not a usage limit).
 * Limit messages that do not stop the session (context, fast mode, subagents, a budget flag,
 * an "approaching" warning) are left out on purpose.
 */
export const MESSAGES: MessageRow[] = [
  // spend limits: someone must raise the limit
  { kind: "spend-limit", pattern: /\b(?:hit|reached) your (?:[\w'.-]+ )?(?:monthly )?spend limit\b/i, example: "You've hit your org's monthly spend limit" },
  { kind: "spend-limit", pattern: /\bspend limit reached\b/i, example: "Organization spend limit reached" },
  { kind: "spend-limit", pattern: /\bout of usage credits\b/i, example: "You're out of usage credits. Run /usage-credits to continue or switch models with /model." },
  { kind: "spend-limit", pattern: /\bcredit balance is too low\b/i, example: "API Error: 400 Your credit balance is too low to access the Anthropic API." },
  // sign-in: someone must run /login
  { kind: "sign-in", pattern: /\bcan't use (?:its |the )?(?:earlier )?thinking from another organization\b|\bsigned in to another organization, so Claude can't use it\b/i, detail: "other-organization", example: "Claude can't use thinking from another organization" },
  { kind: "sign-in", pattern: /\bLogin expired\b/i, example: "Login expired · Run /login" },
  { kind: "sign-in", pattern: /\bNot logged in\b/i, example: "Not logged in · Please run /login" },
  { kind: "sign-in", pattern: /\bOAuth token (?:has )?(?:expired|been revoked|revoked)\b/i, example: "API Error: 401 OAuth token has expired. Please obtain a new token or refresh your existing token." },
  { kind: "sign-in", pattern: /\bInvalid API key\b/i, example: "Invalid API key · Please run /login" },
  { kind: "sign-in", pattern: /\bexpired\b.*\/login\b|\bPlease run \/login\b/i, example: "Your session has expired. Please run /login to sign in again." },
  // usage limits: wait for the reset
  { kind: "usage-limit", pattern: /\bYou've hit your (?!fast limit)(?:[\w'.-]+ ){0,3}?limit\b/i, example: "You've hit your Fable limit · resets Dec 24" },
  { kind: "usage-limit", pattern: /\b(?:usage|session|weekly|daily|5-hour|five-hour) limit (?:reached|will reset)\b/i, example: "Usage limit reached · set to continue automatically at 3:00 PM" },
  // a model's name: "<Model> limit reached", the name capitalized, never a limit that does not stop a session
  { kind: "usage-limit", pattern: /\b(?!(?:Context|Budget|Fast|Subagent|Concurrent|Export|JIT|Recursion|Size|Packet)\b)[A-Z][\w.-]*(?: [\d.]+)? limit reached\b/, example: "Opus limit reached ∙ resets 3pm (America/Chicago)" },
  { kind: "usage-limit", pattern: /\breached your (?:team's shared )?(?:(?:5-hour|five-hour|session|daily|weekly|usage) )+limit\b/i, example: "You've reached your weekly limit. It resets Tue at 9am" },
];

/** A line saying the session will continue on its own after the reset, and one saying it will not. */
const AUTO_ON = /\bset to continue automatically\b|\bContinuing automatically\b/i;
const AUTO_OFF = /\bAutomatic continue (?:cancelled|canceled|stopped|was turned off)\b/i;

/** How many of the session's last screen lines are read. */
export const SCREEN_LINES = 40;

export interface Reset {
  /** When the reset is due (ISO UTC). */
  from: string;
  /** When it is certain: the same as `from` when a time was stated, the day's end when only a day was. */
  until: string;
  /** The words the screen used. */
  text: string;
  /** The zone the time was read in: the stated one, else the bot's. */
  zone: string;
}

export interface Classified {
  kind: ScreenKind;
  detail?: "other-organization";
  line: string;
  reset: Reset | null;
  auto: boolean;
}

/** Curly apostrophes made straight, and the gutter Claude Code draws before a message removed. */
const straight = (s: string) => s.replace(/[‘’ʼ]/g, "'").replace(/^[\s⎿●•│>]+/, "");

/**
 * Classify the screen's last lines: the newest line that matches a row wins. `anchor` is the
 * moment the message was printed after (the last cycle): a reset is the first such moment
 * after it, so a reset that has passed is never moved to the next day.
 */
export function classifyScreen(text: string, o: { anchor: number; timezone: string }): Classified | null {
  const lines = text.split("\n").map((l) => straight(l).trim()).filter((l) => l).slice(-SCREEN_LINES);
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!;
    const row = MESSAGES.find((m) => m.pattern.test(line));
    if (!row) continue;
    const after = lines.slice(i);
    let auto = false;
    for (const l of after) {
      if (AUTO_ON.test(l)) auto = true;
      else if (AUTO_OFF.test(l)) auto = false;
    }
    const reset = row.kind === "usage-limit" ? parseReset(after.slice(0, 3).join(" · "), o.anchor, o.timezone) : null;
    return { kind: row.kind, ...(row.detail ? { detail: row.detail } : {}), line: line.slice(0, 300), reset, auto: row.kind === "usage-limit" && auto };
  }
  return null;
}

// ---------------------------------------------------------------- reset times

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const RESET_WORDS = /\b(?:will reset|resets?|reset|continue automatically|available again)\b(?:\s+(?:at|on))?\s+/i;

const isZone = (z: string): boolean => {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: z });
    return true;
  } catch {
    return false;
  }
};

/** A moment's wall-clock parts in a zone. */
function wall(ms: number, zone: string): { y: number; m: number; d: number; h: number; mi: number; wd: number } {
  const f = new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", weekday: "short" });
  const p = Object.fromEntries(f.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { y: Number(p.year), m: Number(p.month), d: Number(p.day), h: Number(p.hour) % 24, mi: Number(p.minute), wd: DAYS.indexOf(String(p.weekday).slice(0, 3).toLowerCase()) };
}

/** The UTC moment of a wall-clock time in a zone (days past the month's end roll over). */
export function zonedToUtc(y: number, m: number, d: number, h: number, mi: number, zone: string): number {
  const guess = Date.UTC(y, m - 1, d, h, mi);
  const offset = (t: number) => {
    const w = wall(t, zone);
    return Date.UTC(w.y, w.m - 1, w.d, w.h, w.mi) - Math.floor(t / 60_000) * 60_000;
  };
  let r = guess - offset(guess);
  const second = guess - offset(r);
  if (second !== r) r = second;
  return r;
}

/** The reset a limit message states, or null when it states none that can be read. */
export function parseReset(text: string, anchor: number, timezone: string): Reset | null {
  const at = RESET_WORDS.exec(text);
  if (!at) return null;
  let rest = text.slice(at.index + at[0].length);
  const said = rest.split(/\s+[·•∙|]\s+|\.\s|\s+-\s+/)[0]!.trim().replace(/\.$/, "");
  let weekday: number | null = null;
  let month: number | null = null;
  let day: number | null = null;
  let year: number | null = null;
  let hour: number | null = null;
  let minute = 0;
  let zone: string | null = null;
  let relative: number | null = null;
  for (let n = 0; n < 6; n++) {
    rest = rest.replace(/^(?:,|at\b|on\b|\s)+/i, "");
    let m: RegExpExecArray | null;
    if ((m = /^in\s+(?:(\d+)\s*(?:h|hr|hrs|hours?)\b)?\s*(?:(\d+)\s*(?:m|min|mins|minutes?)\b)?/i.exec(rest)) && (m[1] || m[2])) {
      relative = (Number(m[1] ?? 0) * 60 + Number(m[2] ?? 0)) * 60_000;
    } else if ((m = /^(mon|tue|wed|thu|fri|sat|sun)[a-z]*\.?(?=[\s,]|$)/i.exec(rest))) {
      weekday = DAYS.indexOf(m[1]!.toLowerCase());
    } else if ((m = /^(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?\b(?:,?\s+(\d{4})\b)?/i.exec(rest))) {
      month = MONTHS.indexOf(m[1]!.toLowerCase()) + 1;
      day = Number(m[2]);
      if (m[3]) year = Number(m[3]);
    } else if ((m = /^(\d{1,2})(?::(\d{2}))?\s*([ap])\.?\s?m\.?(?=[\s,).·]|$)/i.exec(rest))) {
      hour = (Number(m[1]) % 12) + (m[3]!.toLowerCase() === "p" ? 12 : 0);
      minute = Number(m[2] ?? 0);
    } else if ((m = /^(\d{1,2}):(\d{2})\b/.exec(rest))) {
      hour = Number(m[1]);
      minute = Number(m[2]);
    } else if ((m = /^\(([A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)+|UTC|GMT)\)/.exec(rest))) {
      if (isZone(m[1]!)) zone = m[1]!;
    } else {
      break;
    }
    rest = rest.slice(m[0].length);
  }
  const z = zone ?? timezone;
  const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
  const out = (from: number, until: number): Reset => ({ from: iso(from), until: iso(until), text: said, zone: z });
  if (relative !== null) return out(anchor + relative, anchor + relative);
  if (hour === null && month === null && weekday === null) return null;
  const a = wall(anchor, z);
  // the candidate day, then the first occurrence of it at or after the anchor
  const moment = (y: number, mo: number, d: number, h: number, mi: number) => zonedToUtc(y, mo, d, h, mi, z);
  const end = (y: number, mo: number, d: number) => (hour === null ? moment(y, mo, d + 1, 0, 0) : moment(y, mo, d, hour, minute));
  const start = (y: number, mo: number, d: number) => (hour === null ? moment(y, mo, d, 0, 0) : moment(y, mo, d, hour, minute));
  if (month !== null && day !== null) {
    let y = year ?? a.y;
    if (year === null && end(y, month, day) < anchor) y += 1;
    return out(start(y, month, day), end(y, month, day));
  }
  let d = a.d;
  if (weekday !== null) d += (weekday - a.wd + 7) % 7;
  if (end(a.y, a.m, d) < anchor) d += weekday !== null ? 7 : 1;
  return out(start(a.y, a.m, d), end(a.y, a.m, d));
}

// ------------------------------------------------------------------ the episode

export interface Episode {
  kind: ScreenKind;
  detail?: "other-organization";
  line: string;
  /** The start of the silence (ISO). */
  since: string;
  /** When the screen first showed it (ISO). */
  seen: string;
  reset: Reset | null;
  auto: boolean;
  /** When the nudge prompted the session after the reset. */
  prompted_at: string | null;
  /** When the nudge told the operator the session was still stopped. */
  told_at: string | null;
}

export function episodePath(root: string): string {
  return gitPath(root, "opsbot-limit");
}

export function readEpisode(root: string): Episode | null {
  const f = episodePath(root);
  if (!existsSync(f)) return null;
  try {
    const v = JSON.parse(readFileSync(f, "utf8")) as Episode;
    return v && typeof v.kind === "string" && typeof v.seen === "string" ? v : null;
  } catch {
    return null;
  }
}

export function writeEpisode(root: string, e: Episode): void {
  writeFileSync(episodePath(root), `${JSON.stringify(e)}\n`);
}

export function clearEpisode(root: string): void {
  rmSync(episodePath(root), { force: true });
}

/**
 * Bring the episode file up to date with a classified screen: the same kind keeps the episode
 * (and the reset it first read); a different kind replaces it; nothing known removes it; a
 * cycle logged after it was seen ends it. `write: false` (a dry run) changes no file.
 */
export function observe(root: string, c: Classified | null, o: { since: string; now: string; lastCycle: string | null; write: boolean }): { episode: Episode | null; previous: Episode | null } {
  let previous = readEpisode(root);
  if (previous && o.lastCycle && o.lastCycle > previous.seen) {
    if (o.write) clearEpisode(root);
    previous = null;
  }
  if (!c) {
    if (previous && o.write) clearEpisode(root);
    return { episode: null, previous };
  }
  if (previous && previous.kind === c.kind && (previous.detail ?? null) === (c.detail ?? null)) {
    const kept = { ...previous, reset: previous.reset ?? c.reset, auto: previous.auto || c.auto };
    if (o.write && (kept.reset !== previous.reset || kept.auto !== previous.auto)) writeEpisode(root, kept);
    return { episode: kept, previous };
  }
  const e: Episode = { kind: c.kind, ...(c.detail ? { detail: c.detail } : {}), line: c.line, since: o.since, seen: o.now, reset: c.reset, auto: c.auto, prompted_at: null, told_at: null };
  if (o.write) writeEpisode(root, e);
  return { episode: e, previous };
}

// ------------------------------------------------------------------ the words

export function outageKindOf(kind: ScreenKind | "stopped"): OutageKind {
  return kind === "usage-limit" || kind === "spend-limit" ? "plan-limit" : kind === "sign-in" ? "sign-in" : "stopped";
}

/** The reset in the bot's timezone: a moment, or a day when the screen gave no time. */
export function resetWords(r: Reset, timezone: string): string {
  const from = parseIso(r.from)!;
  if (r.from === r.until) return humanTime(from, timezone);
  const day = new Intl.DateTimeFormat("en-US", { timeZone: r.zone, weekday: "short", month: "short", day: "numeric" }).format(new Date(from));
  return `on ${day} (the screen gives no time of day)`;
}

/** The cause in a few words, for the watchdog's line, the nudge and `infra status`. */
export function shortCause(e: { kind: ScreenKind; detail?: string; reset: Reset | null; auto: boolean }, timezone: string): string {
  if (e.kind === "spend-limit") return "spend limit";
  if (e.kind === "sign-in") return e.detail === "other-organization" ? "signed in to another organization" : "sign-in needed";
  if (!e.reset) return "usage limit, no reset stated";
  const r = resetWords(e.reset, timezone);
  return `usage limit, resets ${r.startsWith("on ") ? r.slice(3) : r}${e.auto ? ", set to continue automatically" : ""}`;
}

/** The watchdog's page for a known kind (What the session's screen says). */
export function limitPage(o: { mark: string; name: string; timezone: string; core: string; recheck: number; episode: Episode; since: string; changed: boolean }): string {
  const e = o.episode;
  const since = humanTime(parseIso(o.since) ?? Date.now(), o.timezone);
  const who = `${o.mark} ${o.changed ? "The cause changed: " : ""}${o.name}`;
  const nudge = `\`${o.core} nudge --now\``;
  const lines: string[] = [];
  if (e.kind === "usage-limit") {
    lines.push(`${who} stopped at a usage limit. The session's screen says: "${e.line}"`);
    lines.push(`No cycle has run since ${since}, so nothing has been read or answered since then.`);
    if (!e.reset) {
      lines.push("The screen states no reset time; /usage in the bot's pane shows it.");
      lines.push(`What to do: wait for the reset, then type the loop prompt in the bot's pane or run ${nudge}.`);
    } else if (e.auto) {
      const r = resetWords(e.reset, o.timezone);
      lines.push(`The limit resets ${r}, and the session is set to continue automatically then.`);
      lines.push(`What to do: wait until then. The nudge checks ${o.recheck} minutes after the reset and tells you if the session did not continue.`);
    } else {
      const r = resetWords(e.reset, o.timezone);
      lines.push(`The limit resets ${r}.`);
      lines.push(`What to do: wait until then. The nudge prompts the session again after the reset and tells you if it is still stopped ${o.recheck} minutes later.`);
    }
  } else if (e.kind === "spend-limit") {
    lines.push(`${who} stopped at a spend limit. The session's screen says: "${e.line}"`);
    lines.push(`No cycle has run since ${since}, so nothing has been read or answered since then.`);
    lines.push(`What to do: raise the limit (an organization's limit is raised by its admin), then type the loop prompt in the bot's pane or run ${nudge}.`);
  } else if (e.detail === "other-organization") {
    lines.push(`${who}'s session is signed in to a different organization than the one it ran under. The session's screen says: "${e.line}"`);
    lines.push(`No cycle has run since ${since}, so nothing has been read or answered since then. The thinking the session wrote before cannot be used under this sign-in.`);
    lines.push(`What to do: run /login in the bot's pane and sign in to the organization the bot runs under, then run ${nudge}.`);
  } else {
    lines.push(`${who} needs a new sign-in. The session's screen says: "${e.line}"`);
    lines.push(`No cycle has run since ${since}, so nothing has been read or answered since then.`);
    lines.push(`What to do: run /login in the bot's pane, signed in to the organization the bot runs under, then run ${nudge}.`);
  }
  lines.push("The watchdog will not repeat this unless the cause changes.");
  return lines.join("\n");
}
