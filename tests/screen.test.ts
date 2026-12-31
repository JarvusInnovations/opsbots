/**
 * What the session's screen says (specs/skills/opsbot-core.md): every known message, as a
 * session printed it, classifies to its kind, with its reset time where one is stated.
 */
import { describe, expect, test } from "bun:test";
import { MESSAGES, classifyScreen, parseReset, shortCause } from "../src/opsbot-core/screen";

// a Claude Code screen around a message: the bot's last output, the message, the input box, the footer
const screen = (message: string) => [
  "● cycle end: nothing new; next wake in 10 min",
  "",
  "> testbot cycle. Follow the opsbot-core skill: start with `.agents/skills/opsbot-core/scripts/opsbot-core cycle begin`.",
  `  ⎿  ${message}`,
  "",
  "╭──────────────────────────────────────────────╮",
  "│ >                                            │",
  "╰──────────────────────────────────────────────╯",
  "  ⏵⏵ auto mode on (shift+tab to cycle)",
].join("\n");

const NY = "America/New_York";
// 10:00 AM in New York on a Sunday: the last cycle before the message
const ANCHOR = Date.parse("2026-12-20T15:00:00Z");
const at = (text: string, tz = NY, anchor = ANCHOR) => classifyScreen(screen(text), { anchor, timezone: tz });

describe("the message table", () => {
  test("each row's example classifies to its own kind", () => {
    for (const m of MESSAGES) {
      const c = at(m.example);
      expect({ example: m.example, kind: c?.kind }).toEqual({ example: m.example, kind: m.kind });
    }
  });

  // the field's own wordings, and the help pages' and the installed tool's
  const cases: Array<[string, string | null, string | null, boolean?]> = [
    // message, kind, reset from (ISO) or null, auto
    ["You've hit your Fable limit · resets Dec 24", "usage-limit", "2026-12-24T05:00:00Z"],
    ["You’ve hit your Fable limit · resets Dec 24", "usage-limit", "2026-12-24T05:00:00Z"],
    ["Usage limit reached · set to continue automatically at 3:00 PM", "usage-limit", "2026-12-20T20:00:00Z", true],
    ["Usage limit reached · set to continue automatically at …", "usage-limit", null, true],
    ["You've hit your org's monthly spend limit", "spend-limit", null],
    ["Login expired · Run /login", "sign-in", null],
    ["Claude can't use thinking from another organization", "sign-in", null],
    ["You've hit your limit · resets 3pm (America/Los_Angeles)", "usage-limit", "2026-12-20T23:00:00Z"],
    ["5-hour limit reached ∙ resets 3pm", "usage-limit", "2026-12-20T20:00:00Z"],
    ["5-hour limit reached - resets 3pm", "usage-limit", "2026-12-20T20:00:00Z"],
    ["Claude usage limit reached. Your limit will reset at 3pm (America/Chicago).", "usage-limit", "2026-12-20T21:00:00Z"],
    ["You've reached your weekly limit. It resets Tue at 9am", "usage-limit", "2026-12-22T14:00:00Z"],
    ["You've hit your Opus 4.5 limit · resets Jan 2 at 5pm (Europe/Berlin)", "usage-limit", "2027-01-02T16:00:00Z"],
    ["You've hit your session limit · resets 11:30am", "usage-limit", "2026-12-20T16:30:00Z"],
    ["Sonnet limit reached ∙ resets 1am", "usage-limit", "2026-12-21T06:00:00Z"],
    ["Usage limit reached · resets in 2h 30m", "usage-limit", "2026-12-20T17:30:00Z"],
    ["You've reached your team's shared daily usage limit", "usage-limit", null],
    ["You've hit your monthly spend limit. See Usage in Settings or switch models to continue this chat.", "spend-limit", null],
    ["You're out of usage credits.", "spend-limit", null],
    ["Not logged in · Please run /login", "sign-in", null],
    ["API Error: 401 OAuth token has expired. Please obtain a new token or refresh your existing token.", "sign-in", null],
    ["Your session has expired. Please run /login to sign in again.", "sign-in", null],
    // limits that do not stop a session
    ["Context limit reached", null, null],
    ["Fast limit reached, fast mode paused", null, null],
    ["You've hit your fast limit", null, null],
    ["Approaching weekly limit", null, null],
    ["Concurrent subagent limit reached: 8 maximum", null, null],
    ["Budget limit reached ($5.00)", null, null],
  ];
  for (const [message, kind, from, auto] of cases) {
    test(`${message} → ${kind ?? "nothing"}`, () => {
      const c = at(message);
      expect(c?.kind ?? null).toBe(kind as never);
      if (!c) return;
      expect(c.reset?.from ?? null).toBe(from);
      expect(c.auto).toBe(auto === true);
      expect(c.line).toBe(message.replace(/’/g, "'"));
    });
  }

  test("the other-organization line is a sign-in with its detail", () => {
    expect(at("Claude can't use thinking from another organization")?.detail).toBe("other-organization");
  });

  test("the newest message wins; nothing known is null", () => {
    const text = `${screen("You've hit your Fable limit · resets Dec 24")}\n  ⎿  Login expired · Run /login`;
    expect(classifyScreen(text, { anchor: ANCHOR, timezone: NY })?.kind).toBe("sign-in");
    expect(at("Bash(git status) ⎿ nothing to commit")).toBeNull();
  });

  test("an automatic continue cancelled after the message is not auto", () => {
    const text = `${screen("Usage limit reached · set to continue automatically at 3:00 PM")}\n  Automatic continue cancelled`;
    expect(classifyScreen(text, { anchor: ANCHOR, timezone: NY })?.auto).toBe(false);
  });
});

describe("reset times", () => {
  test("a time that has passed since the anchor is the next day's, never one before the anchor", () => {
    // the last cycle at 4:00 PM New York; "resets 3pm" printed after it is tomorrow's
    const r = parseReset("resets 3pm", Date.parse("2026-12-20T21:00:00Z"), NY)!;
    expect(r.from).toBe("2026-12-21T20:00:00Z");
  });

  test("a reset that passed after the message was printed stays where it was", () => {
    // printed after a 10:00 AM cycle: 11:30 AM today, even when read hours later
    expect(parseReset("resets 11:30am", ANCHOR, NY)!.from).toBe("2026-12-20T16:30:00Z");
  });

  test("a day with no time is the whole day, in the bot's timezone", () => {
    const r = parseReset("resets Dec 24", ANCHOR, NY)!;
    expect(r).toMatchObject({ from: "2026-12-24T05:00:00Z", until: "2026-12-25T05:00:00Z", text: "Dec 24", zone: NY });
  });

  test("a month and day before the anchor is next year's; a stated year is kept", () => {
    expect(parseReset("resets Jan 2", ANCHOR, "UTC")!.from).toBe("2027-01-02T00:00:00Z");
    expect(parseReset("resets December 24, 2026 at 15:00", ANCHOR, "UTC")!.from).toBe("2026-12-24T15:00:00Z");
  });

  test("a weekday is the next one, this week's when still ahead", () => {
    // the anchor is a Sunday
    expect(parseReset("resets Sun at 9pm", ANCHOR, NY)!.from).toBe("2026-12-21T02:00:00Z");
    expect(parseReset("resets Sun at 9am", ANCHOR, NY)!.from).toBe("2026-12-27T14:00:00Z");
  });

  test("24-hour times, p.m. with dots, and no readable time", () => {
    expect(parseReset("resets 15:00", ANCHOR, "UTC")!.from).toBe("2026-12-20T15:00:00Z");
    expect(parseReset("resets 3 p.m.", ANCHOR, "UTC")!.from).toBe("2026-12-20T15:00:00Z");
    expect(parseReset("resets soon", ANCHOR, "UTC")).toBeNull();
    expect(parseReset("no reset here", ANCHOR, "UTC")).toBeNull();
  });

  test("the cause in a few words, in the bot's timezone", () => {
    const c = at("5-hour limit reached ∙ resets 3pm")!;
    expect(shortCause(c, NY)).toBe("usage limit, resets Sun Dec 20, 3:00 PM EST");
    expect(shortCause(at("You've hit your Fable limit · resets Dec 24")!, NY)).toBe("usage limit, resets Thu, Dec 24 (the screen gives no time of day)");
    expect(shortCause(at("You've hit your org's monthly spend limit")!, NY)).toBe("spend limit");
    expect(shortCause(at("Login expired")!, NY)).toBe("sign-in needed");
  });
});
