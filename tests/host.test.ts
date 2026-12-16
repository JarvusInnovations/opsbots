import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { bashrcState, renderUnits, unitCore, type HostConfig } from "../src/opsbot-host/host";
import { withRetention } from "../src/opsbot-host/commands/sessions";
import { withBashrcBlock } from "../src/opsbot-host/commands/browser";
import { bashrcBlock } from "../src/opsbot-host/host";

const ENTRY = resolve(import.meta.dir, "..", "src", "opsbot-host", "bin.ts");
let dirs: string[] = [];
afterEach(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); dirs = []; });

function bot(settings: Record<string, unknown> = { name: "testbot" }) {
  const h = mkdtempSync(join(tmpdir(), "opsbot-host-test-"));
  dirs.push(h);
  const root = join(h, "repo");
  mkdirSync(root);
  spawnSync("git", ["init", "-q"], { cwd: root });
  writeFileSync(join(root, "opsbot.json"), JSON.stringify(settings));
  return { home: h, root };
}

function host(b: { home: string; root: string }, args: string[], env: Record<string, string> = {}) {
  const r = spawnSync(process.execPath, [ENTRY, ...args], {
    cwd: b.root, encoding: "utf8",
    env: { ...process.env, HOME: b.home, OPSBOT_HOST_UID: "30034", OPSBOT_HOST_TAILNET_IP: "100.64.0.9", ...env },
  });
  return { code: r.status ?? -1, out: r.stdout };
}

const H: HostConfig = { bot: "testbot", uid: 30034, display: 134, vncPort: 5934, bridgePort: 9334, resolution: "1920x1080x24",
  source: { display: "derived", vnc_port: "derived", bridge_port: "derived", resolution: "derived" }, root: null };

describe("rendering", () => {
  test("units carry the display, the tailnet bind and the port; never every interface", () => {
    const u = renderUnits(H, "100.64.0.9");
    expect(u.xvfb).toContain("ExecStart=/usr/bin/Xvfb :134 -screen 0 1920x1080x24");
    expect(u.openbox).toContain("Environment=DISPLAY=:134");
    expect(u.x11vnc).toContain("-listen 100.64.0.9 -rfbport 5934");
    expect(u.x11vnc).not.toContain("0.0.0.0");
  });

  test("unit comparison ignores comments and Description, not behavior", () => {
    const u = renderUnits(H, "100.64.0.9").xvfb;
    expect(unitCore(u.replace("for testbot", "for TestBot"))).toBe(unitCore(u));
    expect(unitCore(u.replaceAll(":134", ":135"))).not.toBe(unitCore(u));
  });

  test("the .bashrc block goes above the interactive guard, and rewriting it is idempotent", () => {
    const rc = "# ~/.bashrc\ncase $- in\n    *i*) ;;\n      *) return;;\nesac\nexport CHROME_DEVTOOLS_AXI_PORT=9999\n";
    expect(bashrcState(rc, "CHROME_DEVTOOLS_AXI_PORT")).toEqual({ value: "9999", beforeGuard: false });
    const block = bashrcBlock({ DISPLAY: ":134", CHROME_DEVTOOLS_AXI_PORT: "9334" });
    const once = withBashrcBlock(rc, block);
    expect(withBashrcBlock(once, block)).toBe(once);
    expect(bashrcState(once, "CHROME_DEVTOOLS_AXI_PORT")).toEqual({ value: "9334", beforeGuard: true });
  });

  test("retention is merged into the user settings with every other key kept; bad JSON is refused", () => {
    const { next, current } = withRetention(JSON.stringify({ model: "fable", permissions: { defaultMode: "auto" } }));
    expect(current).toBeUndefined();
    expect(JSON.parse(next)).toEqual({ model: "fable", permissions: { defaultMode: "auto" }, cleanupPeriodDays: 36500 });
    expect(() => withRetention("{ not json")).toThrow();
  });
});

describe("the CLI", () => {
  test("numbers derive from the uid, and opsbot.json `host` pins them", () => {
    const b = bot();
    expect(host(b, ["desktop", "install", "--dry-run"]).out).toContain("would set up :134 with VNC on 100.64.0.9:5934");
    const p = bot({ name: "testbot", host: { display: 101, vnc_port: 5902, bridge_port: 9226 } });
    expect(host(p, ["desktop", "install", "--dry-run"]).out).toContain("would set up :101 with VNC on 100.64.0.9:5902");
  });

  test("desktop install --dry-run prints every file and command and writes nothing", () => {
    const b = bot();
    const r = host(b, ["desktop", "install", "--dry-run"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("xvfb.service");
    expect(r.out).toContain("x11vnc.service");
    expect(r.out).toContain("vnc-password");
    expect(r.out).toContain("systemctl --user enable --now xvfb.service openbox.service x11vnc.service");
    expect(existsSync(join(b.home, ".config", "systemd"))).toBe(false);
  });

  test("desktop install refuses without a tailnet address", () => {
    const r = host(bot(), ["desktop", "install", "--dry-run"], { OPSBOT_HOST_TAILNET_IP: "none" });
    expect(r.code).toBe(2);
    expect(r.out).toContain("VNC binds to the tailnet only");
  });

  test("sessions keep sets retention once, then reports it kept", () => {
    const b = bot();
    mkdirSync(join(b.home, ".claude"));
    writeFileSync(join(b.home, ".claude", "settings.json"), JSON.stringify({ theme: "dark" }));
    expect(host(b, ["sessions", "keep", "--dry-run"]).out).toContain("would set cleanupPeriodDays");
    expect(JSON.parse(readFileSync(join(b.home, ".claude", "settings.json"), "utf8"))).toEqual({ theme: "dark" });
    expect(host(b, ["sessions", "keep"]).out).toContain("session logs are no longer pruned");
    expect(JSON.parse(readFileSync(join(b.home, ".claude", "settings.json"), "utf8"))).toEqual({ theme: "dark", cleanupPeriodDays: 36500 });
    expect(host(b, ["sessions", "keep"]).out).toContain("already 36500");
  });

  test("an unknown flag fails loud", () => {
    const r = host(bot(), ["desktop", "install", "--dryrun"]);
    expect(r.code).toBe(2);
  });
});

describe("bootstrap", () => {
  const SCRIPT = resolve(import.meta.dir, "..", "skills", "opsbot-host", "scripts", "bootstrap.sh");
  const fresh = (args: string[], cwd?: string) => {
    const h = mkdtempSync(join(tmpdir(), "opsbot-host-fresh-"));
    dirs.push(h);
    const r = spawnSync("bash", [SCRIPT, ...args], { cwd: cwd ?? h, encoding: "utf8", env: { HOME: h, PATH: "/usr/bin:/bin" } });
    return { code: r.status ?? -1, out: r.stdout, err: r.stderr, home: h };
  };

  test("--dry-run on an empty home lists every piece with its commands and writes nothing", () => {
    const r = fresh(["--dry-run"]);
    expect(r.code).toBe(0);
    for (const piece of ["PATH", "asdf", "node", "gh-axi", "agent-recall-axi", "chrome-devtools-axi", "recall-hook", "claude", "keep-sessions", "herdr", "herdr-skill"]) expect(r.out).toMatch(new RegExp(`^would  ${piece} `, "m"));
    expect(r.out).toContain("nothing changed");
    expect(existsSync(join(r.home, ".bashrc"))).toBe(false);
    // a probed tool may write its own state under the home (gh does on some hosts); the script's own targets stay absent
    expect(existsSync(join(r.home, ".local", "bin"))).toBe(false);
    expect(existsSync(join(r.home, ".asdf"))).toBe(false);
  });

  test("--tools replaces the default set, none drops it, --no-herdr skips herdr, --node pins the version", () => {
    const r = fresh(["--dry-run", "--tools", "gh-axi,npm-axi", "--no-herdr", "--node", "22.1.0"]);
    expect(r.out).toMatch(/^would  npm-axi /m);
    expect(r.out).not.toContain("slack-axi");
    expect(r.out).not.toMatch(/^would  herdr /m);
    expect(r.out).not.toContain("herdr-skill");
    expect(r.out).toContain("v=22.1.0");
    const none = fresh(["--dry-run", "--tools", "none"]).out;
    expect(none.match(/npm install -g \S+/g)).toEqual(["npm install -g agent-recall-axi"]);
  });

  test("agent-recall-axi and its hook are installed whatever --tools says: it is required", () => {
    for (const tools of [["--tools", "none"], ["--tools", "gh-axi"], ["--tools", "gh-axi agent-recall-axi"], []]) {
      const r = fresh(["--dry-run", ...tools, "--no-herdr"]);
      expect(r.code).toBe(0);
      expect(r.out.match(/^would  agent-recall-axi /gm)?.length).toBe(1);
      expect(r.out).toMatch(/^would  recall-hook +agent-recall-axi setup hooks --scope user --agent claude/m);
    }
  });

  test("the repo's pinned node is used, and missing skills from skills-lock.json are named", () => {
    const b = bot();
    writeFileSync(join(b.root, ".tool-versions"), "nodejs 22.9.0\n");
    writeFileSync(join(b.root, "skills-lock.json"), JSON.stringify({ version: 1, skills: { "opsbot-core": { source: "x" } } }, null, 2));
    const r = fresh(["--dry-run"], b.root);
    expect(r.out).toContain("v=22.9.0");
    expect(r.out).toMatch(/^would  skills .*opsbot-core/m);
  });

  test("an unknown flag and a tool name that is not a package name are refused before anything runs", () => {
    expect(fresh(["--dry-runn"]).code).toBe(2);
    const bad = fresh(["--dry-run", "--tools", "gh-axi; rm -rf ~"]);
    expect(bad.code).toBe(2);
    expect(bad.err).toContain("not one");
  });

  test("an existing .bashrc keeps its content under the PATH block, and the block is written once", () => {
    const h = mkdtempSync(join(tmpdir(), "opsbot-host-rc-"));
    dirs.push(h);
    writeFileSync(join(h, ".bashrc"), "case $- in\n    *i*) ;;\n      *) return;;\nesac\nalias ll='ls -l'\n");
    // a stand-in PATH where every later piece already exists, so only the PATH step acts
    const bin = join(h, "bin");
    mkdirSync(join(h, ".local", "bin"), { recursive: true });
    mkdirSync(bin);
    mkdirSync(join(h, ".agents", "skills", "herdr"), { recursive: true });
    for (const t of ["asdf", "node", "gh", "claude", "herdr", "agent-recall-axi"]) writeFileSync(join(h, ".local", "bin", t), "#!/bin/sh\necho v99.0.0\n", { mode: 0o755 });
    // the recall hook is already in the user's settings
    mkdirSync(join(h, ".claude"));
    writeFileSync(join(h, ".claude", "settings.json"), JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: "command", command: "agent-recall-axi hook session-start" }] }] } }));
    const run = () => spawnSync("bash", [SCRIPT, "--tools", "none"], { cwd: h, encoding: "utf8", env: { HOME: h, PATH: "/usr/bin:/bin" } });
    const a = run();
    expect(a.status).toBe(0);
    const rc = readFileSync(join(h, ".bashrc"), "utf8");
    expect(rc.startsWith("# >>> opsbot-host: tools on PATH")).toBe(true);
    expect(rc).toContain("alias ll='ls -l'");
    expect(rc.indexOf("export PATH=")).toBeLessThan(rc.indexOf("case $- in"));
    const b2 = run();
    expect(b2.stdout).toContain("installed 0");
    expect(readFileSync(join(h, ".bashrc"), "utf8")).toBe(rc);
  });

  test("jq is checked, never installed: missing, it is a root row and its command is printed last", () => {
    const h = mkdtempSync(join(tmpdir(), "opsbot-host-nojq-"));
    dirs.push(h);
    // a PATH with the commands the bootstrap runs, and no jq: an explicit list, each linked once
    // from the first system directory that has it, so a merged-usr layout (where /bin and
    // /usr/bin hold the same names, or /bin is a link to /usr/bin) cannot collide
    const bin = join(h, "sysbin");
    mkdirSync(bin);
    const tools = ["bash", "sh", "env", "cat", "curl", "git", "tar", "xz", "head", "tail", "sed", "grep", "awk", "sort", "tr",
      "cut", "wc", "id", "uname", "mkdir", "mktemp", "rm", "cp", "mv", "ls", "chmod", "touch", "date", "dirname", "basename", "readlink"];
    for (const t of tools) {
      const src = ["/usr/bin", "/bin"].map((d) => join(d, t)).find((x) => existsSync(x));
      if (src) symlinkSync(src, join(bin, t));
    }
    for (const t of ["bash", "curl", "git", "tar"]) expect(existsSync(join(bin, t))).toBe(true);
    const run = (path: string) => spawnSync("bash", [SCRIPT, "--dry-run", "--tools", "none", "--no-herdr"], { cwd: h, encoding: "utf8", env: { HOME: h, PATH: path } });
    const without = run(bin);
    expect(without.status).toBe(0);
    expect(without.stdout).toMatch(/^root   jq +missing; as root: apt install -y jq$/m);
    expect(without.stdout).toContain("Root only");
    expect(without.stdout.indexOf("Root only")).toBeGreaterThan(without.stdout.indexOf("root   jq"));
    const fake = join(h, "jqbin");
    mkdirSync(fake);
    writeFileSync(join(fake, "jq"), "#!/bin/sh\necho jq-1.7\n", { mode: 0o755 });
    const withJq = run(`${fake}:${bin}`);
    expect(withJq.stdout).toMatch(/^ok     jq +jq-1\.7$/m);
    expect(withJq.stdout).not.toContain("Root only");
  });

  test("the CLI's bootstrap command is the same script", () => {
    const b = bot();
    const r = host(b, ["bootstrap", "--dry-run", "--tools", "none", "--no-herdr"], { PATH: `/usr/bin:/bin:${process.env.PATH}` });
    expect(r.code).toBe(0);
    expect(r.out).toContain("nothing changed");
  });
});


describe("status", () => {
  test("has a chrome row: missing with no browser on PATH, ok with one", () => {
    const b = bot();
    const bin = join(b.home, "bin");
    mkdirSync(bin, { recursive: true });
    const none = host(b, ["status"], { PATH: "/usr/bin:/bin", SHELL: "/bin/bash" });
    const row = (out: string) => out.split("\n").find((l) => /^\s*chrome,/.test(l)) ?? "";
    if (!existsSync("/usr/bin/google-chrome") && !existsSync("/usr/bin/chromium")) expect(row(none.out)).toMatch(/^\s*chrome,missing,/);
    writeFileSync(join(bin, "chromium"), "#!/bin/sh\n", { mode: 0o755 });
    const some = host(b, ["status"], { PATH: `${bin}:/usr/bin:/bin`, SHELL: "/bin/bash" });
    expect(row(some.out)).toMatch(/^\s*chrome,ok,/);
  }, 60_000); // two full status runs, each probing every tool through a login shell

  test("marks agent-recall-axi required: missing, status exits 1 with the fix that installs it and its hook", () => {
    const b = bot();
    const bin = join(b.home, "bin");
    mkdirSync(bin, { recursive: true });
    const none = host(b, ["status"], { PATH: `${bin}:/usr/bin:/bin`, SHELL: "/bin/bash" });
    expect(none.code).toBe(1);
    if (!existsSync("/usr/bin/agent-recall-axi") && !existsSync("/bin/agent-recall-axi")) {
      expect(none.out).toMatch(/^\s*tool agent-recall-axi \(required\),missing,.*required: a bot that cannot read its own past sessions/m);
      expect(none.out).toContain("npm i -g agent-recall-axi && agent-recall-axi setup hooks --scope user --agent claude");
    }
    expect(none.out).toMatch(/^\s*recall hook,missing,/m);
    writeFileSync(join(bin, "agent-recall-axi"), "#!/bin/sh\necho 0.3.1\n", { mode: 0o755 });
    mkdirSync(join(b.home, ".claude"), { recursive: true });
    writeFileSync(join(b.home, ".claude", "settings.json"), JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: "command", command: "agent-recall-axi hook" }] }] } }));
    const some = host(b, ["status"], { PATH: `${bin}:/usr/bin:/bin`, SHELL: "/bin/bash" });
    expect(some.out).toMatch(/^\s*tool agent-recall-axi \(required\),ok,/m);
    expect(some.out).toMatch(/^\s*recall hook,ok,/m);
  }, 60_000);

  test("has a jq row whose fix is the root command", () => {
    const b = bot();
    const bin = join(b.home, "bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "jq"), "#!/bin/sh\necho jq-1.7\n", { mode: 0o755 });
    const r = host(b, ["status"], { PATH: `${bin}:/usr/bin:/bin`, SHELL: "/bin/bash" });
    expect(r.out).toMatch(/^\s*tool jq,ok,/m);
    if (!existsSync("/usr/bin/jq") && !existsSync("/bin/jq")) {
      const none = host(b, ["status"], { PATH: "/usr/bin:/bin", SHELL: "/bin/bash" });
      expect(none.out).toMatch(/^\s*tool jq,missing,/m);
      expect(none.out).toContain("as root: apt install -y jq");
    }
  }, 60_000);
});
