/**
 * The ask check (plans/console-ask-check.md): "record first, never ask in the terminal" as a
 * Stop hook. The pure part against small transcripts, then `ask-check` as a command and as the
 * hook in a bot whose ask sheet is a gitsheets-axi stand-in (ask 190 open, 161 answered); the
 * let-through records land on the real log branch.
 */
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BASE_SETTINGS, cli, git, makeBot, makeExecutable, realBin, setSettings, type Bot } from "./helpers";
import { DEFAULT_TELLS, cited, compileTells, flagged, replies } from "../src/opsbot-core/askcheck";
import { consoleProblems } from "../src/opsbot-core/settings";

setDefaultTimeout(120_000);

const LOOP = "/loop testbot cycle";
const prompt = (text: string, extra: Record<string, unknown> = {}) => ({ type: "user", message: { role: "user", content: text }, ...extra });
const reply = (text: string, id = "r") => ({ type: "assistant", message: { id, role: "assistant", content: [{ type: "text", text }] } });
const jsonl = (...es: unknown[]) => es.map((e) => JSON.stringify(e)).join("\n") + "\n";

const TELLS = compileTells(DEFAULT_TELLS);
const OPEN = new Set(["190"]);
const hits = (text: string) => flagged(text, (id) => OPEN.has(id), { tells: TELLS });

describe("what is flagged (the source's cases)", () => {
  test("a question with no ask is flagged; naming an open ask passes", () => {
    expect(hits("The train is stalled. Should the deploy be restarted now?")).toEqual(["Should the deploy be restarted now?"]);
    expect(hits("The train is stalled. Should the deploy be restarted now? It is ask #190.")).toEqual([]);
    expect(hits("Open with you: ask 190. Leave 161 closed?")).toEqual([]);
  });

  test("a closed or missing ask, a PR number, or an ask in another paragraph does not cover it", () => {
    expect(hits("Leave #161 closed?")).toHaveLength(1);
    expect(hits("Leave it closed? See ask 999.")).toHaveLength(1);
    expect(hits("Merge PR #190 now?")).toHaveLength(1);
    expect(hits("Open with you: #190.\n\nShould I restart it?")).toHaveLength(1);
    expect(hits("- Open with you: #190.\n- Should I restart it?")).toHaveLength(1);
  });

  test("code blocks, > quotes, quoted words and inline code pass", () => {
    expect(hits("Ran it:\n\n```\nRestart it? [y/N]\n```\n\nDone.")).toEqual([]);
    expect(hits("You asked:\n\n> do your hooks surface immediately?\n\nThey do, within 15 seconds.")).toEqual([]);
    expect(hits('The title reads "leave it closed?" on the page.')).toEqual([]);
    expect(hits("The flag is `--force?` here.")).toEqual([]);
  });

  test("the tells, with no question mark", () => {
    for (const s of ["say so if you want me to restart it", "Let me know if that works.", "Want me to open it.", "Say go and I’ll merge it.", "I can rebase it, should I.", "Shall I merge it.", "Need input on the rollout."]) {
      expect(hits(s)).toHaveLength(1);
    }
    expect(hits("Published the page. Open with you: #190. Next cycle at 4:46 pm.")).toEqual([]);
    expect(hits("See https://example.com/x?y=1 for the run.")).toEqual([]);
  });

  test("an id pattern from the settings", () => {
    expect(cited("asks 190, 191 and #12; PR #7; issue #8").sort()).toEqual(["12", "190", "191"]);
    expect(cited("waiting on ASK-42 and ASK-7, not #5", "\\bASK-(\\d+)")).toEqual(["42", "7"]);
    const h = flagged("Should I ship it? See ASK-42.", (id) => id === "42", { tells: TELLS, pattern: "\\bASK-(\\d+)" });
    expect(h).toEqual([]);
  });
});

describe("the last reply, and who typed", () => {
  test("the last message after the last prompt, its blocks joined; the reply before it", () => {
    const t = jsonl(prompt(LOOP), reply("Should I?", "x"), prompt(LOOP), reply("Part one.", "y"), reply("Part two?", "y"));
    expect(replies(t, [LOOP])).toEqual({ last: "Part one.\n\nPart two?", previous: "Should I?", operatorTyped: false });
    expect(replies(jsonl(prompt(LOOP), reply("Should I?"), prompt(LOOP)), [LOOP]).last).toBeNull();
  });

  test("a person typing opens the turn, or writes mid-turn; the loop prompt, a wake, a notification and Claude Code's own entries do not", () => {
    const typed = (...es: unknown[]) => replies(jsonl(...es, reply("Should I?")), [LOOP, "testbot cycle"]).operatorTyped;
    expect(typed(prompt("is the deploy done?"))).toBe(true);
    expect(typed(prompt(LOOP), { type: "user", message: { role: "user", content: [{ type: "text", text: "The user sent a new message while you were working:\nstop that" }] } })).toBe(true);
    expect(typed(prompt(LOOP))).toBe(false);
    expect(typed(prompt("testbot cycle (woken: due)"))).toBe(false);
    expect(typed(prompt("<task-notification>done</task-notification>"))).toBe(false);
    expect(typed(prompt("caveat", { isMeta: true }))).toBe(false);
    expect(typed(prompt("hello", { origin: { kind: "task-notification" } }))).toBe(false);
  });
});

describe("settings", () => {
  test("console.ask_check needs a sheet; the rest is checked", () => {
    expect(consoleProblems({ ask_check: { sheet: "asks" } })).toEqual([]);
    expect(consoleProblems({ ask_check: {} })[0]).toContain("console.ask_check.sheet");
    expect(consoleProblems({ ask_check: { sheet: "asks", id_pattern: "ASK-\\d+" } })[0]).toContain("needs a capture group");
    expect(consoleProblems({ ask_check: { sheet: "asks", tells: ["(" ] } })[0]).toContain("not a valid regular expression");
    expect(consoleProblems({ other: 1 })[0]).toContain("unknown key console.other");
  });
});

// ------------------------------------------------------------------ as a command and a hook

let bots: Bot[] = [];
afterEach(() => {
  for (const b of bots) b.cleanup();
  bots = [];
});

const STUB = `#!${process.execPath}
const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
// everything but the ask sheet's query (the log branch's own calls) goes to the real gitsheets-axi
if (args[0] !== "query" || args[1] !== "asks") {
  const r = require("node:child_process").spawnSync(${JSON.stringify(realBin("gitsheets-axi") ?? "gitsheets-axi")}, args, { stdio: "inherit" });
  process.exit(r.status ?? 1);
}
let rows = JSON.parse(fs.readFileSync(path.join(process.env.STUB_DIR, args[1] + ".json"), "utf8"));
let out = null;
for (let i = 2; i < args.length; i++) {
  if (args[i] === "--filter") { const [k, v] = args[++i].split("="); rows = rows.filter((r) => String(r[k]) === v); }
  else if (args[i].startsWith("--json-out=")) out = args[i].slice("--json-out=".length);
}
if (out) fs.writeFileSync(out, JSON.stringify(rows));
`;

function bot(askCheck: Record<string, unknown> | null = { sheet: "asks" }, sheet = true): Bot {
  const b = makeBot({ settings: { ...BASE_SETTINGS, loop: { ...BASE_SETTINGS.loop, prompt: LOOP }, log: { branch: "opsbot/log" } } });
  bots.push(b);
  const dir = join(b.home, "stub");
  mkdirSync(dir, { recursive: true });
  makeExecutable(join(dir, "gitsheets-axi"), STUB);
  writeFileSync(join(dir, "asks.json"), JSON.stringify([{ id: 190, status: "open" }, { id: 161, status: "answered" }]));
  Object.assign(b.env, { OPSBOT_GITSHEETS_AXI: join(dir, "gitsheets-axi"), STUB_DIR: dir });
  if (sheet) {
    mkdirSync(join(b.root, ".gitsheets"), { recursive: true });
    writeFileSync(join(b.root, ".gitsheets", "asks.toml"), '[gitsheet]\nroot = "asks"\npath = "${{ id }}"\n');
    git(b.root, "add", ".gitsheets");
    git(b.root, "commit", "-q", "-m", "asks");
  }
  if (askCheck) setSettings(b, { console: { ask_check: askCheck } });
  return b;
}
function transcript(b: Bot, ...es: unknown[]): string {
  const p = join(b.home, `t${Math.random().toString(36).slice(2)}.jsonl`);
  writeFileSync(p, jsonl(...es));
  return p;
}
const hook = (b: Bot, input: Record<string, unknown> | string) => cli(b, ["ask-check", "--hook"], { input: typeof input === "string" ? input : JSON.stringify(input) });
function letThroughs(b: Bot): Array<Record<string, unknown>> {
  const f = join(b.home, "asks-ledger.json");
  expect(cli(b, ["log", "read", "ledgers/console-asks", "--json-out", f]).code).toBe(0);
  return JSON.parse(require("node:fs").readFileSync(f, "utf8"));
}

describe("ask-check in a bot", () => {
  test("off without console.ask_check: silent, exit 0", () => {
    const b = bot(null);
    const r = hook(b, { transcript_path: transcript(b, prompt(LOOP), reply("Should I restart it?")) });
    expect([r.code, r.out]).toEqual([0, ""]);
  });

  test("as a command: the flagged sentences, exit 1; an open ask passes", () => {
    const b = bot();
    const r = cli(b, ["ask-check", "--transcript", transcript(b, prompt(LOOP), reply("Done. Should I restart it?"))]);
    expect(r.code).toBe(1);
    expect(r.out.trim()).toBe("Should I restart it?");
    expect(cli(b, ["ask-check", "--transcript", transcript(b, prompt(LOOP), reply("Should I restart it? Ask #190."))]).code).toBe(0);
    expect(cli(b, ["ask-check", "--transcript", transcript(b, prompt(LOOP), reply("Leave #161 closed?"))]).code).toBe(1);
  });

  test("as the hook: a hit blocks once with what to do; nothing to say is silent", () => {
    const b = bot({ sheet: "asks", operator: "the lead" });
    const r = hook(b, { session_id: "s", transcript_path: transcript(b, prompt(LOOP), reply("Should I restart it?")), stop_hook_active: false });
    expect(r.code).toBe(0);
    const out = JSON.parse(r.out);
    expect(out.decision).toBe("block");
    expect(out.reason).toContain('"Should I restart it?"');
    expect(out.reason).toContain("to the lead in the terminal");
    expect(out.reason).toContain("row of the asks sheet");
    const ok = hook(b, { transcript_path: transcript(b, prompt(LOOP), reply("Done. Open with you: #190.")) });
    expect([ok.code, ok.out]).toEqual([0, ""]);
  });

  test("it never loops: a stop already held, or a repeat, is let through and recorded", () => {
    const b = bot();
    expect(hook(b, { session_id: "s", transcript_path: transcript(b, prompt(LOOP), reply("Should I restart it?")), stop_hook_active: true }).out).toBe("");
    const repeat = transcript(b, prompt(LOOP), reply("Should I restart it?", "x"), prompt(LOOP), reply("Still idle. Should I restart it?", "y"));
    expect(hook(b, { session_id: "s", transcript_path: repeat }).out).toBe("");
    const recs = letThroughs(b);
    // Two records written within the same millisecond come back in no fixed order: find each by its reason.
    expect(recs.map((r) => r.let_through).sort()).toEqual(["flagged the turn before", "stop_hook_active"]);
    const held = recs.find((r) => r.let_through === "stop_hook_active")!;
    const repeated = recs.find((r) => r.let_through === "flagged the turn before")!;
    expect(repeated.sentences).toEqual(["Should I restart it?"]);
    expect(held.session_id).toBe("s");
    expect(git(b.root, "status", "--porcelain").trim()).toBe("");
  });

  test("a turn a person typed in is never blocked", () => {
    const b = bot();
    const r = hook(b, { transcript_path: transcript(b, prompt("can you check the deploy?"), reply("It is green. Want me to tag it?")) });
    expect([r.code, r.out]).toEqual([0, ""]);
  });

  test("no ask sheet: let through and recorded", () => {
    const b = bot({ sheet: "asks" }, false);
    expect(hook(b, { session_id: "s", transcript_path: transcript(b, prompt(LOOP), reply("Should I restart it?")) }).out).toBe("");
    expect(letThroughs(b).map((r) => r.let_through)).toEqual(["no ask sheet (.gitsheets/asks.toml)"]);
  });

  test("configured tells replace the defaults", () => {
    const b = bot({ sheet: "asks", tells: ["\\bwhat do you think\\b"] });
    expect(JSON.parse(hook(b, { transcript_path: transcript(b, prompt(LOOP), reply("Here is the plan. What do you think.")) }).out).decision).toBe("block");
    expect(hook(b, { transcript_path: transcript(b, prompt(LOOP), reply("Want me to tag it.")) }).out).toBe("");
  });

  test("bad input never stops the session: exit 0, nothing on stdout", () => {
    const b = bot();
    for (const r of [hook(b, "not json"), hook(b, { transcript_path: join(b.home, "missing.jsonl") }), hook(b, ""), hook(b, { transcript_path: b.home })]) {
      expect(r.code).toBe(0);
      expect(r.out).toBe("");
    }
    expect(hook(b, "not json").err).toMatch(/^ask-check: .*not checked\n$/);
  });

  test("start passes the Stop hook only when console.ask_check is set", () => {
    // HOME in the temp dir: no real settings file can carry the hook
    const home = (b: Bot) => ({ env: { HOME: b.home } });
    const b1 = bot();
    const on = cli(b1, ["start", "--dry-run"], home(b1)).out;
    expect(on).toContain("ask-check --hook");
    expect(on).toContain('\\"Stop\\"');
    const b2 = bot(null);
    expect(cli(b2, ["start", "--dry-run"], home(b2)).out).not.toContain("ask-check");
  });
});
