/**
 * The bot's worktrees, the strays and the processes they leave (specs/skills/opsbot-core.md,
 * Worktrees). Every worktree should be a lease from the treehouse pool (treehouse.ts); any other
 * git worktree of the bot's repositories is a stray, and so is a clone of them in a temporary
 * directory. This module only looks, and removes a stray worktree when every test says it is
 * safe; it never stops a process.
 */
import { existsSync, readdirSync, readFileSync, readlinkSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve, sep } from "node:path";
import { git, gitPath, run } from "./repo.js";
import { trySettings } from "./settings.js";
import { staleSheetPaths } from "./sync.js";
import { inPool, leaseRepos, rootFrom, rootSetting } from "./treehouse.js";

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
 * Processes owned by this user whose working directory or command line points into one of
 * `dirs` (the stray worktrees and temporary clones, each with how to name it), into the
 * checkout's `.scratch/`, or at a path inside the checkout (or one of `dirs`) that no longer
 * exists: a removed worktree or scratch folder. Processes elsewhere, and in the pool's slots
 * (treehouse lists those), are never reported here. Linux only (`/proc`); elsewhere none are
 * listed and `note` says why.
 */
export function strayProcesses(root: string, dirs: Array<{ path: string; label: string }>, now: number): { rows: StrayProcess[]; note: string | null } {
  if (!existsSync("/proc/self/stat")) return { rows: [], note: "no /proc here: processes are not listed" };
  const uid = process.getuid?.();
  const btime = bootTime();
  const others = dirs.map((d) => resolve(d.path));
  const labelOf = new Map(dirs.map((d) => [resolve(d.path), d.label]));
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
        if (w) return `${labelOf.get(w) ?? "worktree"} ${relOrAbs(root, w)}`;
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

// ------------------------------------------------------------------ the pool and the strays

/** The pool directory from the checkout's settings, or null when the root cannot be read (a bad
 * setting: `settings validate` names it, and every worktree then reads as a stray). */
export function poolOf(checkout: string): string | null {
  try {
    const s = trySettings(checkout);
    return rootFrom(s ? (s.worktrees.root ?? undefined) : rootSetting(checkout), checkout).pool;
  } catch {
    return null;
  }
}

export interface RepoView {
  repo: string;
  /** The repository's worktrees in the pool (leased or not). */
  pool: Worktree[];
  /** Every other worktree but the checkout itself. */
  strays: Worktree[];
}

export function repoView(repo: string, pool: string | null, now: number): RepoView {
  const all = listWorktrees(repo, now).filter((w) => !w.main);
  const isPool = (w: Worktree) => pool !== null && inPool(w.path, pool);
  return { repo, pool: all.filter(isPool), strays: all.filter((w) => !isPool(w)) };
}

/** A pool worktree whose branch is merged or gone: its lease is due back. */
export const dueBack = (w: Worktree) => !w.missing && w.branch !== null && (w.merged || w.gone);

export interface Clone {
  path: string;
  url: string;
  branch: string | null;
  dirty: number | null;
  unpushed: number | null;
}

/** Where a bot leaves throwaway clones: the temp directories and the checkout's `.scratch/`. */
export function cloneRoots(checkout: string): string[] {
  const env = process.env.OPSBOT_CLONE_DIRS;
  if (env !== undefined) return env.split(":").filter(Boolean);
  return [...new Set(["/tmp", "/var/tmp", tmpdir(), process.env.TMPDIR ?? "", join(checkout, ".scratch")].filter(Boolean).map((d) => resolve(d)))];
}

const normUrl = (u: string) => u.trim().replace(/\.git$/, "").replace(/\/+$/, "").replace(/^git@([^:]+):/, "https://$1/").replace(/^ssh:\/\/git@/, "https://").toLowerCase();

/** Clones of `urls` owned by this user directly in, or one level below, each of `roots`. Reads
 * each candidate's `.git/config` as text: no git call for a directory that is not one. */
export function tempClones(urls: string[], roots: string[], skip: string[]): Clone[] {
  const want = new Set(urls.filter(Boolean).map(normUrl));
  if (!want.size) return [];
  const uid = process.getuid?.();
  const skipped = skip.map((p) => resolve(p));
  const out: Clone[] = [];
  const seen = new Set<string>();
  const look = (dir: string) => {
    if (seen.has(dir) || skipped.some((p) => p === dir)) return;
    seen.add(dir);
    let text: string;
    try {
      const st = statSync(join(dir, ".git"));
      if (!st.isDirectory() || (uid !== undefined && st.uid !== uid)) return;
      text = readFileSync(join(dir, ".git", "config"), "utf8");
    } catch {
      return;
    }
    const url = [...text.matchAll(/^\s*url\s*=\s*(.+)$/gm)].map((m) => m[1]!.trim()).find((u) => want.has(normUrl(u)));
    if (!url) return;
    const b = git(dir, ["symbolic-ref", "-q", "--short", "HEAD"]);
    const st = git(dir, ["status", "--porcelain", "--untracked-files=normal"]);
    const up = git(dir, ["rev-list", "--count", "--branches", "--not", "--remotes"]);
    out.push({
      path: dir,
      url,
      branch: b.code === 0 ? b.stdout.trim() || null : null,
      dirty: st.code === 0 ? count(st.stdout) : null,
      unpushed: up.code === 0 ? Number(up.stdout.trim()) : null,
    });
  };
  for (const r of roots) {
    let names: string[];
    try {
      names = readdirSync(r);
    } catch {
      continue;
    }
    for (const n of names) {
      const d = join(r, n);
      look(d);
      let sub: string[] = [];
      try {
        if (statSync(d).isDirectory() && (uid === undefined || statSync(d).uid === uid)) sub = readdirSync(d);
      } catch {
        sub = [];
      }
      for (const m of sub.slice(0, 200)) look(join(d, m));
    }
  }
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

export const cloneSafe = (c: Clone) => c.dirty === 0 && c.unpushed === 0;

/** `origin`'s URL of a repository, or "". */
export function originUrl(repo: string): string {
  const r = git(repo, ["remote", "get-url", "origin"]);
  return r.code === 0 ? r.stdout.trim() : "";
}

// ------------------------------------------------------------------ the one-line report

/** The one line a cycle's close and the cold-start pack carry, or null when nothing is due. Git
 * only: no fetch, no treehouse call. */
export function worktreesLine(root: string, now: number, cli: string): string | null {
  let strays = 0;
  let due = 0;
  const dirs: Array<{ path: string; label: string }> = [];
  try {
    const pool = poolOf(root);
    for (const repo of leaseRepos(root)) {
      const v = repoView(repo, pool, now);
      strays += v.strays.filter(stale).length;
      due += v.pool.filter(dueBack).length;
      dirs.push(...v.strays.map((w) => ({ path: w.path, label: "stray" })));
    }
  } catch {
    return null;
  }
  const procs = strayProcesses(root, dirs, now).rows.length;
  if (!strays && !due && !procs) return null;
  const n = (k: number, one: string, many: string) => `${k} ${k === 1 ? one : many}`;
  const parts = [
    due ? `${n(due, "leased worktree", "leased worktrees")} whose branch merged or is gone (return ${due === 1 ? "it" : "them"})` : null,
    strays ? `${n(strays, "stale stray worktree", "stale stray worktrees")} outside the pool` : null,
    procs ? n(procs, "stray process", "stray processes") : null,
  ].filter(Boolean);
  return `worktrees: ${parts.join(", ")}; run \`${cli} worktrees\`, return what is done, \`--prune\` the strays, and stop what you started`;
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

