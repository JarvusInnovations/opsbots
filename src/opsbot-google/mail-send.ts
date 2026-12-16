/**
 * `opsbot-google mail-send`: send one of exactly three kinds of mail from the mailbox
 * `streams.gmail.send` names, and refuse everything else. A dry run unless `--apply`.
 *
 *   mail-send forward <message-or-thread-id> --to <a>[,<b>] [--cc <c>] [--note <text> | --note-file <path>] [--no-attach] [--gate-word <WORD>] [--check | --apply]
 *   mail-send copy-in <thread-id> --cc <a>[,<b>] [--no-attach] [--gate-word <WORD>] [--check | --apply]
 *   mail-send note --to <a>[,<b>] [--cc <c>] --subject <text> (--body <text> | --body-file <path>) [--gate-word <WORD>] [--check | --apply]
 *
 * Reads go through gws-axi (a raw read, and two kinds of search); the send goes to the Gmail API
 * on a send-only token of its own, checked to be the mailbox's before each send and never
 * printed. Every run past usage leaves one record in the mail-sends ledger: ids, addresses,
 * sizes and SHA-256 of the bot's text, never the text.
 *
 * Exit 0 sent or checked · 1 refused or failed, nothing sent · 2 usage · 3 sent, but the ledger
 * record could not be written (the record is printed; never send it again).
 *
 * specs/skills/opsbot-google.md#sending-mail-mail-send
 */
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { Refused, refuse, SendUncertainError, SentNotLogged, Usage } from "./errors.js";
import * as M from "./mime.js";
import { allowed, domainOf, isPlain, isTagged, KINDS, LEDGER, NAME_RE, rawSend, sendProblems, sendSettings, EXAMPLE_BLOCK, type Kind, type SendSettings } from "./send-settings.js";
import { kitCmd, kitFile } from "../shared/kit-paths.js";

const G = "https://www.googleapis.com/auth/";
export const SCOPE_SEND = `${G}gmail.send`;
export const SCOPE_EMAIL = `${G}userinfo.email`;
const ID_RE = /^[0-9a-f]{10,24}$/;
const FILE_MAX_BYTES = 16 * 1024;

const base = (name: string, def: string) => (process.env[name] || def).replace(/\/+$/, "");
export const endpoints = () => ({
  auth: base("OPSBOT_GOOGLE_AUTH_URL", "https://accounts.google.com/o/oauth2/v2/auth"),
  token: base("OPSBOT_GOOGLE_TOKEN_URL", "https://oauth2.googleapis.com/token"),
  tokeninfo: base("OPSBOT_GOOGLE_TOKENINFO_URL", "https://oauth2.googleapis.com/tokeninfo"),
  gmail: base("OPSBOT_GOOGLE_GMAIL_URL", "https://gmail.googleapis.com"),
});

// ------------------------------------------------------------------ the outside, behind deps

interface LogLib {
  append: (ledger: string, record: unknown) => { where: string; said: string };
  read: (sheet: string, opts?: Record<string, unknown>) => Array<Record<string, unknown>>;
  writer: () => { writer: boolean; why: string };
}
export interface ScreenVerdict {
  verdict?: "pass" | "block";
  passage?: string;
  reason?: string;
  error?: string;
}

/** Everything that leaves the process, so a test can stand in for it. */
export const deps = {
  /** gws-axi, run with arguments `checkGws` has allowed; stdout, or throws with its error line. */
  gws(args: string[]): string {
    const bin = process.env.GWS_AXI || "gws-axi";
    try {
      return execFileSync(bin, args, { encoding: "utf8", timeout: 120_000, maxBuffer: 64 << 20, stdio: ["ignore", "pipe", "pipe"] });
    } catch (e: any) {
      if (e && e.code === "ENOENT") throw new Error("gws-axi not found on PATH");
      const out = `${e?.stdout || ""}\n${e?.stderr || ""}`;
      const line = out.split("\n").map((l) => l.trim()).find((l) => /^error:/.test(l)) || out.split("\n").map((l) => l.trim()).find(Boolean) || `exit ${e?.status}`;
      throw new Error(`gws-axi gmail ${args[1]}: ${line.replace(/^error:\s*/, "")}`);
    }
  },
  fetch: (url: string, init?: RequestInit) => globalThis.fetch(url, init),
  now: () => Date.now(),
  boundary: M.gmailBoundary as M.BoundaryMaker,
  log(): LogLib {
    const req = createRequire(import.meta.url);
    return req(process.env.OPSBOT_LOG_LIB || kitFile("opsbot-core", "lib", "opsbot-log.cjs")) as LogLib;
  },
  screen(command: string, request: unknown, root: string, timeoutMs: number, keyFile: string | null): ScreenVerdict {
    const env = keyFile ? { ...process.env, ANTHROPIC_API_KEY_FILE: keyFile } : process.env;
    const r = spawnSync(command, [], { cwd: root, env, input: JSON.stringify(request), encoding: "utf8", timeout: timeoutMs, killSignal: "SIGKILL", maxBuffer: 1 << 20 });
    if (r.error) return { error: (r.error as any).code === "ETIMEDOUT" ? `timed out after ${timeoutMs / 1000} s` : r.error.message.split("\n")[0] };
    if (r.status !== 0) return { error: `exit ${r.status ?? r.signal}: ${String(r.stderr || "").trim().split("\n")[0] || "no message"}` };
    let v: any;
    try { v = JSON.parse(String(r.stdout).trim()); } catch { return { error: "the output was not JSON" }; }
    if (!v || typeof v !== "object" || Array.isArray(v)) return { error: "the output was not a JSON object" };
    if (v.verdict === "pass") return { verdict: "pass" };
    if (v.verdict === "block") return { verdict: "block", passage: String(v.passage ?? ""), reason: String(v.reason ?? "") };
    return { error: `unknown verdict: ${JSON.stringify(v.verdict ?? null)}` };
  },
};

// ------------------------------------------------------------------ usage and arguments

const CMD = () => `${kitCmd("opsbot-google")} mail-send`;
export const usage = () => [
  `usage: ${CMD()} forward <message-or-thread-id> --to <a>[,<b>] [--cc <c>] [--note <text> | --note-file <path>] [--no-attach] [--gate-word <WORD>] [--check | --apply]`,
  `       ${CMD()} copy-in <thread-id> --cc <a>[,<b>] [--no-attach] [--gate-word <WORD>] [--check | --apply]`,
  `       ${CMD()} note --to <a>[,<b>] [--cc <c>] --subject <text> (--body <text> | --body-file <path>) [--gate-word <WORD>] [--check | --apply]`,
  "A dry run unless --apply. Recipients come from streams.gmail.send.allow; --note-file and --body-file read a file under .scratch/.",
  "--gate-word only after the operator typed the gate word for this send. Exit 0 sent or checked, 1 refused, 2 usage, 3 sent but not logged.",
].join("\n");

export interface Args {
  kind: Kind;
  id: string | null;
  to: string | null;
  cc: string | null;
  note: { flag: string; value: string } | null;
  subject: string | null;
  body: { flag: string; value: string } | null;
  attach: boolean;
  gateWord: string | null;
  apply: boolean;
}

const FLAGS: Record<Kind, { value: string[]; switches: string[]; id: boolean }> = {
  forward: { value: ["--to", "--cc", "--note", "--note-file", "--gate-word"], switches: ["--no-attach", "--check", "--apply"], id: true },
  "copy-in": { value: ["--cc", "--gate-word"], switches: ["--no-attach", "--check", "--apply"], id: true },
  note: { value: ["--to", "--cc", "--subject", "--body", "--body-file", "--gate-word"], switches: ["--check", "--apply"], id: false },
};
const ANY_FLAG_RE = /^--(?:to|cc|bcc|note|note-file|subject|body|body-file|gate-word|no-attach|check|apply)(?:=|$)/;

export function parseArgs(argv: string[]): Args {
  const [kind, ...rest] = argv;
  if (!kind || !(KINDS as readonly string[]).includes(kind)) throw new Usage(kind ? `unknown kind ${JSON.stringify(kind)} (forward, copy-in, note)` : "a kind is required (forward, copy-in, note)");
  const k = kind as Kind;
  const spec = FLAGS[k];
  const vals: Record<string, string> = {};
  let check = false;
  let apply = false;
  let attach = true;
  let id: string | null = null;
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]!;
    if (/^--bcc(=|$)/.test(a)) throw new Usage("there is no Bcc: every recipient is on To or Cc");
    const m = a.match(/^(--[a-z-]+)(?:=([\s\S]*))?$/);
    if (m && spec.value.includes(m[1]!)) {
      const f = m[1]!;
      if (f in vals) throw new Usage(`${f} given twice`);
      let v = m[2];
      if (v === undefined) {
        if (i + 1 >= rest.length) throw new Usage(`${f} needs a value`);
        v = rest[++i]!;
        // a flag where the value should be ("--note --apply") is a mistake, never a value: it
        // would turn a dry run into a send
        if (ANY_FLAG_RE.test(v)) throw new Usage(`${f} needs a value, not the flag ${JSON.stringify(v)}`);
      }
      vals[f] = v;
    } else if (spec.switches.includes(a)) {
      if (a === "--check") { if (check) throw new Usage("--check given twice"); check = true; }
      else if (a === "--apply") { if (apply) throw new Usage("--apply given twice"); apply = true; }
      else { if (!attach) throw new Usage("--no-attach given twice"); attach = false; }
    } else if (a.startsWith("-")) throw new Usage(`${k} takes only ${[...spec.value, ...spec.switches].join(", ")}; not ${JSON.stringify(a)}`);
    else if (!spec.id) throw new Usage(`note takes no id (got ${JSON.stringify(a)}); it starts a new message`);
    else if (id === null) id = a;
    else throw new Usage(`${k} takes one id`);
  }
  if (check && apply) throw new Usage("give --check or --apply, not both");
  if (spec.id && id === null) throw new Usage(`${k} needs a ${k === "forward" ? "message or thread" : "thread"} id`);
  if (k === "forward" && !("--to" in vals)) throw new Usage("forward needs --to");
  if (k === "copy-in" && !("--cc" in vals)) throw new Usage("copy-in needs --cc");
  if (k === "note") {
    if (!("--to" in vals)) throw new Usage("note needs --to");
    if (!("--subject" in vals)) throw new Usage("note needs --subject");
    if (("--body" in vals) === ("--body-file" in vals)) throw new Usage("note needs --body or --body-file, one of them");
  }
  if ("--note" in vals && "--note-file" in vals) throw new Usage("give --note or --note-file, not both");
  for (const f of ["--note-file", "--body-file"]) if (vals[f] === "-") throw new Usage(`${f} does not read stdin; write the text to a file under .scratch/`);
  const pick = (f: string) => (f in vals ? { flag: f, value: vals[f]! } : null);
  return {
    kind: k, id, to: vals["--to"] ?? null, cc: vals["--cc"] ?? null,
    note: pick("--note") || pick("--note-file"), subject: vals["--subject"] ?? null, body: pick("--body") || pick("--body-file"),
    attach, gateWord: vals["--gate-word"] ?? null, apply,
  };
}

// ------------------------------------------------------------------ recipients

/** A --to / --cc value: comma-separated addresses, each strictly plain and allowed; refused, never cleaned. */
export function parseAdded(value: string, flag: string, s: SendSettings): string[] {
  if (value === "") refuse(`${flag} needs at least one address`);
  if (/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(value)) refuse(`${flag} holds a control character or a line break`);
  const out: string[] = [];
  for (const item of value.split(",")) {
    const a = /^[\x21-\x7e]+$/.test(item) ? item.toLowerCase() : item;
    if (!(isPlain(a) || isTagged(a))) refuse(`${JSON.stringify(item)} is not a plain address (lowercase letters and digits, no name, brackets, quotes or spaces)`);
    if (isSelf(a, s)) refuse(`${a} is the mailbox itself`);
    if (!allowed(a, s.allow)) refuse(`${a} is not in streams.gmail.send.allow${isTagged(a) ? " (a +tag must be listed exactly)" : ""}`);
    if (!out.includes(a)) out.push(a);
  }
  return out;
}

const untag = (a: string) => a.toLowerCase().replace(/\+[^@]*@/, "@");
export const isSelf = (addr: string, s: SendSettings) => [s.account, ...s.aliases].map(untag).includes(untag(addr));

// ------------------------------------------------------------------ the bot's own text

const BAD_CHAR = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/u;
const FAKE_FWD_LINE = /^\s*-{3,}\s*forwarded message\s*-{3,}\s*$/i;
const fold = (l: string) => l.normalize("NFKC").replace(/[\ufe0e\ufe0f\u200b-\u200d\u2060]/gu, "").replace(/\s+/gu, " ").trim().toLowerCase();
const lead = (l: string) => l.replace(/^[^\p{L}\p{N}]+/u, "");
const codepoint = (c: string) => `U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}`;

/** A line that reads as the attribution line: it holds it, starts with it (symbols dropped), or carries the mark. */
export function fakesAttribution(line: string, s: SendSettings): boolean {
  const f = fold(line);
  const att = fold(s.attribution);
  if (!f) return false;
  if (f.includes(att)) return true;
  // its first words, up to a bracket, comma or colon ("written by mybot"), at the line's start
  const stem = lead(att).split(/[(,:;]/)[0]!.trim();
  if (stem.split(" ").length >= 2 && lead(f).startsWith(stem)) return true;
  const mark = fold(s.mark);
  return !!mark && !/^[a-z0-9 ]+$/.test(mark) && f.includes(mark);
}

/** The text as it goes out: LF line ends, trailing blanks and blank edge lines dropped; refused when it breaks a rule. */
export function parseText(value: string, what: string, maxChars: number, maxLines: number, s: SendSettings): string {
  const lines = value.replace(/\r\n?/g, "\n").split("\n").map((l) => l.replace(/[ \t]+$/, ""));
  while (lines.length && lines[0] === "") lines.shift();
  while (lines.length && lines[lines.length - 1] === "") lines.pop();
  const t = lines.join("\n");
  if (!t.trim()) refuse(`the ${what} is empty`);
  const bad = t.match(BAD_CHAR);
  if (bad) refuse(`the ${what} holds a control or direction character (${codepoint(bad[0])}); plain text only`);
  const chars = [...t].length;
  if (chars > maxChars) refuse(`the ${what} is ${chars} characters; a ${what} stops at ${maxChars} (never cut)`);
  if (lines.length > maxLines) refuse(`the ${what} is ${lines.length} lines; a ${what} stops at ${maxLines}`);
  if (lines.some((l) => FAKE_FWD_LINE.test(l))) refuse(`the ${what} holds a forwarded-message separator line; it would read as a forwarded message`);
  if (lines.some((l) => fakesAttribution(l, s))) refuse(`the ${what} holds a line that reads as the attribution line; the command adds that line itself`);
  return t;
}

export function parseSubject(value: string, s: SendSettings): string {
  if (/[\r\n\t]/.test(value)) refuse("the subject must be one line (no CR, LF or tab)");
  const bad = value.match(BAD_CHAR);
  if (bad) refuse(`the subject holds a control or direction character (${codepoint(bad[0])}); plain text only`);
  const t = value.trim();
  if (!t) refuse("the subject is empty");
  const chars = [...t].length;
  if (chars > s.maxSubjectChars) refuse(`the subject is ${chars} characters; a subject stops at ${s.maxSubjectChars}`);
  if (fakesAttribution(t, s)) refuse("the subject reads as the attribution line");
  return t;
}

/** A --note-file or --body-file: a regular UTF-8 file under <root>/.scratch/ (after symlinks), small. */
export function readTextFile(root: string, file: string, flag: string): string {
  if (!file) throw new Usage(`${flag} needs a path`);
  let real = "";
  let dir = "";
  try { real = realpathSync(resolve(root, file)); } catch (e: any) { refuse(`cannot read ${flag} ${JSON.stringify(file)} (${e?.code || "unreadable"})`); }
  try { dir = realpathSync(join(root, ".scratch")); } catch { refuse(`${flag} must be under .scratch/ in the repo, which does not exist`); }
  if (!real.startsWith(dir + sep)) refuse(`${flag} must be under .scratch/ in the repo (it resolves outside it)`);
  const st = statSync(real);
  if (!st.isFile()) refuse(`${flag} is not a regular file`);
  if (st.size > FILE_MAX_BYTES) refuse(`${flag} is ${st.size} bytes; it stops at ${FILE_MAX_BYTES}`);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(readFileSync(real)).replace(/^\ufeff/, "");
  } catch {
    return refuse(`${flag} is not UTF-8`);
  }
}

export const sha256 = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");
const textMeta = (t: string) => ({ chars: [...t].length, lines: t.split("\n").length, sha256: sha256(t) });

// ------------------------------------------------------------------ gws-axi, reads only

/** Why these arguments are not one of mail-send's reads, or "" when they are. */
export function notAllowedGws(args: string[], account: string, outDir: string): string {
  if (args[0] !== "gmail") return "not a gmail command";
  if (args[1] === "read") {
    const [, , id, f1, f2, out, f3, acct, ...more] = args;
    if (!id || !ID_RE.test(id) || f1 !== "--raw" || f2 !== "--out" || !out || f3 !== "--account" || acct !== account || more.length) return "only `gmail read <id> --raw --out <file> --account <the mailbox>`";
    const rel = relative(outDir, out);
    if (!outDir || rel.startsWith("..") || isAbsolute(rel) || rel.includes(sep)) return "the raw read writes only into its own temporary directory";
    return "";
  }
  if (args[1] === "search") {
    const [, , f1, acct, f2, q, f3, lim, ...more] = args;
    if (f1 !== "--account" || acct !== account || f2 !== "--query" || f3 !== "--limit" || lim !== "1" || more.length) return "only `gmail search --account <the mailbox> --query <q> --limit 1`";
    if (!/^(in:drafts )?rfc822msgid:<[^<>\s]+>$/.test(q ?? "")) return "only a search for one Message-ID";
    return "";
  }
  return `gws-axi gmail ${args[1]} is not one of mail-send's reads`;
}

function gws(args: string[], account: string, outDir = ""): string {
  const why = notAllowedGws(args, account, outDir);
  if (why) throw new Error(`refused gws-axi call: ${why}`);
  return deps.gws(args);
}

/** One TOON scalar, as gws-axi prints it. */
function scalar(t: string): string {
  t = t.trim();
  if (t.length >= 2 && t.startsWith('"') && t.endsWith('"')) return t.slice(1, -1).replace(/\\(.)/g, (_, c: string) => ({ n: "\n", r: "\r", t: "\t" } as Record<string, string>)[c] ?? c);
  return t;
}
function splitRow(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (q && c === "\\") { cur += c + (line[i + 1] ?? ""); i++; continue; }
    if (c === '"') q = !q;
    if (c === "," && !q) { out.push(cur); cur = ""; continue; }
    cur += c;
  }
  out.push(cur);
  return out.map(scalar);
}

/** A `gws-axi gmail search` output: its first thread row ({id, labels}), or null for none. Any other shape throws. */
export function firstThread(out: string): { id: string; labels: string[] } | null {
  const lines = out.split("\n");
  const count = lines.map((l) => l.match(/^count:\s*(\d+)\s*$/)).find(Boolean);
  for (let i = 0; i < lines.length; i++) {
    const th = lines[i]!.match(/^threads\[(\d+)\]\{([^}]*)\}:\s*$/);
    if (!th) continue;
    const cols = th[2]!.split(",");
    const row = lines[i + 1] && /^\s+\S/.test(lines[i + 1]!) ? splitRow(lines[i + 1]!.replace(/^\s+/, "")) : null;
    if (!row || row.length !== cols.length) throw new Error("cannot read gws-axi's search table");
    const r = Object.fromEntries(cols.map((c, j) => [c, row[j]!]));
    if (!/^[0-9a-f]{6,32}$/i.test(r.id || "")) throw new Error("gws-axi's search table has no thread id");
    return { id: r.id!, labels: String(r.labels || "").split(",").map((x) => x.trim()).filter(Boolean) };
  }
  if (count && count[1] === "0") return null;
  if (/^threads: /m.test(out)) return null;
  throw new Error("cannot read gws-axi's search output");
}

interface RawMessage {
  id: string;
  threadId: string;
  raw: Buffer;
}
function readRaw(id: string, account: string): RawMessage {
  const dir = mkdtempSync(join(tmpdir(), "opsbot-mail-send-"));
  chmodSync(dir, 0o700);
  try {
    const file = join(dir, "message.eml");
    let out: string;
    try { out = gws(["gmail", "read", id, "--raw", "--out", file, "--account", account], account, dir); }
    catch (e: any) { return refuse(`cannot read ${id} in ${account}: ${e.message}`); }
    const id2 = (out.match(/^\s*id:\s*"?([0-9a-f]+)"?\s*$/m) || [])[1];
    const thread = (out.match(/^\s*thread_id:\s*"?([0-9a-f]+)"?\s*$/m) || [])[1];
    if (!id2 || !existsSync(file)) refuse(`cannot read ${id} in ${account}: gws-axi wrote no message`);
    return { id: id2!, threadId: thread || "", raw: readFileSync(file) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
function searchOne(account: string, query: string): { id: string; labels: string[] } | null {
  let out: string;
  try { out = gws(["gmail", "search", "--account", account, "--query", query, "--limit", "1"], account); }
  catch (e: any) { return refuse(`cannot search ${account}: ${e.message}`); }
  try { return firstThread(out); } catch (e: any) { return refuse(e.message); }
}

// ------------------------------------------------------------------ planning: every read and every rule, no send

const CODE_RE = /verification code|sign-in code|signin code|security code|one-time (?:pass)?code|login code|\b2fa\b|two-factor code/i;

/** Why a thread is kept with its owner, or null. */
export function keptReason(s: SendSettings, labels: string[], addresses: string[], subject: string): string | null {
  const kl = labels.find((l) => s.keepLabels.some((k) => l === k || l.startsWith(`${k}/`)));
  if (kl) return `the thread carries the label ${kl}, which keeps it with its owner`;
  const keep = new Set(s.keepAddresses.map(untag));
  const ka = addresses.find((a) => keep.has(untag(a)));
  if (ka) return `${ka} is on the message, and keep_addresses keeps it with its owner`;
  if (CODE_RE.test(subject)) return "it is a sign-in or verification code";
  return null;
}

export interface Plan {
  kind: Kind;
  source: string | null;
  thread: string | null;
  to: string[];
  cc: string[];
  added: string[];
  recipients: string[];
  subject: string;
  inReplyTo: string | null;
  references: string[];
  text: string;
  html: string | null;
  botText: string | null;
  botMeta: { chars: number; lines: number; sha256: string } | null;
  screenDraft: string | null;
  inline: Array<{ filename: string; type: string; size: number }>;
  attachments: Array<{ filename: string; type: string; size: number }>;
  bytes: Buffer;
}

const fromHeader = (s: SendSettings) => (s.fromName ? `${M.encodeName(s.fromName)} <${s.account}>` : s.account);
const display = (a: string, s: SendSettings) => M.fmtAddr({ name: s.names[a] ?? "", address: a });
const mb = (n: number) => `${(n / 1048576).toFixed(1)} MB`;
function capped(bytes: Buffer, what: string, s: SendSettings): Buffer {
  if (bytes.length > s.maxBytes) refuse(`${what} would be ${mb(bytes.length)}; sends stop at ${mb(s.maxBytes)}`);
  return bytes;
}

/** The message, its thread and labels, after the checks every forward and copy-in shares. */
function readSource(id: string, s: SendSettings, attach: boolean) {
  const msg = readRaw(id, s.account);
  if (attach && msg.raw.length > s.maxBytes) refuse(`the message is ${mb(msg.raw.length)}; sends with attachments stop at ${mb(s.maxBytes)}`);
  const hs = M.parseHeaders(msg.raw);
  const mid = M.header(hs, "Message-ID");
  if (!/^<[^<>\s]+>$/.test(mid)) refuse(`${msg.id} has no usable Message-ID, so its thread and labels cannot be read; send it by hand`);
  const th = searchOne(s.account, `rfc822msgid:${mid}`);
  if (!th) refuse(`${msg.id} is not in ${s.account} outside spam and trash`);
  if (searchOne(s.account, `in:drafts rfc822msgid:${mid}`)) refuse(`${msg.id} is a draft; only mail the mailbox received or sent goes out`);
  const subject0 = M.clean(M.decodeWordsStrict(M.header(hs, "Subject")));
  const people = ["From", "To", "Cc", "Reply-To"].flatMap((h) => M.parseAddressList(M.header(hs, h)).map((x) => x.address.toLowerCase()));
  const kept = keptReason(s, th!.labels, people, subject0);
  if (kept) refuse(`${kept}; never sent on`);
  return { msg, hs, thread: msg.threadId || th!.id, labels: th!.labels, subject0 };
}

export function planForward(a: Args, s: SendSettings, root: string): Plan {
  const to = parseAdded(a.to!, "--to", s);
  const cc = a.cc !== null ? parseAdded(a.cc, "--cc", s) : [];
  const both = to.find((x) => cc.includes(x));
  if (both) refuse(`${both} is on both --to and --cc`);
  if (to.length + cc.length > s.maxAdded) refuse(`${to.length + cc.length} addresses; at most ${s.maxAdded} in one send (max_added)`);
  if (!ID_RE.test(a.id!)) refuse(`${JSON.stringify(a.id)} is not a Gmail hex id`);
  const note = a.note ? parseText(a.note.flag === "--note-file" ? readTextFile(root, a.note.value, "--note-file") : a.note.value, "note", s.maxNoteChars, s.maxNoteLines, s) : null;
  const src = readSource(a.id!, s, a.attach);
  const orig = M.readOriginal(src.msg.raw);
  if (!a.attach) orig.attachments = [];
  const block = M.forwardBlock(orig.headers, s.timezone);
  const subject = M.forwardSubject(src.subject0);
  const text = (note ? M.leadPlain(note, s.attribution) : "") + M.forwardText(block, orig.text);
  const html = orig.html !== null ? M.forwardHtml(block, orig.html, note ? M.leadHtml(note, s.attribution) : "") : null;
  const threading = M.referencesFor(src.hs);
  const toH = to.map((x) => display(x, s));
  const ccH = cc.map((x) => display(x, s));
  const bytes = capped(M.compose({ from: fromHeader(s), to: toH, cc: ccH, subject, ...threading }, { text, html, inline: orig.inline, attachments: orig.attachments }, deps.boundary), "the forward", s);
  return {
    kind: "forward", source: src.msg.id, thread: src.thread, to: toH, cc: ccH, added: [...to, ...cc], recipients: [...to, ...cc], subject,
    ...threading, text, html, botText: note, botMeta: note ? textMeta(note) : null, screenDraft: note,
    inline: M.fileMeta(orig.inline), attachments: M.fileMeta(orig.attachments), bytes,
  };
}

export function planCopyIn(a: Args, s: SendSettings): Plan {
  const added = parseAdded(a.cc!, "--cc", s);
  if (added.length > s.maxAdded) refuse(`${added.length} addresses; at most ${s.maxAdded} in one send (max_added)`);
  if (!ID_RE.test(a.id!)) refuse(`${JSON.stringify(a.id)} is not a Gmail hex id`);
  const names = added.map((x) => {
    const n = s.names[x];
    if (!n || !NAME_RE.test(n)) refuse(`no name for ${x} in streams.gmail.send.names; no name is guessed`);
    return n!;
  });
  const src = readSource(a.id!, s, a.attach);
  if (src.msg.threadId !== a.id) refuse(`${a.id} is not a thread id (it resolved to thread ${src.msg.threadId || "unknown"}); pass the thread id`);
  const { inReplyTo, references } = M.referencesFor(src.hs);
  const { to, cc, seen } = M.replyAll(src.hs, (x) => isSelf(x, s));
  for (const x of added) if (seen.has(x)) refuse(`${x} is already on the thread`);
  let orig: M.Original;
  let attr: M.Block;
  try {
    orig = M.readOriginal(src.msg.raw);
    attr = M.replyAttribution(orig.headers, s.timezone);
  } catch (e) {
    if (e instanceof Refused) throw new Refused(e.message.replace(/send it by hand/g, "reply by hand"));
    throw e;
  }
  const attachments = a.attach ? orig.attachments : [];
  const line = `Copying in ${M.namesLine(names)}`;
  const text = M.copyInText(line, attr, orig.text);
  const html = orig.html !== null ? M.copyInHtml(line, attr, orig.html) : null;
  const allCc = [...cc, ...added.map((x, i) => M.fmtAddr({ name: names[i]!, address: x }))];
  const subject = M.replySubject(M.header(src.hs, "Subject"));
  const recipients = [...new Set([...to, ...allCc].map((x) => (x.match(/<([^<>]+)>\s*$/)?.[1] ?? x).toLowerCase()))];
  const bytes = capped(M.compose({ from: fromHeader(s), to, cc: allCc, subject, inReplyTo, references }, { text, html, inline: orig.inline, attachments }, deps.boundary), "the reply", s);
  return {
    kind: "copy-in", source: src.msg.id, thread: a.id, to, cc: allCc, added, recipients, subject, inReplyTo, references, text, html,
    botText: null, botMeta: null, screenDraft: null, inline: M.fileMeta(orig.inline), attachments: M.fileMeta(attachments), bytes,
  };
}

export function planNote(a: Args, s: SendSettings, root: string): Plan {
  const to = parseAdded(a.to!, "--to", s);
  const cc = a.cc !== null ? parseAdded(a.cc, "--cc", s) : [];
  const both = to.find((x) => cc.includes(x));
  if (both) refuse(`${both} is on both --to and --cc`);
  if (to.length + cc.length > s.maxAdded) refuse(`${to.length + cc.length} addresses in --to and --cc; at most ${s.maxAdded} in one send (max_added)`);
  const subject = parseSubject(a.subject!, s);
  const body = parseText(a.body!.flag === "--body-file" ? readTextFile(root, a.body!.value, "--body-file") : a.body!.value, "body", s.maxBodyChars, s.maxBodyLines, s);
  const text = `${body}\n\n${s.attribution}\n`;
  const toH = to.map((x) => display(x, s));
  const ccH = cc.map((x) => display(x, s));
  const bytes = capped(M.compose({ from: fromHeader(s), to: toH, cc: ccH, subject }, { text, html: null }, deps.boundary), "the note", s);
  return {
    kind: "note", source: null, thread: null, to: toH, cc: ccH, added: [...to, ...cc], recipients: [...to, ...cc], subject, inReplyTo: null, references: [],
    text, html: null, botText: body, botMeta: textMeta(body), screenDraft: `Subject: ${subject}\n\n${body}`, inline: [], attachments: [], bytes,
  };
}

// ------------------------------------------------------------------ the screen

function inRepo(root: string, p: unknown): string | null {
  if (typeof p !== "string" || !p) return null;
  const abs = resolve(root, p);
  const rel = relative(root, abs);
  return isAbsolute(p) || rel.startsWith("..") || isAbsolute(rel) ? null : abs;
}
const homePath = (p: string) => (p.startsWith("~/") ? join(process.env.HOME || "", p.slice(2)) : p);

/** "internal" when every recipient is at the mailbox's own domain, else "external". */
export const destinationClass = (p: Plan, s: SendSettings) => (p.recipients.every((r) => domainOf(r) === domainOf(s.account)) ? "internal" : "external");

/** The screen's verdict on the bot's text: "pass", "skipped" (no text, or no screen set), or a refusal. */
function screenText(p: Plan, s: SendSettings, root: string): { screen: string; cls: string | null; why?: string } {
  if (!p.screenDraft) return { screen: "skipped", cls: null, why: "no text of the bot's" };
  const cls = destinationClass(p, s);
  const sc = s.screen;
  if (!sc) return { screen: "skipped", cls, why: "streams.gmail.send.screen is unset: the kit screens nothing without a screen setting" };
  const lists = sc.policy && typeof sc.policy === "object" ? (sc.policy as Record<string, unknown>) : {};
  const list = lists[cls];
  if (!Array.isArray(list) || !list.length) return { screen: "skipped", cls, why: `streams.gmail.send.screen.policy.${cls} is unset` };
  const command = inRepo(root, sc.command);
  if (!command) refuse(`streams.gmail.send.screen.command must be a path inside the repo`);
  try { if (!statSync(command!).isFile()) throw new Error(); } catch { refuse(`streams.gmail.send.screen.command is not a file: ${sc.command}`); }
  const policy = list.map((x: unknown) => {
    const abs = inRepo(root, x);
    if (!abs) refuse(`a screen policy path must be inside the repo: ${x}`);
    try { return readFileSync(abs!, "utf8").trim(); } catch { return refuse(`screen policy file missing: ${x}`); }
  }).join("\n\n");
  const timeout = (typeof sc.timeout_seconds === "number" && sc.timeout_seconds > 0 ? sc.timeout_seconds : 30) * 1000;
  const keyFile = typeof sc.key_file === "string" && sc.key_file ? homePath(sc.key_file) : null;
  const v = deps.screen(command!, { draft: p.screenDraft, destination_class: cls, policy }, root, timeout, keyFile);
  if (v.error) refuse(`the screen failed (${v.error}); nothing sent until it answers`);
  if (v.verdict === "block") refuse(`the screen blocked the bot's text: ${v.reason || "no reason given"}${v.passage ? ` (${JSON.stringify(v.passage)})` : ""}; rewrite it, or take it to the operator`);
  return { screen: "pass", cls };
}

// ------------------------------------------------------------------ the dry run

const CHECK_LINES = 40;
const CHECK_CHARS = 4000;
const fmtSize = (n: number) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : mb(n));
function shownBody(text: string, wholeLines: number): string[] {
  const lines = text.replace(/\n$/, "").split("\n");
  const out: string[] = [];
  let chars = 0;
  for (const [i, l] of lines.entries()) {
    if (i >= wholeLines && (out.length >= CHECK_LINES || chars + l.length > CHECK_CHARS)) break;
    out.push(`    ${l}`);
    chars += l.length + 1;
  }
  if (out.length < lines.length) out.push(`    [… ${lines.length - out.length} more lines not shown here; the whole body is sent]`);
  return out;
}
const fileLines = (label: string, list: Plan["inline"]) => (list.length ? [`  ${label}:`, ...list.map((x) => `    ${x.filename} (${x.type}, ${fmtSize(x.size)})`)] : []);

function describe(p: Plan, s: SendSettings, gate: { unasked: boolean; why: string[] }, scr: { screen: string; cls: string | null; why?: string }): string {
  const out = [`would send (${p.kind}; dry run, nothing sent; --apply sends):`, `  From: ${fromHeader(s)}`, `  To: ${p.to.join(", ")}`];
  if (p.cc.length) out.push(`  Cc: ${p.cc.join(", ")}`);
  out.push(`  Subject: ${p.subject}`);
  if (p.kind === "note") out.push("  Thread: a new conversation (no thread, no In-Reply-To or References)");
  else if (p.kind === "copy-in") out.push(`  Thread: ${p.thread} (reply-all on message ${p.source})`);
  else out.push(`  Thread: a new conversation for the recipients; in the mailbox, thread ${p.thread} (forward of message ${p.source})`);
  if (p.inReplyTo) out.push(`  In-Reply-To: ${p.inReplyTo}`, `  References: ${p.references.join(" ")}`);
  out.push(`  Added: ${p.added.join(", ")}`);
  out.push(gate.unasked ? "  Unasked: yes (kinds says so, and nothing in the ledger stands in the way)" : `  Unasked: no; --apply needs --gate-word, given only after the operator typed the gate word for this send: ${gate.why.join("; ")}`);
  if (p.botMeta) out.push(`  The bot's text: ${p.botMeta.chars} characters, ${p.botMeta.lines} lines, sha256 ${p.botMeta.sha256.slice(0, 12)}; followed by the attribution line "${s.attribution}"`);
  else out.push("  The bot's text: none (no attribution line)");
  out.push(scr.screen === "pass" ? `  Screen: pass (${scr.cls})` : `  Screen: skipped (${scr.why})`);
  const whole = p.kind === "note" ? Infinity : p.botMeta ? p.botMeta.lines + 2 : 0;
  out.push(`  Body (plain part${p.html !== null ? `; the HTML part carries the same in Gmail's ${p.kind === "copy-in" ? "reply" : "forward"} markup` : ", the only part"}):`, ...shownBody(p.text, whole));
  out.push(...fileLines("Inline images", p.inline), ...fileLines("Attachments", p.attachments));
  out.push(`  Size: ${fmtSize(p.bytes.length)}`);
  return out.join("\n");
}

// ------------------------------------------------------------------ the token and the send

const signInHint = (s: SendSettings) => `the operator's step: ${kitCmd("opsbot-google")} mail-login --client <client.json>, signed in as ${s.account}`;

function writePrivate(file: string, text: string): void {
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, text, { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, file);
}

/** A usable access token for the mailbox: the file 0600, refreshed when due, checked with Google before each send. Never printed. */
export async function sendToken(s: SendSettings): Promise<string> {
  let st;
  try { st = statSync(s.tokenFile); } catch { return refuse(`no send token at ${s.tokenFile}; ${signInHint(s)}`); }
  if ((st.mode & 0o077) !== 0) refuse(`the send token file ${s.tokenFile} is readable by others; chmod 600 it`);
  let t: any;
  try { t = JSON.parse(readFileSync(s.tokenFile, "utf8")); } catch { refuse(`the send token file ${s.tokenFile} is not JSON; ${signInHint(s)}`); }
  if (!t || !t.refresh_token || !t.client_id) refuse(`the send token file has no refresh token; ${signInHint(s)}`);
  const ep = endpoints();
  if (!t.access_token || Number(t.expires_at || 0) - deps.now() < 300_000) {
    const form = new URLSearchParams({ client_id: t.client_id, refresh_token: t.refresh_token, grant_type: "refresh_token" });
    if (t.client_secret) form.set("client_secret", t.client_secret);
    let r: Response;
    let j: any;
    try {
      r = await deps.fetch(ep.token, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: form });
      j = await r.json().catch(() => ({}));
    } catch (e: any) { return refuse(`Google's token refresh failed: ${e?.cause?.code || "network error"}`); }
    if (!r.ok || !j.access_token) refuse(`Google's token refresh: HTTP ${r.status} ${j.error || ""}`.trim() + (j.error === "invalid_grant" ? `; ${signInHint(s)}` : ""));
    t = { ...t, access_token: j.access_token, expires_at: deps.now() + (Number(j.expires_in) || 3600) * 1000, ...(j.scope ? { scope: j.scope } : {}) };
    try { writePrivate(s.tokenFile, JSON.stringify(t, null, 2) + "\n"); } catch { /* the refreshed token works this once */ }
  }
  let info: any;
  try {
    const r = await deps.fetch(`${ep.tokeninfo}?access_token=${encodeURIComponent(t.access_token)}`);
    info = await r.json().catch(() => null);
  } catch (e: any) { return refuse(`cannot check whose token this is: ${e?.cause?.code || "network error"}`); }
  const email = String(info?.email || "").toLowerCase();
  if (!info || email !== s.account || String(info.email_verified) !== "true") refuse(`the send token is not ${s.account}'s (it is ${email || "unknown"}'s); ${signInHint(s)}`);
  if (!String(info.scope || "").split(/\s+/).includes(SCOPE_SEND)) refuse(`the send token lacks gmail.send; ${signInHint(s)}`);
  return t.access_token as string;
}

/** Gmail's multipart upload: metadata (the thread), then the message. */
export function uploadBody(p: Plan): { contentType: string; body: Buffer } {
  const meta = p.thread ? { threadId: p.thread } : {};
  const b = M.pickBoundary(p.bytes, deps.boundary, "_u");
  const body = Buffer.concat([
    Buffer.from(`--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${b}\r\nContent-Type: message/rfc822\r\n\r\n`),
    p.bytes,
    Buffer.from(`\r\n--${b}--\r\n`),
  ]);
  return { contentType: `multipart/related; boundary=${b}`, body };
}

/** A send Gmail refused: already in the ledger as failed, so not logged again as refused. */
class SendFailed extends Refused {}

/** A send whose outcome is not known: the command says so and never claims nothing was sent. */
class SendUncertain extends Error {}

async function deliver(p: Plan, s: SendSettings): Promise<{ id: string; threadId?: string }> {
  const tok = await sendToken(s);
  const { contentType, body } = uploadBody(p);
  let r: Response;
  try {
    r = await deps.fetch(`${endpoints().gmail}/upload/gmail/v1/users/me/messages/send?uploadType=multipart`, { method: "POST", headers: { Authorization: `Bearer ${tok}`, "Content-Type": contentType }, body });
  } catch (e: any) {
    throw new SendUncertain(`the connection failed during the send (${e?.cause?.code || "network error"}): Gmail may or may not have taken it. Look in the mailbox's Sent mail before trying again`);
  }
  const j: any = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`Gmail refused the send: HTTP ${r.status}${j?.error?.status ? ` ${j.error.status}` : ""}; nothing was sent`);
  if (!j.id) throw new SendUncertain(`Gmail answered HTTP ${r.status} with no message id: it may or may not have sent. Look in the mailbox's Sent mail before trying again`);
  return j;
}

// ------------------------------------------------------------------ the ledger

type Rec = Record<string, unknown>;
function record(a: Args | null, s: SendSettings | null, p: Plan | null, extra: Rec): Rec {
  return {
    kind: a?.kind, mode: a?.apply ? "apply" : "check", account: s?.account,
    source: p?.source ?? undefined, thread: p?.thread ?? undefined,
    to: p ? p.to.map((x) => (x.match(/<([^<>]+)>\s*$/)?.[1] ?? x)) : undefined,
    cc: p ? p.cc.map((x) => (x.match(/<([^<>]+)>\s*$/)?.[1] ?? x)) : undefined,
    added: p?.added,
    subject_sha256: p ? sha256(p.subject) : undefined,
    text_chars: p?.botMeta?.chars, text_sha256: p?.botMeta?.sha256,
    attachments: p ? p.attachments.length : undefined,
    attachment_bytes: p ? p.attachments.reduce((n, x) => n + x.size, 0) : undefined,
    bytes: p ? p.bytes.length : undefined,
    gate_word: !!a?.gateWord,
    ...extra,
  };
}
function logQuietly(r: Rec): void {
  try { deps.log().append(LEDGER, r); }
  catch (e: any) { process.stderr.write(`warning: the ${LEDGER} ledger was not written: ${String(e?.message || e).split("\n")[0]}\n`); }
}

/** Whether the ledger shows this source (or this text) already sent to one of these recipients. Throws when it cannot be read. */
function priorSend(p: Plan): Rec | null {
  const rows = deps.log().read(LEDGER);
  return rows.find((l) => l.outcome === "sent" && l.kind === p.kind
    && (p.kind === "note" ? l.text_sha256 === p.botMeta?.sha256 : l.source === p.source)
    && [...((l.added as string[]) || [])].some((x) => p.added.includes(x))) ?? null;
}

// ------------------------------------------------------------------ main

export interface Ctx {
  root: string;
  cfg: Record<string, unknown>;
}
export function loadCtx(): Ctx {
  const root = resolve(process.env.OPSBOT_ROOT || process.cwd());
  const file = process.env.OPSBOT_CONFIG || join(root, "opsbot.json");
  let cfg: unknown;
  try { cfg = JSON.parse(readFileSync(file, "utf8")); } catch { throw new Usage(`cannot read ${file}; run it from the bot's repo checkout`); }
  if (!cfg || typeof cfg !== "object" || Array.isArray(cfg)) throw new Usage(`${file} is not a JSON object`);
  return { root, cfg: cfg as Record<string, unknown> };
}

/** The run: returns what to print on stdout; throws Usage, Refused or SentNotLogged. */
export async function run(argv: string[], ctx: Ctx = loadCtx()): Promise<string> {
  const a = parseArgs(argv);
  let s: SendSettings | null = null;
  let p: Plan | null = null;
  let scr: { screen: string; cls: string | null; why?: string } = { screen: "skipped", cls: null };
  try {
    if (rawSend(ctx.cfg) === undefined) refuse(`no streams.gmail.send in opsbot.json; mail-send has no mailbox and no one to send to. Set, for example:\n  ${EXAMPLE_BLOCK}`);
    const problems = sendProblems(ctx.cfg);
    if (problems.length) refuse(`streams.gmail.send: ${problems.join("; ")}`);
    s = sendSettings(ctx.cfg);
    const kindCfg = s.kinds[a.kind];
    if (!kindCfg) refuse(`streams.gmail.send.kinds does not list ${a.kind}; this bot does not send it`);
    if (a.apply) {
      let w: { writer: boolean; why: string };
      try { w = deps.log().writer(); } catch (e: any) { return refuse(`cannot tell whether this checkout writes the log (${String(e?.message || e).split("\n")[0]}); nothing sent`); }
      if (!w.writer) refuse(`this checkout does not write the log (${w.why}), so the send could not be recorded; send from the bot's own checkout`);
    }
    p = a.kind === "forward" ? planForward(a, s, ctx.root) : a.kind === "copy-in" ? planCopyIn(a, s) : planNote(a, s, ctx.root);
    scr = screenText(p, s, ctx.root);
    const why: string[] = [];
    if (!kindCfg!.unasked) why.push(`kinds.${a.kind}.unasked is false`);
    else {
      let prior: Rec | null = null;
      try { prior = priorSend(p); } catch (e: any) { why.push(`the ${LEDGER} ledger cannot be read to rule out a repeat (${String(e?.message || e).split("\n")[0]})`); }
      if (prior) why.push(`the ledger shows the same ${p.kind === "note" ? "text" : "message"} already sent to ${(prior.added as string[]).join(", ")} at ${prior.at}`);
    }
    const gate = { unasked: why.length === 0, why };
    if (!a.apply) {
      logQuietly(record(a, s, p, { outcome: "checked", unasked: gate.unasked, screen: scr.screen }));
      return describe(p, s, gate, scr);
    }
    if (!gate.unasked) {
      if (a.gateWord === null) refuse(`this send waits for the operator's gate word (${why.join("; ")}); pass --gate-word only after the operator typed it for this send`);
      if (a.gateWord !== s.gateWord) refuse("--gate-word is not this bot's gate word");
    }
    let sent: { id: string; threadId?: string };
    try { sent = await deliver(p, s); }
    catch (e: any) {
      if (e instanceof Refused) throw e;
      const uncertain = e instanceof SendUncertain;
      logQuietly(record(a, s, p, { outcome: uncertain ? "unknown" : "failed", unasked: gate.unasked, screen: scr.screen, error: String(e?.message || e) }));
      if (uncertain) throw new SendUncertainError(String(e.message));
      throw new SendFailed(String(e?.message || e));
    }
    if (p.thread && sent.threadId && sent.threadId !== p.thread) process.stderr.write(`warning: Gmail put the ${p.kind} in thread ${sent.threadId}, not ${p.thread}\n`);
    const rec = record(a, s, p, { outcome: "sent", unasked: gate.unasked, screen: scr.screen, sent_id: sent.id, sent_thread: sent.threadId });
    const what = `${p.kind}${p.source ? ` of ${p.source}` : ""} to ${p.added.join(", ")}`;
    try {
      const r = deps.log().append(LEDGER, rec);
      if (r.where !== "log") throw new Error(r.said);
    } catch (e: any) {
      throw new SentNotLogged(`the mail WAS SENT (${what}, Gmail id ${sent.id}), but the ${LEDGER} ledger could not be written: ${String(e?.message || e).split("\n")[0]}. ` +
        `Do not send it again. Append this record by hand (${kitCmd("opsbot-core")} log append ${LEDGER}): ${JSON.stringify({ at: new Date(deps.now()).toISOString(), ...rec })}`);
    }
    return `sent: ${what} (Gmail id ${sent.id}${sent.threadId ? `, thread ${sent.threadId}` : ""})`;
  } catch (e) {
    if (e instanceof Refused && !(e instanceof SendFailed)) logQuietly(record(a, s, p, { outcome: "refused", screen: scr.screen, refused: e.message.split("\n")[0] }));
    throw e;
  }
}

/** The command's entry: prints, and returns the exit code. */
export async function mailSendMain(argv: string[]): Promise<number> {
  if (argv.length === 0 || argv[0] === "-h" || argv[0] === "--help") {
    process.stdout.write(`${usage()}\n`);
    return argv.length === 0 ? 2 : 0;
  }
  try {
    process.stdout.write(`${await run(argv)}\n`);
    return 0;
  } catch (e: any) {
    if (e instanceof Usage) { process.stderr.write(`error: ${e.message}\n${usage()}\n`); return 2; }
    if (e instanceof Refused) { process.stdout.write(`refused: ${e.message}\n`); return 1; }
    if (e instanceof SendUncertainError) { process.stdout.write(`error: ${e.message}\n`); return 1; }
    if (e instanceof SentNotLogged) {
      process.stdout.write(`SENT, NOT LOGGED: ${e.message}\n`);
      process.stderr.write(`error: SENT, NOT LOGGED: ${e.message}\n`);
      return 3;
    }
    process.stdout.write(`error: ${e?.message || e}; nothing was sent\n`);
    return 1;
  }
}
