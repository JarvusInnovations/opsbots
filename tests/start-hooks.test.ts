/**
 * `start` carries every kit hook and the bot's stream environment (plans/start-hooks-env.md):
 * the two cold-start hooks in its one --settings unless a settings file carries them, the mark
 * drift reads, `streams.slack.config_dir` as SLACK_AXI_CONFIG_DIR in --settings and in every
 * unit, `hook status` naming where each hook comes from, and the refusal in a checkout marked
 * `opsbot.writer false`. HOME points into the temp dir, so no real settings file is read.
 */
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BASE_SETTINGS, cli, git, makeBot, setSettings, type Bot } from "./helpers";
import { sessionDrift } from "../src/opsbot-core/drift";
import { withDefaults } from "../src/opsbot-core/settings";

setDefaultTimeout(120_000);

let bots: Bot[] = [];
afterEach(() => {
  for (const b of bots) b.cleanup();
  bots = [];
});
function bot(): Bot {
  const b = makeBot();
  b.env.HOME = b.home;
  bots.push(b);
  return b;
}

/** The one --settings object of `start --dry-run`. */
function startSettings(b: Bot): { env: Record<string, string>; hooks: Record<string, Array<{ matcher?: string; hooks: Array<{ command: string; timeout: number }> }>> } {
  const r = cli(b, ["start", "--dry-run"]);
  expect(r.code).toBe(0);
  const m = r.out.match(/"--settings","(.*?)(?<!\\)",/);
  const at = r.out.indexOf("--settings");
  expect(at).toBeGreaterThan(0);
  // TOON prints argv as a quoted list; find the JSON object after --settings
  const raw = m ? m[1]! : r.out.slice(at).split("\n")[0]!;
  const json = raw.slice(raw.indexOf("{")).replace(/\\"/g, '"');
  return JSON.parse(json.slice(0, json.lastIndexOf("}") + 1));
}
const commands = (s: ReturnType<typeof startSettings>, ev: string) => (s.hooks[ev] ?? []).flatMap((g) => g.hooks.map((h) => h.command));

describe("start: the cold-start hooks", () => {
  test("with no settings file, both ride --settings beside the worktree hooks, with the mark", () => {
    const s = startSettings(bot());
    expect(commands(s, "SessionStart").some((c) => c.endsWith(" cold-start --write"))).toBe(true);
    expect(s.hooks.SessionStart![0]!.hooks[0]!.timeout).toBe(60);
    const gate = s.hooks.PreToolUse!.find((g) => g.matcher === "*")!;
    expect(gate.hooks[0]!.command).toMatch(/ gate check$/);
    expect(commands(s, "PreToolUse").some((c) => c.endsWith(" worktree guard"))).toBe(true);
    expect(s.env.OPSBOT_KIT_HOOKS).toBe("on");
  });

  test("a hook a settings file already carries is left to the file, so it never runs twice", () => {
    const b = bot();
    expect(cli(b, ["hook", "install"]).code).toBe(0);
    let s = startSettings(b);
    expect(s.hooks.SessionStart).toBeUndefined();
    expect(commands(s, "PreToolUse").some((c) => c.includes("gate check"))).toBe(false);
    expect(s.env.OPSBOT_KIT_HOOKS).toBe("on");
    // only one in the local file: start passes the other
    expect(cli(b, ["hook", "uninstall"]).code).toBe(0);
    mkdirSync(join(b.root, ".claude"), { recursive: true });
    writeFileSync(join(b.root, ".claude", "settings.local.json"), JSON.stringify({ hooks: { SessionStart: [{ matcher: "", hooks: [{ type: "command", command: "/x/opsbot-core cold-start --write" }] }] } }));
    s = startSettings(b);
    expect(s.hooks.SessionStart).toBeUndefined();
    expect(commands(s, "PreToolUse").some((c) => c.endsWith(" gate check"))).toBe(true);
  });

  test("hook status says where each comes from: installed, another file, or start", () => {
    const b = bot();
    let out = cli(b, ["hook", "status"]).out;
    expect(out).toContain("SessionStart,start");
    expect(out).toContain("PreToolUse,start");
    expect(out).toContain("cold_start_hooks");
    mkdirSync(join(b.root, ".claude"), { recursive: true });
    writeFileSync(join(b.root, ".claude", "settings.local.json"), JSON.stringify({ hooks: { PreToolUse: [{ matcher: "*", hooks: [{ type: "command", command: "/x/opsbot-core gate check" }] }] } }));
    out = cli(b, ["hook", "status"]).out;
    expect(out).toContain(`PreToolUse,in ${join(b.root, ".claude", "settings.local.json")}`);
    expect(cli(b, ["hook", "install"]).code).toBe(0);
    expect(cli(b, ["hook", "status"]).out).toContain("SessionStart,installed");
  });

  test("drift names a session with neither start's mark nor both hooks in a file", () => {
    const s = withDefaults({ ...BASE_SETTINGS, loop: { prompt: "p" } });
    const env = { CLAUDECODE: "1", OPSBOT_IDLE_COMPACTION: "off", CLAUDE_CODE_AUTO_COMPACT_WINDOW: "750000" };
    expect(sessionDrift(s, env, null, undefined, false)[0]).toContain("cold-start hooks: this session was not started with them");
    expect(sessionDrift(s, env, null, undefined, true)).toEqual([]);
    expect(sessionDrift(s, { ...env, OPSBOT_KIT_HOOKS: "on" }, null, undefined, false)).toEqual([]);
    expect(sessionDrift(s, env, null)).toEqual([]);
  });

  test("a checkout marked opsbot.writer false is refused", () => {
    const b = bot();
    git(b.root, "config", "opsbot.writer", "false");
    const r = cli(b, ["start", "--dry-run"]);
    expect(r.code).toBe(2);
    expect(r.out).toContain("not the bot's");
  });
});

describe("streams.slack.config_dir", () => {
  test("start carries it as SLACK_AXI_CONFIG_DIR, ~ expanded; infra puts it in every service", () => {
    const b = bot();
    setSettings(b, { streams: { slack: { config_dir: "~/.config/testbot/slack-axi", bot_user: "U0BOT00001" } } });
    expect(startSettings(b).env.SLACK_AXI_CONFIG_DIR).toBe(join(b.home, ".config/testbot/slack-axi"));
    const dry = cli(b, ["infra", "install", "--dry-run"]);
    expect(dry.code).toBe(0);
    const services = dry.out.split("\n").filter((l) => /^\s+opsbot-testbot-[a-z0-9-]+\.service,/.test(l));
    expect(services.length).toBeGreaterThan(1);
    for (const u of services) expect(u).toContain(`Environment=SLACK_AXI_CONFIG_DIR=${join(b.home, ".config/testbot/slack-axi")}`);
  });

  test("unset, nothing changes: no variable in --settings or the units", () => {
    const b = bot();
    expect(startSettings(b).env.SLACK_AXI_CONFIG_DIR).toBeUndefined();
    expect(cli(b, ["infra", "install", "--dry-run"]).out).not.toContain("SLACK_AXI_CONFIG_DIR");
  });

  test("settings validate refuses a relative path", () => {
    const b = bot();
    setSettings(b, { streams: { slack: { config_dir: "slack-axi" } } });
    const v = cli(b, ["settings", "validate"]);
    expect(v.code).toBe(1);
    expect(v.out).toContain("streams.slack.config_dir must be an absolute path or one under ~/");
  });
});
