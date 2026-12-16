/**
 * The units' PATH (specs/skills/opsbot-core.md, *The units' PATH*): the rendered PATH is
 * host.path_prepend then the bot user's login PATH, and `infra install` checks every command
 * the units need before writing. The hosts here are fake homes read by a real `bash -l`.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { validateSettings } from "../src/opsbot-core/settings";
import { judgeNeeds, lossFixes, pathDelta, prependWarnings, resolveOn, scriptNeeds, shimFor } from "../src/opsbot-core/unitpath";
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
    // node: lost where the host has no system node, else a loud downgrade to it (never a refusal)
    expect(dry.out).toMatch(new RegExp(`lost: node \\(monitor.d/10-listener, opsbot-core\\): this shell has ${h.shims}/node|DOWNGRADE node`));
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
    expect(st.out).toMatch(/3 of 5 units differ from the render, but `infra install` would refuse: it would lose (node, )?slack-axi/);
    expect(st.out).not.toContain("Run `");
    expect(st.out).toContain("path_prepend");
    expect(st.out).toMatch(/lost: slack-axi .*the installed opsbot-testbot-/);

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

/**
 * A home the host bootstrap really ran in: Debian's skeleton ~/.bashrc and ~/.profile, then the
 * real bootstrap.sh with stand-ins for what it would download (asdf in ~/.local/bin, the rest as
 * asdf shims), so step 1, the only one that writes a shell file, runs as it does on a host. Then
 * what asdf 0.16+ and asdf-nodejs leave: node and a global npm tool in the versioned install,
 * their shims, and the plugin's own shims directory.
 */
const NODE_V = "22.12.0";
function bootstrappedByScript(b: Bot): Host & { installs: string; plugin: string; out: string } {
  const home = join(b.home, "botuser");
  const shims = join(home, ".asdf", "shims");
  const local = join(home, ".local", "bin");
  const installs = join(home, ".asdf", "installs", "nodejs", NODE_V, "bin");
  const plugin = join(home, ".asdf", "plugins", "nodejs", "shims");
  for (const d of [shims, local, installs, plugin, join(home, ".claude")]) mkdirSync(d, { recursive: true });
  writeFileSync(join(home, ".profile"), PROFILE);
  writeFileSync(join(home, ".bashrc"), `# ~/.bashrc: executed by bash(1) for non-login shells.\n${GUARD}alias ll='ls -l'\n`);
  // what each install step would have left, so every probe passes and nothing is fetched
  makeExecutable(join(local, "asdf"), "#!/bin/sh\necho 'asdf version v0.20.0'\n");
  makeExecutable(join(shims, "node"), `#!/bin/sh\n[ "$1" = --version ] && echo v${NODE_V}\nexit 0\n`);
  for (const t of ["gh", "claude", "agent-recall-axi"]) makeExecutable(join(shims, t), `#!/bin/sh\necho '${t} 1.0.0'\n`);
  writeFileSync(join(home, ".claude", "settings.json"), JSON.stringify({ cleanupPeriodDays: 36500, hooks: { SessionStart: [{ hooks: [{ command: "agent-recall-axi hook" }] }] } }));
  const cwd = join(b.home, "empty");
  mkdirSync(cwd);
  const sh = join(REPO, "skills", "opsbot-host", "scripts", "bootstrap.sh");
  const r = spawnSync("/bin/bash", [sh, "--tools", "none", "--no-herdr"], {
    cwd, encoding: "utf8", env: { HOME: home, USER: "bot", LOGNAME: "bot", PATH: "/usr/bin:/bin" },
  });
  if (r.status !== 0) throw new Error(`bootstrap.sh exited ${r.status}: ${r.stdout}${r.stderr}`);
  // after it: asdf installed node and slack-axi; the shims dispatch to the versioned install
  for (const t of ["node", "slack-axi"]) makeExecutable(join(installs, t), "#!/bin/sh\nexit 0\n");
  makeExecutable(join(shims, "slack-axi"), "#!/bin/sh\nexec asdf exec slack-axi \"$@\"\n");
  makeExecutable(join(plugin, "npm"), "#!/bin/sh\nexit 0\n");
  makeExecutable(join(local, "herdr"), "#!/bin/sh\nexit 0\n");
  const login = join(b.home, "login-shell");
  makeExecutable(login, `#!/bin/sh\nexec env -i HOME="${home}" USER=bot LOGNAME=bot SHELL=/bin/bash PATH=/usr/local/bin:/usr/bin:/bin /bin/bash "$@"\n`);
  b.env.OPSBOT_LOGIN_SHELL = login;
  const mon = join(b.root, "opsbot.d", "monitor.d");
  mkdirSync(mon, { recursive: true });
  makeExecutable(join(mon, "10-listener"), "#!/usr/bin/env node\n// requires: slack-axi\nsetInterval(() => {}, 1000);\n");
  return { home, shims, local, installs, plugin, out: r.stdout };
}

/** The PATH of a process asdf ran through a shim (the core runs under node, so this is its own):
 * asdf exec puts the plugin's shims and the versioned install in front of the caller's PATH. */
const underAsdf = (h: Host & { installs: string; plugin: string }) => ({ PATH: `${h.plugin}:${h.installs}:${h.local}:${h.shims}:/usr/bin:/bin` });

describe("a host the bootstrap just set up, checked by a core that runs under asdf's node", () => {
  test("bootstrap writes the shims above the guard, in ~/.bashrc only; the login PATH has them", () => {
    bot = makeBot({ points: ["heartbeat.d", "escalate.d"] });
    const h = bootstrappedByScript(bot);
    expect(h.out).toContain("added  PATH");
    const rc = readFileSync(join(h.home, ".bashrc"), "utf8");
    expect(rc.indexOf("opsbot-host: tools on PATH")).toBeLessThan(rc.indexOf("case $-"));
    expect(readFileSync(join(h.home, ".profile"), "utf8")).toBe(PROFILE);
    expect(existsSync(join(h.home, ".config", "environment.d"))).toBe(false);
    const login = spawnSync(bot.env.OPSBOT_LOGIN_SHELL!, ["-lc", 'printf %s "$PATH"'], { encoding: "utf8" }).stdout;
    expect(login.split(":")).toContain(h.shims);
    expect(login).not.toContain("installs");
  });

  test("install passes with no host.path_prepend: the versioned install on the core's own PATH is the shim's tool, not a loss", () => {
    bot = makeBot({ points: ["heartbeat.d", "escalate.d"] });
    fakeSystemctl(bot);
    const h = bootstrappedByScript(bot);
    const dry = cli(bot, ["infra", "install", "--dry-run"], { env: underAsdf(h) });
    expect(dry.code).toBe(0);
    expect(dry.out).not.toContain("would refuse");
    // a note, not a refusal: the shim in place of the versioned install the core's PATH had
    expect(dry.out).toContain(`changed: node (monitor.d/10-listener, opsbot-core): now ${h.shims}/node, was ${h.installs}/node (this shell)`);
    expect(dry.out).not.toContain("DOWNGRADE");
    const r = cli(bot, ["infra", "install"], { env: underAsdf(h) });
    expect(r.code).toBe(0);
    const p = unitPath(bot, "opsbot-testbot-monitor-10-listener.service");
    expect(p.split(":")).toContain(h.shims);
    expect(p).not.toContain("installs");
    const st = cli(bot, ["infra", "status"], { env: underAsdf(h) });
    expect(st.out).toContain("all 5 units current");
    expect(st.out).not.toContain("warnings");
  });

  test("the safety stays: the shims below the guard still refuse, and the fix names ~/.asdf/shims, never the versioned directory", () => {
    bot = makeBot({ points: ["heartbeat.d", "escalate.d"] });
    fakeSystemctl(bot);
    const h = bootstrappedByScript(bot);
    // the bootstrap's block taken out, the shims line appended below the guard, as by hand
    const rc = readFileSync(join(h.home, ".bashrc"), "utf8");
    writeFileSync(join(h.home, ".bashrc"), `${rc.slice(rc.indexOf("# ~/.bashrc"))}export PATH="$HOME/.asdf/shims:$PATH"\n`);
    const r = cli(bot, ["infra", "install"], { env: underAsdf(h) });
    expect(r.code).toBe(1);
    expect(r.out).toContain("PATH_LOSS");
    expect(r.out).toContain("through a version manager");
    const help = r.out.slice(r.out.indexOf("help"));
    expect(help).toContain(`add ${h.shims} to host.path_prepend`);
    expect(help).not.toContain("installs");
    expect(existsSync(unitDir(bot))).toBe(false);
  });

  test("host.path_prepend has the shims and this shell has the versioned directory: install passes, with a note, never a refusal", () => {
    bot = makeBot({ points: ["heartbeat.d", "escalate.d"] });
    fakeSystemctl(bot);
    const h = bootstrappedByScript(bot);
    const rc = readFileSync(join(h.home, ".bashrc"), "utf8");
    writeFileSync(join(h.home, ".bashrc"), `${rc.slice(rc.indexOf("# ~/.bashrc"))}export PATH="$HOME/.asdf/shims:$PATH"\n`);
    setSettings(bot, { host: { path_prepend: [h.shims] } });
    // a shell with the versioned directory first (asdf's plugin shims, or a direnv-style export)
    const shell = { PATH: `${h.installs}:${h.local}:/usr/bin:/bin` };
    const dry = cli(bot, ["infra", "install", "--dry-run"], { env: shell });
    expect(dry.code).toBe(0);
    expect(dry.out).not.toContain("would refuse");
    expect(dry.out).toContain(`changed: node (monitor.d/10-listener, opsbot-core): now ${h.shims}/node, was ${h.installs}/node (this shell)`);
    expect(dry.out).not.toContain("help");
    expect(cli(bot, ["infra", "install"], { env: shell }).code).toBe(0);
    expect(unitPath(bot, "opsbot-testbot-monitor-10-listener.service").startsWith(`${h.shims}:`)).toBe(true);
  });

  test("a system copy in place of a managed install: no refusal, a loud DOWNGRADE in the dry run and in status", () => {
    bot = makeBot({ points: ["heartbeat.d", "escalate.d"] });
    fakeSystemctl(bot);
    const h = bootstrappedByScript(bot);
    const sys = join(bot.home, "opt-tools");
    mkdirSync(sys);
    for (const t of ["node", "slack-axi"]) makeExecutable(join(sys, t), "#!/bin/sh\nexit 0\n");
    const rc = readFileSync(join(h.home, ".bashrc"), "utf8");
    // no shims for the units: only a system directory, appended above the guard
    writeFileSync(join(h.home, ".bashrc"), `export PATH="$PATH:${sys}"\n${rc.slice(rc.indexOf("# ~/.bashrc"))}`);
    const dry = cli(bot, ["infra", "install", "--dry-run"], { env: underAsdf(h) });
    expect(dry.code).toBe(0);
    expect(dry.out).toContain("DOWNGRADE slack-axi");
    expect(dry.out).toContain("WARNING: a system copy in place of a managed install");
    expect(dry.out).toContain(`put ${h.shims} on the units' PATH`);
    expect(dry.out.slice(dry.out.indexOf("warnings"))).not.toMatch(/put [^ ]*installs/);
    expect(cli(bot, ["infra", "install"], { env: underAsdf(h) }).code).toBe(0);
    const st = cli(bot, ["infra", "status"], { env: underAsdf(h) });
    expect(st.code).toBe(0);
    expect(st.out).toContain("DOWNGRADE slack-axi");
  });

  test("a tool in the versioned install with no shim: lost, and the fix is a reshim", () => {
    bot = makeBot({ points: ["heartbeat.d", "escalate.d"] });
    fakeSystemctl(bot);
    const h = bootstrappedByScript(bot);
    makeExecutable(join(h.installs, "gws-axi"), "#!/bin/sh\nexit 0\n");
    makeExecutable(join(bot.root, "opsbot.d", "monitor.d", "20-mail"), "#!/usr/bin/env node\n// requires: gws-axi\n");
    const r = cli(bot, ["infra", "install", "--dry-run"], { env: underAsdf(h) });
    expect(r.code).toBe(1);
    expect(r.out).toContain(`${h.shims}/gws-axi does not exist; run`);
    expect(r.out).toContain("asdf reshim");
    expect(r.out.slice(r.out.indexOf("help"))).not.toContain("installs");
  });

  test("a versioned install directory in host.path_prepend: settings validate and infra status warn and name the shims; neither refuses", () => {
    bot = makeBot({ points: ["heartbeat.d", "escalate.d"] });
    fakeSystemctl(bot);
    const h = bootstrappedByScript(bot);
    setSettings(bot, { host: { path_prepend: [h.installs] } });
    expect(cli(bot, ["infra", "install"], { env: underAsdf(h) }).code).toBe(0);
    const st = cli(bot, ["infra", "status"], { env: underAsdf(h) });
    expect(st.code).toBe(0);
    expect(st.out).toContain(`host.path_prepend has ${h.installs}, a version manager's versioned install directory`);
    expect(st.out).toContain(`Put ${join(h.home, ".asdf")}/shims there in its place`);
    const v = cli(bot, ["settings", "validate"], { env: underAsdf(h) });
    expect(v.out).toContain("warnings");
    expect(v.out).toContain(`host.path_prepend has ${h.installs}`);
    // a warning, never a problem (this test's PATH has no gitsheets-axi, which is one)
    expect(v.out.split("warnings")[0]).not.toContain("path_prepend");
  });
});

describe("the check's parts", () => {
  test("a version manager's versioned install stands for its shim; a versioned prepend entry is named", () => {
    bot = makeBot();
    const data = join(bot.home, ".asdf");
    const shims = join(data, "shims");
    const inst = join(data, "installs", "nodejs", "22.1.0", "bin");
    mkdirSync(shims, { recursive: true });
    mkdirSync(inst, { recursive: true });
    makeExecutable(join(shims, "node"), "#!/bin/sh\n");
    makeExecutable(join(inst, "node"), "#!/bin/sh\n");
    makeExecutable(join(inst, "npm"), "#!/bin/sh\n");
    expect(shimFor(join(inst, "node"))).toEqual({ shims, shim: join(shims, "node"), present: true });
    expect(shimFor(join(inst, "npm"))).toEqual({ shims, shim: join(shims, "npm"), present: false });
    expect(shimFor("/usr/bin/node")).toBeNull();
    const need = [{ command: "node", by: ["x"] }];
    const viaShim = judgeNeeds(need, `${shims}:/usr/bin`, [{ label: "this shell", path: `${inst}:/usr/bin` }]);
    expect(viaShim[0]).toMatchObject({ state: "changed", rendered: join(shims, "node"), shims });
    expect(viaShim[0]).not.toHaveProperty("downgrade");
    const lost = judgeNeeds(need, join(bot.home, "nothing-here"), [{ label: "this shell", path: `${inst}:/usr/bin` }]);
    expect(lost[0]).toMatchObject({ state: "lost", shims });
    expect(lossFixes(lost, "/nowhere").join("\n")).toContain(`add ${shims} to host.path_prepend`);
    expect(lossFixes(lost, "/nowhere").join("\n")).not.toContain("installs");
    expect(prependWarnings(["~/.asdf/installs/nodejs/22.1.0/bin", "~/.asdf/shims", "/opt/tools/bin"], "/nowhere")).toEqual([
      expect.stringContaining("Put ~/.asdf/shims there in its place"),
    ]);
    expect(prependWarnings(["~/.local/share/mise/installs/node/22/bin"], "/nowhere")[0]).toContain("~/.local/share/mise/shims");
  });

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
    // the shims dir dropped: node falls through to the system one: a loud downgrade, not a loss
    const a = judgeNeeds(needs, `${sys}`, [{ label: "the installed u", path: `${shims}:${sys}` }]);
    expect(a.map((v) => v.state)).toEqual(["changed", "missing"]);
    expect(a[0]).toMatchObject({ rendered: join(sys, "node"), downgrade: true });
    // dropped with nothing behind it: lost, the one state that refuses
    expect(judgeNeeds(needs, fresh.replace("fresh", "empty"), [{ label: "the installed u", path: shims }])[0]!.state).toBe("lost");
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
