/**
 * `opsbot-host browser session` against stubs: a fake chrome-devtools-axi that starts a fake
 * bridge (a real process with the bridge's name, pid file and health route), which starts a
 * fake Chrome (a real process whose argv[0] is `chrome`), and a fake X display socket. Real
 * /proc, real signals; nothing reaches a real browser.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer as netServer, type Server } from "node:net";
import { createServer as httpServer } from "node:http";
import { hostname, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pruneExtraProblem, scrubbedEnv, type BrowserConfig } from "../src/opsbot-host/session";
import { browserEnvRow } from "../src/opsbot-host/commands/status";
import type { HostConfig } from "../src/opsbot-host/host";

const ENTRY = resolve(import.meta.dir, "..", "src", "opsbot-host", "bin.ts");
const DISPLAY = 177;

const STUB_AXI = `
const fs = require("fs"), path = require("path"), { spawn } = require("child_process");
const dir = process.env.STUB_DIR;
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.startsWith("CHROME_DEVTOOLS_AXI_") || k === "DISPLAY"));
fs.appendFileSync(path.join(dir, "calls.ndjson"), JSON.stringify({ argv: process.argv.slice(2), env }) + "\\n");
const pidFile = path.join(process.env.HOME, ".chrome-devtools-axi", "bridge.pid");
const read = () => { try { return JSON.parse(fs.readFileSync(pidFile, "utf8")); } catch { return null; } };
const alive = (p) => { try { process.kill(p, 0); return true; } catch { return false; } };
const nap = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const cmd = process.argv[2];
if (cmd === "open") {
  const cur = read();
  if (!(cur && alive(cur.pid))) {
    const c = spawn(process.execPath, [path.join(dir, "chrome-devtools-axi-bridge.js")], { detached: true, stdio: "ignore", env: process.env });
    c.unref();
    const end = Date.now() + 5000;
    while (Date.now() < end) { const r = read(); if (r && alive(r.pid)) break; nap(50); }
  }
  if (fs.existsSync(path.join(dir, "open-fails"))) { console.error("Navigation timeout of 10000 ms exceeded"); process.exit(1); }
  process.exit(0);
}
if (cmd === "stop") { const cur = read(); if (cur && alive(cur.pid)) process.kill(cur.pid, "SIGTERM"); process.exit(0); }
process.exit(0);
`;

const STUB_BRIDGE = `
const fs = require("fs"), path = require("path"), http = require("http"), { spawn } = require("child_process");
const dir = process.env.STUB_DIR;
const port = Number(process.env.CHROME_DEVTOOLS_AXI_PORT);
const pidFile = path.join(process.env.HOME, ".chrome-devtools-axi", "bridge.pid");
const chrome = spawn("bash", ["-c", 'exec -a "$0" bash "$@"', path.join(dir, "chrome"), path.join(dir, "fake-chrome.sh"),
  "--enable-automation", "--remote-debugging-pipe", "--user-data-dir=" + process.env.CHROME_DEVTOOLS_AXI_USER_DATA_DIR, "about:blank"], { stdio: "ignore" });
let up = true;
chrome.on("exit", () => { up = false; });
http.createServer((req, res) => { res.statusCode = up && !fs.existsSync(path.join(dir, "health-503")) ? 200 : 503; res.end("{}"); })
  .listen(port, "127.0.0.1", () => { fs.mkdirSync(path.dirname(pidFile), { recursive: true }); fs.writeFileSync(pidFile, JSON.stringify({ pid: process.pid, port })); });
process.on("SIGTERM", () => {
  if (!fs.existsSync(path.join(dir, "leave-chrome"))) chrome.kill("SIGTERM");
  try { fs.rmSync(pidFile); } catch {}
  process.exit(0);
});
`;

const FAKE_CHROME = `trap 'exit 0' TERM\nwhile :; do sleep 0.2; done\n`;

interface Rig { dir: string; home: string; root: string; profile: string; stub: string; port: number; x11: string; display?: Server; kids: ChildProcess[] }
let rigs: Rig[] = [];

function freePort(): Promise<number> {
  return new Promise((done) => {
    const s = httpServer();
    s.listen(0, "127.0.0.1", () => { const p = (s.address() as { port: number }).port; s.close(() => done(p)); });
  });
}

function procsUnder(dir: string): number[] {
  const out: number[] = [];
  for (const n of readdirSync("/proc")) {
    if (!/^\d+$/.test(n)) continue;
    try { if (readFileSync(`/proc/${n}/cmdline`, "utf8").includes(dir)) out.push(Number(n)); } catch { /* gone */ }
  }
  return out;
}

afterEach(async () => {
  for (const r of rigs) {
    for (const k of r.kids) k.kill("SIGKILL");
    for (const p of procsUnder(r.dir)) { try { process.kill(p, "SIGKILL"); } catch { /* gone */ } }
    await new Promise<void>((d) => (r.display ? r.display.close(() => d()) : d()));
    rmSync(r.dir, { recursive: true, force: true });
  }
  rigs = [];
});

async function rig(opts: { browser?: Record<string, unknown>; display?: boolean; profile?: boolean } = {}): Promise<Rig> {
  const dir = mkdtempSync(join(tmpdir(), "opsbot-host-browser-"));
  const home = join(dir, "home");
  const root = join(home, "bot");
  const stub = join(dir, "stub");
  const x11 = join(dir, "x11");
  for (const d of [root, stub, join(stub, "bin"), x11]) mkdirSync(d, { recursive: true });
  spawnSync("git", ["init", "-q"], { cwd: root });
  const port = await freePort();
  writeFileSync(join(root, "opsbot.json"), JSON.stringify({ name: "testbot", host: { display: DISPLAY, bridge_port: port, ...(opts.browser ? { browser: opts.browser } : {}) } }));
  writeFileSync(join(stub, "bin", "chrome-devtools-axi"), `#!${process.execPath}\n${STUB_AXI}`, { mode: 0o755 });
  writeFileSync(join(stub, "chrome-devtools-axi-bridge.js"), STUB_BRIDGE);
  writeFileSync(join(stub, "fake-chrome.sh"), FAKE_CHROME);
  const profile = join(home, ".config", "testbot-chrome");
  if (opts.profile !== false) mkdirSync(profile, { recursive: true });
  const r: Rig = { dir, home, root, profile, stub, port, x11, kids: [] };
  if (opts.display !== false) {
    r.display = netServer();
    await new Promise<void>((d) => r.display!.listen(join(x11, `X${DISPLAY}`), () => d()));
  }
  rigs.push(r);
  return r;
}

function host(r: Rig, args: string[], env: Record<string, string> = {}): Promise<{ code: number; out: string }> {
  return new Promise((done) => {
    const c = spawn(process.execPath, [ENTRY, ...args], {
      cwd: r.root,
      env: {
        ...process.env, HOME: r.home, PATH: `${join(r.stub, "bin")}:${process.env.PATH}`, STUB_DIR: r.stub,
        OPSBOT_HOST_X11_DIR: r.x11, OPSBOT_HOST_UID: String(process.getuid!()), ...env,
      },
    });
    let out = "";
    c.stdout.on("data", (b) => (out += b));
    c.stderr.on("data", (b) => (out += b));
    c.on("close", (code) => done({ code: code ?? -1, out }));
  });
}

const row = (out: string, check: string) => out.split("\n").find((l) => new RegExp(`^\\s*${check},`).test(l)) ?? "";
const calls = (r: Rig) => (existsSync(join(r.stub, "calls.ndjson")) ? readFileSync(join(r.stub, "calls.ndjson"), "utf8").trim().split("\n").map((l) => JSON.parse(l)) : []);
const alive = (pid: number) => { try { process.kill(pid, 0); return !readFileSync(`/proc/${pid}/stat`, "utf8").includes(") Z "); } catch { return false; } };

/** A Chrome a person opened on the profile: no automation flags, not under the bridge. */
function personsChrome(r: Rig): ChildProcess {
  const c = spawn("bash", ["-c", 'exec -a "$0" bash "$@"', join(r.stub, "chrome"), join(r.stub, "fake-chrome.sh"), `--user-data-dir=${r.profile}`], { stdio: "ignore" });
  r.kids.push(c);
  return c;
}

async function until(f: () => boolean, ms = 5000): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (f()) return true; await new Promise((d) => setTimeout(d, 50)); }
  return f();
}

describe("browser session status", () => {
  test("with nothing running, every row but the profile and display fails, each with its fix", async () => {
    const r = await rig();
    const s = await host(r, ["browser", "session", "status"]);
    expect(s.code).toBe(1);
    expect(row(s.out, "profile")).toMatch(/,ok,/);
    expect(row(s.out, "display")).toMatch(/,ok,/);
    for (const c of ["bridge", "health", "chrome", "attached"]) expect(row(s.out, c)).toMatch(/,missing,/);
    expect(s.out).toContain("browser session start");
  });

  test("a missing profile and a display that is down are missing rows", async () => {
    const r = await rig({ profile: false, display: false });
    const s = await host(r, ["browser", "session", "status"]);
    expect(s.code).toBe(1);
    expect(row(s.out, "profile")).toMatch(/,missing,/);
    expect(row(s.out, "display")).toMatch(/,missing,/);
    expect(s.out).toContain("mkdir -m 700");
  });

  test("after start every row is ok; a failing deep health check and a bridge on the wrong port are differs", async () => {
    const r = await rig();
    const st = await host(r, ["browser", "session", "start"]);
    expect(st.code).toBe(0);
    const s = await host(r, ["browser", "session", "status"]);
    expect(s.code).toBe(0);
    for (const c of ["profile", "display", "bridge", "health", "chrome", "attached"]) expect(row(s.out, c)).toMatch(/,ok,/);
    expect(s.out).toContain("usable: bridge pid");

    writeFileSync(join(r.stub, "health-503"), "");
    const h = await host(r, ["browser", "session", "status"]);
    expect(h.code).toBe(1);
    expect(row(h.out, "health")).toMatch(/,differs,.*503/);
    rmSync(join(r.stub, "health-503"));

    const pf = join(r.home, ".chrome-devtools-axi", "bridge.pid");
    const j = JSON.parse(readFileSync(pf, "utf8"));
    writeFileSync(pf, JSON.stringify({ ...j, port: j.port + 1 }));
    const w = await host(r, ["browser", "session", "status"]);
    expect(row(w.out, "bridge")).toMatch(/,differs,.*not \d+/);
  }, 30_000);

  test("a person's Chrome on the profile is held but not attached", async () => {
    const r = await rig();
    personsChrome(r);
    await until(() => procsUnder(r.dir).length > 0);
    const s = await host(r, ["browser", "session", "status"]);
    expect(row(s.out, "chrome")).toMatch(/,ok,/);
    expect(row(s.out, "attached")).toMatch(/,differs,.*did not launch it/);
    expect(s.out).toContain("a person closes the Chrome on the profile over VNC");
  });
});

describe("browser session start", () => {
  test("start is idempotent: a second start launches nothing", async () => {
    const r = await rig();
    expect((await host(r, ["browser", "session", "start"])).out).toContain("started: about:blank");
    const again = await host(r, ["browser", "session", "start", "https://example.org/"]);
    expect(again.code).toBe(0);
    expect(again.out).toContain("already usable");
    expect(calls(r).filter((c) => c.argv[0] === "open")).toHaveLength(1);
  }, 30_000);

  test("the url is http(s) or about:blank, and the configured start_url is the default", async () => {
    const r = await rig({ browser: { start_url: "https://example.org/start" } });
    expect((await host(r, ["browser", "session", "start", "file:///etc/passwd"])).code).toBe(2);
    expect((await host(r, ["browser", "session", "start", "javascript:alert(1)"])).code).toBe(2);
    expect(calls(r)).toHaveLength(0);
    await host(r, ["browser", "session", "start"]);
    expect(calls(r).find((c) => c.argv[0] === "open").argv[1]).toBe("https://example.org/start");
  }, 30_000);

  test("a failed open with a usable session counts as started, with a note", async () => {
    const r = await rig();
    writeFileSync(join(r.stub, "open-fails"), "");
    const s = await host(r, ["browser", "session", "start"]);
    expect(s.code).toBe(0);
    expect(s.out).toContain("started");
    expect(s.out).toContain("did not finish loading");
  }, 30_000);

  test("refused when the profile is missing or the display is down", async () => {
    expect((await host(await rig({ profile: false }), ["browser", "session", "start"])).out).toContain("refused: the profile");
    const d = await host(await rig({ display: false }), ["browser", "session", "start"]);
    expect(d.code).toBe(1);
    expect(d.out).toContain(`display :${DISPLAY} is not up`);
  });

  test("a stale lock naming this host is cleared; one naming another host is refused and kept", async () => {
    const r = await rig();
    for (const f of ["SingletonLock", "SingletonCookie", "SingletonSocket"]) symlinkSync(`${hostname()}-4194300`, join(r.profile, f));
    const s = await host(r, ["browser", "session", "start"]);
    expect(s.out).toContain("cleared: stale profile lock");
    expect(s.code).toBe(0);
    expect(() => lstatSync(join(r.profile, "SingletonCookie"))).toThrow();

    const o = await rig();
    symlinkSync("some-other-host-4194300", join(o.profile, "SingletonLock"));
    const t = await host(o, ["browser", "session", "start"]);
    expect(t.code).toBe(1);
    expect(t.out).toContain("names host some-other-host");
    expect(lstatSync(join(o.profile, "SingletonLock")).isSymbolicLink()).toBe(true);
    expect(calls(o).filter((c) => c.argv[0] === "open")).toHaveLength(0);
  }, 30_000);

  test("a lock held by a live Chrome on the profile is never cleared", async () => {
    const r = await rig();
    const c = personsChrome(r);
    await until(() => procsUnder(r.dir).length > 0);
    symlinkSync(`${hostname()}-${c.pid}`, join(r.profile, "SingletonLock"));
    const s = await host(r, ["browser", "session", "start"]);
    expect(s.code).toBe(1);
    expect(s.out).toContain("left alone");
    expect(lstatSync(join(r.profile, "SingletonLock")).isSymbolicLink()).toBe(true);
    expect(alive(c.pid!)).toBe(true);
  }, 30_000);
});

describe("browser session stop", () => {
  test("stops the bridge and the Chrome it launched", async () => {
    const r = await rig();
    await host(r, ["browser", "session", "start"]);
    const s = await host(r, ["browser", "session", "stop"]);
    expect(s.code).toBe(0);
    expect(s.out).toContain("stopped: bridge pid");
    expect(await until(() => procsUnder(r.dir).length === 0)).toBe(true);
    expect((await host(r, ["browser", "session", "stop"])).out).toContain("nothing to stop");
  }, 30_000);

  test("a Chrome left behind by the bridge gets SIGTERM because it carries the automation flags", async () => {
    const r = await rig();
    writeFileSync(join(r.stub, "leave-chrome"), "");
    await host(r, ["browser", "session", "start"]);
    const s = await host(r, ["browser", "session", "stop"]);
    expect(s.code).toBe(0);
    expect(s.out).toMatch(/stopped: Chrome pid \d+ on the profile/);
  }, 30_000);

  test("a Chrome a person opened on the profile is left alone and reported", async () => {
    const r = await rig();
    const c = personsChrome(r);
    await until(() => procsUnder(r.dir).length > 0);
    const s = await host(r, ["browser", "session", "stop"]);
    expect(s.code).toBe(1);
    expect(s.out).toContain(`left alone: Chrome pid ${c.pid}`);
    expect(alive(c.pid!)).toBe(true);
  });

  test("restart stops, then starts", async () => {
    const r = await rig();
    await host(r, ["browser", "session", "start"]);
    const s = await host(r, ["browser", "session", "restart"]);
    expect(s.code).toBe(0);
    expect(s.out).toContain("stopped: bridge pid");
    expect(s.out).toContain("started: about:blank");
  }, 30_000);
});

describe("browser session prune", () => {
  function caches(r: Rig) {
    const w = (p: string, n = 1000) => { mkdirSync(join(r.profile, p, ".."), { recursive: true }); writeFileSync(join(r.profile, p), "x".repeat(n)); };
    w("Default/Cache/data_0"); w("Default/Code Cache/js/a"); w("Profile 2/GPUCache/b"); w("ShaderCache/c"); w("Crash Reports/pending/d");
    w("Default/Cookies"); w("Default/Login Data"); w("Default/Local Storage/leveldb/x"); w("Default/IndexedDB/y"); w("Default/Sessions/z"); w("Local State");
    const cache = join(r.home, ".cache", "testbot-chrome", "Default", "Cache");
    mkdirSync(cache, { recursive: true });
    writeFileSync(join(cache, "e"), "x".repeat(500));
  }

  test("dry run by default; --apply removes only the fixed list, in the profile and the cache directory", async () => {
    const r = await rig();
    caches(r);
    const d = await host(r, ["browser", "session", "prune"]);
    expect(d.code).toBe(0);
    expect(d.out).toContain("dry run");
    expect(existsSync(join(r.profile, "Default", "Cache", "data_0"))).toBe(true);
    const a = await host(r, ["browser", "session", "prune", "--apply"]);
    expect(a.code).toBe(0);
    for (const gone of ["Default/Cache", "Default/Code Cache", "Profile 2/GPUCache", "ShaderCache", "Crash Reports/pending"]) expect(existsSync(join(r.profile, gone))).toBe(false);
    expect(existsSync(join(r.home, ".cache", "testbot-chrome", "Default", "Cache"))).toBe(false);
    for (const kept of ["Default/Cookies", "Default/Login Data", "Default/Local Storage/leveldb/x", "Default/IndexedDB/y", "Default/Sessions/z", "Local State"]) expect(existsSync(join(r.profile, kept))).toBe(true);
  });

  test("never follows a link: a symlinked cache, or a link above it, is skipped and its target kept", async () => {
    const r = await rig();
    const outside = join(r.dir, "outside");
    mkdirSync(join(outside, "keep"), { recursive: true });
    writeFileSync(join(outside, "keep", "precious"), "x");
    mkdirSync(join(r.profile, "Default"), { recursive: true });
    symlinkSync(join(outside, "keep"), join(r.profile, "Default", "Cache"));
    symlinkSync(outside, join(r.profile, "Profile 3"));
    mkdirSync(join(outside, "GPUCache"), { recursive: true });
    const a = await host(r, ["browser", "session", "prune", "--apply"]);
    expect(a.code).toBe(0);
    expect(existsSync(join(outside, "keep", "precious"))).toBe(true);
    expect(existsSync(join(outside, "GPUCache"))).toBe(true);
  });

  test("--apply is refused while a Chrome holds the profile", async () => {
    const r = await rig();
    caches(r);
    personsChrome(r);
    await until(() => procsUnder(r.dir).length > 0);
    const a = await host(r, ["browser", "session", "prune", "--apply"]);
    expect(a.code).toBe(1);
    expect(a.out).toContain("refused: Chrome is running on the profile");
    expect(existsSync(join(r.profile, "Default", "Cache", "data_0"))).toBe(true);
  });

  test("prune_extra adds paths, and refuses one that names site data, climbs out or is absolute", async () => {
    const r = await rig({ browser: { prune_extra: ["Default/Service Worker/CacheStorage"] } });
    expect((await host(r, ["browser", "session", "prune"])).code).toBe(2);
    const ok = await rig({ browser: { prune_extra: ["Default/blob_storage"] } });
    mkdirSync(join(ok.profile, "Default", "blob_storage"), { recursive: true });
    expect((await host(ok, ["browser", "session", "prune"])).out).toContain("blob_storage");
    for (const bad of ["Default/Cookies", "Default/Network/x", "../elsewhere", "/etc", "Default", "Local Storage", "a/../../b"]) expect(pruneExtraProblem(bad)).not.toBeNull();
    expect(pruneExtraProblem("Default/blob_storage")).toBeNull();
  });
});

describe("the environment and the user", () => {
  const H: HostConfig = { bot: "testbot", uid: 1, display: 177, vncPort: 5977, bridgePort: 9377, resolution: "1920x1080x24",
    source: { display: "opsbot.json", vnc_port: "derived", bridge_port: "opsbot.json", resolution: "derived" }, root: null };
  const B: BrowserConfig = { profileDir: "/home/testbot/.config/testbot-chrome", cacheDir: null, startUrl: "about:blank", pruneExtra: [] };

  test("every browser-tool variable is unset but the kept two; the session sets its own and the configured DISPLAY", () => {
    const e = scrubbedEnv({
      PATH: "/bin", DISPLAY: ":0", CHROME_DEVTOOLS_AXI_AUTO_CONNECT: "1", CHROME_DEVTOOLS_AXI_SESSION: "other", CHROME_DEVTOOLS_AXI_BROWSER_URL: "http://x",
      CHROME_DEVTOOLS_AXI_HEADED: "0", CHROME_DEVTOOLS_AXI_CHROME_ARGS: "--headless", CHROME_DEVTOOLS_AXI_MCP_PATH: "/mcp.js", CHROME_DEVTOOLS_AXI_BRIDGE_TIMEOUT_MS: "9000",
    }, H, B);
    expect(Object.fromEntries(Object.entries(e).filter(([k]) => k.startsWith("CHROME_DEVTOOLS_AXI_") || k === "DISPLAY"))).toEqual({
      DISPLAY: ":177", CHROME_DEVTOOLS_AXI_PORT: "9377", CHROME_DEVTOOLS_AXI_HEADED: "1", CHROME_DEVTOOLS_AXI_USER_DATA_DIR: B.profileDir,
      CHROME_DEVTOOLS_AXI_MCP_PATH: "/mcp.js", CHROME_DEVTOOLS_AXI_BRIDGE_TIMEOUT_MS: "9000",
    });
    expect(e.PATH).toBe("/bin");
  });

  test("the browser tool the CLI runs sees the scrubbed environment", async () => {
    const r = await rig();
    await host(r, ["browser", "session", "start"], { DISPLAY: ":0", CHROME_DEVTOOLS_AXI_AUTO_CONNECT: "1", CHROME_DEVTOOLS_AXI_SESSION: "x" });
    const open = calls(r).find((c) => c.argv[0] === "open");
    expect(open.env.DISPLAY).toBe(`:${DISPLAY}`);
    expect(open.env.CHROME_DEVTOOLS_AXI_AUTO_CONNECT).toBeUndefined();
    expect(open.env.CHROME_DEVTOOLS_AXI_SESSION).toBeUndefined();
    expect(open.env.CHROME_DEVTOOLS_AXI_HEADED).toBe("1");
    expect(open.env.CHROME_DEVTOOLS_AXI_USER_DATA_DIR).toBe(r.profile);
    expect(open.env.CHROME_DEVTOOLS_AXI_PORT).toBe(String(r.port));
  }, 30_000);

  test("every subcommand refuses for a user who does not own the checkout", async () => {
    const r = await rig();
    for (const sub of [["status"], ["start"], ["stop"], ["restart"], ["prune"]]) {
      const s = await host(r, ["browser", "session", ...sub], { OPSBOT_HOST_UID: String(process.getuid!() + 1) });
      expect(s.code).toBe(2);
      expect(s.out).toContain("runs only as the bot's own user");
    }
    expect(calls(r)).toHaveLength(0);
  });

  test("the status row says differs when the repo settings set the session's own variables", () => {
    expect(browserEnvRow({ CHROME_DEVTOOLS_AXI_PORT: "9377" }, "cli").state).toBe("ok");
    expect(browserEnvRow(null, "cli").state).toBe("ok");
    const d = browserEnvRow({ CHROME_DEVTOOLS_AXI_HEADED: "1", CHROME_DEVTOOLS_AXI_USER_DATA_DIR: "/x", CHROME_DEVTOOLS_AXI_AUTO_CONNECT: "1" }, "cli");
    expect(d.state).toBe("differs");
    expect(d.detail).toContain("CHROME_DEVTOOLS_AXI_AUTO_CONNECT");
    expect(d.fix).toContain("browser session");
  });

  test("a bad browser setting stops the session command with exit 2", async () => {
    const r = await rig({ browser: { start_url: "ftp://x" } });
    const s = await host(r, ["browser", "session", "status"]);
    expect(s.code).toBe(2);
    expect(s.out).toContain("start_url");
  });
});
