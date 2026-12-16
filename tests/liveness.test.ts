import { pickAgent } from "../src/opsbot-core/runtime";
import { afterEach, describe, expect, test, setDefaultTimeout } from "bun:test";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BASE_SETTINGS, cli, cliAsync, makeBot, outagesOf, type Bot } from "./helpers";
import { validateSettings, withDefaults } from "../src/opsbot-core/settings";

// every cycle writes through gitsheets-axi (the log branch): a test of several takes seconds
setDefaultTimeout(120_000);

let bot: Bot;
afterEach(() => bot?.cleanup());

const T0 = "2026-03-02T15:00:00Z";

function fakeRuntime(b: Bot, state: Record<string, unknown>): string {
  const f = join(b.home, "runtime.json");
  writeFileSync(f, JSON.stringify(state));
  b.env.OPSBOT_RUNTIME_FAKE = f;
  return f;
}
const prompts = (f: string) => (existsSync(`${f}.prompts`) ? readFileSync(`${f}.prompts`, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : []);

describe("watchdog", () => {
  test("quiet while cycles run", () => {
    bot = makeBot({ points: ["heartbeat.d", "escalate.d"] });
    fakeRuntime(bot, { status: "idle" });
    cli(bot, ["check"], { now: T0 });
    const r = cli(bot, ["watchdog"], { now: "2026-03-02T15:30:00Z" });
    expect(r.code).toBe(0);
    expect(r.out).toContain("alive · last cycle");
  });

  test("escalates once per outage through escalate.d, records it, and records its end", () => {
    bot = makeBot({ points: ["heartbeat.d", "escalate.d"] });
    fakeRuntime(bot, { error: { code: "agent_not_found", message: "no agent" } });
    const sink = join(bot.home, "sink.txt");
    bot.env.FIXTURE_SINK = sink;
    cli(bot, ["check"], { now: T0 });

    const r = cli(bot, ["watchdog"], { now: "2026-03-02T16:10:00Z" });
    expect(r.code).toBe(0);
    expect(r.out).toContain("the operator told · outage recorded");
    const msg = readFileSync(sink, "utf8");
    expect(msg).toContain("🧪 testbot has logged no cycle since Mon Mar 2, 3:00 PM UTC");
    expect(msg).toContain("no agent named testbot");
    expect(outagesOf(bot)).toHaveLength(1);
    expect(outagesOf(bot)[0]!.kind).toBe("stopped");

    // once per outage
    const again = cli(bot, ["watchdog"], { now: "2026-03-02T16:20:00Z" });
    expect(again.out).toContain("already told");
    expect(readFileSync(sink, "utf8").split("---").length - 1).toBe(1);

    // cycles resume: the end is recorded
    cli(bot, ["check"], { now: "2026-03-02T16:30:00Z" });
    const alive = cli(bot, ["watchdog"], { now: "2026-03-02T16:35:00Z" });
    expect(alive.out).toContain("ended 2026-03-02T16:30:00Z");
    // the outage now has its end
    expect(outagesOf(bot).at(-1)!.ended).toBe("2026-03-02T16:30:00Z");
  });

  test("with no escalation script it says it cannot tell the operator (exit 1) and will retry", () => {
    bot = makeBot();
    fakeRuntime(bot, { status: "idle" });
    cli(bot, ["check"], { now: T0 });
    const r = cli(bot, ["watchdog"], { now: "2026-03-02T16:10:00Z" });
    expect(r.code).toBe(1);
    expect(r.out).toContain("no script in opsbot.d/escalate.d/");
    expect(existsSync(join(bot.root, ".git", "opsbot-watchdog"))).toBe(false);
  });

  test("when every escalation script fails, nothing is kept and it exits 1", () => {
    bot = makeBot({ points: ["heartbeat.d", "escalate.d"] });
    fakeRuntime(bot, { status: "idle" });
    bot.env.FIXTURE_ESCALATE_EXIT = "5";
    cli(bot, ["check"], { now: T0 });
    const r = cli(bot, ["watchdog"], { now: "2026-03-02T16:10:00Z" });
    expect(r.code).toBe(1);
    expect(r.out).toContain("every escalation script failed");
    expect(outagesOf(bot)).toHaveLength(0);
  });

  test("--dry-run changes nothing", () => {
    bot = makeBot({ points: ["heartbeat.d", "escalate.d"] });
    fakeRuntime(bot, { status: "idle" });
    cli(bot, ["check"], { now: T0 });
    const r = cli(bot, ["watchdog", "--dry-run"], { now: "2026-03-02T16:10:00Z" });
    expect(r.out).toContain("would tell the operator");
    expect(outagesOf(bot)).toHaveLength(0);
  });
});

describe("watchdog: a held lock and a turn in progress (issue 220)", () => {
  const at = (min: number) => new Date(Date.parse(T0) + min * 60_000).toISOString().replace(/\.\d{3}Z$/, "Z");
  const lockFile = (b: Bot) => join(b.root, ".git", "opsbot-cycle.lock");
  const assistant = (when: string) => JSON.stringify({ type: "assistant", timestamp: when, message: { content: [{ type: "text", text: "working" }] } });
  const turnDone = (when: string) => JSON.stringify({ type: "system", subtype: "turn_duration", durationMs: 1000, timestamp: when });

  test("a cycle that holds the checkout past the limit is alive; an abandoned hold is not", () => {
    bot = makeBot({ points: ["heartbeat.d", "escalate.d"] });
    fakeRuntime(bot, { status: "idle" });
    const sink = join(bot.home, "sink.txt");
    bot.env.FIXTURE_SINK = sink;
    cli(bot, ["check"], { now: T0 });
    // a live process took the lock 65 minutes in and is still checking
    writeFileSync(lockFile(bot), JSON.stringify({ pid: String(process.pid), session: "s1", started: at(65) }));
    const held = cli(bot, ["watchdog"], { now: at(70) });
    expect(held.code).toBe(0);
    expect(held.out).toContain(`alive · a cycle holds the checkout since ${at(65)}`);
    expect(existsSync(sink)).toBe(false);
    expect(outagesOf(bot)).toHaveLength(0);

    // the same hold, its process gone: abandoned, so it is a stop
    writeFileSync(lockFile(bot), JSON.stringify({ pid: "999999999", session: "s1", started: at(65) }));
    const gone = cli(bot, ["watchdog"], { now: at(71) });
    expect(gone.out).toContain(`stopped since ${T0} · the operator told · outage recorded`);
    expect(readFileSync(sink, "utf8")).toContain("A cycle took hold of the checkout");

    // a live hold older than lock_max_minutes is abandoned too
    rmSync(join(bot.root, ".git", "opsbot-watchdog"));
    writeFileSync(lockFile(bot), JSON.stringify({ pid: String(process.pid), session: "s1", started: at(5) }));
    expect(cli(bot, ["watchdog", "--dry-run"], { now: at(71) }).out).toContain("would tell the operator");
  });

  test("mid-turn is alive up to working_minutes, then a note told once and no outage; a turn that ends with no cycle pages", () => {
    bot = makeBot({ points: ["heartbeat.d", "escalate.d"] });
    const sessionLog = join(bot.home, "session.jsonl");
    writeFileSync(sessionLog, `${assistant(at(20))}\n`);
    const f = fakeRuntime(bot, { status: "working", session_log: sessionLog });
    const sink = join(bot.home, "sink.txt");
    const levels = join(bot.home, "levels.txt");
    bot.env.FIXTURE_SINK = sink;
    bot.env.FIXTURE_LEVEL_SINK = levels;
    cli(bot, ["check"], { now: T0 });

    // past the stop limit, under the working limit (180 by default)
    const busy = cli(bot, ["watchdog"], { now: at(70) });
    expect(busy.code).toBe(0);
    expect(busy.out).toContain("alive · mid-turn since 15:20Z; no cycle for 70 min (working limit 180)");
    expect(existsSync(sink)).toBe(false);

    // past the working limit: its own state and wording, a note, once
    const long = cli(bot, ["watchdog"], { now: at(181) });
    expect(long.code).toBe(0);
    expect(long.out).toContain("working · working for 181 minutes without a cycle (mid-turn since 15:20Z) · the operator noted");
    expect(long.out).not.toContain("stopped");
    const note = readFileSync(sink, "utf8");
    expect(note).toContain("🧪 testbot has been working for 181 minutes without logging a cycle");
    expect(note).toContain("busy, not stopped");
    expect(readFileSync(levels, "utf8").trim().split("\n")).toEqual(["note"]);
    expect(outagesOf(bot)).toHaveLength(0);
    expect(cli(bot, ["watchdog"], { now: at(190) }).out).toContain("· the operator already told");
    expect(readFileSync(sink, "utf8").split("---").length - 1).toBe(1);

    // the turn ends, and still no cycle: now it is a stop, paged as urgent, from the last cycle
    writeFileSync(sessionLog, `${assistant(at(20))}\n${turnDone(at(195))}\n`);
    writeFileSync(f, JSON.stringify({ status: "idle" }));
    const stop = cli(bot, ["watchdog"], { now: at(200) });
    expect(stop.out).toContain(`stopped since ${T0} · the operator told · outage recorded`);
    expect(readFileSync(levels, "utf8").trim().split("\n")).toEqual(["note", "urgent"]);
    expect(outagesOf(bot)).toHaveLength(1);
    expect(outagesOf(bot)[0]).toMatchObject({ kind: "stopped", started: T0 });
  });

  test("a working the session log cannot confirm is not mid-turn", () => {
    bot = makeBot({ points: ["heartbeat.d", "escalate.d"] });
    fakeRuntime(bot, { status: "working" });
    bot.env.FIXTURE_SINK = join(bot.home, "sink.txt");
    cli(bot, ["check"], { now: T0 });
    expect(cli(bot, ["watchdog", "--dry-run"], { now: at(70) }).out).toContain("would tell the operator");
  });

  test("working_minutes: defaults to 180, follows a longer watchdog_minutes, and may not be set shorter", () => {
    expect(withDefaults(BASE_SETTINGS).liveness.working_minutes).toBe(180);
    expect(withDefaults({ ...BASE_SETTINGS, liveness: { watchdog_minutes: 240 } }).liveness.working_minutes).toBe(240);
    expect(withDefaults({ ...BASE_SETTINGS, liveness: { working_minutes: 90 } }).liveness.working_minutes).toBe(90);
    expect(validateSettings({ ...BASE_SETTINGS, liveness: { watchdog_minutes: 240 } })).toEqual([]);
    expect(validateSettings({ ...BASE_SETTINGS, liveness: { working_minutes: 30 } })).toContain("liveness.working_minutes (30) must be at least liveness.watchdog_minutes (60)");
  });
});

describe("nudge", () => {
  test("prompts the idle agent with loop.prompt verbatim once quiet past nudge_minutes", () => {
    bot = makeBot();
    const f = fakeRuntime(bot, { status: "idle", pane: "w1:p1" });
    cli(bot, ["check"], { now: T0 });
    expect(cli(bot, ["nudge"], { now: "2026-03-02T15:20:00Z" }).out).toContain("nothing · last cycle");
    const r = cli(bot, ["nudge"], { now: "2026-03-02T15:55:00Z" });
    expect(r.code).toBe(0);
    expect(r.out).toContain("nudged testbot");
    expect(prompts(f)).toEqual(["/loop testbot cycle"]);
    // cooldown
    expect(cli(bot, ["nudge"], { now: "2026-03-02T16:05:00Z" }).out).toContain("nudged 10 min ago");
    expect(prompts(f)).toHaveLength(1);
  });

  test("does nothing while the agent is working or blocked, or a live lock is held", () => {
    bot = makeBot();
    const f = fakeRuntime(bot, { status: "working" });
    expect(cli(bot, ["nudge"], { now: T0 }).out).toContain("is working");
    writeFileSync(f, JSON.stringify({ status: "blocked" }));
    expect(cli(bot, ["nudge"], { now: T0 }).out).toContain("blocked at a dialog");
    writeFileSync(f, JSON.stringify({ status: "idle" }));
    writeFileSync(join(bot.root, ".git", "opsbot-cycle.lock"), JSON.stringify({ pid: String(process.pid), session: "s", started: "2026-03-02T14:59:00Z" }));
    expect(cli(bot, ["nudge"], { now: T0 }).out).toContain("a cycle holds the checkout");
    expect(prompts(f)).toHaveLength(0);
  });

  test("--now skips the quiet test but keeps its own cooldown", () => {
    bot = makeBot();
    const f = fakeRuntime(bot, { status: "idle" });
    cli(bot, ["check"], { now: T0 });
    const r = cli(bot, ["nudge", "--now", "--reason", "a probe failed"], { now: "2026-03-02T15:01:00Z" });
    expect(r.out).toContain("woke testbot for: a probe failed");
    expect(cli(bot, ["nudge", "--now"], { now: "2026-03-02T15:05:00Z" }).out).toContain("woke 4 min ago");
    expect(prompts(f)).toHaveLength(1);
  });

  test("outcome tells a typed prompt from a refusal: woke, then cooldown", () => {
    bot = makeBot();
    fakeRuntime(bot, { status: "idle" });
    expect(cli(bot, ["nudge", "--now"], { now: "2026-03-02T15:01:00Z" }).out).toMatch(/^outcome: woke$/m);
    expect(cli(bot, ["nudge", "--now"], { now: "2026-03-02T15:02:00Z" }).out).toMatch(/^outcome: cooldown$/m);
    writeFileSync(join(bot.root, ".git", "opsbot-cycle.lock"), JSON.stringify({ pid: String(process.pid), session: "s", started: "2026-03-02T15:59:00Z" }));
    expect(cli(bot, ["nudge", "--now"], { now: "2026-03-02T16:00:00Z" }).out).toMatch(/^outcome: refused$/m);
  });

  test("two --now nudges at the same moment type the prompt once", async () => {
    bot = makeBot();
    const f = fakeRuntime(bot, { status: "idle" });
    const rs = await Promise.all([1, 2, 3, 4].map(() => cliAsync(bot, ["nudge", "--now"], { now: "2026-03-02T15:01:00Z" })));
    expect(prompts(f)).toHaveLength(1);
    expect(rs.filter((r) => /^outcome: woke$/m.test(r.out))).toHaveLength(1);
    expect(rs.filter((r) => /^outcome: cooldown$/m.test(r.out))).toHaveLength(3);
  });

  test("a missing agent is 'cannot', exit 1", () => {
    bot = makeBot();
    fakeRuntime(bot, { error: { code: "agent_not_found", message: "x" } });
    const r = cli(bot, ["nudge"], { now: T0 });
    expect(r.code).toBe(1);
    expect(r.out).toContain("no agent named testbot");
  });

  test("a prompt that may have landed counts against the cooldown; a refused one does not", () => {
    bot = makeBot();
    const f = fakeRuntime(bot, { status: "idle", prompt_error: { code: "agent_blocked", message: "dialog" } });
    expect(cli(bot, ["nudge"], { now: T0 }).code).toBe(1);
    expect(existsSync(join(bot.root, ".git", "opsbot-nudge"))).toBe(false);
    writeFileSync(f, JSON.stringify({ status: "idle", prompt_error: { code: "timeout", message: "slow" } }));
    expect(cli(bot, ["nudge"], { now: T0 }).code).toBe(1);
    expect(existsSync(join(bot.root, ".git", "opsbot-nudge"))).toBe(true);
  });
});

describe("herdr agent resolution", () => {
  const agents = [
    { name: "other", pane_id: "w1:p1", cwd: "/home/x/repos/other", agent_status: "idle" },
    { pane_id: "w3:p1", cwd: "/home/x/repos/bot", agent_status: "working", terminal_title: "bot cycle" },
  ];
  test("by name when the name is present", () => {
    expect(pickAgent([...agents, { name: "bot", pane_id: "w9:p9", cwd: "/elsewhere", agent_status: "idle" }], "bot", "/home/x/repos/bot")).toEqual({ pane: "w9:p9", status: "idle", by: "name" });
  });
  test("by cwd when the name was lost", () => {
    expect(pickAgent(agents, "bot", "/home/x/repos/bot/")).toEqual({ pane: "w3:p1", status: "working", by: "cwd" });
  });
  test("null when neither matches, or two agents share the cwd", () => {
    expect(pickAgent(agents, "bot", "/nowhere")).toBeNull();
    expect(pickAgent([...agents, { pane_id: "w4:p1", cwd: "/home/x/repos/bot" }], "bot", "/home/x/repos/bot")).toBeNull();
  });
});
