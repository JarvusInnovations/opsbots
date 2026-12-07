/**
 * The post command's mention rules (`skills/opsbot-slack/scripts/mentions.mjs`), checked against
 * slack-axi's real Markdown to Block Kit renderer (the dev dependency, the version bots run): a
 * real mention the rules let through must come out of the renderer as a live mention, and one
 * they refuse must not. When a slack-axi release fixes its renderer, the second half fails here,
 * which is the signal to relax the rule.
 */
import { describe, expect, test } from "bun:test";
// @ts-expect-error: a plain .mjs module with no types
import { mentionProblems } from "../skills/opsbot-slack/scripts/mentions.mjs";
import { renderBlocks } from "slack-axi/dist/src/slack/blocks.js";

type Problem = { kind: string; line: number; mention: string; where?: string };
const problems = (t: string) => mentionProblems(t) as Problem[];

const A = "<@U0ANN00001>";
const B = "<@U0BEN00002>";

/**
 * How each mention in `md` survives bot-mode rendering: `live` when it lands in mrkdwn text
 * outside a link's label (or as a rich_text user element), `literal` when it lands as plain
 * text (rich_text text, plain_text, raw_text, a link's label), `dropped` when it is gone.
 */
async function fate(md: string): Promise<Record<string, "live" | "literal" | "dropped">> {
  const { chunks } = await renderBlocks(md);
  const live: string[] = [];
  const literal: string[] = [];
  const walk = (v: unknown, inMrkdwn: boolean): void => {
    if (Array.isArray(v)) return v.forEach((x) => walk(x, inMrkdwn));
    if (!v || typeof v !== "object") return;
    const o = v as Record<string, unknown>;
    if (o.type === "user" && typeof o.user_id === "string") live.push(`<@${o.user_id}>`);
    if (o.type === "mrkdwn" && typeof o.text === "string") {
      // a mention inside `<url|label>` is part of a link's label
      const labels = [...o.text.matchAll(/<https?:\/\/[^|>]*\|((?:[^<>]|<[^>]*>)*)>/g)].map((m) => m[1]!).join(" ");
      const bare = o.text.replace(/<https?:\/\/[^|>]*\|(?:[^<>]|<[^>]*>)*>/g, " ");
      for (const m of bare.matchAll(/<@[UW][A-Z0-9]+>/g)) live.push(m[0]);
      for (const m of labels.matchAll(/<@[UW][A-Z0-9]+>/g)) literal.push(m[0]);
      return;
    }
    if (typeof o.text === "string") for (const m of o.text.matchAll(/<@[UW][A-Z0-9]+>/g)) literal.push(m[0]);
    for (const [k, x] of Object.entries(o)) if (k !== "text" || typeof x !== "string") walk(x, inMrkdwn);
  };
  walk(chunks, false);
  const out: Record<string, "live" | "literal" | "dropped"> = {};
  for (const m of new Set(md.match(/<@[UW][A-Z0-9]+>/g) ?? [])) out[m] = literal.includes(m) ? "literal" : live.includes(m) ? "live" : "dropped";
  return out;
}

// Each draft, and the mentions the rules refuse in it (by placement).
const CASES: Array<[string, string[]]> = [
  [`Thanks ${A}, that works.`, []],
  [`**Blocked on ${A} for the sign-off**`, []],
  [`_waiting on ${A}_`, []],
  [`> ${A} said so`, []],
  [`• ${A}: review\n• ${B}: sign off`, []],
  [`Need input from ${A} and ${B}:\n\n- review the draft\n- sign off`, []],
  [`- review\n\n${A} please`, []],
  [`- ${A}: review the draft\n- ${B}: sign off`, [A, B]],
  [`1. ${A} first\n2) ${B} second`, [A, B]],
  [`- **${A}**: review`, [A]],
  [`- review\n${A} please`, [A]],
  [`- review\n\n  ${A} more`, [A]],
  [`- a\n  - nested ${A}`, [A]],
  [`# For ${A}`, [A]],
  [`${A}\n===`, [A]],
  [`| who | what |\n| --- | --- |\n| ${A} | review |`, [A]],
  [`[ask ${A}](https://example.com)`, [A]],
  [`> - ${A} in a quoted list`, [A]],
];

describe("the placement rules match slack-axi's renderer", () => {
  for (const [md, refused] of CASES) {
    test(JSON.stringify(md), async () => {
      const got = problems(md).filter((p) => p.kind === "placement").map((p) => p.mention);
      expect(got).toEqual(refused);
      const f = await fate(md);
      for (const [m, how] of Object.entries(f)) {
        if (refused.includes(m)) expect({ m, how }).not.toEqual({ m, how: "live" });
        else expect({ m, how }).toEqual({ m, how: "live" });
      }
    });
  }
});

describe("typed @names", () => {
  test("each typed @word is found, with where it sits and its offsets", () => {
    const t = "- @alice: review\n**Blocked on @bob.** Hi @carol";
    const typed = problems(t).filter((p) => p.kind === "typed") as Array<Problem & { start: number; end: number; name: string }>;
    expect(typed.map((p) => [p.mention, p.line])).toEqual([["@alice", 1], ["@bob", 2], ["@carol", 2]]);
    for (const p of typed) expect(t.slice(p.start, p.end)).toBe(p.mention);
  });

  test("an email address, a scoped package, a URL path, backticks, a code block and a real mention are not typed names", () => {
    const t = ["mail a@b.com", "npm i @types/node", "https://example.com/@user", "`@notme`", "```", "@x", "```", `ok ${A}`].join("\n");
    expect(problems(t)).toEqual([]);
  });

  test("a typed name renders as plain text everywhere: never a mention", async () => {
    for (const md of ["Thanks @ann.", "- @ann: review", "**Blocked on @ann**"]) {
      const { chunks } = await renderBlocks(md);
      const s = JSON.stringify(chunks);
      expect(s).toContain("@ann");
      expect(s).not.toContain('"type":"user"');
      expect(s).not.toContain("<@");
    }
  });
});

