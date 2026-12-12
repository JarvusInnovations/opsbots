/**
 * The worktree pool (specs/skills/opsbot-core.md, Worktrees; specs/skills/opsbot-host.md,
 * Worktrees): the root from opsbot.json, treehouse run with that root, its status, the bot's
 * own record of what it leased, and the checks that say whether returning a worktree would lose
 * anything. Treehouse (https://github.com/kunchenguid/treehouse, MIT) owns the pool; this module
 * only calls it.
 */
import { siblingInvocation } from "./invocation.js";
import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, join, normalize, resolve, sep } from "node:path";
import { AxiError } from "axi-sdk-js";
import { git, gitPath, run, type RunResult } from "./repo.js";

/** The release the kit installs and is tested against; the host installs exactly this one. */
export const TREEHOUSE_VERSION = "3.1.8";
/** SHA-256 of each release archive, from that release's checksums.txt. A version bump moves these
 * with it, in the same pull request. */
export const TREEHOUSE_SHA256: Record<string, string> = {
  "linux-amd64": "bd6227d909ba8046263ae5d4e072ccbcf43010cac9d7289b1262126510edfeed",
  "linux-arm64": "3d1c02c8ab13049709ace66be51d99b72fe7b6d0b73d0d0efd90f226e1aa87d1",
};

/** The environment every treehouse call, and every session `start` launches, carries. */
export const TREEHOUSE_ENV = { TREEHOUSE_NO_UPDATE_CHECK: "1" } as const;
/** The mark `start` leaves beside the worktree hooks it passes; session drift reads it. */
export const WORKTREE_HOOKS_ENV = "OPSBOT_WORKTREE_HOOKS";

// ------------------------------------------------------------------ the root

const VOLATILE = ["/tmp", "/var/tmp", "/dev/shm", "/run", "/proc", "/sys"];

/** Places a root may not be in. `OPSBOT_VOLATILE_DIRS` (`:`-separated) replaces the list, for tests. */
export function volatileDirs(): string[] {
  const env = process.env.OPSBOT_VOLATILE_DIRS;
  if (env !== undefined) return env.split(":").filter(Boolean);
  const t = tmpdir();
  return [...new Set([...VOLATILE, ...(t && t !== "/" ? [t] : [])])];
}

export const inside = (p: string, dir: string) => p === dir || p.startsWith(dir.endsWith(sep) ? dir : dir + sep);

/** `~` and `~/x` against the home directory; anything else as written, normalized. */
export function expandHome(v: string, home: string = homedir()): string {
  if (v === "~") return home;
  if (v.startsWith("~/")) return normalize(join(home, v.slice(2)));
  return normalize(v);
}

function realOr(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
}

/** What is wrong with `host.worktrees.root`; empty when nothing. `checkout` adds the test that
 * it is not the bot's checkout or inside it. */
export function rootProblems(v: unknown, opts: { home?: string; checkout?: string | null } = {}): string[] {
  if (v === undefined) return [];
  if (typeof v !== "string" || !v.trim()) return ["host.worktrees.root must be a non-empty string (an absolute path; ~/ allowed)"];
  if (v.includes("$")) return [`host.worktrees.root ${JSON.stringify(v)} uses a variable; write the path out (~/ is allowed)`];
  if (v.startsWith("~") && v !== "~" && !v.startsWith("~/")) return [`host.worktrees.root ${JSON.stringify(v)}: only ~ and ~/ are expanded`];
  const abs = expandHome(v, opts.home);
  if (!isAbsolute(abs)) return [`host.worktrees.root ${JSON.stringify(v)} must be an absolute path (or start with ~/)`];
  const problems: string[] = [];
  for (const d of volatileDirs()) {
    if (inside(abs, d) || inside(realOr(abs), realOr(d))) {
      problems.push(`host.worktrees.root ${JSON.stringify(v)} is inside ${d}, which does not keep its contents; choose a directory on a disk that does`);
      break;
    }
  }
  if (opts.checkout) {
    const c = resolve(opts.checkout);
    if (inside(abs, c) || inside(realOr(abs), realOr(c))) problems.push(`host.worktrees.root ${JSON.stringify(v)} is the bot's checkout or inside it; worktrees go outside the checkout`);
  }
  return problems;
}

/** Problems with `host.worktrees` as a whole (the one block of `host` the core reads). */
export function hostWorktreesProblems(host: unknown, checkout?: string | null): string[] {
  if (typeof host !== "object" || host === null || Array.isArray(host)) return [];
  const w = (host as Record<string, unknown>).worktrees;
  if (w === undefined) return [];
  if (typeof w !== "object" || w === null || Array.isArray(w)) return ["host.worktrees must be an object ({root})"];
  const o = w as Record<string, unknown>;
  const out = Object.keys(o).filter((k) => k !== "root" && k !== "//").map((k) => `unknown key host.worktrees.${k}`);
  return [...out, ...rootProblems(o.root, { checkout })];
}

export interface RootInfo {
  /** The absolute treehouse root. */
  root: string;
  /** `<root>/.treehouse`, which holds every repository's pool. */
  pool: string;
  source: "opsbot.json" | "default";
}

/** The root from the `host.worktrees.root` value (as written, or undefined), checked; a bad one
 * stops the command (exit 2). */
export function rootFrom(value: unknown, checkout: string | null, home: string = homedir()): RootInfo {
  const problems = rootProblems(value, { home, checkout });
  if (problems.length) throw new AxiError(problems[0]!, "VALIDATION_ERROR", ["Fix host.worktrees.root in opsbot.json, then run `settings validate`"]);
  const root = typeof value === "string" ? expandHome(value, home) : home;
  return { root, pool: join(root, ".treehouse"), source: typeof value === "string" ? "opsbot.json" : "default" };
}

/** `host.worktrees.root` as written in the checkout's opsbot.json (working tree), or undefined:
 * for when the settings as a whole do not load. */
export function rootSetting(checkout: string): unknown {
  try {
    const j = JSON.parse(readFileSync(join(checkout, "opsbot.json"), "utf8"));
    return j?.host?.worktrees?.root;
  } catch {
    return undefined;
  }
}

export function inPool(path: string, pool: string): boolean {
  return inside(resolve(path), resolve(pool)) || inside(realOr(path), realOr(pool));
}

// ------------------------------------------------------------------ running treehouse

/** The treehouse binary: `OPSBOT_TREEHOUSE` (tests), else `treehouse` on PATH. */
export function treehouseBin(): string {
  return process.env.OPSBOT_TREEHOUSE || "treehouse";
}

export function th(root: string, cwd: string, args: string[], timeoutMs = 300_000): RunResult {
  return run(treehouseBin(), ["--root", root, ...args], { cwd, env: { ...process.env, ...TREEHOUSE_ENV }, timeoutMs });
}

/** The last thing treehouse said, for an error line. */
export function lastSaid(r: RunResult): string {
  const lines = `${r.stderr}\n${r.stdout}`.split("\n").map((l) => l.replace(/^🌳\s*/u, "").trim()).filter(Boolean);
  return (lines.pop() ?? `exit ${r.code}`).slice(0, 300);
}

export function missingTreehouse(r: RunResult): boolean {
  return r.code === 127;
}

export function installHint(): string {
  return `Install it as the bot's user: ${siblingInvocation("opsbot-host")} worktrees install (the opsbot-host skill)`;
}

let ifCleanCache: boolean | null = null;
/** Whether the installed treehouse has `return --if-clean` (released after 3.1.8). */
export function hasIfClean(): boolean {
  if (ifCleanCache === null) {
    const r = run(treehouseBin(), ["return", "--help"], { env: { ...process.env, ...TREEHOUSE_ENV } });
    ifCleanCache = r.code === 0 && r.stdout.includes("--if-clean");
  }
  return ifCleanCache;
}

export interface Slot {
  name: string;
  path: string;
  status: string;
  branch: string;
  lease_id: string;
  lease_holder: string;
  leased_at: string | null;
  processes: Array<{ pid: number; name: string }>;
}

/** The pool of the repository at `repo`, from `treehouse status --json`; null with the reason when
 * it cannot be read. */
export function poolStatus(root: string, repo: string): { slots: Slot[] } | { error: string; missing: boolean } {
  const r = th(root, repo, ["status", "--json"], 120_000);
  if (r.code !== 0) return { error: lastSaid(r), missing: missingTreehouse(r) };
  try {
    const j = JSON.parse(r.stdout || "[]");
    if (!Array.isArray(j)) return { error: "treehouse status --json did not print a list", missing: false };
    return {
      slots: j.map((s: Record<string, unknown>) => ({
        name: String(s.name ?? ""),
        path: String(s.path ?? ""),
        status: String(s.status ?? ""),
        branch: String(s.branch ?? ""),
        lease_id: String(s.lease_id ?? ""),
        lease_holder: String(s.lease_holder ?? ""),
        leased_at: typeof s.leased_at === "string" ? s.leased_at : null,
        processes: Array.isArray(s.processes) ? (s.processes as Array<{ pid: number; name: string }>) : [],
      })),
    };
  } catch (e) {
    return { error: `treehouse status --json: ${(e as Error).message}`, missing: false };
  }
}

/** The main checkout of the repository a path is in (a linked worktree's main checkout), or null. */
export function mainCheckout(path: string): string | null {
  const r = run("git", ["-C", path, "rev-parse", "--path-format=absolute", "--git-common-dir"]);
  if (r.code !== 0) return null;
  const common = r.stdout.trim();
  if (!common) return null;
  if (common.endsWith(`${sep}.git`)) return common.slice(0, -5);
  // a bare repository or a separate git dir: its top level as git reports it
  const t = run("git", ["-C", path, "rev-parse", "--show-toplevel"]);
  return t.code === 0 ? t.stdout.trim() || null : null;
}

// ------------------------------------------------------------------ the record

export interface LeaseRow {
  path: string;
  lease_id: string;
  holder: string;
  label: string;
  repo: string;
  branch: string | null;
  base: string | null;
  at: string;
}

const LEASES = "opsbot-worktree-leases.json";

export function readLeases(checkout: string): LeaseRow[] {
  try {
    const j = JSON.parse(readFileSync(gitPath(checkout, LEASES), "utf8"));
    return Array.isArray(j) ? (j as LeaseRow[]) : [];
  } catch {
    return [];
  }
}

export function writeLeases(checkout: string, rows: LeaseRow[]): void {
  writeFileSync(gitPath(checkout, LEASES), `${JSON.stringify(rows, null, 2)}\n`);
}

export function recordLease(checkout: string, row: LeaseRow): void {
  const rows = readLeases(checkout).filter((r) => resolve(r.path) !== resolve(row.path));
  rows.push(row);
  writeLeases(checkout, rows);
}

export function dropLease(checkout: string, path: string): void {
  const rows = readLeases(checkout);
  const kept = rows.filter((r) => resolve(r.path) !== resolve(path));
  if (kept.length !== rows.length) writeLeases(checkout, kept);
}

/** The repositories the bot has leased from: its checkout first, then each recorded one that still exists. */
export function leaseRepos(checkout: string): string[] {
  const out = [resolve(checkout)];
  for (const r of readLeases(checkout)) {
    const p = resolve(r.repo);
    if (!out.includes(p) && existsSync(p)) out.push(p);
  }
  return out;
}

// ------------------------------------------------------------------ what returning would lose

export interface Blockers {
  dirty: string[];
  unpushed: string[];
  processes: Array<{ pid: number; name: string }>;
  /** Commits on no branch and no remote-tracking branch: a reset orphans them. */
  orphaned: number;
}

/** What is in a worktree that returning it would lose. The same three tests as treehouse's
 * `return --if-clean`: uncommitted changes (untracked included), commits no remote-tracking ref
 * and the base contain, processes treehouse would stop. */
export function blockers(path: string, base: string | null, processes: Array<{ pid: number; name: string }>): Blockers {
  const s = git(path, ["status", "--porcelain=v1", "--untracked-files=all"]);
  const dirty = s.code === 0 ? s.stdout.split("\n").filter((l) => l.trim()).map((l) => l.slice(3)) : ["(git status failed)"];
  const not = ["--not", "--remotes", ...(base ? [base] : [])];
  const u = git(path, ["log", "--format=%h %s", "HEAD", ...not]);
  const unpushed = u.code === 0 ? u.stdout.split("\n").filter((l) => l.trim()) : ["(git log failed)"];
  const o = git(path, ["rev-list", "--count", "HEAD", "--not", "--branches", "--remotes"]);
  const orphaned = o.code === 0 ? Number(o.stdout.trim()) || 0 : 0;
  return { dirty, unpushed, processes, orphaned };
}

/** The base a slot's commits are judged against: `origin/<branch>` when it exists, else the local branch. */
export function baseRef(repo: string, branch: string | null): string | null {
  if (!branch) return null;
  for (const r of [`refs/remotes/origin/${branch}`, `refs/heads/${branch}`]) {
    if (git(repo, ["rev-parse", "--verify", "-q", r]).code === 0) return r;
  }
  return null;
}

export function blockerLines(b: Blockers): string[] {
  const out: string[] = [];
  const few = (xs: string[]) => `${xs.slice(0, 5).join(", ")}${xs.length > 5 ? ` and ${xs.length - 5} more` : ""}`;
  if (b.dirty.length) out.push(`dirty: ${b.dirty.length} file${b.dirty.length === 1 ? "" : "s"} with uncommitted changes (${few(b.dirty)})`);
  if (b.unpushed.length) out.push(`unpushed: ${b.unpushed.length} commit${b.unpushed.length === 1 ? "" : "s"} on no remote branch (${few(b.unpushed)})`);
  if (b.processes.length) out.push(`processes: ${b.processes.map((p) => `${p.name} (pid ${p.pid})`).join(", ")} running there`);
  return out;
}
