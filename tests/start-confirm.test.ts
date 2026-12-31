/**
 * `start` confirms the loop began (plans/first-run-start-and-whatsapp.md): before the launch it
 * marks the checkout trusted in Claude Code's state file; after it, it watches the session through
 * the runtime and resends the loop prompt at most once. The runtime is the file-backed fake
 * (prompts in <file>.prompts, key presses in <file>.keys), `claude` is a stub on PATH that sleeps,
 * and the state file lives under a temporary CLAUDE_CONFIG_DIR, never the real one.
 */
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cli, cliAsync, makeBot, makeExecutable, type Bot } from "./helpers";
import { decide, dialogIn, promptTyped, trustCheckout, TRUST_HELP, type Seen } from "../src/opsbot-core/startcheck";

setDefaultTimeout(60000);

let bot: Bot;
afterEach(() => bot?.cleanup());

const PROMPT = "/loop testbot cycle"; // BASE_SETTINGS loop.prompt
const TRUST_SCREEN = "Accessing workspace:\n/home/bot/bot\n\nIs this a project you created or one you trust?\n❯ 1. Yes, I trust this folder\n  2. No, exit\n";

/** A bot whose `claude` is a stub sleeping `sleepS` seconds, with the fake runtime in `runtime`. */
function setup(runtime: Record<string, unknown>, opts: { sleepS?: number; state?: Record<string, unknown> | null } = {}): { f: string; cfg: string } {
  bot = makeBot();
  const f = join(bot.home, "runtime.json");
  writeFileSync(f, JSON.stringify(runtime));
  const bin = join(bot.home, "claude-bin");
  mkdirSync(bin, { recursive: true });
  makeExecutable(join(bin, "claude"), `#!/bin/sh\nprintf '%s\\n' "$@" > "${join(bot.home, "claude-argv")}"\nsleep ${opts.sleepS ?? 1}\nexit 0\n`);
  const cfg = join(bot.home, "claude-config");
  mkdirSync(cfg, { recursive: true });
  if (opts.state !== null) writeFileSync(join(cfg, ".claude.json"), JSON.stringify(opts.state ?? { numStartups: 3, projects: { "/elsewhere": { hasTrustDialogAccepted: true } } }));
  Object.assign(bot.env, {
    PATH: `${bin}:${bot.env.PATH}`,
    HERDR_ENV: "1",
    OPSBOT_RUNTIME_FAKE: f,
    CLAUDE_CONFIG_DIR: cfg,
    HOME: bot.home,
    OPSBOT_START_TICK_MS: "50",
    OPSBOT_START_SETTLE_MS: "300",
    OPSBOT_START_LIMIT_MS: "1500",
  });
  return { f, cfg };
}

const lines = (file: string) => (existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean) : []);
const record = () => JSON.parse(readFileSync(join(bot.root, ".git", "opsbot-start"), "utf8"));
const start = () => cliAsync(bot, ["start"]);

describe("start: confirming the loop began", () => {
  test("the prompt taken (a turn running): confirmed, nothing resent, exit 0", async () => {
    const { f } = setup({ status: "working", pane: "p1" });
    const r = await start();
    expect(r.code).toBe(0);
    expect(record()).toMatchObject({ outcome: "confirmed", why: "the prompt was taken: a turn is running" });
    expect(lines(`${f}.prompts`)).toEqual([]);
    expect(lines(`${f}.keys`)).toEqual([]);
    expect(r.err).not.toContain("start: loop");
  });

  test("a turn in progress from the start is never resent to, however long it runs", async () => {
    const { f } = setup({ status: "working", pane: "p1", pane_text: `> ${PROMPT}\n` }, { sleepS: 2 });
    const r = await start();
    expect(r.code).toBe(0);
    expect(lines(`${f}.prompts`)).toEqual([]);
    expect(lines(`${f}.keys`)).toEqual([]);
  });

  test("idle after the launch: exactly one resend, by the prompt, then confirmed when it is taken", async () => {
    const { f } = setup({ status: "idle", pane: "p1", pane_text: "╭────╮\n│ >  │\n╰────╯\n", after_prompt: { status: "working" } }, { sleepS: 2 });
    const r = await start();
    expect(r.code).toBe(0);
    const prompts = lines(`${f}.prompts`).map((l) => JSON.parse(l));
    expect(prompts.length).toBe(1);
    expect(prompts[0]).toContain("cycle");
    expect(prompts[0]).toBe(readFileSync(join(bot.home, "claude-argv"), "utf8").trim().split("\n").pop());
    expect(record()).toMatchObject({ outcome: "confirmed", resent: "typed the prompt" });
  });

  test("idle and never taken: still one resend only, then unconfirmed and exit 3", async () => {
    const { f } = setup({ status: "idle", pane: "p1", pane_text: "" }, { sleepS: 3 });
    const r = await start();
    expect(lines(`${f}.prompts`).length).toBe(1);
    expect(r.code).toBe(3);
    expect(record()).toMatchObject({ outcome: "unconfirmed", resent: "typed the prompt" });
    expect(r.err).toMatch(/start: loop unconfirmed: .*nudge --now/);
  });

  test("the prompt sitting typed in the input: one Enter, never a second copy", async () => {
    const { f } = setup({ status: "idle", pane: "p1", pane_text: `welcome\n╭──────╮\n│ > ${PROMPT} │\n╰──────╯\n`, after_prompt: { status: "working" } }, { sleepS: 2 });
    const r = await start();
    expect(r.code).toBe(0);
    expect(lines(`${f}.keys`)).toEqual([JSON.stringify(["enter"])]);
    expect(lines(`${f}.prompts`)).toEqual([]);
    expect(record()).toMatchObject({ outcome: "confirmed", resent: "pressed Enter on the typed prompt" });
  });

  test("the trust dialog showing: nothing typed into it; the record and stderr say what to press; exit 3", async () => {
    const { f } = setup({ status: "idle", pane: "p1", pane_text: TRUST_SCREEN }, { sleepS: 3 });
    const r = await start();
    expect(lines(`${f}.prompts`)).toEqual([]);
    expect(lines(`${f}.keys`)).toEqual([]);
    expect(r.code).toBe(3);
    expect(record()).toMatchObject({ outcome: "unconfirmed", dialog: "trust", help: TRUST_HELP });
    expect(r.err).toContain('choose "Yes, I trust this folder"');
  });

  test("a cycle begun since the launch confirms it, whatever the runtime says", async () => {
    setup({ status: "unknown", pane: "p1" }, { sleepS: 1 });
    // the stub writes the session id `cycle begin` records
    makeExecutable(join(bot.home, "claude-bin", "claude"), `#!/bin/sh\nsleep 0.2\necho 0123456789abcdef > "${join(bot.root, ".git", "opsbot-loop-session")}"\nsleep 1\n`);
    const r = await start();
    expect(r.code).toBe(0);
    expect(record()).toMatchObject({ outcome: "confirmed", why: "a cycle began" });
  });

  test("start --status prints the last record", async () => {
    setup({ status: "working", pane: "p1" });
    await start();
    const s = cli(bot, ["start", "--status"]);
    expect(s.code).toBe(0);
    expect(s.out).toContain("confirmed");
  });

  test("claude's own failure is its exit code", async () => {
    setup({ status: "working", pane: "p1" });
    makeExecutable(join(bot.home, "claude-bin", "claude"), "#!/bin/sh\nexit 7\n");
    const r = await start();
    expect(r.code).toBe(7);
  });
});

describe("start: trust before the launch", () => {
  test("an untrusted checkout is marked trusted, other keys kept", async () => {
    const { cfg } = setup({ status: "working", pane: "p1" });
    const r = await start();
    const state = JSON.parse(readFileSync(join(cfg, ".claude.json"), "utf8"));
    expect(state.numStartups).toBe(3);
    expect(state.projects["/elsewhere"]).toEqual({ hasTrustDialogAccepted: true });
    expect(state.projects[bot.root]).toEqual({ hasTrustDialogAccepted: true });
    expect(r.err).toContain("marked this checkout trusted for Claude Code");
  });

  test("--dry-run writes nothing and says what it would do", () => {
    const { cfg } = setup({ status: "working", pane: "p1" });
    const before = readFileSync(join(cfg, ".claude.json"), "utf8");
    const r = cli(bot, ["start", "--dry-run"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("would set");
    expect(readFileSync(join(cfg, ".claude.json"), "utf8")).toBe(before);
  });

  test("a missing or unreadable state file is left alone", () => {
    bot = makeBot();
    const dir = join(bot.home, "cfg");
    mkdirSync(dir, { recursive: true });
    expect(trustCheckout("/x", { env: { CLAUDE_CONFIG_DIR: dir } })).toMatchObject({ trust: "skipped" });
    expect(existsSync(join(dir, ".claude.json"))).toBe(false);
    writeFileSync(join(dir, ".claude.json"), "{not json");
    expect(trustCheckout("/x", { env: { CLAUDE_CONFIG_DIR: dir } })).toMatchObject({ trust: "skipped" });
    expect(readFileSync(join(dir, ".claude.json"), "utf8")).toBe("{not json");
    writeFileSync(join(dir, ".claude.json"), JSON.stringify({ projects: { "/x": { hasTrustDialogAccepted: true, allowedTools: [] } } }));
    expect(trustCheckout("/x", { env: { CLAUDE_CONFIG_DIR: dir } })).toMatchObject({ trust: "already" });
  });
});

describe("start: the policy", () => {
  const seen = (s: Partial<Seen>): Seen => ({ elapsed: 0, evidence: null, status: "idle", pane: "", ...s });
  const fresh = { resent: false, idleSince: 0 };
  test("never resends before the settle, into a dialog, into a turn, or twice", () => {
    expect(decide(seen({ elapsed: 100 }), fresh, PROMPT, 300).act).toBe("wait");
    expect(decide(seen({ elapsed: 400 }), fresh, PROMPT, 300)).toEqual({ act: "resend", how: "prompt" });
    expect(decide(seen({ elapsed: 400, pane: TRUST_SCREEN }), fresh, PROMPT, 300).act).toBe("dialog");
    expect(decide(seen({ elapsed: 400, status: "blocked" }), fresh, PROMPT, 300)).toMatchObject({ act: "dialog", dialog: "other" });
    expect(decide(seen({ elapsed: 400, status: "working" }), fresh, PROMPT, 300).act).toBe("confirmed");
    expect(decide(seen({ elapsed: 9999 }), { resent: true, idleSince: 0 }, PROMPT, 300).act).toBe("wait");
    expect(decide(seen({ elapsed: 400, status: "unknown" }), fresh, PROMPT, 300).act).toBe("wait");
    expect(decide(seen({ status: null }), fresh, PROMPT, 300).act).toBe("wait");
  });
  test("recognizes the trust dialog and a typed prompt", () => {
    expect(dialogIn(TRUST_SCREEN)).toBe("trust");
    expect(dialogIn("> hello")).toBeNull();
    expect(promptTyped(`│ > ${PROMPT} │`, PROMPT)).toBe(true);
    expect(promptTyped("│ >  │", PROMPT)).toBe(false);
  });
});
