/**
 * The units' PATH (specs/skills/opsbot-core.md, *The units' PATH*): the rendered PATH is
 * host.path_prepend then the bot user's login PATH, and `infra install` checks every command
 * the units need before writing. The hosts here are fake homes read by a real `bash -l`.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { validateSettings } from "../src/opsbot-core/settings";
import { judgeNeeds, pathDelta, resolveOn, scriptNeeds } from "../src/opsbot-core/unitpath";
import { BASE_SETTINGS, REPO, cli, makeBot, makeExecutable, setSettings, type Bot } from "./helpers";

let bot: Bot;
afterEach(() => bot?.cleanup());

const GUARD = "case $- in\n    *i*) ;;\n      *) return;;\nesac\n";
/** Debian's ~/.profile, short: bash sources ~/.bashrc, then ~/.local/bin goes on PATH. */
const PROFILE = 'if [ -n "$BASH_VERSION" ] && [ -f "$HOME/.bashrc" ]; then . "$HOME/.bashrc"; fi\nif [ -d "$HOME/.local/bin" ]; then PATH="$HOME/.local/bin:$PATH"; fi\n';

/** The PATH block the host bootstrap writes at the top of ~/.bashrc, read from the script. */
function bootstrapBlock(): string {
  const sh = readFileSync(join(REPO, "skills", "opsbot-host", "scripts", "bootstrap.sh"), "utf8");
  const v = (k: string) => sh.match(new RegExp(`^${k}='(.*)'$`, "m"))![1]!;
  return `${v("BEGIN")}\n${v("LINE")}\n${v("END")}\n\n`;
}

interface Host {
  home: string;
  shims: string;
  local: string;
}

/**
 * A fake home for the bot user: node and slack-axi under a version manager's shims, herdr in
 * ~/.local/bin, and the login shell pointed at it (a real bash, run as `infra install` runs it).
 * `bashrc` is "hand" (the shims exported below the interactive guard, where installers append
 * them) or "bootstrapped" (the host bootstrap's block on top).
 */
function makeHost(b: Bot, bashrc: "hand" | "bootstrapped"): Host {
  const home = join(b.home, "botuser");
  const shims = join(home, ".asdf", "shims");
  const local = join(home, ".local", "bin");
  mkdirSync(shims, { recursive: true });
  mkdirSync(local, { recursive: true });
  for (const t of ["node", "slack-axi"]) makeExecutable(join(shims, t), "#!/bin/sh\nexit 0\n");
  makeExecutable(join(local, "herdr"), "#!/bin/sh\nexit 0\n");
  writeFileSync(join(home, ".profile"), PROFILE);
  const shimLine = 'export PATH="$HOME/.asdf/shims:$PATH"\n';
  writeFileSync(
    join(home, ".bashrc"),
    bashrc === "hand" ? `# ~/.bashrc\n${GUARD}alias ll='ls -l'\n# asdf\n${shimLine}` : `${bootstrapBlock()}# ~/.bashrc\n${GUARD}alias ll='ls -l'\n`,
  );
  const login = join(b.home, "login-shell");
  makeExecutable(login, `#!/bin/sh\nexec env -i HOME="${home}" USER=bot LOGNAME=bot SHELL=/bin/bash PATH=/usr/local/bin:/usr/bin:/bin /bin/bash "$@"\n`);
  b.env.OPSBOT_LOGIN_SHELL = login;
  // a listener the units run: node by its shebang, slack-axi by its requires: line
  const mon = join(b.root, "opsbot.d", "monitor.d");
  mkdirSync(mon, { recursive: true });
  makeExecutable(join(mon, "10-listener"), "#!/usr/bin/env node\n// requires: slack-axi\nsetInterval(() => {}, 1000);\n");
  return { home, shims, local };
}

function fakeSystemctl(b: Bot): void {
  const bin = join(b.home, "systemctl");
  makeExecutable(bin, `#!/usr/bin/env bash\n[ "$2" = is-active ] && echo active\nexit 0\n`);
  b.env.OPSBOT_SYSTEMCTL = bin;
}

const unitDir = (b: Bot) => join(b.env.XDG_CONFIG_HOME!, "systemd", "user");
const unitPath = (b: Bot, f: string) => readFileSync(join(unitDir(b), f), "utf8").match(/^Environment=PATH=(.*)$/m)![1]!;
const snapshot = (b: Bot) => Object.fromEntries(readdirSync(unitDir(b)).sort().map((f) => [f, readFileSync(join(unitDir(b), f), "utf8")]));

/** The operator's interactive shell as the bot user: the shims are on it. */
const interactive = (h: Host) => ({ PATH: `${h.shims}:${h.local}:/usr/bin:/bin` });
/** A shell without the shims: `sudo -u bot` without -i, a cron job, an agent's tool. */
const bare = { PATH: "/usr/bin:/bin" };

describe("the units' PATH on a host set up by hand (#206)", () => {
  test("the login PATH lacks the shims below the guard; install refuses instead of writing it", () => {
    bot = makeBot({ points: ["heartbeat.d", "escalate.d"] });
    fakeSystemctl(bot);
    const h = makeHost(bot, "hand");

    const dry = cli(bot, ["infra", "install", "--dry-run"], { env: interactive(h) });
    // the render the old rule wrote: the bot user's login PATH, which has no shims
    const rendered = dry.out.match(/^path: "?([^"\n]*)/m)![1]!;
    expect(rendered.startsWith(`${h.local}:`)).toBe(true);
    expect(rendered).not.toContain(h.shims);
    expect(dry.out).not.toContain(`Environment=PATH=${h.shims}`);
    // the new check names what it would lose, where it is now, and the fix
    expect(dry.code).toBe(1);
    expect(dry.out).toContain("would refuse");
    expect(dry.out).toContain(`lost: node (monitor.d/10-listener, opsbot-core): this shell has ${h.shims}/node`);
    expect(dry.out).toContain("lost: slack-axi (monitor.d/10-listener): this shell has");
    expect(dry.out).toContain(`add ${h.shims} to host.path_prepend`);
    expect(dry.out).toContain("above its interactive guard");

    const r = cli(bot, ["infra", "install"], { env: interactive(h) });
    expect(r.code).toBe(1);
    expect(r.out).toContain("PATH_LOSS");
    expect(r.out).toContain("not installed");
    expect(existsSync(unitDir(bot))).toBe(false);
  });

  test("units that work, an upgrade to this kit: status does not recommend the install, and install leaves them alone", () => {
    bot = makeBot({ points: ["heartbeat.d", "escalate.d"] });
    fakeSystemctl(bot);
    const h = makeHost(bot, "hand");
    // units written by an older kit from a shell that had the shims: they run fine
    setSettings(bot, { host: { path_prepend: [h.shims] } });
    expect(cli(bot, ["infra", "install"], { env: interactive(h) }).code).toBe(0);
    setSettings(bot, { host: {} });
    const before = snapshot(bot);
    expect(unitPath(bot, "opsbot-testbot-monitor-10-listener.service").startsWith(`${h.shims}:`)).toBe(true);

    // run from a shell without the shims: the installed units alone show what would be lost
    const st = cli(bot, ["infra", "status"], { env: bare });
    expect(st.code).toBe(0);
    expect(st.out).toContain(`opsbot-testbot-monitor-10-listener.service,path-differs,active,"-${h.shims}"`);
    expect(st.out).toContain("3 of 5 units differ from the render, but `infra install` would refuse: it would lose node, slack-axi");
    expect(st.out).not.toContain("Run `");
    expect(st.out).toContain("path_prepend");
    expect(st.out).toMatch(/lost: node .*the installed opsbot-testbot-/);

    const r = cli(bot, ["infra", "install"], { env: bare });
    expect(r.code).toBe(1);
    expect(r.out).toContain("PATH_LOSS");
    expect(snapshot(bot)).toEqual(before);
  });

  test("host.path_prepend fixes it without touching the shell files", () => {
    bot = makeBot({ points: ["heartbeat.d", "escalate.d"] });
    fakeSystemctl(bot);
    const h = makeHost(bot, "hand");
    setSettings(bot, { host: { path_prepend: [h.shims] } });
    const r = cli(bot, ["infra", "install"], { env: interactive(h) });
    expect(r.code).toBe(0);
    expect(unitPath(bot, "opsbot-testbot-watchdog.service").startsWith(`${h.shims}:${h.local}:`)).toBe(true);
    const st = cli(bot, ["infra", "status"], { env: interactive(h) });
    expect(st.out).toContain("all 5 units current");
    expect(st.out).toMatch(/commands: all \d+ commands the units need resolve on the rendered PATH/);
    // from a shell without the shims, node is the system one there: a change the render makes, not a loss
    const bareSt = cli(bot, ["infra", "status"], { env: bare });
    expect(bareSt.out).toContain("all 5 units current");
    expect(bareSt.out).not.toContain("lost:");
  });
});

describe("the units' PATH on a bootstrapped host", () => {
  test("the bootstrap's block is above the guard: install writes the shims and everything resolves", () => {
    bot = makeBot({ points: ["heartbeat.d", "escalate.d"] });
    fakeSystemctl(bot);
    const h = makeHost(bot, "bootstrapped");
    const r = cli(bot, ["infra", "install"], { env: bare });
    expect(r.code).toBe(0);
    const p = unitPath(bot, "opsbot-testbot-monitor-10-listener.service");
    expect(p.split(":").slice(0, 2)).toEqual([h.local, h.shims]);
    const st = cli(bot, ["infra", "status"], { env: interactive(h) });
    expect(st.out).toContain("all 5 units current");
    expect(st.out).toMatch(/commands: all \d+ commands the units need resolve/);
  });

  test("an upgrade over units with an older PATH: status names what install adds and drops, and recommends it", () => {
    bot = makeBot({ points: ["heartbeat.d", "escalate.d"] });
    fakeSystemctl(bot);
    const h = makeHost(bot, "bootstrapped");
    expect(cli(bot, ["infra", "install"], { env: bare }).code).toBe(0);
    // as an older kit wrote it: the invoking shell's PATH, with a directory of someone else's
    const f = join(unitDir(bot), "opsbot-testbot-watchdog.service");
    const old = `/home/someone-else/bin:${h.shims}:/usr/bin:/bin`;
    writeFileSync(f, readFileSync(f, "utf8").replace(/^Environment=PATH=.*$/m, `Environment=PATH=${old}`));
    const st = cli(bot, ["infra", "status"], { env: bare });
    const row = st.out.split("\n").find((l) => l.includes("opsbot-testbot-watchdog.service,path-differs,"))!;
    expect(row).toContain(`+${h.local} `);
    expect(row).toContain("-/home/someone-else/bin");
    expect(row).not.toContain(`-${h.shims}`);
    expect(st.out).toContain("1 of 5 units need `infra install`");
    expect(cli(bot, ["infra", "install"], { env: bare }).code).toBe(0);
    expect(cli(bot, ["infra", "status"], { env: bare }).out).toContain("all 5 units current");
  });
});

describe("the check's parts", () => {
  test("a shebang's interpreter and requires: lines are a script's needs; a binary has none", () => {
    bot = makeBot();
    const d = join(bot.home, "s");
    mkdirSync(d);
    makeExecutable(join(d, "a"), "#!/usr/bin/env node\n// requires: gh, jq\n// requires: slack-axi (a trailing remark is not a command)\n");
    makeExecutable(join(d, "b"), "#!/usr/bin/env -S -u BASH_ENV -u ENV bash\n# requires: git\n");
    makeExecutable(join(d, "c"), "#!/bin/sh\necho hi\n");
    writeFileSync(join(d, "d"), "\x7fELF binary");
    expect(scriptNeeds(join(d, "a"))).toEqual(["/usr/bin/env", "node", "gh", "jq", "slack-axi"]);
    expect(scriptNeeds(join(d, "b"))).toEqual(["/usr/bin/env", "bash", "git"]);
    expect(scriptNeeds(join(d, "c"))).toEqual(["/bin/sh"]);
    expect(scriptNeeds(join(d, "d"))).toEqual([]);
  });

  test("lost, changed and missing: a dropped directory loses; a gained one in front only shadows", () => {
    bot = makeBot();
    const mk = (dir: string, ...names: string[]) => {
      mkdirSync(join(bot.home, dir), { recursive: true });
      for (const n of names) makeExecutable(join(bot.home, dir, n), "#!/bin/sh\n");
      return join(bot.home, dir);
    };
    const shims = mk("shims", "node");
    const sys = mk("sys", "node");
    const fresh = mk("fresh", "node");
    const needs = [{ command: "node", by: ["x"] }, { command: "nowhere", by: ["y"] }];
    // the shims dir dropped: node falls through to the system one
    const a = judgeNeeds(needs, `${sys}`, [{ label: "the installed u", path: `${shims}:${sys}` }]);
    expect(a.map((v) => v.state)).toEqual(["lost", "missing"]);
    expect(a[0]!.rendered).toBe(join(sys, "node"));
    // a directory gained in front: a change, not a loss
    const b = judgeNeeds(needs, `${fresh}:${sys}`, [{ label: "the installed u", path: sys }]);
    expect(b[0]!.state).toBe("changed");
    // the same directories in another order, nothing shadowed: ok
    expect(judgeNeeds([needs[0]!], `${sys}:${fresh}`, [{ label: "this shell", path: `${sys}` }])[0]!.state).toBe("ok");
    // the same file through another directory (/bin -> usr/bin on a merged /usr): not a loss
    symlinkSync(sys, join(bot.home, "sys-link"));
    expect(judgeNeeds([needs[0]!], sys, [{ label: "the installed u", path: join(bot.home, "sys-link") }])[0]!.state).toBe("ok");
    expect(resolveOn("node", `relative:${sys}`)).toBe(join(sys, "node"));
    expect(pathDelta(`${shims}:${sys}`, `${fresh}:${sys}`)).toEqual({ gained: [fresh], lost: [shims] });
  });

  test("settings validate checks host.path_prepend", () => {
    const base = BASE_SETTINGS;
    expect(validateSettings({ ...base, host: { path_prepend: ["/opt/tools/bin", "~/.asdf/shims"] } })).toEqual([]);
    expect(validateSettings({ ...base, host: { path_prepend: "/opt/bin" } }).join("\n")).toContain("must be a list");
    for (const bad of ["relative/bin", "/a:/b", "/a b", "$HOME/bin", "/x%h", 3]) {
      expect(validateSettings({ ...base, host: { path_prepend: [bad] } }).join("\n")).toContain("host.path_prepend");
    }
  });
});
