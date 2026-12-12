/**
 * The bot's Markdown to what Discord renders, the split into messages of at most 2,000
 * characters, and the mentions a draft makes. Pure.
 */

export const MESSAGE_LIMIT = 2000;
const FENCE = /^(\s*)(`{3,}|~{3,})(.*)$/;
const TABLE_SEP = /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/;

/** Apply `f` to the parts of a line outside inline code spans. */
function outsideCode(line: string, f: (s: string) => string): string {
  const parts = line.split(/(`+[^`]*`+)/);
  return parts.map((p, i) => (i % 2 === 1 ? p : f(p))).join("");
}

const cells = (row: string) => row.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());

/** A Markdown table as a code block with its columns lined up. */
export function tableBlock(rows: string[]): string[] {
  const grid = rows.filter((r, i) => !(i === 1 && TABLE_SEP.test(r))).map(cells);
  const n = Math.max(...grid.map((r) => r.length));
  const width = Array.from({ length: n }, (_, c) => Math.max(...grid.map((r) => (r[c] ?? "").length)));
  const line = (r: string[]) => width.map((w, c) => (r[c] ?? "").padEnd(w)).join("  ").trimEnd();
  const [head, ...body] = grid;
  return ["```", line(head ?? []), width.map((w) => "-".repeat(Math.max(w, 1))).join("  "), ...body.map(line), "```"];
}

/**
 * Discord's dialect: a table becomes a code block; a heading of level 4 to 6 a bold line; an
 * image a link. Links stay Markdown links. Code blocks and inline code are left alone.
 */
export function toDiscord(text: string): string {
  const src = text.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  let fence: string | null = null;
  for (let i = 0; i < src.length; i++) {
    const line = src[i]!;
    const f = FENCE.exec(line);
    if (fence) {
      out.push(line);
      if (f && f[2]!.startsWith(fence[0]!) && f[2]!.length >= fence.length && !f[3]!.trim()) fence = null;
      continue;
    }
    if (f) { fence = f[2]!; out.push(line); continue; }
    if (line.includes("|") && i + 1 < src.length && TABLE_SEP.test(src[i + 1]!) && src[i + 1]!.includes("-")) {
      const rows = [line, src[i + 1]!];
      let j = i + 2;
      while (j < src.length && src[j]!.includes("|") && src[j]!.trim()) rows.push(src[j++]!);
      out.push(...tableBlock(rows));
      i = j - 1;
      continue;
    }
    const h = /^\s{0,3}#{4,6}\s+(.*?)\s*#*\s*$/.exec(line);
    if (h) { out.push(`**${h[1]}**`); continue; }
    out.push(outsideCode(line, (p) => p.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (_, alt, url) => `[${alt || url}](${url})`)));
  }
  return out.join("\n");
}

/** Text in paragraphs: blank lines outside code blocks separate them; a code block is never cut here. */
function paragraphs(text: string): string[] {
  const out: string[] = [];
  let cur: string[] = [];
  let fence: string | null = null;
  for (const line of text.split("\n")) {
    const f = FENCE.exec(line);
    if (fence) {
      cur.push(line);
      if (f && f[2]!.startsWith(fence[0]!) && f[2]!.length >= fence.length && !f[3]!.trim()) fence = null;
      continue;
    }
    if (f) { fence = f[2]!; cur.push(line); continue; }
    if (!line.trim()) { if (cur.length) out.push(cur.join("\n")); cur = []; continue; }
    cur.push(line);
  }
  if (cur.length) out.push(cur.join("\n"));
  return out;
}

/** A line too long for one message: at the last space before the limit, else hard. */
function cutLine(line: string, limit: number): string[] {
  const out: string[] = [];
  let rest = line;
  while (rest.length > limit) {
    let at = rest.lastIndexOf(" ", limit);
    if (at <= 0) at = limit;
    out.push(rest.slice(0, at).trimEnd());
    rest = rest.slice(at).replace(/^ /, "");
  }
  out.push(rest);
  return out;
}

/** One paragraph over the limit, by lines; a code block cut in two is closed and opened again. */
function splitParagraph(p: string, limit: number): string[] {
  const chunks: string[] = [];
  let cur: string[] = [];
  let len = 0;
  let fence: { mark: string; open: string } | null = null;
  const flush = () => {
    if (!cur.length) return;
    if (fence) cur.push(fence.mark);
    chunks.push(cur.join("\n"));
    cur = fence ? [fence.open] : [];
    len = fence ? fence.open.length : 0;
  };
  for (const raw of p.split("\n")) {
    const reserve = fence ? fence.mark.length + 1 : 4;
    for (const line of cutLine(raw, limit - reserve - (fence ? fence.open.length + 1 : 0))) {
      const add = (cur.length ? 1 : 0) + line.length;
      if (len + add + reserve > limit && cur.length && !(fence && cur.length === 1)) flush();
      cur.push(line);
      len += (cur.length > 1 ? 1 : 0) + line.length;
    }
    const f = FENCE.exec(raw);
    if (fence) { if (f && f[2]!.startsWith(fence.mark[0]!) && !f[3]!.trim()) fence = null; }
    else if (f) fence = { mark: f[2]!, open: raw.trim() };
  }
  if (cur.length) chunks.push(cur.join("\n"));
  return chunks;
}

/** The messages a text goes out as, in order, each at most `limit` characters. */
export function splitMessage(text: string, limit = MESSAGE_LIMIT): string[] {
  const t = text.trim();
  if (t.length <= limit) return t ? [t] : [];
  const out: string[] = [];
  let cur = "";
  for (const p of paragraphs(t)) {
    if (!cur && p.length <= limit) { cur = p; continue; }
    if (cur && cur.length + 2 + p.length <= limit) { cur += `\n\n${p}`; continue; }
    if (cur) out.push(cur);
    cur = "";
    if (p.length <= limit) cur = p;
    else {
      const parts = splitParagraph(p, limit);
      out.push(...parts.slice(0, -1));
      cur = parts[parts.length - 1] ?? "";
    }
  }
  if (cur) out.push(cur);
  return out;
}

// ------------------------------------------------------------------ mentions

export interface MentionProblem { line: number; mention: string; problem: string }
export interface Mentions { users: string[]; roles: string[]; everyone: boolean; problems: MentionProblem[] }

/** The draft without code: fenced blocks and inline code spans blanked, line count kept. */
function withoutCode(text: string): string[] {
  let fence: string | null = null;
  return text.split("\n").map((line) => {
    const f = FENCE.exec(line);
    if (fence) { if (f && f[2]!.startsWith(fence[0]!) && !f[3]!.trim()) fence = null; return ""; }
    if (f) { fence = f[2]!; return ""; }
    return line.replace(/`+[^`]*`+/g, "");
  });
}

/**
 * What the draft mentions, and what is refused: `@everyone`/`@here` unless allowed, a role not
 * in `roles`, and a typed `@name`, which Discord shows as plain text and which notifies nobody.
 * Not a typed name: an email address, a scoped package (`@scope/name`), a URL path, code.
 */
export function mentionsOf(text: string, allow: { everyone: boolean; roles: string[] }): Mentions {
  const users = new Set<string>(), roles = new Set<string>();
  let everyone = false;
  const problems: MentionProblem[] = [];
  withoutCode(text).forEach((line, i) => {
    const n = i + 1;
    const scrubbed = line.replace(/https?:\/\/\S+/g, "");
    for (const m of scrubbed.matchAll(/<@!?(\d{17,20})>/g)) users.add(m[1]!);
    for (const m of scrubbed.matchAll(/<@&(\d{17,20})>/g)) {
      if (allow.roles.includes(m[1]!)) roles.add(m[1]!);
      else problems.push({ line: n, mention: m[0], problem: "a role mention streams.discord.allow_mentions.roles does not list" });
    }
    for (const m of scrubbed.matchAll(/(^|[^\w@`/.-])@(everyone|here)\b/g)) {
      if (allow.everyone) everyone = true;
      else problems.push({ line: n, mention: `@${m[2]}`, problem: "@everyone and @here are refused unless streams.discord.allow_mentions.everyone is true" });
    }
    for (const m of scrubbed.replace(/<@[!&]?\d+>/g, "").matchAll(/(^|[^\w@`/.<-])@([A-Za-z0-9_.]{2,32})(?![\w/@.]*[/@])/g)) {
      const name = m[2]!.replace(/\.+$/, "");
      if (name === "everyone" || name === "here") continue;
      problems.push({ line: n, mention: `@${name}`, problem: "a typed name: Discord shows it as plain text and notifies nobody; write the user's id as <@id> (an item's from is one)" });
    }
  });
  return { users: [...users], roles: [...roles], everyone, problems };
}

/** The allowed_mentions object a post carries: never `parse`, only what the draft names. */
export function allowedMentions(m: Mentions): Record<string, unknown> {
  return { parse: m.everyone ? ["everyone"] : [], users: m.users.slice(0, 100), roles: m.roles.slice(0, 100), replied_user: false };
}
