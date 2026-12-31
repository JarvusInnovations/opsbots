import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { validateSettings, withDefaults } from "../src/opsbot-core/settings";
import { BASE_SETTINGS, cli, installFixtures, makeBot, makeExecutable, realBin, setSettings, type Bot } from "./helpers";

let bot: Bot;
afterEach(() => bot?.cleanup());

function fakeSystemctl(b: Bot): string {
  const log = join(b.home, "systemctl.log");
  const bin = join(b.home, "systemctl");
  makeExecutable(bin, `#!/usr/bin/env bash\necho "$*" >>"${log}"\n[ "$2" = is-active ] && echo active\nexit 0\n`);
  b.env.OPSBOT_SYSTEMCTL = bin;
  return log;
}
const unitDir = (b: Bot) => join(b.env.XDG_CONFIG_HOME!, "systemd", "user");

describe("infra", () => {
  test("install renders units whose intervals come from opsbot.json, and status shows them", () => {
    bot = makeBot({ points: ["heartbeat.d", "monitor.d"] });
    setSettings(bot, { liveness: { interval_minutes: 12 } });
    const calls = fakeSystemctl(bot);

    const dry = cli(bot, ["infra", "install", "--dry-run"]);
    expect(dry.code).toBe(0);
    expect(dry.out).toContain("OnCalendar=*:00/12");
    expect(dry.out).toContain("OnCalendar=*:06/12");
    expect(existsSync(unitDir(bot))).toBe(false);

    const r = cli(bot, ["infra", "install"]);
    expect(r.code).toBe(0);
    const files = readdirSync(unitDir(bot)).sort();
    expect(files).toEqual([
      "opsbot-testbot-monitor-20-listener.service",
      "opsbot-testbot-nudge.service",
      "opsbot-testbot-nudge.timer",
      "opsbot-testbot-probe-10-probe.service",
      "opsbot-testbot-probe-10-probe.timer",
      "opsbot-testbot-watchdog.service",
      "opsbot-testbot-watchdog.timer",
    ]);
    const wd = readFileSync(join(unitDir(bot), "opsbot-testbot-watchdog.timer"), "utf8");
    expect(wd).toContain("OnCalendar=*:00/12");
    const svc = readFileSync(join(unitDir(bot), "opsbot-testbot-watchdog.service"), "utf8");
    expect(svc).toContain(`WorkingDirectory=${bot.root}`);
    expect(svc).toMatch(/ExecStart=\S+opsbot-core watchdog/);
    expect(readFileSync(join(unitDir(bot), "opsbot-testbot-probe-10-probe.timer"), "utf8")).toContain("OnUnitActiveSec=5m");
    expect(readFileSync(join(unitDir(bot), "opsbot-testbot-monitor-20-listener.service"), "utf8")).toContain("Environment=OPSBOT_CORE=");
    expect(readFileSync(calls, "utf8")).toContain("--user enable --now opsbot-testbot-watchdog.timer opsbot-testbot-nudge.timer");

    const st = cli(bot, ["infra", "status"]);
    expect(st.out).toContain("all 7 units current");

    // the value changes in opsbot.json: status names the stale units
    setSettings(bot, { liveness: { interval_minutes: 15 } });
    const stale = cli(bot, ["infra", "status"]);
    expect(stale.out).toContain("need `infra install`");
    expect(stale.out).toContain("opsbot-testbot-watchdog.timer,stale");

    const un = cli(bot, ["infra", "uninstall"]);
    expect(un.code).toBe(0);
    expect(readdirSync(unitDir(bot))).toHaveLength(0);
  });

  test("a drop-in directory and other files beside the units are never swept, removed or listed", () => {
    bot = makeBot({ points: ["heartbeat.d"] });
    fakeSystemctl(bot);
    const dir = unitDir(bot);
    const dropIn = join(dir, "opsbot-testbot-.service.d");
    mkdirSync(dropIn, { recursive: true });
    writeFileSync(join(dropIn, "override.conf"), "[Service]\nEnvironment=EXAMPLE=1\n");
    writeFileSync(join(dir, "opsbot-testbot-notes.txt"), "a person's note\n");
    // a unit the kit rendered once and no longer wants is still swept
    writeFileSync(join(dir, "opsbot-testbot-monitor-old.service"), "[Service]\n");
    const r = cli(bot, ["infra", "install"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("removed 1 no longer wanted");
    expect(existsSync(join(dir, "opsbot-testbot-monitor-old.service"))).toBe(false);
    expect(readFileSync(join(dropIn, "override.conf"), "utf8")).toContain("EXAMPLE=1");
    expect(existsSync(join(dir, "opsbot-testbot-notes.txt"))).toBe(true);
    const st = cli(bot, ["infra", "status"]);
    expect(st.out).not.toContain(".service.d");
    expect(st.out).not.toContain("notes.txt");
    const un = cli(bot, ["infra", "uninstall"]);
    expect(un.code).toBe(0);
    expect(readdirSync(dir).sort()).toEqual(["opsbot-testbot-.service.d", "opsbot-testbot-notes.txt"]);
  });

  test("the units carry the bot user's login PATH, not the PATH of the shell that ran install", () => {
    bot = makeBot({ points: ["heartbeat.d", "escalate.d"] });
    fakeSystemctl(bot);
    // a stand-in login shell: a chatty profile, then the marker line with a repeated entry
    const sh = join(bot.home, "login-shell");
    makeExecutable(sh, `#!/bin/sh\necho "welcome to the host"\nprintf '\\n__OPSBOT_LOGIN_PATH__=%s\\n' "/home/bot/.local/bin:/usr/bin:/home/bot/.local/bin:/bin"\n`);
    bot.env.OPSBOT_LOGIN_SHELL = sh;
    // a person's shell, with a directory of their own; nothing the units need is only there
    bot.env.PATH = "/home/someone-else/bin:/usr/bin:/bin";
    const r = cli(bot, ["infra", "install"]);
    expect(r.code).toBe(0);
    const svc = readFileSync(join(unitDir(bot), "opsbot-testbot-watchdog.service"), "utf8");
    expect(svc).toContain("Environment=PATH=/home/bot/.local/bin:/usr/bin:/bin\n");
    expect(svc).not.toContain("someone-else");
    expect(cli(bot, ["infra", "status"]).out).toContain("all 4 units current");

    // a unit written by an older kit with the invoking shell's PATH: flagged, then fixed by install
    writeFileSync(join(unitDir(bot), "opsbot-testbot-watchdog.service"), svc.replace(/^Environment=PATH=.*$/m, "Environment=PATH=/home/someone-else/bin:/usr/bin"));
    const st = cli(bot, ["infra", "status"]);
    expect(st.out).toContain("opsbot-testbot-watchdog.service,path-differs");
    expect(st.out).toContain("not the rendered one (host.path_prepend, then the bot user's login PATH): /home/bot/.local/bin:/usr/bin:/bin");
    expect(st.out).toContain('opsbot-testbot-watchdog.service,path-differs,"-",+/home/bot/.local/bin +/bin -/home/someone-else/bin');
    expect(st.out).toContain("1 of 4 units need `infra install`");
    expect(cli(bot, ["infra", "install"]).code).toBe(0);
    expect(cli(bot, ["infra", "status"]).out).toContain("all 4 units current");
  });

  test("a login shell that cannot be read: install uses its own PATH and says so; status does not judge PATH", () => {
    bot = makeBot({ points: ["heartbeat.d", "escalate.d"] });
    fakeSystemctl(bot);
    const sh = join(bot.home, "login-shell");
    makeExecutable(sh, "#!/bin/sh\necho broken >&2\nexit 3\n");
    bot.env.OPSBOT_LOGIN_SHELL = sh;
    const r = cli(bot, ["infra", "install"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("the login PATH could not be read");
    expect(r.out).toContain("broken");
    const st = cli(bot, ["infra", "status"]);
    expect(st.out).toContain("all 4 units current");
    expect(st.out).toContain("the units' PATH was not checked");
  });

  test("status warns when escalate.d/ has no script, and not when it has one", () => {
    bot = makeBot({ points: ["heartbeat.d"] });
    fakeSystemctl(bot);
    const none = cli(bot, ["infra", "status"]);
    expect(none.code).toBe(0);
    expect(none.out).toContain("no script in opsbot.d/escalate.d/: the watchdog cannot tell anyone");
    installFixtures(bot.root, ["escalate.d"]);
    expect(cli(bot, ["infra", "status"]).out).not.toContain("escalate.d/");
  });

  test("a monitor whose interval cannot be read is refused by name", () => {
    bot = makeBot({ points: ["heartbeat.d"] });
    mkdirSync(join(bot.root, "opsbot.d", "monitor.d"), { recursive: true });
    makeExecutable(join(bot.root, "opsbot.d", "monitor.d", "probe@often"), "#!/bin/sh\n");
    fakeSystemctl(bot);
    const r = cli(bot, ["infra", "install"]);
    expect(r.code).toBe(2);
    expect(r.out).toContain("probe@often");
  });
});

describe("hook (project scope)", () => {
  test("install registers SessionStart and PreToolUse, idempotently, and uninstall keeps other hooks", () => {
    bot = makeBot();
    const p = join(bot.root, ".claude", "settings.json");
    mkdirSync(join(bot.root, ".claude"));
    const other = { type: "command", command: "other-tool home" };
    writeFileSync(p, JSON.stringify({ hooks: { SessionStart: [{ hooks: [other] }] } }));

    const r = cli(bot, ["hook", "install"]);
    expect(r.code).toBe(0);
    const s = JSON.parse(readFileSync(p, "utf8"));
    const starts = s.hooks.SessionStart.flatMap((g: { hooks: Array<{ command: string }> }) => g.hooks.map((h) => h.command));
    expect(starts).toContain("other-tool home");
    expect(starts.some((c: string) => /opsbot-core"? cold-start --write$/.test(c))).toBe(true);
    const pre = s.hooks.PreToolUse[0];
    expect(pre.matcher).toBe("*");
    expect(pre.hooks[0].command).toMatch(/opsbot-core" gate check$/);

    expect(cli(bot, ["hook", "install"]).out).toContain("no-op");
    expect(cli(bot, ["hook", "status"]).out).toContain("SessionStart,installed");

    expect(cli(bot, ["hook", "uninstall"]).code).toBe(0);
    const after = JSON.parse(readFileSync(p, "utf8"));
    expect(JSON.stringify(after)).not.toContain("opsbot-core");
    expect(JSON.stringify(after)).toContain("other-tool home");
  });

  test("a skill vendored in the repo gets a ${CLAUDE_PROJECT_DIR}-relative command", async () => {
    const { hookBase } = await import("../src/opsbot-core/commands/hook");
    const { REPO } = await import("./helpers");
    expect(hookBase("project", REPO)).toBe('"${CLAUDE_PROJECT_DIR}/skills/opsbot-core/scripts/opsbot-core"');
  });
});

describe("start", () => {
  test("--dry-run builds the claude argv from opsbot.json, autocompact forced on, prompt last", () => {
    const bot = makeBot({ settings: { ...BASE_SETTINGS, loop: { prompt: "/loop go", autocompact: "300k", model: "fable" } } });
    try {
      const r = cli(bot, ["start", "--dry-run", "--", "--effort", "high"]);
      expect(r.code).toBe(0);
      expect(r.out).toContain("would run");
      expect(r.out).toContain('"--permission-mode",auto');
      expect(r.out).toContain('"--model",fable');
      expect(r.out).not.toContain('"--autocompact"');
      expect(r.out).toContain('autoCompactEnabled');
      // idle compaction is always off, with the kit's mark in the settings env
      expect(r.out).toContain('\\"idleCompaction\\":false');
      expect(r.out).toContain('\\"OPSBOT_IDLE_COMPACTION\\":\\"off\\"');
      expect(r.out).toContain('CLAUDE_CODE_AUTO_COMPACT_WINDOW');
      expect(r.out).toContain('300000');
      expect(r.out).toContain('"--effort",high,/loop go');
      const c = cli(bot, ["start", "--continue", "--dry-run"]);
      // nothing recorded yet: resume by the session's name, never the directory's most recent
      expect(c.out).toContain('"--resume","bot:testbot"');
      expect(c.out).not.toContain('"--continue"');
      expect(r.out).toContain('"--name","bot:testbot"');
    } finally { bot.cleanup(); }
  });

  test("loop.session_name names the main session; a bad one is refused", () => {
    const bot = makeBot({ settings: { ...BASE_SETTINGS, loop: { prompt: "p", session_name: "main-loop" } } });
    try {
      expect(cli(bot, ["start", "--dry-run"]).out).toContain('"--name",main-loop');
      expect(cli(bot, ["start", "--continue", "--dry-run"]).out).toContain('"--resume",main-loop');
    } finally { bot.cleanup(); }
    expect(validateSettings({ name: "x", mark: "m", loop: { prompt: "p", session_name: "two words" }, runtime: { agent: "x" } }).join(" ")).toContain("session_name");
    // a colon is allowed, as in the default
    expect(validateSettings({ name: "x", mark: "m", loop: { prompt: "p", session_name: "ops:main" }, runtime: { agent: "x" } })).toEqual([]);
    expect(withDefaults({ name: "x", mark: "m", loop: { prompt: "p" }, runtime: { agent: "x" } }).loop.session_name).toBe("bot:x");
    expect(withDefaults({ name: "x", mark: "m", loop: { prompt: "p", session_name: "x" }, runtime: { agent: "x" } }).loop.session_name).toBe("x");
  });

  test("a bot whose running session has the old name still resumes it by the recorded session id", () => {
    const bot = makeBot({ points: ["heartbeat.d"] });
    try {
      // the session was started as plain "testbot"; its first cycle recorded its id
      const r = cli(bot, ["cycle", "begin"], { env: { CLAUDE_CODE_SESSION_ID: "22222222-3333-4444-5555-666666666666" } });
      expect([0, 10]).toContain(r.code);
      const c = cli(bot, ["start", "--continue", "--dry-run"]).out;
      expect(c).toContain('"--resume",22222222-3333-4444-5555-666666666666');
      expect(c).not.toContain('"--resume","bot:testbot"');
      // the new name rides along, so the resumed session is renamed bot:testbot
      expect(c).toContain('"--name","bot:testbot"');
    } finally { bot.cleanup(); }
  });

  test("--continue resumes the session that last ran a cycle, by id, not the directory's most recent", () => {
    const bot = makeBot({ points: ["heartbeat.d"] });
    try {
      expect(cli(bot, ["start", "--continue", "--dry-run"]).out).toContain('"--resume","bot:testbot"');
      // a cycle begun inside a session marks it as the loop's
      const r = cli(bot, ["cycle", "begin"], { env: { CLAUDE_CODE_SESSION_ID: "11111111-2222-3333-4444-555555555555" } });
      expect([0, 10]).toContain(r.code);
      const c = cli(bot, ["start", "--continue", "--dry-run"]).out;
      expect(c).toContain('"--resume",11111111-2222-3333-4444-555555555555');
      expect(c).not.toContain('"--continue"');
      // a cycle run outside any session (a timer, a person's shell) does not move it
      cli(bot, ["cycle", "end", "--records", "0"], { env: { CLAUDE_CODE_SESSION_ID: "11111111-2222-3333-4444-555555555555" } });
      cli(bot, ["cycle", "begin"]);
      expect(cli(bot, ["start", "--continue", "--dry-run"]).out).toContain('"--resume",11111111-2222-3333-4444-555555555555');
      // plain start never resumes
      expect(cli(bot, ["start", "--dry-run"]).out).not.toContain("--resume");
    } finally { bot.cleanup(); }
  });

  test("with no loop.autocompact, the window follows the mode: 750k strategist, 300k dispatcher", () => {
    const bot = makeBot({ settings: { ...BASE_SETTINGS, loop: { prompt: "/loop go" } } });
    const disp = makeBot({ settings: { ...BASE_SETTINGS, loop: { prompt: "/loop go", mode: "dispatcher" } } });
    const pinned = makeBot({ settings: { ...BASE_SETTINGS, loop: { prompt: "/loop go", mode: "dispatcher", autocompact: "500k" } } });
    try {
      expect(cli(bot, ["start", "--dry-run"]).out).toContain('750000');
      expect(cli(disp, ["start", "--dry-run"]).out).toContain('300000');
      expect(cli(pinned, ["start", "--dry-run"]).out).toContain('500000');
    } finally { bot.cleanup(); disp.cleanup(); pinned.cleanup(); }
  });

  test("a dispatcher with a live wake keeps quiet delays at the cap; without one, and with explicit values, the table stands", () => {
    const base = { name: "x", mark: "x", runtime: { adapter: "herdr", agent: "x" } };
    const d = (extra: Record<string, unknown>) => withDefaults({ ...base, loop: { prompt: "p", mode: "dispatcher" }, ...extra }).cadence;
    expect(d({ wake: { files: ["~/f"] } }).quiet_working).toBe(2700);
    expect(d({ wake: { files: ["~/f"] } }).quiet).toBe(2700);
    expect(d({}).quiet_working).toBe(600);
    expect(d({ wake: { files: ["~/f"] }, cadence: { quiet_working: 900 } }).quiet_working).toBe(900);
    expect(d({ wake: { files: ["~/f"] }, cadence: { cap: 1800 } }).quiet).toBe(1800);
    expect(withDefaults({ ...base, loop: { prompt: "p" }, wake: { files: ["~/f"] } }).cadence.quiet_working).toBe(600);
  });

  test("loop.mode picks the model when loop.model is unset; loop.model still wins", () => {
    const disp = makeBot({ settings: { ...BASE_SETTINGS, loop: { prompt: "/loop go", mode: "dispatcher" } } });
    const strat = makeBot({ settings: { ...BASE_SETTINGS, loop: { prompt: "/loop go" } } });
    const pinned = makeBot({ settings: { ...BASE_SETTINGS, loop: { prompt: "/loop go", mode: "dispatcher", model: "sonnet" } } });
    try {
      expect(cli(disp, ["start", "--dry-run"]).out).toContain('"--model",opus');
      expect(cli(strat, ["start", "--dry-run"]).out).toContain('"--model",fable');
      expect(cli(pinned, ["start", "--dry-run"]).out).toContain('"--model",sonnet');
    } finally { disp.cleanup(); strat.cleanup(); pinned.cleanup(); }
  });

  test("the pack carries exactly the loop mode's section", () => {
    const disp = makeBot({ settings: { ...BASE_SETTINGS, loop: { prompt: "p", mode: "dispatcher" } } });
    const strat = makeBot();
    try {
      const d = cli(disp, ["cold-start"]).out;
      expect(d).toContain("Your loop mode: dispatcher");
      expect(d).toContain("Call a Fable-class subagent");
      expect(d).not.toContain("Your loop mode: strategist");
      const s = cli(strat, ["cold-start"]).out;
      expect(s).toContain("Your loop mode: strategist");
      expect(s).not.toContain("Your loop mode: dispatcher");
    } finally { disp.cleanup(); strat.cleanup(); }
  });

  test("settings validate rejects an unknown loop.mode", () => {
    const bot = makeBot({ settings: { ...BASE_SETTINGS, loop: { prompt: "p", mode: "boss" } } });
    try {
      const r = cli(bot, ["settings", "validate"]);
      expect(r.code).not.toBe(0);
      expect(r.out).toContain("loop.mode must be one of strategist, dispatcher");
    } finally { bot.cleanup(); }
  });

  test("settings validate rejects a bad permission_mode and an empty model", () => {
    const bot = makeBot({ settings: { ...BASE_SETTINGS, loop: { prompt: "p", permission_mode: "yolo", model: "" } } });
    try {
      const r = cli(bot, ["settings", "validate"]);
      expect(r.code).not.toBe(0);
      expect(r.out).toContain("permission_mode");
      expect(r.out).toContain("loop.model");
    } finally { bot.cleanup(); }
  });
});

describe("start and settings validate require agent-recall-axi", () => {
  /** A PATH with git and nothing else, and a login shell that prints a given PATH. */
  const bare = (b: Bot) => {
    const dir = join(b.home, "bare-bin");
    mkdirSync(dir, { recursive: true });
    const gitBin = realBin("git") ?? "/usr/bin/git";
    if (!existsSync(join(dir, "git"))) symlinkSync(gitBin, join(dir, "git"));
    return dir;
  };
  const login = (b: Bot, path: string) => {
    const f = join(b.home, `login-${Math.random().toString(36).slice(2)}`);
    makeExecutable(f, `#!/bin/sh\nprintf '\\n__OPSBOT_LOGIN_PATH__=%s\\n' '${path}'\n`);
    return f;
  };

  test("missing from the session's PATH: start and its dry run refuse (exit 2) naming that PATH, with the install commands", () => {
    bot = makeBot();
    const env = { PATH: bare(bot) }; // the login PATH (the units') keeps the stand-in
    for (const args of [["start", "--dry-run"], ["start"]]) {
      const r = cli(bot, args, { env });
      expect(r.code).toBe(2);
      expect(r.out).toContain("refused: agent-recall-axi is not found on this shell's PATH, which the session inherits.");
      expect(r.out).not.toContain("the units' PATH");
      expect(r.out).toContain("a bot that cannot read its own past sessions cannot recover what a compaction or a restart took");
      expect(r.out).toContain("npm install -g agent-recall-axi && agent-recall-axi setup hooks --scope user --agent claude");
      expect(r.out).toContain("opsbot-host bootstrap");
      expect(r.out).not.toContain("would run");
    }
  });

  test("missing from the units' PATH: start refuses naming that PATH", () => {
    bot = makeBot();
    const r = cli(bot, ["start", "--dry-run"], { env: { OPSBOT_LOGIN_SHELL: login(bot, bare(bot)) } });
    expect(r.code).toBe(2);
    expect(r.out).toContain("refused: agent-recall-axi is not found on the units' PATH (host.path_prepend, then the bot user's login PATH)");
    expect(r.out).not.toContain("this shell's PATH");
  });

  test("missing from both: both are named; on both, start would run", () => {
    bot = makeBot();
    const dir = bare(bot);
    const r = cli(bot, ["start", "--dry-run"], { env: { PATH: dir, OPSBOT_LOGIN_SHELL: login(bot, dir) } });
    expect(r.code).toBe(2);
    expect(r.out).toContain("this shell's PATH, which the session inherits, nor on the units' PATH");
    const ok = cli(bot, ["start", "--dry-run"]);
    expect(ok.code).toBe(0);
    expect(ok.out).toContain("would run");
  });

  test("settings validate names a missing agent-recall-axi as a problem", () => {
    bot = makeBot();
    const r = cli(bot, ["settings", "validate"], { env: { PATH: bare(bot) } });
    expect(r.code).toBe(1);
    expect(r.out).toContain("agent-recall-axi is not on this PATH, and `start` refuses without it");
    const ok = cli(bot, ["settings", "validate"]);
    expect(ok.out).not.toContain("agent-recall-axi");
  });
});

describe("the runtime: herdr is the only adapter, and the kit says when it cannot reach the session", () => {
  test("start says so outside herdr and not inside it; --dry-run carries it as a field", () => {
    bot = makeBot();
    const out = cli(bot, ["start", "--dry-run"]);
    expect(out.code).toBe(0);
    expect(out.out).toContain("runtime:");
    expect(out.out).toContain("not inside herdr");
    expect(out.out).toContain("the nudge cannot reach it");
    const inside = cli(bot, ["start", "--dry-run"], { env: { HERDR_ENV: "1" } });
    expect(inside.code).toBe(0);
    expect(inside.out).not.toContain("not inside herdr");
  });

  test("infra status says whether the adapter finds the session, and the exit code does not change", () => {
    bot = makeBot();
    fakeSystemctl(bot);
    const fake = join(bot.home, "runtime.json");
    writeFileSync(fake, JSON.stringify({ status: "idle", pane: "p7" }));
    const found = cli(bot, ["infra", "status"], { env: { OPSBOT_RUNTIME_FAKE: fake } });
    expect(found.out).toContain("session found (pane p7, idle): the nudge can reach it");
    // the screen shows a limit: the line names the cause as the watchdog words it
    writeFileSync(fake, JSON.stringify({ status: "idle", pane: "p7", screen: "  ⎿  You've hit your org's monthly spend limit\n> " }));
    const limited = cli(bot, ["infra", "status"], { env: { OPSBOT_RUNTIME_FAKE: fake } });
    expect(limited.out).toContain(`the nudge can reach it · the screen shows: spend limit (\\"You've hit your org's monthly spend limit\\")`);
    expect(limited.code).toBe(found.code);
    writeFileSync(fake, JSON.stringify({ error: { code: "agent_not_found", message: "no herdr agent named testbot" } }));
    const lost = cli(bot, ["infra", "status"], { env: { OPSBOT_RUNTIME_FAKE: fake } });
    expect(lost.out).toContain("cannot find the session (agent_not_found: no herdr agent named testbot): the nudge cannot reach it");
    expect(lost.code).toBe(found.code);
  });
});
