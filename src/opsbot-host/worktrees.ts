/**
 * Worktrees and Docker on the host (specs/skills/opsbot-host.md, Worktrees (treehouse) and
 * Docker): treehouse at the pinned version, the root and its pool directory, the root in every
 * place treehouse reads it, and the rows `status` prints for each, plus the docker group.
 * Pure where it can be, so tests drive it with a fake home, PATH and mount table.
 */
import { createHash } from "node:crypto";
import { accessSync, chmodSync, constants, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statfsSync, statSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { dirname, isAbsolute, join, normalize, resolve } from "node:path";
import { rootFrom, TREEHOUSE_SHA256, TREEHOUSE_VERSION, type RootInfo } from "../opsbot-core/treehouse.js";
import { envDAll, home, readText, run, shell, type HostConfig } from "./host.js";
import { bashrcState } from "./host.js";

export const ENV_FILE = () => join(home(), ".config", "environment.d", "20-opsbot-worktrees.conf");
export const USER_CONFIG = () => join(home(), ".config", "treehouse", "config.toml");
export const BIN = () => join(home(), ".local", "bin", "treehouse");
export const WT_BEGIN = "# >>> opsbot-host: worktree root (exported before the interactive guard) >>>";
export const WT_END = "# <<< opsbot-host worktrees <<<";

export interface Row { piece: string; state: "ok" | "missing" | "differs"; detail: string; fix: string }

/** The root from opsbot.json `host.worktrees.root` against this user's home. Throws (exit 2) on a bad one. */
export function hostRoot(h: HostConfig): RootInfo {
  const w = h.raw?.worktrees;
  const value = w && typeof w === "object" && !Array.isArray(w) ? (w as Record<string, unknown>).root : undefined;
  return rootFrom(value, h.root, home());
}

export const dockerOn = (h: HostConfig) => h.raw?.docker !== false;

export function worktreeEnv(root: string): Record<string, string> {
  return { TREEHOUSE_ROOT: root, TREEHOUSE_NO_UPDATE_CHECK: "1" };
}

export function envText(env: Record<string, string>): string {
  return `# Written by opsbot-host from opsbot.json host.worktrees.root, for systemd user units.\n${Object.entries(env).map(([k, v]) => `${k}=${v}`).join("\n")}\n`;
}

export function wtBlock(env: Record<string, string>): string {
  return [WT_BEGIN, ...Object.entries(env).map(([k, v]) => `export ${k}=${JSON.stringify(v)}`), WT_END].join("\n");
}

const GUARD_RE = /^\s*case \$- in|\[\[ \$- != \*i\* \]\]|\[ -z "\$PS1" \]/;

/** The new .bashrc: the worktree block as it should be. Left as it is when the same block is
 * already above the interactive guard; otherwise it is taken out and put first. */
export function withWorktreeBlock(text: string | null, block: string): string {
  const body = (text ?? "").split("\n");
  const b = body.indexOf(WT_BEGIN);
  const e = body.indexOf(WT_END);
  const guard = body.findIndex((l) => GUARD_RE.test(l));
  if (b >= 0 && e > b && body.slice(b, e + 1).join("\n") === block && (guard < 0 || e < guard)) return text ?? "";
  const rest = b >= 0 && e > b ? [...body.slice(0, b), ...body.slice(e + 1)] : body;
  while (rest.length && rest[0] === "") rest.shift();
  return `${block}\n\n${rest.join("\n")}`;
}

/** The `root` key at the top level of a TOML text (before the first table), or undefined. */
export function tomlRoot(text: string | null): string | undefined {
  if (!text) return undefined;
  for (const line of text.split("\n")) {
    if (/^\s*\[/.test(line)) break;
    const m = line.match(/^\s*root\s*=\s*(?:"((?:[^"\\]|\\.)*)"|'([^']*)')/);
    if (m) return m[1] !== undefined ? JSON.parse(`"${m[1]}"`) : m[2];
  }
  return undefined;
}

/** The user config with `root` set at the top level; every other line kept. */
export function withTomlRoot(text: string | null, root: string): string {
  const line = `root = ${JSON.stringify(root)}`;
  const lines = (text ?? "").split("\n");
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*\[/.test(lines[i]!)) break;
    if (/^\s*root\s*=/.test(lines[i]!)) {
      if (lines[i] === line) return text ?? "";
      lines[i] = line;
      return lines.join("\n");
    }
  }
  const head = `# root: written by opsbot-host from opsbot.json host.worktrees.root\n${line}\n`;
  return text && text.trim() ? `${head}\n${text}` : head;
}

/** The pinned archive for this machine, or null where none is pinned. */
export function archive(): { name: string; url: string; sha256: string } | null {
  const arch = process.arch === "x64" ? "amd64" : process.arch === "arm64" ? "arm64" : null;
  if (process.platform !== "linux" || !arch) return null;
  const sha256 = TREEHOUSE_SHA256[`linux-${arch}`];
  if (!sha256) return null;
  const name = `treehouse-v${TREEHOUSE_VERSION}-linux-${arch}.tar.gz`;
  const url = process.env.OPSBOT_TREEHOUSE_URL || `https://github.com/kunchenguid/treehouse/releases/download/v${TREEHOUSE_VERSION}/${name}`;
  return { name, url, sha256 };
}

/** The version `treehouse --version` reports in the bot's shell, without its `v`; null when absent. */
export function installedVersion(): { version: string | null; path: string | null } {
  const w = shell("command -v treehouse");
  if (w.code !== 0 || !w.out) return { version: null, path: null };
  const v = shell("TREEHOUSE_NO_UPDATE_CHECK=1 treehouse --version");
  const m = v.out.match(/v?(\d+\.\d+\.\d+\S*)/);
  return { version: m ? m[1]! : null, path: w.out.split("\n").pop()!.trim() };
}

/** Download, check and install the pinned binary into ~/.local/bin. */
export function installBinary(): { ok: boolean; line: string } {
  const a = archive();
  if (!a) return { ok: false, line: `no pinned treehouse archive for ${process.platform}-${process.arch}` };
  const tmp = mkdtempSync(join(tmpdir(), "opsbot-treehouse-"));
  try {
    const file = join(tmp, a.name);
    const dl = run("curl", ["-fsSL", "-o", file, a.url]);
    if (dl.code !== 0) return { ok: false, line: `download failed: ${(dl.err.split("\n").find((l) => l.trim()) ?? `exit ${dl.code}`).trim()}` };
    const got = createHash("sha256").update(readFileSync(file)).digest("hex");
    if (got !== a.sha256) return { ok: false, line: `refused ${a.name}: its SHA-256 is ${got}, the kit pins ${a.sha256}` };
    const x = run("tar", ["xzf", file, "-C", tmp, "treehouse"]);
    if (x.code !== 0 || !existsSync(join(tmp, "treehouse"))) return { ok: false, line: `could not unpack ${a.name}: ${x.err.trim() || `exit ${x.code}`}` };
    mkdirSync(dirname(BIN()), { recursive: true });
    chmodSync(join(tmp, "treehouse"), 0o755);
    renameSync(join(tmp, "treehouse"), BIN());
    return { ok: true, line: `treehouse v${TREEHOUSE_VERSION} into ${BIN().replace(home(), "~")} (SHA-256 checked)` };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

const myUid = () => (typeof process.getuid === "function" ? process.getuid() : userInfo().uid);

function ownerAndMode(p: string): { uid: number; mode: number } | null {
  try {
    const s = statSync(p);
    return s.isDirectory() ? { uid: s.uid, mode: s.mode & 0o777 } : null;
  } catch {
    return null;
  }
}

function writable(p: string): boolean {
  try {
    accessSync(p, constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

/** The nearest existing directory at or above `p`. */
function existingAncestor(p: string): string {
  let d = resolve(p);
  while (!existsSync(d) && dirname(d) !== d) d = dirname(d);
  return d;
}

export interface Step { piece: string; state: "ok" | "added" | "would" | "failed"; detail: string }

/** `worktrees install`: each step only when needed. */
export function installSteps(h: HostConfig, dry: boolean): { steps: Step[]; rootOnly: string[] } {
  const info = hostRoot(h);
  const steps: Step[] = [];
  const rootOnly: string[] = [];
  const user = userInfo().username;
  const step = (piece: string, state: Step["state"], detail: string) => steps.push({ piece, state, detail });

  // 1. treehouse at the pinned version
  const have = installedVersion();
  if (have.version === TREEHOUSE_VERSION) step("treehouse", "ok", `v${have.version} · ${have.path}`);
  else if (dry) step("treehouse", "would", `install v${TREEHOUSE_VERSION} from ${archive()?.url ?? "(no archive pinned for this machine)"} into ${BIN()}, after checking its SHA-256${have.version ? ` (replacing v${have.version})` : ""}`);
  else {
    const r = installBinary();
    step("treehouse", r.ok ? "added" : "failed", r.line);
  }

  // 2. the root directory
  const own = ownerAndMode(info.root);
  if (own) {
    step("worktree root", own.uid === myUid() ? "ok" : "failed", own.uid === myUid() ? info.root : `${info.root} is owned by uid ${own.uid}, not this user`);
  } else {
    const parent = existingAncestor(info.root);
    if (writable(parent)) {
      if (dry) step("worktree root", "would", `mkdir -m 700 ${info.root}`);
      else {
        mkdirSync(info.root, { recursive: true, mode: 0o700 });
        step("worktree root", "added", info.root);
      }
    } else {
      const cmd = `sudo install -d -o ${user} -g ${user} -m 700 ${info.root}`;
      rootOnly.push(cmd);
      step("worktree root", dry ? "would" : "failed", `${parent} is not writable by ${user}: as root, ${cmd}`);
    }
  }

  // 3. the pool directory, 700
  const pool = ownerAndMode(info.pool);
  const rootReady = existsSync(info.root) && ownerAndMode(info.root)?.uid === myUid();
  if (pool && pool.uid === myUid() && pool.mode === 0o700) step("pool dir", "ok", `${info.pool} mode 700`);
  else if (pool && pool.uid !== myUid()) step("pool dir", "failed", `${info.pool} is owned by uid ${pool.uid}, not this user`);
  else if (dry || !rootReady) step("pool dir", "would", pool ? `chmod 700 ${info.pool}` : `mkdir -m 700 ${info.pool}`);
  else if (pool) {
    chmodSync(info.pool, 0o700);
    step("pool dir", "added", `${info.pool} tightened to mode 700`);
  } else {
    mkdirSync(info.pool, { mode: 0o700 });
    chmodSync(info.pool, 0o700);
    step("pool dir", "added", `${info.pool} mode 700`);
  }

  // 4. the root where treehouse reads it
  const env = worktreeEnv(info.root);
  const files: Array<[string, string, string | null]> = [
    ["treehouse config", USER_CONFIG(), withTomlRoot(readText(USER_CONFIG()), info.root)],
    ["environment.d", ENV_FILE(), envText(env)],
    [".bashrc", join(home(), ".bashrc"), withWorktreeBlock(readText(join(home(), ".bashrc")), wtBlock(env))],
  ];
  for (const [piece, p, want] of files) {
    const cur = readText(p);
    if (cur === want) step(piece, "ok", p.replace(home(), "~"));
    else if (dry) step(piece, "would", `write ${p.replace(home(), "~")}:\n${want}`);
    else {
      mkdirSync(dirname(p), { recursive: true });
      writeFileSync(p, want!);
      step(piece, "added", p.replace(home(), "~"));
    }
  }
  return { steps, rootOnly };
}

// ------------------------------------------------------------------ status

export interface Mount { device: string; mountpoint: string; fstype: string }

const REAL_FS = new Set(["ext2", "ext3", "ext4", "xfs", "btrfs", "zfs", "f2fs", "jfs", "reiserfs", "bcachefs", "nilfs2"]);
const SYSTEM_MOUNT = /^\/(boot|snap|proc|sys|dev|run|var\/lib\/(docker|containerd|snapd))(\/|$)/;

export function readMounts(): Mount[] {
  const text = readText(process.env.OPSBOT_HOST_MOUNTS || "/proc/mounts") ?? "";
  const un = (s: string) => s.replace(/\\(\d{3})/g, (_, o) => String.fromCharCode(parseInt(o, 8)));
  return text.split("\n").filter(Boolean).map((l) => {
    const [device = "", mountpoint = "", fstype = ""] = l.split(/\s+/);
    return { device: un(device), mountpoint: un(mountpoint), fstype };
  });
}

export function mountOf(path: string, mounts: Mount[]): Mount | null {
  let best: Mount | null = null;
  for (const m of mounts) {
    const mp = m.mountpoint;
    if (path === mp || path.startsWith(mp === "/" ? "/" : `${mp}/`)) if (!best || mp.length >= best.mountpoint.length) best = m;
  }
  return best;
}

/** A data filesystem's directory for this user, when the root shares `/`'s filesystem; else null. */
export function dataDiskAdvice(o: { rootOnSlash: boolean; mounts: Mount[]; user: string; uid: number; slashDevice: string; owned: (p: string) => boolean }): string | null {
  if (!o.rootOnSlash) return null;
  for (const m of o.mounts) {
    if (!REAL_FS.has(m.fstype) || m.mountpoint === "/" || SYSTEM_MOUNT.test(m.mountpoint) || m.device === o.slashDevice) continue;
    for (const d of [join(m.mountpoint, o.user), join(m.mountpoint, "home", o.user)]) if (o.owned(d)) return d;
  }
  return null;
}

const human = (n: number) => (n >= 1e12 ? `${(n / 1e12).toFixed(1)} TB` : n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.round(n / 1e6)} MB`);

/** What treehouse would resolve as its pool root, by its own precedence, from the bot's shell in the checkout. */
export function resolvedPool(h: HostConfig): { pool: string; source: string } {
  const homeDir = home();
  const toPool = (v: string, base: string | null) => {
    const ex = v.replace(/\$\{?HOME\}?/g, homeDir);
    const abs = isAbsolute(ex) ? ex : resolve(base ?? homeDir, ex);
    return join(normalize(abs), ".treehouse");
  };
  const env = (shell('printf "@@%s@@" "$TREEHOUSE_ROOT"').out.match(/@@(.*)@@/) ?? [])[1]?.trim() ?? "";
  if (env) return { pool: toPool(env, h.root), source: "TREEHOUSE_ROOT in the bot's shell" };
  if (h.root && existsSync(join(h.root, "treehouse.toml"))) {
    const r = tomlRoot(readText(join(h.root, "treehouse.toml")));
    return r ? { pool: toPool(r, h.root), source: "the checkout's treehouse.toml" } : { pool: join(homeDir, ".treehouse"), source: "the default: the checkout's treehouse.toml sets no root and hides the user config" };
  }
  const u = tomlRoot(readText(USER_CONFIG()));
  if (u) return { pool: toPool(u, h.root), source: "the user config" };
  return { pool: join(homeDir, ".treehouse"), source: "the default" };
}

export function worktreeRows(h: HostConfig, cli: string): Row[] {
  const rows: Row[] = [];
  const add = (piece: string, ok: boolean | "differs", detail: string, fix: string) =>
    rows.push({ piece, state: ok === true ? "ok" : ok === "differs" ? "differs" : "missing", detail, fix: ok === true ? "" : fix });
  let info: RootInfo;
  try {
    info = hostRoot(h);
  } catch (e) {
    add("worktree root", "differs", (e as Error).message, "fix host.worktrees.root in opsbot.json");
    return rows;
  }
  const install = `${cli} worktrees install`;
  const have = installedVersion();
  add("treehouse", have.version === TREEHOUSE_VERSION ? true : have.version ? "differs" : false,
    have.version ? `v${have.version} · ${have.path}${have.version === TREEHOUSE_VERSION ? "" : ` (the kit pins v${TREEHOUSE_VERSION})`}` : "not on PATH", install);

  const user = userInfo().username;
  const own = ownerAndMode(info.root);
  const rootFix = own || writable(existingAncestor(info.root)) ? install : `as root: sudo install -d -o ${user} -g ${user} -m 700 ${info.root}, then ${install}`;
  add("worktree root", own?.uid === myUid() ? true : own ? "differs" : false, `${info.root} (${info.source})${own && own.uid !== myUid() ? ` owned by uid ${own.uid}` : own ? "" : ": missing"}`, rootFix);
  const pool = ownerAndMode(info.pool);
  add("worktree pool dir", pool && pool.uid === myUid() && pool.mode === 0o700 ? true : pool ? "differs" : false, pool ? `${info.pool} mode ${pool.mode.toString(8)}` : `${info.pool}: missing`, install);

  // the filesystem: where the root is, how much room, and whether a data disk is the better place
  const mounts = readMounts();
  const anc = existingAncestor(info.root);
  const m = mountOf(anc, mounts);
  let free = "free space unknown";
  try {
    const s = statfsSync(anc);
    free = `${human(Number(s.bavail) * Number(s.bsize))} free`;
  } catch { /* shown as unknown */ }
  let rootOnSlash = false;
  try {
    rootOnSlash = statSync(anc).dev === statSync("/").dev;
  } catch { /* unknown: no advice */ }
  const slash = mountOf("/", mounts);
  const advice = dataDiskAdvice({
    rootOnSlash, mounts, user, uid: myUid(), slashDevice: slash?.device ?? "",
    owned: (p) => ownerAndMode(p)?.uid === myUid(),
  });
  add("worktree filesystem", advice ? "differs" : true,
    `${m ? `${m.mountpoint} (${m.fstype}, ${m.device})` : "mount unknown"} · ${free}${advice ? ` · on the same filesystem as /, while ${advice} is on a data disk` : ""}`,
    advice ? `set host.worktrees.root to ${advice} in opsbot.json, commit it, then ${install}` : "");

  const cfg = tomlRoot(readText(USER_CONFIG()));
  add("treehouse config", cfg === info.root ? true : cfg === undefined ? false : "differs", cfg === undefined ? `${USER_CONFIG().replace(home(), "~")}: no root` : `root = ${cfg}`, install);

  const env = worktreeEnv(info.root);
  const envD = envDAll();
  const inEnvD = Object.entries(env).every(([k, v]) => new RegExp(`^${k}=${v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "m").test(envD));
  add("env TREEHOUSE_ROOT (environment.d)", inEnvD, inEnvD ? info.root : "absent or different", install);
  const bashrc = readText(join(home(), ".bashrc"));
  const b = bashrcState(bashrc, "TREEHOUSE_ROOT");
  const nu = bashrcState(bashrc, "TREEHOUSE_NO_UPDATE_CHECK");
  add("env TREEHOUSE_ROOT (.bashrc)", b.value === info.root && b.beforeGuard && nu.value === "1" ? true : b.value === null ? false : "differs",
    b.value === null ? "absent" : `${b.value}${b.beforeGuard ? "" : " (below the interactive guard)"}`, install);

  const r = resolvedPool(h);
  add("treehouse resolves", resolve(r.pool) === resolve(info.pool) ? true : "differs", `${r.pool} (from ${r.source})`,
    r.source.includes("treehouse.toml") ? `remove root from the checkout's treehouse.toml, or set TREEHOUSE_ROOT: ${install}` : install);
  return rows;
}

/** Docker: the CLI, the group (in the database and in this session), and `docker info`. */
export function dockerRows(h: HostConfig): Row[] {
  if (!dockerOn(h)) return [];
  const rows: Row[] = [];
  const add = (piece: string, ok: boolean | "differs", detail: string, fix: string) =>
    rows.push({ piece, state: ok === true ? "ok" : ok === "differs" ? "differs" : "missing", detail, fix: ok === true ? "" : fix });
  const user = userInfo().username;
  const uid = myUid();
  const relogin = `then a new login; for a lingering user, sudo systemctl restart user@${uid}.service (it stops the user's services) or a reboot`;
  const groupFix = `as root: sudo usermod -aG docker ${user}, ${relogin}. The docker group is root on the host: set host.docker to false where the bot must not have it`;
  const cli = shell("command -v docker");
  const where = cli.out.split("\n").pop()!.trim();
  add("docker", cli.code === 0 && !!where, where || "not on PATH", "as root: install Docker Engine (https://docs.docker.com/engine/install/)");
  const db = shell(`id -nG ${user}`).out.split("\n").pop()!.split(/\s+/);
  const now = shell("id -nG").out.split("\n").pop()!.split(/\s+/);
  const inDb = db.includes("docker");
  const inSession = now.includes("docker");
  add("docker group", inDb && inSession ? true : inDb ? "differs" : false,
    inDb && inSession ? `${user} is in docker` : inDb ? `${user} is in docker, but this session started before it was added` : `${user} is not in docker`,
    inDb ? relogin.replace(/^then /, "") : groupFix);
  const info = shell("docker info --format '{{.ServerVersion}}'");
  add("docker access", info.code === 0, info.code === 0 ? `server ${info.out.trim().split("\n").pop()}` : "docker info failed as this user", inDb ? relogin.replace(/^then /, "") : groupFix);
  return rows;
}
