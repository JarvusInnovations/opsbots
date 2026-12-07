/**
 * The one browser: a headed Chrome on the bot's own profile, on its own display, driven by
 * the chrome-devtools-axi bridge on its own port. Everything here reads /proc and the
 * profile directly, so `browser session` can say exactly which piece is wrong, and acts only
 * on processes that are provably the bot's.
 */
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync } from "node:fs";
import { connect } from "node:net";
import { hostname } from "node:os";
import { basename, isAbsolute, join, normalize, resolve, sep } from "node:path";
import { AxiError } from "axi-sdk-js";
import { home, uid, type HostConfig } from "./host.js";

export interface BrowserConfig {
  profileDir: string;
  cacheDir: string | null;
  startUrl: string;
  pruneExtra: string[];
}

/** The variables the session sets for its own launch; a bot's settings must not set them. */
export const SESSION_OWNED_ENV = [
  "CHROME_DEVTOOLS_AXI_AUTO_CONNECT",
  "CHROME_DEVTOOLS_AXI_HEADED",
  "CHROME_DEVTOOLS_AXI_USER_DATA_DIR",
  "CHROME_DEVTOOLS_AXI_SESSION",
];
/** Inherited browser-tool variables kept on purpose: where the MCP server is, how long to wait. */
export const KEPT_ENV = ["CHROME_DEVTOOLS_AXI_MCP_PATH", "CHROME_DEVTOOLS_AXI_BRIDGE_TIMEOUT_MS"];

const CHROME_NAMES = new Set(["chrome", "google-chrome", "google-chrome-stable", "chromium", "chromium-browser"]);
const AUTOMATION_FLAGS = ["--remote-debugging-pipe", "--enable-automation"];
const LOCK_FILES = ["SingletonLock", "SingletonCookie", "SingletonSocket"];

const PROFILE_SUBDIR_CACHES = ["Cache", "Code Cache", "GPUCache", "DawnGraphiteCache", "DawnWebGPUCache"];
const TOP_CACHES = [
  "GrShaderCache", "ShaderCache", "GraphiteDawnCache", "GPUPersistentCache", "component_crx_cache",
  "extensions_crx_cache", "optimization_guide_model_store", "BrowserMetrics", "BrowserMetrics-spare.pma",
  "Crash Reports/attachments", "Crash Reports/completed", "Crash Reports/new", "Crash Reports/pending",
];
/** Path components that hold a sign-in or site data: never pruned, whatever prune_extra says. */
const PROTECTED = new Set([
  "cookies", "cookies-journal", "network", "login data", "login data-journal", "login data for account", "web data",
  "local storage", "session storage", "indexeddb", "sessions", "current session", "last session", "current tabs",
  "last tabs", "local state", "preferences", "secure preferences", "service worker", "file system", "storage",
  "databases", "sync data", "extension state", "extensions", "bookmarks", "history",
]);
const isProfileSubdir = (name: string) => name === "Default" || /^Profile \d+$/.test(name) || name === "System Profile" || name === "Guest Profile";

function expandHome(p: string): string {
  if (p === "~") return home();
  if (p.startsWith("~/")) return join(home(), p.slice(2));
  return p;
}

export function validUrl(u: string): boolean {
  return u === "about:blank" || /^https?:\/\/[^\s'"<>]+$/.test(u);
}

/** Why a prune_extra entry is refused, or null when it may be pruned. */
export function pruneExtraProblem(rel: string): string | null {
  if (!rel || isAbsolute(rel)) return "must be a path relative to the profile";
  const parts = normalize(rel).split(sep).filter((p) => p && p !== ".");
  if (parts.includes("..") || rel.split("/").includes("..")) return "may not climb out with ..";
  if (parts.length === 0) return "names the profile itself";
  if (parts.length === 1 && isProfileSubdir(parts[0]!)) return "names a whole profile directory";
  const hit = parts.find((p) => PROTECTED.has(p.toLowerCase()));
  if (hit) return `passes through ${hit}, which holds a sign-in or site data`;
  return null;
}

export function browserConfig(h: HostConfig): BrowserConfig {
  const raw = (h.raw?.browser ?? {}) as Record<string, unknown>;
  const bad = (msg: string) => new AxiError(`opsbot.json host.browser: ${msg}`, "VALIDATION_ERROR", ["Fix host.browser in opsbot.json (see the skill's settings table)"]);
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw bad("must be an object");
  const str = (k: string): string | undefined => {
    const v = raw[k];
    if (v === undefined) return undefined;
    if (typeof v !== "string" || !v.trim()) throw bad(`${k} must be a non-empty string`);
    return v;
  };
  const profileDir = resolve(expandHome(str("profile_dir") ?? `~/.config/${h.bot}-chrome`));
  let cacheDir: string | null;
  const cacheRaw = str("cache_dir");
  if (cacheRaw) cacheDir = resolve(expandHome(cacheRaw));
  else {
    const config = join(home(), ".config") + sep;
    cacheDir = profileDir.startsWith(config) ? join(home(), ".cache", profileDir.slice(config.length)) : null;
  }
  const startUrl = str("start_url") ?? "about:blank";
  if (!validUrl(startUrl)) throw bad("start_url must be http(s) or about:blank");
  const extra = raw.prune_extra ?? [];
  if (!Array.isArray(extra) || extra.some((e) => typeof e !== "string")) throw bad("prune_extra must be a list of paths");
  for (const e of extra as string[]) {
    const why = pruneExtraProblem(e);
    if (why) throw bad(`prune_extra ${JSON.stringify(e)} ${why}`);
  }
  return { profileDir, cacheDir, startUrl, pruneExtra: extra as string[] };
}

/** The checkout's owner is the bot's user: the CLI refuses to act for anyone else. */
export function requireBotUser(h: HostConfig): void {
  if (!h.root) throw new AxiError("not inside the bot's checkout", "CANNOT_RUN", ["Run it from the bot's repo, as the bot's user"]);
  const owner = statSync(h.root).uid;
  const me = uid();
  if (owner !== me) {
    throw new AxiError(`refused: browser session runs only as the bot's own user (the owner of ${h.root}, uid ${owner}); this is uid ${me}`, "CANNOT_RUN",
      [`sudo -u "$(stat -c %U ${h.root})" -i, then cd to the checkout and rerun`]);
  }
}

/** The environment chrome-devtools-axi runs with: every browser-tool variable gone but the kept
 * ones, then only the session's own, and the configured display whatever was inherited. */
export function scrubbedEnv(env: NodeJS.ProcessEnv, h: HostConfig, b: BrowserConfig): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) continue;
    if (k.startsWith("CHROME_DEVTOOLS_AXI_") && !KEPT_ENV.includes(k)) continue;
    out[k] = v;
  }
  out.DISPLAY = `:${h.display}`;
  out.CHROME_DEVTOOLS_AXI_PORT = String(h.bridgePort);
  out.CHROME_DEVTOOLS_AXI_HEADED = "1";
  out.CHROME_DEVTOOLS_AXI_USER_DATA_DIR = b.profileDir;
  return out;
}

// --- processes --------------------------------------------------------------------------

const PROC = "/proc";
const myUid = () => (typeof process.getuid === "function" ? process.getuid() : -1);

export function procArgs(pid: number): string[] | null {
  try {
    const raw = readFileSync(join(PROC, String(pid), "cmdline"), "utf8");
    const args = raw.split("\0");
    if (args.at(-1) === "") args.pop();
    return args.length ? args : null;
  } catch { return null; }
}

function procStat(pid: number): { state: string; ppid: number } | null {
  try {
    const s = readFileSync(join(PROC, String(pid), "stat"), "utf8");
    const rest = s.slice(s.lastIndexOf(")") + 2).split(" ");
    return { state: rest[0]!, ppid: Number(rest[1]) };
  } catch { return null; }
}

export function alive(pid: number): boolean {
  const s = procStat(pid);
  return s !== null && s.state !== "Z" && s.state !== "X";
}

function owned(pid: number): boolean {
  try { return statSync(join(PROC, String(pid))).uid === myUid(); } catch { return false; }
}

const hasArg = (pid: number, want: string) => (procArgs(pid) ?? []).includes(want);

/** The main process of every Chrome of this user whose --user-data-dir is exactly the profile. */
export function profileChromePids(profile: string): number[] {
  const out: number[] = [];
  let names: string[];
  try { names = readdirSync(PROC); } catch { return out; }
  for (const n of names) {
    if (!/^\d+$/.test(n)) continue;
    const pid = Number(n);
    if (!owned(pid) || !alive(pid)) continue;
    const args = procArgs(pid);
    if (!args || !CHROME_NAMES.has(basename(args[0]!))) continue;
    if (args.some((a) => a.startsWith("--type="))) continue;
    if (args.includes(`--user-data-dir=${profile}`)) out.push(pid);
  }
  return out;
}

export const launchedByBridge = (pid: number) => AUTOMATION_FLAGS.every((f) => hasArg(pid, f));

function descends(pid: number, ancestor: number): boolean {
  let p: number | undefined = pid;
  for (let n = 0; p && p > 1 && n < 64; n++) {
    if (p === ancestor) return true;
    p = procStat(p)?.ppid;
  }
  return false;
}

export interface Bridge { pid: number; port: number | null; alive: boolean }

export const bridgePidFile = () => join(home(), ".chrome-devtools-axi", "bridge.pid");

/** The default-session bridge from its own pid file, only when alive, ours and really the bridge. */
export function bridgeInfo(): Bridge | null {
  let j: { pid?: unknown; port?: unknown };
  try { j = JSON.parse(readFileSync(bridgePidFile(), "utf8")); } catch { return null; }
  const pid = Number(j.pid);
  if (!Number.isInteger(pid) || pid <= 1) return null;
  const isBridge = alive(pid) && owned(pid) && (procArgs(pid) ?? []).some((a) => a.includes("chrome-devtools-axi-bridge"));
  if (!isBridge) return null;
  return { pid, port: Number.isInteger(Number(j.port)) ? Number(j.port) : null, alive: true };
}

async function health(port: number): Promise<number | null> {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/health?deep=1`, { signal: AbortSignal.timeout(10_000) });
    return r.status;
  } catch { return null; }
}

export const x11Dir = () => process.env.OPSBOT_HOST_X11_DIR || "/tmp/.X11-unix";

export function displayUp(display: number): Promise<boolean> {
  const path = join(x11Dir(), `X${display}`);
  return new Promise((done) => {
    const s = connect(path);
    const t = setTimeout(() => { s.destroy(); done(false); }, 3000);
    s.once("connect", () => { clearTimeout(t); s.destroy(); done(true); });
    s.once("error", () => { clearTimeout(t); done(false); });
  });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitGone(pid: number, ms = 15_000): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (!alive(pid)) return true;
    await sleep(200);
  }
  return !alive(pid);
}

function runAxi(h: HostConfig, b: BrowserConfig, args: string[], timeout: number): { code: number; out: string } {
  const r = spawnSync("chrome-devtools-axi", args, { env: scrubbedEnv(process.env, h, b), encoding: "utf8", timeout, stdio: ["ignore", "pipe", "pipe"] });
  if (r.error) return { code: 127, out: String(r.error.message) };
  return { code: r.status ?? 1, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}

// --- status -----------------------------------------------------------------------------

export interface SessionRow { check: string; state: "ok" | "missing" | "differs"; detail: string; fix: string }

export async function sessionRows(h: HostConfig, b: BrowserConfig, cli: string): Promise<{ rows: SessionRow[]; usable: boolean; bridge: Bridge | null; chrome: number | null }> {
  const rows: SessionRow[] = [];
  const add = (check: string, state: SessionRow["state"], detail: string, fix: string) => rows.push({ check, state, detail, fix: state === "ok" ? "" : fix });
  const start = `${cli} browser session start`;

  add("profile", existsSync(b.profileDir) ? "ok" : "missing", b.profileDir,
    `a person creates it once (mkdir -m 700 ${b.profileDir}), then ${start}, then signs the bot in over VNC`);

  const up = await displayUp(h.display);
  add("display", up ? "ok" : "missing", `:${h.display}${up ? "" : " is not answering"}`, `systemctl --user start xvfb.service (or ${cli} desktop install)`);

  const br = bridgeInfo();
  add("bridge", !br ? "missing" : br.port === h.bridgePort ? "ok" : "differs",
    !br ? `no live bridge in ${bridgePidFile()}` : `pid ${br.pid} on port ${br.port ?? "unknown"}${br.port === h.bridgePort ? "" : `, not ${h.bridgePort}`}`, start);

  const code = br ? await health(h.bridgePort) : null;
  add("health", code === 200 ? "ok" : br ? "differs" : "missing",
    code === 200 ? "deep health 200" : br ? `deep health ${code ?? "no answer"}: the bridge is not attached to a live browser` : "no bridge to ask",
    `${cli} browser session restart`);

  const pids = profileChromePids(b.profileDir);
  add("chrome", pids.length === 1 ? "ok" : pids.length === 0 ? "missing" : "differs",
    pids.length ? `pid ${pids.join(", ")} with --user-data-dir=${b.profileDir}` : `no Chrome on ${b.profileDir}`, start);

  const attached = br ? pids.find((p) => descends(p, br.pid)) ?? null : null;
  const foreign = pids.filter((p) => !launchedByBridge(p));
  add("attached", attached ? "ok" : pids.length ? "differs" : "missing",
    attached ? `Chrome pid ${attached} descends from bridge pid ${br!.pid}`
      : pids.length ? `Chrome pid ${pids.join(", ")} holds the profile but ${br ? `bridge pid ${br.pid}` : "no bridge"} did not launch it` : "no Chrome to attach to",
    foreign.length ? `a person closes the Chrome on the profile over VNC (pid ${foreign.join(", ")}), then ${start}` : `${cli} browser session restart`);

  return { rows, usable: rows.every((r) => r.state === "ok"), bridge: br, chrome: attached };
}

// --- stop -------------------------------------------------------------------------------

export async function stopSession(h: HostConfig, b: BrowserConfig): Promise<{ lines: string[]; ok: boolean }> {
  const lines: string[] = [];
  let ok = true;
  const br = bridgeInfo();
  if (br) {
    runAxi(h, b, ["stop"], 30_000);
    if (await waitGone(br.pid)) lines.push(`stopped: bridge pid ${br.pid}`);
    else return { lines: [...lines, `failed: bridge pid ${br.pid} did not exit after chrome-devtools-axi stop; a person checks it`], ok: false };
  }
  for (const p of profileChromePids(b.profileDir)) {
    if (launchedByBridge(p)) {
      try { process.kill(p, "SIGTERM"); } catch { /* gone already */ }
      if (await waitGone(p)) lines.push(`stopped: Chrome pid ${p} on the profile`);
      else { lines.push(`failed: Chrome pid ${p} did not exit on SIGTERM; a person checks it over VNC`); ok = false; }
    } else {
      lines.push(`left alone: Chrome pid ${p} holds the profile but the bridge did not launch it; a person closes it over VNC`);
      ok = false;
    }
  }
  if (!lines.length) lines.push("nothing to stop: no bridge and no Chrome on the profile");
  return { lines, ok };
}

// --- start ------------------------------------------------------------------------------

/** Clear Chrome's singleton lock only when it names this host and nothing holds the profile. */
export function clearStaleLock(profile: string): { line: string | null; ok: boolean } {
  const lock = join(profile, "SingletonLock");
  let target: string;
  try {
    if (!lstatSync(lock).isSymbolicLink()) return { line: null, ok: true };
    target = readlinkSync(lock);
  } catch { return { line: null, ok: true }; }
  const cut = target.lastIndexOf("-");
  const host = cut > 0 ? target.slice(0, cut) : target;
  const pid = cut > 0 ? Number(target.slice(cut + 1)) : NaN;
  if (host !== hostname()) return { line: `refused: the profile lock names host ${host}, not this one; a person checks it`, ok: false };
  if (Number.isInteger(pid) && alive(pid) && hasArg(pid, `--user-data-dir=${profile}`)) {
    return { line: `refused: Chrome pid ${pid} still holds the profile lock`, ok: false };
  }
  if (profileChromePids(profile).length) return { line: "refused: a Chrome still holds the profile; lock left in place", ok: false };
  for (const f of LOCK_FILES) {
    const p = join(profile, f);
    try { if (lstatSync(p).isSymbolicLink()) rmSync(p); } catch { /* absent */ }
  }
  return { line: `cleared: stale profile lock (${target}); no process held the profile`, ok: true };
}

export async function startSession(h: HostConfig, b: BrowserConfig, url: string, cli: string): Promise<{ lines: string[]; ok: boolean; rows: SessionRow[] }> {
  const lines: string[] = [];
  const before = await sessionRows(h, b, cli);
  if (before.usable) return { lines: ["already usable: nothing started (open pages with chrome-devtools-axi newpage <url>)"], ok: true, rows: before.rows };
  if (!existsSync(b.profileDir)) {
    return { lines: [`refused: the profile ${b.profileDir} is missing; a person creates it (mkdir -m 700 ${b.profileDir}) and signs the bot in over VNC after the first start`], ok: false, rows: before.rows };
  }
  if (!(await displayUp(h.display))) return { lines: [`refused: display :${h.display} is not up; start the desktop (systemctl --user start xvfb.service)`], ok: false, rows: before.rows };
  const stop = await stopSession(h, b);
  if (!stop.lines[0]?.startsWith("nothing to stop")) lines.push(...stop.lines);
  if (!stop.ok) return { lines: [...lines, "not started: the profile is still held"], ok: false, rows: before.rows };
  const lock = clearStaleLock(b.profileDir);
  if (lock.line) lines.push(lock.line);
  if (!lock.ok) return { lines, ok: false, rows: before.rows };

  // A slow first page makes `open` exit non-zero with Chrome up and attached, so the launch is
  // judged by the session's state afterwards, not by the open command's exit.
  const open = runAxi(h, b, ["open", url], 120_000);
  const openErr = open.code === 0 ? "" : open.out.split("\n").map((l) => l.trim()).filter(Boolean).slice(0, 3).join(" ");
  let after = await sessionRows(h, b, cli);
  for (let i = 0; i < 15 && !after.usable; i++) {
    await sleep(1000);
    after = await sessionRows(h, b, cli);
  }
  if (after.usable) {
    lines.push(`started: ${url}`);
    if (openErr) lines.push(`note: the first page did not finish loading in time: ${openErr}`);
    return { lines, ok: true, rows: after.rows };
  }
  lines.push(`failed: ${openErr ? `chrome-devtools-axi open: ${openErr}; ` : ""}${after.rows.filter((r) => r.state !== "ok").map((r) => `${r.check}: ${r.detail}`).join("; ")}`);
  return { lines, ok: false, rows: after.rows };
}

// --- prune ------------------------------------------------------------------------------

/** The real path of `rel` under `base` when no component below base is a link and it exists. */
export function safeTarget(base: string, rel: string): string | null {
  let baseReal: string;
  try { baseReal = realpathSync(base); } catch { return null; }
  let cur = base;
  for (const part of rel.split("/").filter(Boolean)) {
    cur = join(cur, part);
    try { if (lstatSync(cur).isSymbolicLink()) return null; } catch { return null; }
  }
  let real: string;
  try { real = realpathSync(cur); } catch { return null; }
  return real.startsWith(baseReal + sep) ? real : null;
}

function bytes(p: string): number {
  let st;
  try { st = lstatSync(p); } catch { return 0; }
  if (!st.isDirectory()) return st.size;
  let total = 0;
  try { for (const n of readdirSync(p)) total += bytes(join(p, n)); } catch { /* unreadable */ }
  return total;
}

export function pruneTargets(b: BrowserConfig): Array<{ base: string; rel: string }> {
  const out: Array<{ base: string; rel: string }> = [];
  for (const base of [b.profileDir, ...(b.cacheDir && b.cacheDir !== b.profileDir ? [b.cacheDir] : [])]) {
    let names: string[] = [];
    try { names = readdirSync(base); } catch { continue; }
    for (const d of names.filter(isProfileSubdir).sort()) for (const c of PROFILE_SUBDIR_CACHES) out.push({ base, rel: `${d}/${c}` });
  }
  for (const rel of [...TOP_CACHES, ...b.pruneExtra]) out.push({ base: b.profileDir, rel });
  return out;
}

export function human(n: number): string {
  const u = ["B", "KiB", "MiB", "GiB", "TiB"];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return i === 0 ? `${n}B` : `${v.toFixed(1)}${u[i]}`;
}

export function profileHeld(profile: string): string | null {
  const pids = profileChromePids(profile);
  if (pids.length) return `Chrome is running on the profile (pid ${pids.join(", ")})`;
  try {
    const t = readlinkSync(join(profile, "SingletonLock"));
    const cut = t.lastIndexOf("-");
    const pid = Number(t.slice(cut + 1));
    if (t.slice(0, cut) === hostname() && Number.isInteger(pid) && alive(pid)) return `pid ${pid} holds the profile lock`;
  } catch { /* no lock */ }
  return null;
}

export function prune(b: BrowserConfig, apply: boolean): { items: Array<{ path: string; size: string }>; total: number; removed: boolean } {
  const items: Array<{ path: string; size: string; bytes: number; real: string }> = [];
  for (const t of pruneTargets(b)) {
    const real = safeTarget(t.base, t.rel);
    if (!real) continue;
    const n = bytes(real);
    items.push({ path: join(t.base, t.rel), real, size: human(n), bytes: n });
  }
  if (apply) {
    for (const it of items) {
      // re-check right before removing: never follow a link that appeared meanwhile
      const base = it.path.startsWith(b.profileDir + sep) ? b.profileDir : b.cacheDir!;
      if (safeTarget(base, it.path.slice(base.length + 1)) === it.real) rmSync(it.real, { recursive: true, force: true });
    }
  }
  return { items: items.map(({ path, size }) => ({ path, size })), total: items.reduce((s, i) => s + i.bytes, 0), removed: apply };
}
