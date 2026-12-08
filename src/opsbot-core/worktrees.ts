/**
 * The checkout's worktrees and the stray processes they leave (specs/skills/opsbot-core.md,
 * Worktrees and stray processes). Bots dispatch builder agents into git worktrees; merged
 * branches' worktrees pile up, some locked, and processes started from a worktree or a scratch
 * directory keep running after the directory is gone. This module only looks, and removes a
 * worktree when every test says it is safe; it never stops a process.
 */
import { existsSync, readdirSync, readFileSync, readlinkSync, statSync, writeFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { git, gitPath, run } from "./repo.js";
import { staleSheetPaths } from "./sync.js";

export interface Worktree {
  /** Absolute path. */
  path: string;
  /** The branch checked out there (short name), or null when detached. */
  branch: string | null;
  /** The checkout itself: listed, never removed. */
  main: boolean;
  /** The directory is gone (git calls it prunable). */
  missing: boolean;
  /** The branch is merged into the default branch. */
  merged: boolean;
  /** The branch's upstream was deleted from origin. */
  gone: boolean;
  /** Files with uncommitted changes, untracked ones included; null when it cannot be read. */
  dirty: number | null;
  /** Commits on the branch that no remote branch and the default branch have; null when unknown. */
  unpushed: number | null;
  /** The lock's reason ("" when locked without one), or null when not locked. */
  locked: string | null;
  /** The pid the lock names, when it names one, and whether it is still running. */
  lockPid: number | null;
  lockLive: boolean;
  /** Seconds since the worktree was added. */
  ageS: number | null;
}

export interface StrayProcess {
  pid: number;
  ppid: number | null;
  ageS: number | null;
  cwd: string;
  cmd: string;
  /** What ties it to the checkout: `worktree <path>`, `.scratch/`, or `path gone`. */
  where: string;
}

const ADD_TIMEOUT_MS = 60_000;

/** The default branch as a ref to compare against: origin's HEAD, else the checkout's branch. */
export function defaultRef(root: string): string | null {
  const o = git(root, ["symbolic-ref", "-q", "refs/remotes/origin/HEAD"]);
  if (o.code === 0 && o.stdout.trim()) return o.stdout.trim();
  for (const name of ["main", "master", "develop"]) {
    if (git(root, ["rev-parse", "--verify", "-q", `refs/remotes/origin/${name}`]).code === 0) return `refs/remotes/origin/${name}`;
  }
  const main = git(root, ["worktree", "list", "--porcelain"]).stdout.split("\n").find((l) => l.startsWith("branch "));
  return main ? main.slice(7).trim() : null;
}

/** A pid the lock reason names (`pid 123`, `(123)`, or a bare number), or null. */
export function lockPidOf(reason: string): number | null {
  const m = reason.match(/\bpid[\s:=]*(\d+)/i) ?? reason.match(/\((\d+)\)/) ?? reason.match(/\b(\d{2,7})\b/);
  return m ? Number(m[1]) : null;
}

export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

const count = (s: string) => s.split("\n").filter((l) => l.trim()).length;

/** Every worktree of the checkout, the checkout itself first. */
export function listWorktrees(root: string, now: number): Worktree[] {
  const r = git(root, ["worktree", "list", "--porcelain"]);
  if (r.code !== 0) return [];
  const blocks = r.stdout.split("\n\n").map((b) => b.split("\n").filter(Boolean)).filter((b) => b.length);
  const def = defaultRef(root);
  const track = new Map<string, string>();
  for (const l of git(root, ["for-each-ref", "--format=%(refname:short)\t%(upstream)\t%(upstream:track)", "refs/heads"]).stdout.split("\n")) {
    const [b, up, t] = l.split("\t");
    if (b && up) track.set(b, t ?? "");
  }
  const admin = join(git(root, ["rev-parse", "--path-format=absolute", "--git-common-dir"]).stdout.trim(), "worktrees");
  const out: Worktree[] = [];
  blocks.forEach((b, i) => {
    const get = (k: string) => b.find((l) => l === k || l.startsWith(`${k} `));
    const path = (get("worktree") ?? "").slice(9);
    const br = get("branch");
    const branch = br ? br.slice(7).replace(/^refs\/heads\//, "") : null;
    const lockLine = get("locked");
    const locked = lockLine === undefined ? null : lockLine.slice(7).trim();
    const missing = get("prunable") !== undefined || !existsSync(path);
    const main = i === 0;
    let merged = false;
    if (branch && def && !main) merged = git(root, ["merge-base", "--is-ancestor", `refs/heads/${branch}`, def]).code === 0;
    const gone = branch ? (track.get(branch) ?? "").includes("gone") : false;
    let dirty: number | null = null;
    if (!missing && main) {
      // the checkout's records gitsheets wrote leave the index behind HEAD; that is not a person's
      // edit (sync.ts, gitsheets' stale index), so it is not counted
      const s = git(path, ["status", "--porcelain=v1", "-z", "--untracked-files=normal", "--no-renames"]);
      const stale = new Set(s.code === 0 ? staleSheetPaths(path) : []);
      dirty = s.code === 0 ? s.stdout.split("\0").filter((l) => l.length > 3 && !stale.has(l.slice(3))).length : null;
    } else if (!missing) {
      const s = git(path, ["status", "--porcelain", "--untracked-files=normal"]);
      dirty = s.code === 0 ? count(s.stdout) : null;
    }
    let unpushed: number | null = null;
    if (branch) {
      const u = git(root, ["rev-list", "--count", `refs/heads/${branch}`, "--not", "--remotes", ...(def ? [def] : [])]);
      unpushed = u.code === 0 ? Number(u.stdout.trim()) : null;
    } else if (!missing) {
      const u = git(path, ["rev-list", "--count", "HEAD", "--not", "--remotes", ...(def ? [def] : [])]);
      unpushed = u.code === 0 ? Number(u.stdout.trim()) : null;
    }
    const lockPid = locked !== null ? lockPidOf(locked) : null;
    let ageS: number | null = null;
    if (!main) {
      // the admin directory's gitdir file is written when the worktree is added
      const id = adminId(admin, path);
      const f = id ? join(admin, id, "gitdir") : null;
      try {
        if (f) ageS = Math.max(0, Math.floor((now - statSync(f).mtimeMs) / 1000));
      } catch {
        ageS = null;
      }
    }
    out.push({ path, branch, main, missing, merged, gone, dirty, unpushed, locked, lockPid, lockLive: lockPid !== null && alive(lockPid), ageS });
  });
  return out;
}

/** The name of the admin directory under `.git/worktrees/` that points at `path`. */
function adminId(admin: string, path: string): string | null {
  let ids: string[];
  try {
    ids = readdirSync(admin);
  } catch {
    return null;
  }
  for (const id of ids) {
    try {
      const gd = readFileSync(join(admin, id, "gitdir"), "utf8").trim();
      if (resolve(gd, "..") === resolve(path)) return id;
    } catch {
      // not a worktree's admin directory
    }
  }
  return null;
}

/** Stale: merged into the default branch or gone from origin, or its directory missing. */
export const stale = (w: Worktree) => !w.main && (w.missing || w.merged || w.gone);

/** Why a worktree is kept by `--prune`, or null when it may be removed. */
export function keepReason(w: Worktree): string | null {
  if (w.main) return "the checkout itself";
  if (w.missing) return null;
  if (!w.merged && !w.gone) return "its branch is neither merged nor gone from origin";
  if (w.dirty === null) return "its state cannot be read";
  if (w.dirty > 0) return `${w.dirty} file${w.dirty === 1 ? " has" : "s have"} uncommitted changes`;
  if (w.unpushed === null) return "whether it has unpushed commits cannot be read";
  if (w.unpushed > 0) return `${w.unpushed} commit${w.unpushed === 1 ? "" : "s"} not on any remote branch or the default branch`;
  if (w.locked !== null) {
    if (w.lockPid === null) return `locked${w.locked ? ` (${w.locked})` : ""}, by nothing that can be checked`;
    if (w.lockLive) return `locked by pid ${w.lockPid}, still running`;
  }
  return null;
}

// ------------------------------------------------------------------ processes

let clockTicks: number | null = null;
function ticks(): number {
  if (clockTicks === null) {
    const r = run("getconf", ["CLK_TCK"]);
    const n = Number(r.stdout.trim());
    clockTicks = r.code === 0 && n > 0 ? n : 100;
  }
  return clockTicks;
}

function bootTime(): number | null {
  try {
    const m = readFileSync("/proc/stat", "utf8").match(/^btime (\d+)$/m);
    return m ? Number(m[1]) : null;
  } catch {
    return null;
  }
}

const inside = (p: string, dir: string) => p === dir || p.startsWith(dir.endsWith(sep) ? dir : dir + sep);

/**
 * Processes owned by this user whose working directory or command line points into a worktree
 * of this checkout (the checkout itself aside), into its `.scratch/`, or at a path inside the
 * checkout (or a worktree of it) that no longer exists: a removed worktree or scratch folder.
 * Processes elsewhere are never this checkout's to report. Linux only (`/proc`); elsewhere none
 * are listed and `note` says why.
 */
export function strayProcesses(root: string, worktrees: Worktree[], now: number): { rows: StrayProcess[]; note: string | null } {
  if (!existsSync("/proc/self/stat")) return { rows: [], note: "no /proc here: processes are not listed" };
  const uid = process.getuid?.();
  const btime = bootTime();
  const others = worktrees.filter((w) => !w.main).map((w) => resolve(w.path));
  const top = resolve(root);
  const scratch = resolve(root, ".scratch");
  const me = process.pid;
  const rows: StrayProcess[] = [];
  let pids: string[] = [];
  try {
    pids = readdirSync("/proc").filter((d) => /^\d+$/.test(d));
  } catch {
    return { rows: [], note: "/proc cannot be read" };
  }
  for (const p of pids) {
    const pid = Number(p);
    if (pid === me || pid === process.ppid) continue;
    try {
      if (uid !== undefined && statSync(`/proc/${p}`).uid !== uid) continue;
      let cwd = readlinkSync(`/proc/${p}/cwd`);
      const gone = cwd.endsWith(" (deleted)");
      if (gone) cwd = cwd.slice(0, -" (deleted)".length);
      const argv = readFileSync(`/proc/${p}/cmdline`, "utf8").split("\0").filter(Boolean);
      if (argv.length === 0) continue; // a kernel thread or a zombie
      const ours = (x: string) => inside(x, top) || others.some((d) => inside(x, d));
      const hits = (x: string, missing: boolean) => {
        if (missing && ours(x)) return "path gone";
        const w = others.find((d) => inside(x, d));
        if (w) return `worktree ${relOrAbs(root, w)}`;
        if (inside(x, scratch)) return ".scratch/";
        return null;
      };
      let where = hits(cwd, gone);
      if (!where) for (const a of argv) if (a.startsWith("/") && (where = hits(a, !existsSync(a)))) break;
      if (!where) continue;
      const stat = readFileSync(`/proc/${p}/stat`, "utf8");
      const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
      const ppid = Number(fields[1]);
      const start = Number(fields[19]);
      const ageS = btime !== null && Number.isFinite(start) ? Math.max(0, Math.floor(now / 1000 - (btime + start / ticks()))) : null;
      rows.push({ pid, ppid: Number.isFinite(ppid) ? ppid : null, ageS, cwd: relOrAbs(root, cwd) + (gone ? " (gone)" : ""), cmd: argv.join(" ").slice(0, 200), where });
    } catch {
      // gone while reading, or not ours to read
    }
  }
  rows.sort((a, b) => a.pid - b.pid);
  return { rows, note: null };
}

export function relOrAbs(root: string, p: string): string {
  const r = relative(root, p);
  return r && !r.startsWith("..") && !r.startsWith(sep) ? r : r === "" ? "." : p;
}

// ------------------------------------------------------------------ pruning

export interface Removal {
  path: string;
  branch: string | null;
  removed: boolean;
  branch_deleted: boolean;
  note: string;
}

/** Remove one worktree that `keepReason` let through: unlock a lock whose holder is gone, remove,
 * then delete the branch when it is merged. Never forced. */
export function removeWorktree(root: string, w: Worktree): Removal {
  const rel = relOrAbs(root, w.path);
  if (w.missing) {
    const r = git(root, ["worktree", "prune"]);
    return { path: rel, branch: w.branch, removed: r.code === 0, branch_deleted: false, note: r.code === 0 ? "its directory was gone; git's record of it pruned" : firstErr(r.stderr) };
  }
  if (w.locked !== null) {
    const u = git(root, ["worktree", "unlock", w.path]);
    if (u.code !== 0) return { path: rel, branch: w.branch, removed: false, branch_deleted: false, note: `unlock failed: ${firstErr(u.stderr)}` };
  }
  const r = run("git", ["-C", root, "worktree", "remove", w.path], { timeoutMs: ADD_TIMEOUT_MS });
  if (r.code !== 0) return { path: rel, branch: w.branch, removed: false, branch_deleted: false, note: `git worktree remove failed: ${firstErr(r.stderr)}` };
  let deleted = false;
  let note = w.locked !== null ? `unlocked (pid ${w.lockPid} no longer running), removed` : "removed";
  if (w.branch && w.merged) {
    const d = git(root, ["branch", "-d", w.branch]);
    deleted = d.code === 0;
    note += deleted ? `; merged branch ${w.branch} deleted` : `; branch ${w.branch} kept: ${firstErr(d.stderr)}`;
  } else if (w.branch) note += `; branch ${w.branch} kept (gone from origin, not merged)`;
  return { path: rel, branch: w.branch, removed: true, branch_deleted: deleted, note };
}

const firstErr = (s: string) => (s.split("\n").find((l) => l.trim()) ?? "no message").trim().slice(0, 160);

// ------------------------------------------------------------------ the one-line report

/** The one line a cycle's close and the cold-start pack carry, or null when nothing is stale. */
export function worktreesLine(root: string, now: number, cli: string): string | null {
  let wts: Worktree[];
  try {
    wts = listWorktrees(root, now);
  } catch {
    return null;
  }
  const st = wts.filter(stale).length;
  const procs = strayProcesses(root, wts, now).rows.length;
  if (!st && !procs) return null;
  const parts = [st ? `${st} stale worktree${st === 1 ? "" : "s"} (merged, gone from origin, or missing)` : null, procs ? `${procs} stray process${procs === 1 ? "" : "es"}` : null].filter(Boolean);
  return `worktrees: ${parts.join(", ")}; run \`${cli} worktrees\`, then \`--prune\`, and stop what you started`;
}

const LOOKED = "opsbot-worktrees-looked";

/** The line for `cycle end`: the checkout is looked at once a day (the bot's local date), at the
 * first `cycle end` of the day, and the line is printed then when anything is stale; else null.
 * One look a day keeps the cost off every other cycle. */
export function worktreesDailyLine(root: string, now: number, timeZone: string, cli: string): string | null {
  const day = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(now));
  const f = gitPath(root, LOOKED);
  try {
    if (existsSync(f) && readFileSync(f, "utf8").trim() === day) return null;
  } catch {
    // an unreadable marker is told again
  }
  try {
    writeFileSync(f, `${day}\n`);
  } catch {
    // without the marker it looks again at the next cycle's end
  }
  return worktreesLine(root, now, cli);
}

