/**
 * The standard loop prompt: built by the kit when `loop.prompt` is unset, `/loop `-prefixed only
 * with the self-paced schedule, typed by start, the nudge and the sleep timer, and excluded from
 * the operator's words in both forms.
 */
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BASE_SETTINGS, cli, makeBot, type Bot } from "./helpers";
import { INSTALLED_CORE, buildLoopPrompt, loopPromptForms, validateSettings, withDefaults } from "../src/opsbot-core/settings";
import { lastOperatorAt } from "../src/opsbot-core/sleep";
import { readEvents, sessionLogSection } from "../src/opsbot-core/transcript";

setDefaultTimeout(120_000);

let bot: Bot;
afterEach(() => bot?.cleanup());

const base = { name: "deskbot", mark: "m", runtime: { agent: "deskbot" } };
const T0 = "2026-03-02T15:00:00Z";
const BODY = `deskbot cycle. Follow the opsbot-core skill: start with \`${INSTALLED_CORE} cycle begin\`.`;

describe("building the prompt", () => {
  test("unset loop.prompt: the standard prompt, /loop-prefixed for the self-paced schedule", () => {
    expect(validateSettings(base)).toEqual([]);
    expect(validateSettings({ ...base, loop: {} })).toEqual([]);
    const s = withDefaults(base);
    expect(s.loop.prompt).toBe(`/loop ${BODY}`);
    expect(s.loop.prompt_built).toBe(true);
    expect(s.display_name).toBe("deskbot");
  });

  test("with the schedule monitor it is a plain message, never a slash command", () => {
    const s = withDefaults({ ...base, loop: { schedule: "monitor" } });
    expect(s.loop.prompt).toBe(BODY);
    expect(validateSettings({ ...base, loop: { schedule: "monitor" } })).toEqual([]);
  });

  test("display_name names the bot; prompt_suffix rides in parentheses after `cycle`", () => {
    const s = withDefaults({ ...base, display_name: "Desk Bot", loop: { prompt_suffix: "KEYWORD", schedule: "monitor" } });
    expect(s.loop.prompt).toBe(`Desk Bot cycle (KEYWORD). Follow the opsbot-core skill: start with \`${INSTALLED_CORE} cycle begin\`.`);
    expect(s.loop.prompt_suffix).toBe("KEYWORD");
    expect(validateSettings({ ...base, display_name: "two\nlines" }).join(" ")).toContain("display_name");
    expect(validateSettings({ ...base, loop: { prompt_suffix: "a\nb" } }).join(" ")).toContain("prompt_suffix");
    expect(validateSettings({ ...base, loop: { prompt_suffix: 3 } }).join(" ")).toContain("prompt_suffix");
  });

  test("an explicit loop.prompt wins, as written; the monitor rule still refuses a slash command", () => {
    const s = withDefaults({ ...base, loop: { prompt: "go on" } });
    expect(s.loop.prompt).toBe("go on");
    expect(s.loop.prompt_built).toBe(false);
    expect(validateSettings({ ...base, loop: { prompt: "/loop x", schedule: "monitor" } }).join(" ")).toContain("must not start with a slash command");
  });

  test("the core's path is the shim's inside the bot's repo, else where npx skills installs it", () => {
    expect(buildLoopPrompt({ name: "x", schedule: "monitor" })).toContain(`\`${INSTALLED_CORE} cycle begin\``);
    expect(buildLoopPrompt({ name: "x", schedule: "monitor" }, "/nowhere/near")).toContain(`\`${INSTALLED_CORE} cycle begin\``);
  });

  test("the forms a prompt shows up in: as typed, and without its /loop", () => {
    expect(loopPromptForms("/loop x cycle")).toEqual(["/loop x cycle", "x cycle"]);
    expect(loopPromptForms("x cycle")).toEqual(["x cycle"]);
    expect(loopPromptForms("")).toEqual([]);
  });
});

describe("what types and compares the prompt uses the built one", () => {
  const noPrompt = { ...BASE_SETTINGS, loop: { autocompact: "300k" } };

  test("start types it last; settings validate is clean and notes nothing", () => {
    bot = makeBot({ settings: noPrompt });
    const r = cli(bot, ["start", "--dry-run"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("/loop testbot cycle. Follow the opsbot-core skill: start with");
    const v = cli(bot, ["settings", "validate"]);
    expect(v.code).toBe(0);
    expect(v.out).not.toContain("notes");
  });

  test("settings validate notes an explicit prompt that differs from the standard one, and still passes", () => {
    bot = makeBot();
    const v = cli(bot, ["settings", "validate"]);
    expect(v.code).toBe(0);
    expect(v.out).toContain("loop.prompt differs from the standard prompt");
    expect(v.out).toContain("/loop testbot cycle. Follow the opsbot-core skill");
  });

  test("the nudge types the built prompt", () => {
    bot = makeBot({ settings: noPrompt });
    const f = join(bot.home, "runtime.json");
    writeFileSync(f, JSON.stringify({ status: "idle", pane: "w1:p1" }));
    bot.env.OPSBOT_RUNTIME_FAKE = f;
    cli(bot, ["check"], { now: T0 });
    const r = cli(bot, ["nudge"], { now: "2026-03-02T15:55:00Z" });
    expect(r.out).toContain("nudged testbot");
    const typed = readFileSync(`${f}.prompts`, "utf8").trim().split("\n").map((l: string) => JSON.parse(l));
    expect(typed).toEqual([withDefaults(noPrompt).loop.prompt]);
  });

  test("the operator's words exclude the built prompt in both forms; a real message stays", () => {
    bot = makeBot({ settings: noPrompt });
    const s = withDefaults(noPrompt);
    const body = s.loop.prompt.replace(/^\/loop /, "");
    const f = join(bot.home, "session.jsonl");
    const user = (min: number, content: string) => JSON.stringify({ type: "user", timestamp: `2026-03-02T15:${String(min).padStart(2, "0")}:00Z`, message: { role: "user", content } });
    writeFileSync(f, [JSON.stringify({ type: "system", timestamp: "2026-03-02T15:00:00Z" }), user(1, "please look at the deploy"), user(5, s.loop.prompt), user(9, body), user(12, `${body} (woken: due)`)].join("\n") + "\n");
    expect(lastOperatorAt(readEvents(f), s.loop.prompt)).toBe("2026-03-02T15:01:00Z");
    const sec = sessionLogSection(f, { loopPrompt: s.loop.prompt })!;
    expect(sec).toContain("please look at the deploy");
    expect(sec).not.toContain("Follow the opsbot-core skill");
  });

  test("the kit's own reader keeps the first entry of a log with no compaction, and starts after a compaction", () => {
    bot = makeBot({ settings: noPrompt });
    const f = join(bot.home, "session.jsonl");
    const user = (min: number, content: string) => JSON.stringify({ type: "user", timestamp: `2026-03-02T15:${String(min).padStart(2, "0")}:00Z`, message: { role: "user", content } });
    writeFileSync(f, [user(0, "the very first message"), user(3, "a second one")].join("\n") + "\n");
    const sec = sessionLogSection(f)!;
    expect(sec).toContain("this session");
    expect(sec).toContain("» the very first message");
    expect(sec).toContain("» a second one");
    const summary = JSON.stringify({ type: "user", isCompactSummary: true, timestamp: "2026-03-02T15:04:00Z", message: { role: "user", content: "This session is being continued from a previous conversation. Summary: …" } });
    writeFileSync(f, [summary, user(5, "after the compaction")].join("\n") + "\n");
    const after = sessionLogSection(f)!;
    expect(after).toContain("since the last compaction");
    expect(after).toContain("» after the compaction");
  });

  test("the cold-start pack leaves the built prompt out of the operator's words", () => {
    bot = makeBot({ settings: noPrompt, points: ["wake.d"] });
    const s = withDefaults(noPrompt);
    const log = join(bot.root, "session.jsonl");
    const ev = (uuid: string, min: number, content: string) => JSON.stringify({ sessionId: "1d128c01-0000-4000-8000-000000000000", type: "user", uuid, timestamp: `2026-03-02T14:${min}:00Z`, message: { role: "user", content } });
    writeFileSync(log, [ev("u1", 30, s.loop.prompt), ev("u2", 31, s.loop.prompt.replace(/^\/loop /, "")), ev("u3", 32, "ship the fix today")].join("\n") + "\n");
    const out = cli(bot, ["cold-start", "--transcript", log], { now: T0 }).out;
    expect(out).toContain("» ship the fix today");
    expect(out).not.toContain("» /loop testbot cycle");
    expect(out).not.toContain("» testbot cycle");
  });
});
