/**
 * Reading a message whole and composing the three kinds of mail as Gmail's web UI writes them.
 * Pure functions over bytes; the only outside value is the boundary maker, which a caller may
 * pass in (the tests do). Whatever cannot be carried faithfully is refused, never sent degraded.
 *
 * Distilled from two running bots' send tools; the markup and the nesting are Gmail's own, as
 * hand-made forwards and replies show them.
 *
 * specs/skills/opsbot-google.md#sending-mail-mail-send
 */
import { randomBytes } from "node:crypto";
import { refuse } from "./errors.js";

// ------------------------------------------------------------------ headers

export interface Header {
  name: string;
  value: string;
}

/** Header bytes: UTF-8 when they are valid UTF-8, else Latin-1. */
function bufText(buf: Buffer): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buf);
  } catch {
    return buf.toString("latin1");
  }
}

function headerBlock(raw: Buffer | string): string {
  const s = Buffer.isBuffer(raw) ? raw.toString("latin1") : raw;
  const m = s.match(/\r?\n\r?\n/);
  if (!Buffer.isBuffer(raw)) return m ? s.slice(0, m.index) : s;
  return bufText(m ? raw.subarray(0, m.index) : raw); // latin1 indexes are byte offsets
}

/** [{name, value}] with folding undone. Values are raw header text. */
export function parseHeaders(raw: Buffer | string): Header[] {
  const out: Header[] = [];
  for (const line of headerBlock(raw).split(/\r?\n/)) {
    if (/^[ \t]/.test(line) && out.length) out[out.length - 1]!.value = `${out[out.length - 1]!.value} ${line.trim()}`.trim();
    else {
      const i = line.indexOf(":");
      if (i > 0) out.push({ name: line.slice(0, i).trim(), value: line.slice(i + 1).trim() });
    }
  }
  return out;
}

export function header(hs: Header[], name: string): string {
  const h = hs.find((x) => x.name.toLowerCase() === name.toLowerCase());
  return h ? h.value.replace(/[\r\n]/g, " ") : "";
}

export interface Addr {
  name: string;
  address: string;
}

const PLAIN_ADDR_RE = /^[^\s<>()",;:@\\[\]]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;

/**
 * An RFC 5322 address-list. Quoted names and comments may hold commas; group syntax contributes
 * its members. Anything that does not parse to a plain address is refused: a reply-all must not
 * drop a person silently.
 */
export function parseAddressList(value: string): Addr[] {
  const pieces: string[] = [];
  let cur = "";
  let q = false;
  let angle = 0;
  let paren = 0;
  for (let i = 0; i < value.length; i++) {
    const c = value[i]!;
    if (q) {
      cur += c;
      if (c === "\\") cur += value[++i] ?? "";
      else if (c === '"') q = false;
      continue;
    }
    if (paren) {
      if (c === "(") paren++;
      else if (c === ")") paren--;
      continue;
    }
    if (c === '"') { q = true; cur += c; }
    else if (c === "(") paren = 1;
    else if (c === "<") { angle++; cur += c; }
    else if (c === ">") { angle--; cur += c; }
    else if ((c === "," || c === ";") && !angle) { pieces.push(cur); cur = ""; }
    else if (c === ":" && !angle) cur = "";
    else cur += c;
  }
  pieces.push(cur);
  const out: Addr[] = [];
  for (const p of pieces.map((x) => x.trim()).filter(Boolean)) {
    const m = p.match(/^(.*)<([^<>]*)>$/);
    const address = (m ? m[2]! : p).trim();
    const name = m ? m[1]!.trim() : "";
    if (!PLAIN_ADDR_RE.test(address)) refuse(`cannot read a recipient of the message faithfully (${JSON.stringify(p.slice(0, 80))}); send it by hand`);
    out.push({ name, address });
  }
  return out;
}

// RFC 2047 encoded words. decodeWords is lenient (an unreadable word stays as it is);
// decodeWordsStrict refuses one, for text that reaches a reader.
const WORD_JOIN_RE = /(=\?[^?\s]+\?[BbQq]\?[^?\s]*\?=)\s+(?==\?)/g;
const WORD_RE = /=\?([^?\s]+)\?([BbQq])\?([^?\s]*)\?=/g;
function wordBytes(enc: string, text: string): Buffer {
  return enc.toUpperCase() === "B"
    ? Buffer.from(text, "base64")
    : Buffer.from(text.replace(/_/g, " ").replace(/=([0-9A-Fa-f]{2})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16))), "latin1");
}
export function decodeWords(s: string): string {
  return s.replace(WORD_JOIN_RE, "$1").replace(WORD_RE, (all, cs: string, enc: string, text: string) => {
    try {
      return new TextDecoder(cs.split("*")[0] as any).decode(wordBytes(enc, text));
    } catch {
      return all;
    }
  });
}
export function decodeWordsStrict(s: string): string {
  return s.replace(WORD_JOIN_RE, "$1").replace(WORD_RE, (_all, cs: string, enc: string, text: string) => {
    const dec = textDecoder(cs.split("*")[0]!, "a header");
    try {
      return dec.decode(wordBytes(enc, text));
    } catch {
      return refuse(`a header does not decode as ${cs}; send it by hand`);
    }
  });
}
export const clean = (s: string) => s.replace(/[\u0000-\u001f\u007f]/g, " ").trim();

// ------------------------------------------------------------------ MIME reading

const MAX_DEPTH = 12;
const SPLIT = "it cannot be carried faithfully; send it by hand";

function textDecoder(charset: string, what: string): TextDecoder {
  try {
    return new TextDecoder(charset as any, { fatal: true });
  } catch {
    return refuse(`${what} is in the charset ${JSON.stringify(charset)}, which cannot be read; ${SPLIT}`);
  }
}

/** A header value with parameters, quoted strings and RFC 2231 continuations undone. */
export function parseParams(v: string): { value: string; params: Record<string, string> } {
  const pieces: string[] = [];
  let cur = "";
  let q = false;
  for (let i = 0; i < v.length; i++) {
    const c = v[i]!;
    if (q) {
      if (c === "\\") cur += v[++i] ?? "";
      else if (c === '"') q = false;
      else cur += c;
      continue;
    }
    if (c === '"') q = true;
    else if (c === ";") { pieces.push(cur); cur = ""; }
    else cur += c;
  }
  pieces.push(cur);
  const value = pieces.shift()!.trim().toLowerCase();
  const params: Record<string, string> = {};
  const ext: Record<string, Array<{ n: number; val: string; enc: boolean }>> = {};
  for (const p of pieces) {
    const i = p.indexOf("=");
    if (i < 1) continue;
    const k = p.slice(0, i).trim().toLowerCase();
    const val = p.slice(i + 1).trim();
    const m = k.match(/^([^*]+)(?:\*(\d+))?(\*)?$/);
    if (!m) continue;
    if (m[2] === undefined && !m[3]) {
      if (!(m[1]! in ext)) params[m[1]!] = val;
      continue;
    }
    (ext[m[1]!] ||= []).push({ n: Number(m[2] || 0), val, enc: !!m[3] });
  }
  for (const [name, list] of Object.entries(ext)) {
    list.sort((x, y) => x.n - y.n);
    let charset = "us-ascii";
    const bytes = list.map((piece, idx) => {
      let t = piece.val;
      if (piece.enc && idx === 0) {
        const m = t.match(/^([^']*)'[^']*'(.*)$/);
        if (m) { charset = m[1] || charset; t = m[2]!; }
      }
      return piece.enc ? Buffer.from(t.replace(/%([0-9A-Fa-f]{2})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16))), "latin1") : Buffer.from(t, "latin1");
    });
    const dec = textDecoder(charset, "a parameter");
    try {
      params[name] = dec.decode(Buffer.concat(bytes));
    } catch {
      refuse(`a parameter does not decode as ${charset}; ${SPLIT}`);
    }
  }
  return { value, params };
}

function splitEntity(buf: Buffer): { head: string; body: Buffer } {
  const s = buf.toString("latin1"); // one char per byte, so indexes are byte offsets
  if (/^\r?\n/.test(s)) return { head: "", body: buf.subarray(s.startsWith("\r\n") ? 2 : 1) };
  const m = s.match(/\r?\n\r?\n/);
  if (!m) return { head: bufText(buf), body: Buffer.alloc(0) };
  return { head: bufText(buf.subarray(0, m.index)), body: buf.subarray(m.index! + m[0].length) };
}

function splitMultipart(body: Buffer, boundary: string): Buffer[] {
  const s = body.toString("latin1");
  const esc = boundary.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`(^|\\r?\\n)--${esc}(--)?[ \\t]*(?=\\r?\\n|$)`, "g");
  const marks: Array<{ start: number; end: number; close: boolean }> = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(s))) marks.push({ start: m.index, end: m.index + m[0].length, close: !!m[2] });
  const closeAt = marks.findIndex((x) => x.close);
  if (!marks.length || closeAt === 0) refuse(`a multipart part has no parts; ${SPLIT}`);
  if (closeAt < 0) refuse(`a multipart part has no closing boundary (malformed MIME); ${SPLIT}`);
  const parts: Buffer[] = [];
  for (let i = 0; i < closeAt; i++) {
    let from = marks[i]!.end;
    const nl = s.slice(from, from + 2).match(/^\r?\n/);
    if (nl) from += nl[0].length;
    parts.push(body.subarray(from, marks[i + 1]!.start));
  }
  return parts;
}

export interface Entity {
  headers: Header[];
  type: string;
  params: Record<string, string>;
  disposition: string;
  dparams: Record<string, string>;
  body: Buffer;
  parts: Entity[] | null;
  cte: string;
  cid: string;
}

const TYPE_RE = /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/;
export function parseEntity(buf: Buffer, depth = 0, parentType = ""): Entity {
  if (depth > MAX_DEPTH) refuse(`the message nests more than ${MAX_DEPTH} levels deep; ${SPLIT}`);
  const { head, body } = splitEntity(buf);
  const headers = parseHeaders(head);
  const ctRaw = header(headers, "Content-Type");
  const ct = ctRaw ? parseParams(ctRaw) : { value: parentType === "multipart/digest" ? "message/rfc822" : "text/plain", params: {} as Record<string, string> };
  if (!TYPE_RE.test(ct.value)) refuse(`a part has an unreadable Content-Type; ${SPLIT}`);
  const dRaw = header(headers, "Content-Disposition");
  const d = dRaw ? parseParams(dRaw) : { value: "", params: {} as Record<string, string> };
  const cidRaw = header(headers, "Content-ID");
  const e: Entity = {
    headers, type: ct.value, params: ct.params, disposition: d.value, dparams: d.params, body, parts: null,
    cte: (header(headers, "Content-Transfer-Encoding") || "7bit").trim().toLowerCase(),
    cid: (cidRaw.match(/<([^<>\s]+)>/) || [])[1] || (/^[^<>\s]+$/.test(cidRaw.trim()) ? cidRaw.trim() : ""),
  };
  if (e.type === "multipart/encrypted" || /^application\/(x-)?pkcs7-mime$/.test(e.type)) refuse(`the message is encrypted; ${SPLIT}`);
  if (e.type.startsWith("multipart/")) {
    if (!["7bit", "8bit", "binary"].includes(e.cte)) refuse(`a multipart part claims the transfer encoding ${JSON.stringify(e.cte)} (malformed MIME); ${SPLIT}`);
    if (!e.params.boundary) refuse(`a multipart part has no boundary (malformed MIME); ${SPLIT}`);
    e.parts = splitMultipart(body, e.params.boundary!).map((p) => parseEntity(p, depth + 1, e.type));
  }
  return e;
}

export function qpDecode(buf: Buffer): Buffer {
  const s = buf.toString("latin1").replace(/[ \t]+(?=\r?\n)/g, "").replace(/=\r?\n/g, "").replace(/=$/, "");
  const out = Buffer.alloc(s.length);
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const h = s[i] === "=" ? s.substr(i + 1, 2) : "";
    if (/^[0-9A-Fa-f]{2}$/.test(h)) { out[n++] = parseInt(h, 16); i += 2; }
    else out[n++] = s.charCodeAt(i);
  }
  return out.subarray(0, n);
}

function decodeBody(e: Entity): Buffer {
  switch (e.cte) {
    case "7bit": case "8bit": case "binary": return e.body;
    case "base64": {
      const s = e.body.toString("latin1");
      if (/[^A-Za-z0-9+/=\s]/.test(s)) refuse(`a base64 part holds characters base64 does not use; ${SPLIT}`);
      return Buffer.from(s.replace(/\s+/g, ""), "base64");
    }
    case "quoted-printable": return qpDecode(e.body);
    default: return refuse(`a part uses the transfer encoding ${JSON.stringify(e.cte)}, which cannot be read; ${SPLIT}`);
  }
}

function decodeText(e: Entity): string {
  const bytes = decodeBody(e);
  let cs = String(e.params.charset || "").trim().toLowerCase();
  if (!cs) {
    try {
      return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      cs = "windows-1252";
    }
  }
  const dec = textDecoder(cs, "a body part");
  try {
    return dec.decode(bytes);
  } catch {
    return refuse(`a body part does not decode as ${cs}; ${SPLIT}`);
  }
}

/** format=flowed (RFC 3676) back to its paragraphs. */
function unflow(t: string, delsp: boolean): string {
  const out: string[] = [];
  let cur: string | null = null;
  for (let l of t.split(/\r?\n/)) {
    if (l.startsWith(" ")) l = l.slice(1);
    const soft = l.endsWith(" ") && l !== "-- ";
    const piece = soft && delsp ? l.slice(0, -1) : l;
    cur = cur === null ? piece : cur + piece;
    if (!soft) { out.push(cur); cur = null; }
  }
  if (cur !== null) out.push(cur);
  return out.join("\n");
}

const leaves = (e: Entity, out: Entity[] = []): Entity[] => {
  if (e.parts) e.parts.forEach((p) => leaves(p, out));
  else out.push(e);
  return out;
};
const rawFileName = (e: Entity) => e.dparams.filename || e.params.name || "";
const isTextBody = (e: Entity) => !e.parts && (e.type === "text/plain" || e.type === "text/html") && e.disposition !== "attachment" && !rawFileName(e);
const lastIndex = <T>(xs: T[], f: (x: T) => unknown) => {
  for (let i = xs.length - 1; i >= 0; i--) if (f(xs[i]!)) return i;
  return -1;
};

interface BodyLeaves {
  text?: Entity;
  html?: Entity;
}
/** The body leaves; every leaf that is a body or a dropped alternative goes in skip. */
function findBody(e: Entity, skip: Set<Entity>): BodyLeaves {
  if (!e.parts) {
    if (!isTextBody(e)) return {};
    skip.add(e);
    return e.type === "text/html" ? { html: e } : { text: e };
  }
  if (e.type === "multipart/alternative") {
    const got = e.parts.map((p) => { const s = new Set<Entity>(); return { s, b: findBody(p, s) }; });
    const h = lastIndex(got, (g) => g.b.html);
    let t = lastIndex(got, (g) => g.b.text && !g.b.html);
    if (t < 0) t = lastIndex(got, (g) => g.b.text);
    got.forEach((g, i) => {
      if (i === h || i === t) g.s.forEach((x) => skip.add(x));
      else leaves(e.parts![i]!).forEach((x) => skip.add(x));
    });
    return { html: h >= 0 ? got[h]!.b.html : undefined, text: t >= 0 ? got[t]!.b.text : undefined };
  }
  if (e.type === "multipart/related") {
    const start = String(e.params.start || "").replace(/^<|>$/g, "");
    return findBody((start && e.parts.find((p) => p.cid === start)) || e.parts[0]!, skip);
  }
  // mixed, signed, report and the rest: the first body-shaped part is the body.
  let body: BodyLeaves = {};
  for (const p of e.parts) {
    if (!(body.text || body.html)) {
      if (isTextBody(p) || (p.parts && p.disposition !== "attachment")) body = findBody(p, skip);
    } else if (isTextBody(p)) refuse(`the message body is split across several parts; ${SPLIT}`);
  }
  return body;
}

const BODY_ATTRS = new Set(["lang", "dir", "style", "class", "link", "vlink", "alink", "bgcolor", "text"]);
/** The original's HTML as Gmail inlines it: the <head> dropped, the <body> attributes on a <div>. */
export function bodyHtml(html: string): string {
  const s = html.replace(/<head\b[\s\S]*?<\/head\s*>/i, "");
  const bm = s.match(/<body\b((?:[^>"']|"[^"]*"|'[^']*')*)>/i);
  if (!bm) return s.replace(/<!doctype[^>]*>/gi, "").replace(/<\?xml[^>]*\?>/gi, "").replace(/<\/?html\b[^>]*>/gi, "");
  const start = bm.index! + bm[0].length;
  const close = s.toLowerCase().lastIndexOf("</body");
  const inner = s.slice(start, close >= start ? close : s.length);
  const attrs = [...bm[1]!.matchAll(/([a-zA-Z-]+)\s*=\s*("[^"]*"|'[^']*'|[^\s"'>]+)/g)]
    .filter((m) => BODY_ATTRS.has(m[1]!.toLowerCase()))
    .map((m) => `${m[1]!.toLowerCase()}=${/^["']/.test(m[2]!) ? m[2] : `"${m[2]}"`}`);
  return attrs.length ? `<div ${attrs.join(" ")}>${inner}</div>` : inner;
}

const ENTITIES: Record<string, string> = {
  nbsp: "\u00a0", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", copy: "©", reg: "®", trade: "™", hellip: "…", mdash: "—",
  ndash: "–", lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", bull: "•", middot: "·", zwnj: "\u200c", zwj: "\u200d", shy: "\u00ad",
  laquo: "«", raquo: "»", euro: "€", pound: "£", deg: "°", times: "×",
};
function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/gi, (all, n: string) => {
    if (n[0] !== "#") return ENTITIES[n] ?? ENTITIES[n.toLowerCase()] ?? all;
    const cp = /^#x/i.test(n) ? parseInt(n.slice(2), 16) : parseInt(n.slice(1), 10);
    return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : all;
  });
}

/** A plain text for an original that has only HTML, in the manner of Gmail's. */
export function htmlToText(html: string): string {
  let s = html.replace(/[\u0001\u0002]/g, "").replace(/<!--[\s\S]*?-->/g, "").replace(/<(style|script|head|title)\b[\s\S]*?<\/\1\s*>/gi, "").replace(/\s+/g, " ");
  s = s.replace(/<img\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi, (t) => {
    const a = t.match(/\balt\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
    const alt = a ? decodeEntities(a[1] ?? a[2] ?? "").trim() : "";
    return alt ? `[image: ${alt}]` : "";
  });
  s = s.replace(/<a\b[^>]*?\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')[^>]*>([\s\S]*?)<\/a\s*>/gi, (_all, h1: string | undefined, h2: string | undefined, inner: string) => {
    const href = decodeEntities(h1 ?? h2 ?? "").trim();
    const label = decodeEntities(inner.replace(/<[^>]*>/g, "")).trim();
    if (!/^(https?|mailto):/i.test(href) || label === href || `mailto:${label}`.toLowerCase() === href.toLowerCase()) return inner;
    return `${inner} \u0001${href}\u0002`; // angle brackets after the tags are stripped
  });
  s = s.replace(/<br\s*\/?>/gi, "\n").replace(/<li\b[^>]*>/gi, "\n- ")
    .replace(/<\/(p|div|h[1-6]|tr|table|ul|ol|li|blockquote|pre|section|article|header|footer)\s*>/gi, "\n")
    .replace(/<(p|h[1-6]|table|ul|ol|blockquote)\b[^>]*>/gi, "\n").replace(/<\/t[dh]\s*>/gi, " ").replace(/<[^>]*>/g, "");
  s = decodeEntities(s.replace(/[\u0001\u0002]/g, (c) => (c === "\u0001" ? "<" : ">"))).replace(/\u00a0/g, " ");
  return s.split("\n").map((l) => l.replace(/[ \t]+/g, " ").trim()).join("\n").replace(/\n{3,}/g, "\n\n").trim() + "\n";
}

function cidRefs(html: string): Set<string> {
  const out = new Set<string>();
  for (const m of html.matchAll(/cid:([^"'\s)>]+)/gi)) {
    let v = m[1]!;
    try { v = decodeURIComponent(v); } catch { /* keep as written */ }
    out.add(v.toLowerCase());
  }
  return out;
}

function partName(e: Entity, data: Buffer): string {
  let n = clean(decodeWordsStrict(rawFileName(e))).replace(/[\u0080-\u009f]/g, "");
  if (!n && e.type === "message/rfc822") n = `${clean(decodeWords(header(parseHeaders(data), "Subject"))).replace(/[\\/]/g, "-") || "message"}.eml`;
  return n || "noname";
}

export interface FilePart {
  filename: string;
  type: string;
  cid: string;
  data: Buffer;
}
export interface Original {
  headers: Header[];
  text: string;
  html: string | null;
  inline: FilePart[];
  attachments: FilePart[];
}

/** The original read whole, each part decoded. Anything that cannot be carried faithfully is refused. */
export function readOriginal(raw: Buffer | string): Original {
  const top = parseEntity(Buffer.isBuffer(raw) ? raw : Buffer.from(raw, "utf8"));
  const skip = new Set<Entity>();
  const b = findBody(top, skip);
  const html = b.html ? bodyHtml(decodeText(b.html)) : null;
  let text: string;
  if (b.text) {
    text = decodeText(b.text);
    if (String(b.text.params.format || "").toLowerCase() === "flowed") text = unflow(text, String(b.text.params.delsp || "").toLowerCase() === "yes");
  } else text = html !== null ? htmlToText(html) : "";
  text = text.replace(/\r\n?/g, "\n");
  const refs = html !== null ? cidRefs(html) : new Set<string>();
  const inline: FilePart[] = [];
  const attachments: FilePart[] = [];
  for (const x of leaves(top)) {
    if (skip.has(x)) continue;
    const data = decodeBody(x);
    const item = { filename: partName(x, data), type: x.type, cid: x.cid, data };
    if (x.cid && refs.has(x.cid.toLowerCase())) inline.push(item);
    else attachments.push(item);
  }
  return { headers: top.headers, text, html, inline, attachments };
}

// ------------------------------------------------------------------ Gmail's blocks

export const FWD_LINE = "---------- Forwarded message ---------";

/** Gmail's date: `Thu, Apr 23, 2026 at 6:10 AM` (a narrow no-break space before AM/PM), in `tz`. */
export function gmailDate(value: string, tz: string): string {
  const t = Date.parse(value);
  if (!value || Number.isNaN(t)) refuse("the message's Date cannot be read; send it by hand");
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short", month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", hour12: true })
    .formatToParts(new Date(t)).map((x) => [x.type, x.value]));
  return `${p.weekday}, ${p.month} ${p.day}, ${p.year} at ${p.hour}:${p.minute}\u202f${p.dayPeriod}`;
}

/** `Fwd: ` and the subject without its leading Re:/Fwd:/Fw: prefixes, as Gmail does. */
export function forwardSubject(orig: string): string {
  const s = orig.replace(/^\s*(?:(?:re|fwd?)\s*:\s*)+/i, "").trim();
  return s ? `Fwd: ${s}` : "Fwd:";
}

function displayName(raw: string): string {
  let n = raw.trim();
  if (/^"[\s\S]*"$/.test(n)) n = n.slice(1, -1).replace(/\\(.)/g, "$1");
  return decodeWordsStrict(n).replace(/[\u0000-\u001f\u007f]/g, " ").trim();
}
export const escHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
const escText = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const LOOKS_LIKE_ADDR = /^[^\s<>()",;:@\\[\]]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;
const mailto = (a: string) => `<a href="mailto:${escHtml(a)}">${escHtml(a)}</a>`;
const plainAddr = (a: Addr) => (a.name ? `${a.name.replace(/\s+/g, " ")} <${a.address}>` : `<${a.address}>`);
const htmlAddr = (a: Addr) => `${a.name ? `${LOOKS_LIKE_ADDR.test(a.name) ? mailto(a.name) : escHtml(a.name)} ` : ""}&lt;${mailto(a.address)}&gt;`;
const named = (hs: Header[], name: string) => parseAddressList(header(hs, name)).map((a) => ({ name: displayName(a.name), address: a.address }));

export interface Block {
  plain: string;
  html: string;
}

/** The header lines of Gmail's forwarded-message block. */
export function forwardBlock(hs: Header[], tz: string): Block {
  const from = named(hs, "From");
  if (!from.length) refuse("the message has no From; send it by hand");
  const to = named(hs, "To");
  const cc = named(hs, "Cc");
  const date = gmailDate(header(hs, "Date"), tz);
  const subject = clean(decodeWordsStrict(header(hs, "Subject")));
  const plain = [FWD_LINE, `From: ${from.map(plainAddr).join(", ")}`, `Date: ${date}`, `Subject: ${subject}`];
  const fromHtml = from.length === 1
    ? `<strong class="gmail_sendername" dir="auto">${escHtml(from[0]!.name)}</strong> <span dir="auto">&lt;${mailto(from[0]!.address)}&gt;</span>`
    : from.map(htmlAddr).join(", ");
  const html = [FWD_LINE, `From: ${fromHtml}`, `Date: ${escHtml(date)}`, `Subject: ${escHtml(subject)}`];
  if (to.length) { plain.push(`To: ${to.map(plainAddr).join(", ")}`); html.push(`To: ${to.map(htmlAddr).join(", ")}`); }
  if (cc.length) { plain.push(`Cc: ${cc.map(plainAddr).join(", ")}`); html.push(`Cc: ${cc.map(htmlAddr).join(", ")}`); }
  return { plain: plain.join("\n"), html: html.map((l) => `${l}<br>`).join("") };
}

export function forwardText(block: Block, text: string): string {
  const t = `${block.plain}\n\n\n${text}`;
  return t.endsWith("\n") ? t : `${t}\n`;
}
/** Gmail's forward markup; `lead` is typed text inside the opening div, before its <br><br>. */
export const forwardHtml = (block: Block, html: string, lead = "") =>
  `<div dir="ltr">${lead}<br><br><div class="gmail_quote gmail_quote_container"><div dir="ltr" class="gmail_attr">${block.html}</div><br><br>${html}</div></div>`;

/** Typed text above a forward: the text, a blank line, the attribution line, a blank line. */
export const leadPlain = (text: string, attribution: string) => `${text}\n\n${attribution}\n\n`;
/** The same as Gmail's typed-text divs: the text, a blank div, the attribution line. */
export const leadHtml = (text: string, attribution: string) =>
  `<div>${text.split("\n").map(escHtml).join("<br>")}</div><div><br></div><div>${escHtml(attribution)}</div>`;

const QUOTE_STYLE = "margin:0px 0px 0px 0.8ex;border-left:1px solid rgb(204,204,204);padding-left:1ex";

/** "On <date> Name <addr> wrote:" for the message replied to. */
export function replyAttribution(hs: Header[], tz: string): Block {
  const from = named(hs, "From");
  if (!from.length) refuse("the message has no From; reply by hand");
  const date = gmailDate(header(hs, "Date"), tz);
  return { plain: `On ${date} ${from.map(plainAddr).join(", ")} wrote:`, html: `On ${escHtml(date)} ${from.map(htmlAddr).join(", ")} wrote:` };
}

/** The original's text quoted: "> " before a line, ">" alone on an empty one, ">" before a quoted one. */
export function quoteText(text: string): string {
  const t = text.replace(/\n+$/, "");
  if (!t) return "";
  return `${t.split("\n").map((l) => (l === "" ? ">" : l.startsWith(">") ? `>${l}` : `> ${l}`)).join("\n")}\n`;
}
export const copyInText = (line: string, attr: Block, text: string) => `${line}\n\n${attr.plain}\n\n${quoteText(text)}`;
export const copyInHtml = (line: string, attr: Block, html: string) =>
  `<div dir="ltr">${escText(line)}</div><br><div class="gmail_quote gmail_quote_container">` +
  `<div dir="ltr" class="gmail_attr">${attr.html}<br></div><blockquote class="gmail_quote" style="${QUOTE_STYLE}">${html}</blockquote></div>`;

/** `A`, `A and B`, `A, B and C`. */
export function namesLine(names: string[]): string {
  if (names.length === 1) return names[0]!;
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

// ------------------------------------------------------------------ composing

/** A display name as a header word: quoted when ASCII, else a UTF-8 encoded word. */
export function encodeName(name: string): string {
  if (/^[\x20-\x7e]*$/.test(name)) return `"${name.replace(/(["\\])/g, "\\$1")}"`;
  return `=?UTF-8?B?${Buffer.from(name, "utf8").toString("base64")}?=`;
}
/** `Name <addr>` (the name as a header word), or the bare address. */
export const fmtAddr = (a: Addr) => (a.name ? `${encodeName(a.name)} <${a.address}>` : a.address);
/** A reply's recipient as the original wrote it: its own name text kept. */
const keepAddr = (a: Addr) => (a.name ? `${a.name} <${a.address}>` : a.address);

/** A header's text: as it is when printable ASCII, else UTF-8 encoded words, folded. */
export function encodeHeaderText(s: string): string {
  if (/^[\x20-\x7e]*$/.test(s)) return s;
  const words: string[] = [];
  let cur = "";
  for (const ch of s) {
    if (Buffer.byteLength(cur + ch, "utf8") > 45) { words.push(cur); cur = ""; }
    cur += ch;
  }
  if (cur) words.push(cur);
  return words.map((w) => `=?UTF-8?B?${Buffer.from(w, "utf8").toString("base64")}?=`).join("\r\n ");
}
const foldList = (items: string[]) => items.join(",\r\n ");
const b64Lines = (buf: Buffer) => buf.toString("base64").replace(/.{76}(?=.)/g, "$&\r\n");

export function qpEncode(str: string): string {
  return str.replace(/\r\n|\r|\n/g, "\n").split("\n").map((line) => {
    const bytes = Buffer.from(line, "utf8");
    const toks: string[] = [];
    for (let i = 0; i < bytes.length; i++) {
      const c = bytes[i]!;
      const lit = (c >= 33 && c <= 126 && c !== 61 && !(i === 0 && c === 46)) || ((c === 32 || c === 9) && i < bytes.length - 1);
      toks.push(lit ? String.fromCharCode(c) : `=${c.toString(16).toUpperCase().padStart(2, "0")}`);
    }
    let out = "";
    let cur = "";
    for (const t of toks) {
      if (cur.length + t.length > 75) { out += `${cur}=\r\n`; cur = ""; }
      cur += t;
    }
    return out + cur;
  }).join("\r\n");
}

interface Part {
  headers: string[];
  body: Buffer;
}
const textPart = (type: string, s: string): Part => ({ headers: [`Content-Type: ${type}; charset="UTF-8"`, "Content-Transfer-Encoding: quoted-printable"], body: Buffer.from(qpEncode(s), "latin1") });
function fileParam(name: string): string {
  if (/^[\x20-\x7e]*$/.test(name)) return `"${name.replace(/(["\\])/g, "\\$1")}"`;
  return `"=?UTF-8?B?${Buffer.from(name, "utf8").toString("base64")}?="`;
}
function filePart(a: FilePart, inline: boolean): Part {
  const f = fileParam(a.filename);
  const rfc822 = a.type === "message/rfc822";
  let body = rfc822 ? a.data : Buffer.from(b64Lines(a.data), "latin1");
  if (rfc822 && !body.toString("latin1").endsWith("\n")) body = Buffer.concat([body, Buffer.from("\r\n")]);
  const headers = [`Content-Type: ${a.type}; name=${f}`, `Content-Disposition: ${inline ? "inline" : "attachment"}; filename=${f}`,
    `Content-Transfer-Encoding: ${rfc822 ? (a.data.some((x) => x > 0x7f) ? "8bit" : "7bit") : "base64"}`];
  if (inline) headers.push(`Content-ID: <${a.cid}>`);
  return { headers, body };
}
const serialize = (p: Part) => Buffer.concat([Buffer.from(p.headers.join("\r\n") + "\r\n\r\n", "latin1"), p.body]);
function multipart(subtype: string, boundary: string, children: Part[]): Part {
  const chunks: Buffer[] = [];
  for (const c of children) chunks.push(Buffer.from(`--${boundary}\r\n`), serialize(c), Buffer.from("\r\n"));
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return { headers: [`Content-Type: multipart/${subtype}; boundary="${boundary}"`], body: Buffer.concat(chunks) };
}

/** Makes boundaries in the shape of Gmail's own; a test passes its own. */
export type BoundaryMaker = () => string;
export const gmailBoundary: BoundaryMaker = () => `000000000000${randomBytes(8).toString("hex")}`;

/** A boundary that appears nowhere in what it separates. */
export function pickBoundary(content: Buffer, make: BoundaryMaker, suffix = ""): string {
  const s = content.toString("latin1");
  for (let i = 0; i < 100; i++) {
    const b = make() + suffix;
    if (!s.includes(b)) return b;
  }
  throw new Error("could not pick a MIME boundary");
}

export interface Body {
  text: string;
  html: string | null;
  inline?: FilePart[];
  attachments?: FilePart[];
}
/** Plain [+ HTML] [+ inline images] [+ attachments] as Gmail nests them. */
function bodyTree(b: Body, make: BoundaryMaker): Part {
  const leafs = {
    text: textPart("text/plain", b.text),
    html: b.html !== null ? textPart("text/html", b.html) : null,
    inline: (b.inline ?? []).map((a) => filePart(a, true)),
    attachments: (b.attachments ?? []).map((a) => filePart(a, false)),
  };
  const all = [leafs.text, leafs.html, ...leafs.inline, ...leafs.attachments].filter((x): x is Part => !!x);
  const base = pickBoundary(Buffer.concat(all.map(serialize)), make);
  let core: Part = leafs.html ? multipart("alternative", `${base}_a`, [leafs.text, leafs.html]) : leafs.text;
  if (leafs.inline.length) core = multipart("related", `${base}_b`, [core, ...leafs.inline]);
  if (leafs.attachments.length) core = multipart("mixed", `${base}_c`, [core, ...leafs.attachments]);
  return core;
}

export interface Envelope {
  from: string;
  to: string[];
  cc: string[];
  subject: string;
  inReplyTo?: string | null;
  references?: string[];
}
/** The whole message: headers, MIME-Version, then the body tree. */
export function compose(env: Envelope, body: Body, make: BoundaryMaker = gmailBoundary): Buffer {
  const head = [`From: ${env.from}`, `To: ${foldList(env.to)}`];
  if (env.cc.length) head.push(`Cc: ${foldList(env.cc)}`);
  head.push(`Subject: ${encodeHeaderText(env.subject)}`);
  if (env.inReplyTo) head.push(`In-Reply-To: ${env.inReplyTo}`, `References: ${(env.references ?? []).join("\r\n ")}`);
  const tree = bodyTree(body, make);
  return Buffer.concat([Buffer.from([...head, "MIME-Version: 1.0", ...tree.headers, "", ""].join("\r\n"), "utf8"), tree.body]);
}

/** In-Reply-To and References for a reply to (or forward of) the message with these headers. */
export function referencesFor(hs: Header[]): { inReplyTo: string; references: string[] } {
  const msgId = header(hs, "Message-ID");
  if (!/^<[^<>\s]+>$/.test(msgId)) refuse("the message has no usable Message-ID; send it by hand");
  const prior = (header(hs, "References") || header(hs, "In-Reply-To")).match(/<[^<>\s]+>/g) || [];
  const refs = prior.filter((r) => r !== msgId);
  refs.push(msgId);
  return { inReplyTo: msgId, references: refs };
}

/**
 * Reply-all as a mail client does it: To the Reply-To (or From) and the original To, Cc the
 * original Cc; the mailbox (`isSelf`) dropped everywhere; on the mailbox's own message, its To
 * and Cc. `seen` holds every address on the message, lowercased.
 */
export function replyAll(hs: Header[], isSelf: (a: string) => boolean): { to: string[]; cc: string[]; seen: Set<string> } {
  const from = parseAddressList(header(hs, "From"));
  const replyTo = parseAddressList(header(hs, "Reply-To"));
  const to0 = parseAddressList(header(hs, "To"));
  const cc0 = parseAddressList(header(hs, "Cc"));
  const fromSelf = from.some((a) => isSelf(a.address));
  const seen = new Set<string>([...from, ...replyTo, ...to0, ...cc0].map((a) => a.address.toLowerCase()));
  const kept = new Set<string>();
  const keep = (list: Addr[]) => list.filter((a) => {
    const k = a.address.toLowerCase();
    if (isSelf(k) || kept.has(k)) return false;
    kept.add(k);
    return true;
  });
  let to = keep(fromSelf ? to0 : [...(replyTo.length ? replyTo : from), ...to0]);
  let cc = keep(cc0);
  if (!to.length) { to = cc; cc = []; }
  if (!to.length) refuse("no one but the mailbox is on the latest message; nothing to reply to");
  return { to: to.map(keepAddr), cc: cc.map(keepAddr), seen };
}

/** Re: prefixed once. */
export const replySubject = (subject: string) => (/^\s*re:/i.test(subject) ? subject : `Re: ${subject}`.trim());

export const fileMeta = (list: FilePart[]) => list.map((a) => ({ filename: a.filename, type: a.type, size: a.data.length }));
