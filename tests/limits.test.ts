/**
 * The watchdog and the nudge on a session stopped at a usage limit, a spend limit or a sign-in
 * (specs/skills/opsbot-core.md, What the session's screen says; issue 234). The runtime is the
 * file-backed fake, its `screen` the captured text of the session's pane.
 */
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BASE_SETTINGS, cli, makeBot, outagesOf, type Bot } from "./helpers";

setDefaultTimeout(120_000);

let bot: Bot;
afterEach(() => bot?.cleanup());

// Monday Mar 2 2026, 10:00 AM in New York (EST)
const T0 = "2026-03-02T15:00:00Z";
const at = (min: number) => new Date(Date.parse(T0) + min * 60_000).toISOString().replace(/\.\d{3}Z$/, "Z");

const pane = (message: string) => [
  "● cycle end: nothing new; next wake in 10 min",
  "> testbot cycle",
  `  ⎿  ${message}`,
  "",
  "╭────────────────────────────────╮",
  "│ >                              │",
  "╰────────────────────────────────╯",
  "  ⏵⏵ auto mode on (shift+tab to cycle)",
].join("\n");

function fakeRuntime(b: Bot, state: Record<string, unknown>): string {
  const f = join(b.home, "runtime.json");
  writeFileSync(f, JSON.stringify(state));
  b.env.OPSBOT_RUNTIME_FAKE = f;
  return f;
}
const prompts = (f: string) => (existsSync(`${f}.prompts`) ? readFileSync(`${f}.prompts`, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : []);
const pages = (sink: string) => (existsSync(sink) ? readFileSync(sink, "utf8").split("---\n").filter((m) => m.trim()) : []);

function limitedBot(screen: string, status = "idle"): { f: string; sink: string } {
  bot = makeBot({ settings: { ...BASE_SETTINGS, timezone: "America/New_York" }, points: ["heartbeat.d", "escalate.d"] });
  const f = fakeRuntime(bot, { status, screen: pane(screen) });
  const sink = join(bot.home, "sink.txt");
  bot.env.FIXTURE_SINK = sink;
  cli(bot, ["check"], { now: T0 });
  return { f, sink };
}

describe("the watchdog names the cause", () => {
  test("a usage limit: one page with the line, the reset in the bot's timezone, what to do and since when", () => {
    const { sink } = limitedBot("5-hour limit reached ∙ resets 5pm");
    const r = cli(bot, ["watchdog"], { now: at(70) });
    expect(r.code).toBe(0);
    expect(r.out).toContain(`stopped since ${T0} · usage limit, resets Mon Mar 2, 5:00 PM EST · the operator told · outage recorded (plan-limit)`);
    const [msg] = pages(sink);
    expect(msg).toContain('🧪 testbot stopped at a usage limit. The session\'s screen says: "5-hour limit reached ∙ resets 5pm"');
    expect(msg).toContain("No cycle has run since Mon Mar 2, 10:00 AM EST");
    expect(msg).toContain("The limit resets Mon Mar 2, 5:00 PM EST.");
    expect(msg).toContain("What to do: wait until then. The nudge prompts the session again after the reset");
    expect(msg).not.toContain("Nothing outside the session shows why");
    const [o] = outagesOf(bot);
    expect(o).toMatchObject({ kind: "plan-limit", started: T0, ended: null });
    expect(o!.note).toContain("5-hour limit reached");

    // once per episode
    const again = cli(bot, ["watchdog"], { now: at(80) });
    expect(again.out).toContain("usage limit, resets Mon Mar 2, 5:00 PM EST · the operator already told");
    expect(pages(sink)).toHaveLength(1);
    expect(outagesOf(bot)).toHaveLength(1);
  });

  test("the field's day-only reset and an automatic continue say so", () => {
    const { sink } = limitedBot("You've hit your Fable limit · resets Mar 4");
    cli(bot, ["watchdog"], { now: at(70) });
    expect(pages(sink)[0]).toContain("The limit resets on Wed, Mar 4 (the screen gives no time of day).");
    bot.cleanup();
    const auto = limitedBot("Usage limit reached · set to continue automatically at 1:00 PM");
    cli(bot, ["watchdog"], { now: at(70) });
    expect(pages(auto.sink)[0]).toContain("The limit resets Mon Mar 2, 1:00 PM EST, and the session is set to continue automatically then.");
    expect(pages(auto.sink)[0]).toContain("The nudge checks 15 minutes after the reset");
  });

  test("a spend limit: raise it; recorded as plan-limit", () => {
    const { sink } = limitedBot("You've hit your org's monthly spend limit");
    const r = cli(bot, ["watchdog"], { now: at(70) });
    expect(r.out).toContain("· spend limit · the operator told · outage recorded (plan-limit)");
    expect(pages(sink)[0]).toContain("stopped at a spend limit");
    expect(pages(sink)[0]).toContain("What to do: raise the limit (an organization's limit is raised by its admin)");
    expect(outagesOf(bot)[0]!.kind).toBe("plan-limit");
  });

  test("a sign-in: run /login; recorded as sign-in; another organization says the thinking is lost", () => {
    const { sink } = limitedBot("Login expired · Run /login");
    cli(bot, ["watchdog"], { now: at(70) });
    expect(pages(sink)[0]).toContain("🧪 testbot needs a new sign-in.");
    expect(pages(sink)[0]).toContain("What to do: run /login in the bot's pane");
    expect(outagesOf(bot)[0]!.kind).toBe("sign-in");
    bot.cleanup();
    const other = limitedBot("Claude can't use thinking from another organization");
    cli(bot, ["watchdog"], { now: at(70) });
    expect(pages(other.sink)[0]).toContain("signed in to a different organization");
    expect(pages(other.sink)[0]).toContain("The thinking the session wrote before cannot be used under this sign-in.");
  });

  test("a change of kind pages again and splits the outage by cause", () => {
    const { f, sink } = limitedBot("5-hour limit reached ∙ resets 5pm");
    cli(bot, ["watchdog"], { now: at(70) });
    writeFileSync(f, JSON.stringify({ status: "idle", screen: pane("Login expired · Run /login") }));
    const r = cli(bot, ["watchdog"], { now: at(90) });
    expect(r.out).toContain("· sign-in needed · the operator told · outage plan-limit ended, sign-in recorded");
    expect(pages(sink)).toHaveLength(2);
    expect(pages(sink)[1]).toContain("🧪 The cause changed: testbot needs a new sign-in.");
    const os = outagesOf(bot);
    expect(os.map((o) => [o.kind, o.started, o.ended])).toEqual([["plan-limit", T0, at(90)], ["sign-in", at(90), null]]);
    // the same kind again: already told
    expect(cli(bot, ["watchdog"], { now: at(100) }).out).toContain("already told");
    expect(pages(sink)).toHaveLength(2);
  });

  test("an unknown dialog keeps today's message and a stopped outage", () => {
    bot = makeBot({ points: ["heartbeat.d", "escalate.d"] });
    fakeRuntime(bot, { status: "blocked", screen: pane("Do you want to proceed? 1. Yes  2. No") });
    const sink = join(bot.home, "sink.txt");
    bot.env.FIXTURE_SINK = sink;
    cli(bot, ["check"], { now: T0 });
    const r = cli(bot, ["watchdog"], { now: at(70) });
    expect(r.out).toContain(`stopped since ${T0} · the operator told · outage recorded`);
    expect(pages(sink)[0]).toContain("The bot's session is waiting at a permission or question dialog.");
    expect(outagesOf(bot)[0]!.kind).toBe("stopped");
    expect(readFileSync(join(bot.root, ".git", "opsbot-watchdog"), "utf8")).toBe(`${T0}\nstopped\n`);
  });

  test("a marker from before kinds were recorded counts as stopped", () => {
    bot = makeBot({ points: ["heartbeat.d", "escalate.d"] });
    fakeRuntime(bot, { status: "idle" });
    cli(bot, ["check"], { now: T0 });
    writeFileSync(join(bot.root, ".git", "opsbot-watchdog"), `${T0}\n`);
    expect(cli(bot, ["watchdog"], { now: at(70) }).out).toContain("the operator already told");
  });

  test("--dry-run names the cause and writes nothing", () => {
    const { sink } = limitedBot("5-hour limit reached ∙ resets 5pm");
    const r = cli(bot, ["watchdog", "--dry-run"], { now: at(70) });
    expect(r.out).toContain("usage limit, resets Mon Mar 2, 5:00 PM EST · would tell the operator");
    expect(pages(sink)).toHaveLength(0);
    expect(existsSync(join(bot.root, ".git", "opsbot-limit"))).toBe(false);
  });
});

describe("the nudge resumes after the reset", () => {
  // the reset: 5:00 PM EST = 22:00Z = T0 + 420 min
  test("holds before the reset, prompts once after it with no page, tells once when still stopped", () => {
    const { f, sink } = limitedBot("5-hour limit reached ∙ resets 5pm");
    const before = cli(bot, ["nudge"], { now: at(70) });
    expect(before.out).toContain("nothing · usage limit, resets Mon Mar 2, 5:00 PM EST");
    expect(before.out).toMatch(/^outcome: refused$/m);
    expect(prompts(f)).toHaveLength(0);
    // --now holds too
    expect(cli(bot, ["nudge", "--now"], { now: at(75) }).out).toContain("nothing · usage limit");
    expect(prompts(f)).toHaveLength(0);

    const after = cli(bot, ["nudge"], { now: at(425) });
    expect(after.code).toBe(0);
    expect(after.out).toContain("nudged testbot after the usage limit's reset (Mon Mar 2, 5:00 PM EST): /loop testbot cycle");
    expect(prompts(f)).toEqual(["/loop testbot cycle"]);
    expect(pages(sink)).toHaveLength(0);

    // within limit_recheck_minutes of the prompt: waits; the nudge's cooldown does not hide the check
    expect(cli(bot, ["nudge"], { now: at(435) }).out).toContain("nothing · prompted after the usage limit's reset at Mon Mar 2, 5:05 PM EST; checking again at Mon Mar 2, 5:20 PM EST");
    // still stopped 15 minutes on: told once, urgent, and never prompted a second time
    const still = cli(bot, ["nudge"], { now: at(441) });
    expect(still.out).toContain("still stopped after the usage limit's reset · the operator told");
    expect(pages(sink)).toHaveLength(1);
    expect(pages(sink)[0]).toContain("is still stopped after its usage limit reset Mon Mar 2, 5:00 PM EST");
    expect(cli(bot, ["nudge"], { now: at(500) }).out).toContain("the operator already told");
    expect(pages(sink)).toHaveLength(1);
    expect(prompts(f)).toHaveLength(1);
  });

  test("a cycle after the prompt ends the episode", () => {
    const { f } = limitedBot("5-hour limit reached ∙ resets 5pm");
    cli(bot, ["nudge"], { now: at(70) });
    expect(existsSync(join(bot.root, ".git", "opsbot-limit"))).toBe(true);
    cli(bot, ["nudge"], { now: at(425) });
    cli(bot, ["check"], { now: at(426) });
    // the screen moved on: nothing known on it
    writeFileSync(f, JSON.stringify({ status: "idle", screen: pane("cycle end: nothing new") }));
    expect(cli(bot, ["watchdog"], { now: at(430) }).out).toContain("alive");
    expect(cli(bot, ["nudge"], { now: at(500) }).out).toContain("nudged testbot: /loop testbot cycle");
    expect(existsSync(join(bot.root, ".git", "opsbot-limit"))).toBe(false);
  });

  test("set to continue automatically: never prompts; tells once if it did not continue", () => {
    const { f, sink } = limitedBot("Usage limit reached · set to continue automatically at 5:00 PM");
    expect(cli(bot, ["nudge"], { now: at(425) }).out).toContain("set to continue automatically; checking at Mon Mar 2, 5:15 PM EST whether it continued");
    const told = cli(bot, ["nudge"], { now: at(436) });
    expect(told.out).toContain("the operator told");
    expect(pages(sink)[0]).toContain("did not continue automatically after its usage limit reset Mon Mar 2, 5:00 PM EST");
    expect(pages(sink)[0]).toContain("A prompt hook can refuse the automatic continue");
    expect(cli(bot, ["nudge"], { now: at(450) }).out).toContain("already told");
    expect(prompts(f)).toHaveLength(0);
    expect(pages(sink)).toHaveLength(1);
  });

  test("at the limit's dialog after the reset: no prompt, told once after the recheck", () => {
    const { f, sink } = limitedBot("5-hour limit reached ∙ resets 5pm", "blocked");
    expect(cli(bot, ["nudge"], { now: at(425) }).out).toContain("not ready for a prompt; checking at Mon Mar 2, 5:15 PM EST");
    expect(cli(bot, ["nudge"], { now: at(436) }).out).toContain("the operator told");
    expect(pages(sink)[0]).toContain("at a dialog the nudge cannot type into");
    expect(prompts(f)).toHaveLength(0);
  });

  test("a spend limit and a sign-in hold with no prompt", () => {
    const { f } = limitedBot("You've hit your org's monthly spend limit");
    expect(cli(bot, ["nudge"], { now: at(70) }).out).toContain("nothing · spend limit: a prompt cannot run until the limit is raised");
    writeFileSync(f, JSON.stringify({ status: "idle", screen: pane("Login expired · Run /login") }));
    expect(cli(bot, ["nudge"], { now: at(80) }).out).toContain("nothing · sign-in needed: a prompt cannot run until someone runs /login");
    expect(prompts(f)).toHaveLength(0);
  });

  test("a screen that cannot be read changes nothing", () => {
    bot = makeBot();
    const f = fakeRuntime(bot, { status: "idle", read_error: { code: "error", message: "no pane" } });
    cli(bot, ["check"], { now: T0 });
    expect(cli(bot, ["nudge"], { now: at(55) }).out).toContain("nudged testbot: /loop testbot cycle");
    expect(prompts(f)).toHaveLength(1);
  });
});

describe("records and status", () => {
  test("outage record takes sign-in", () => {
    bot = makeBot();
    expect(cli(bot, ["outage", "record", "sign-in", "--note", "login expired"], { now: T0 }).code).toBe(0);
    expect(outagesOf(bot)[0]!.kind).toBe("sign-in");
  });

  test("limit_recheck_minutes validates as a whole number", () => {
    bot = makeBot({ settings: { ...BASE_SETTINGS, liveness: { limit_recheck_minutes: 0 } } });
    const r = cli(bot, ["settings", "validate"]);
    expect(r.code).not.toBe(0);
    expect(r.out + r.err).toContain("limit_recheck_minutes");
  });
});

describe("a screen that cannot be read mid-episode", () => {
  test("keeps the episode: no second page", () => {
    const { f, sink } = limitedBot("5-hour limit reached ∙ resets 5pm");
    cli(bot, ["watchdog"], { now: at(70) });
    writeFileSync(f, JSON.stringify({ status: "idle", read_error: { code: "error", message: "no pane" } }));
    expect(cli(bot, ["watchdog"], { now: at(80) }).out).toContain("usage limit, resets Mon Mar 2, 5:00 PM EST · the operator already told");
    expect(pages(sink)).toHaveLength(1);
  });
});
