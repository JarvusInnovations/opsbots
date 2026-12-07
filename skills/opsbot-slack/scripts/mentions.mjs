// Mentions in a draft that would notify nobody, for `opsbot-slack post`. Pure, no
// dependencies: imported by slack-post.mjs, and by the kit's tests, which check every rule here
// against slack-axi's real renderer.
//
// A real Slack mention is a token: `<@U…>` (`<@W…>` on Enterprise Grid), or a group mention,
// `<!here>`, `<!channel>`, `<!everyone>`, `<!subteam^S…>`. slack-axi passes these through its
// Markdown renderer as they are, but in bot mode (Block Kit) only a paragraph keeps them as
// mentions: in a list item, a heading, a table cell or a link's label they come out as literal
// text, and a list inside a quote is dropped whole (slack-axi 1.6.0, @jarvus/mack 1.3.2). A
// typed `@name` is plain text everywhere. Either way the post looks like it notified someone and
// notified nobody. The post command finds both before anything is sent.
const MENTION_RE = /<(?:@[UW][A-Z0-9]+(?:\|[^>]*)?|!(?:here|channel|everyone|subteam\^[A-Z0-9]+)(?:\|[^>]*)?)>/g;
// A typed `@word`: at the start or after a space or an opening mark. Not an email address (a
// letter or digit before the @), not a token (`<@`), not a scoped package (`@scope/name`).
const TYPED_RE = /(^|[\s([{*_~>"'])@([A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9_])?)(?![A-Za-z0-9._-]*\/)/g;
export const GROUP_WORDS = new Set(["here", "channel", "everyone"]);
const LIST_RE = /^\s{0,3}(?:[-*+]|\d{1,9}[.)])\s+/;
const INDENTED_RE = /^(?: {2,}|\t)/;
const HEADING_RE = /^\s{0,3}#{1,6}\s/;
const SETEXT_RE = /^\s{0,3}(?:=+|-+)\s*$/;
const TABLE_RE = /^\s*\|/;
const QUOTE_LIST_RE = /^\s{0,3}>\s?\s{0,3}(?:[-*+]|\d{1,9}[.)])\s+/;
const FENCE_RE = /^\s{0,3}(```|~~~)/;

/** The line with code spans blanked to spaces (same length), so nothing in backticks is read. */
function blankCode(line) {
  return line.replace(/(`+)([\s\S]*?)\1/g, (m) => " ".repeat(m.length));
}

/**
 * Every mention in the draft that would notify nobody: `typed` (`@name`, with its offset in the
 * text so it can be replaced) and `placement` (a real mention where the renderer turns it into
 * literal text). Fenced code and backtick spans are skipped. Pure.
 */
export function mentionProblems(text) {
  const problems = [];
  const lines = text.split("\n");
  let fence = null;
  let inList = false;
  let blankSinceList = false;
  let offset = 0;
  for (let i = 0; i < lines.length; offset += lines[i].length + 1, i++) {
    const raw = lines[i];
    const f = raw.match(FENCE_RE);
    if (fence) { if (f && f[1] === fence) fence = null; continue; }
    if (f) { fence = f[1]; continue; }
    const line = blankCode(raw);
    // where the line sits once rendered: a list runs on over lazy and indented lines, and over
    // a blank line only into an indented one
    if (!line.trim()) { if (inList) blankSinceList = true; }
    else if (LIST_RE.test(line)) { inList = true; blankSinceList = false; }
    else if (inList && (INDENTED_RE.test(line) || !blankSinceList)) blankSinceList = false;
    else { inList = false; blankSinceList = false; }
    const next = i + 1 < lines.length ? blankCode(lines[i + 1]) : "";
    let where = null;
    if (inList && line.trim()) where = "a list item";
    else if (QUOTE_LIST_RE.test(line)) where = "a list inside a quote";
    else if (HEADING_RE.test(line) || (line.trim() && SETEXT_RE.test(next) && !SETEXT_RE.test(line))) where = "a heading";
    else if (TABLE_RE.test(line)) where = "a table";
    for (const m of line.matchAll(MENTION_RE)) {
      const inLabel = /\[[^\]]*$/.test(line.slice(0, m.index)) && /^[^[]*\]\(/.test(line.slice(m.index + m[0].length));
      const at = inLabel ? "a link's label" : where;
      if (at) problems.push({ kind: "placement", line: i + 1, mention: m[0], where: at });
    }
    for (const m of line.matchAll(TYPED_RE)) {
      const start = offset + m.index + m[1].length;
      problems.push({ kind: "typed", line: i + 1, mention: `@${m[2]}`, name: m[2], start, end: start + 1 + m[2].length, where });
    }
  }
  return problems;
}

/** One line of help per problem. */
export function mentionHelp(problems) {
  const out = problems.map((p) => {
    if (p.kind === "placement") {
      return `line ${p.line}: ${p.mention} is in ${p.where}, which Slack shows as plain text: move the mention into a sentence of its own before or after it${p.where === "a list item" ? ", or write the list as `•` lines" : ""}`;
    }
    if (p.group) return `line ${p.line}: ${p.mention} is plain text and notifies nobody; a group mention is <!${p.name.toLowerCase()}>, and only for something that affects everyone there now`;
    return `line ${p.line}: ${p.mention} is plain text and notifies nobody, and ${p.why}: write <@U…> with the person's user id from your record, or the name without the @`;
  });
  out.push("An email address, a scoped package (@scope/name) and anything in backticks are left alone.");
  return out;
}
