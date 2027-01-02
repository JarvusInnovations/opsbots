/**
 * `repo_sync: pull` (specs/behaviors/log-branch.md, "What this removes"): with nothing of the
 * loop's in the working tree, `cycle begin` fast-forwards the checkout itself. A checkout that is
 * behind and clean moves to its remote's head. One that cannot (a person's unpushed work, a
 * diverged branch, uncommitted changes) is a heartbeat item naming both commits, keyed by the
 * remote's head so it is said once per change, and the cycle goes on with what it has.
 *
 * `repo_sync: sync` (specs/skills/opsbot-core.md, The checkout and its remote) does that and also
 * sends the checkout's own commits up: the records the bot wrote through gitsheets and its memory
 * files, which nothing else pushes since the log moved to its own branch. Ahead only: a plain
 * push. Both moved: the checkout's own commits are rebased onto origin and pushed, never forced,
 * only when the tracked tree is clean and every one of them changes only paths under
 * `repo_sync_paths`; anything else leaves the checkout as it was and is one item, said once per
 * remote head. Under `repo_sync_theirs_paths` another writer has the last word: a conflict there
 * keeps origin's file, drops the bot's change to it, and is one item (Another writer's paths).
 */
import { existsSync, lstatSync, readdirSync, readFileSync, rmdirSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { git, gitPath, GUARDED_PATHS, guardedCommit, guardedReason, nowIso, pushCommits, run } from "./repo.js";
import { sheetConfig } from "./record.js";
import type { Settings } from "./settings.js";

const FETCH_TIMEOUT_MS = 60_000;

export interface SyncItem {
  key: string;
  at: string;
  conv: string;
  kind: string;
  from: string;
  text: string;
}

export interface SyncResult {
  /** `sync` only: null when there was nothing of the checkout's own to push; else whether it was
   * pushed, and why not. `dropped`: how many changes the rebase dropped for origin's;
   * `nothing`: they were all there was, so nothing was left to push. */
  push?: { ok: true; dropped?: number; nothing?: true } | { ok: false; why: string; dropped?: number } | null;
  /** HEAD moved: the program changed under the loop. */
  moved: boolean;
  /** The item to report when the checkout cannot fast-forward. */
  item: SyncItem | null;
  /** Why nothing was compared (no remote, the fetch failed); said on the cycle's line. */
  why: string | null;
}

const short = (h: string) => h.slice(0, 12);

/**
 * A commit of the checkout's own that changes a guarded path (`bin/`, `.github/`, the two
 * settings files), the kit's own code or the merge scope is never pushed by the sync: a person
 * merges it, or a kit release lands through `opsbot-github merge`. Nothing is pushed, nothing is
 * changed, and it is one item keyed by that commit, so it is said once.
 */
function guardedHold(root: string, branch: string): SyncResult | null {
  const g = guardedCommit(root);
  if (!g) return null;
  const why = guardedReason(g);
  return {
    moved: false,
    why: null,
    push: { ok: false, why },
    item: {
      key: `repo-sync:guarded:${g.commit}`,
      at: nowIso(),
      conv: "repo",
      kind: "repo-sync",
      from: "opsbot-core",
      text:
        g.kind === "kit"
          ? `The checkout's own commits were not pushed: ${why}. Nothing was changed: ${branch} stays where it is here, ahead of origin. Move that commit to a branch of its own and open a pull request; opsbot-github merge lands it when it is exactly a published kit release, and a person merges it otherwise. Take it off ${branch}; the commits after it are held until then.`
          : `The checkout's own commits were not pushed: ${why} (${g.kind === "merge-scope" ? "the merge scope" : g.kind === "send-scope" ? "mail-send's scope" : GUARDED_PATHS} wait${g.kind === "merge-scope" || g.kind === "send-scope" ? "s" : ""} for a person's merge). Nothing was changed: ${branch} stays where it is here, ahead of origin. Move that change to a branch of its own, open a pull request a person merges, and take it off ${branch}; the commits after it are held until then.`,
    },
  };
}

export function repoSync(root: string): SyncResult {
  const none: SyncResult = { moved: false, item: null, why: null };
  const b = git(root, ["symbolic-ref", "--short", "-q", "HEAD"]);
  if (b.code !== 0) return none; // a detached checkout follows nothing
  const branch = b.stdout.trim();
  if (git(root, ["remote", "get-url", "origin"]).code !== 0) return none;
  const f = run("git", ["-C", root, "fetch", "-q", "--no-tags", "origin", `+refs/heads/${branch}:refs/remotes/origin/${branch}`], { timeoutMs: FETCH_TIMEOUT_MS });
  if (f.code !== 0) {
    const err = f.stderr.split("\n").filter((l) => l.trim()).pop() ?? `exit ${f.code}`;
    // a remote without this branch has nothing to follow
    if (/couldn't find remote ref/i.test(f.stderr)) return none;
    return { ...none, why: `fetch failed: ${err.slice(0, 120)}` };
  }
  resetStaleSheetPaths(root);
  const head = git(root, ["rev-parse", "HEAD"]).stdout.trim();
  const theirs = git(root, ["rev-parse", "--verify", "-q", `refs/remotes/origin/${branch}`]).stdout.trim();
  if (!head || !theirs || head === theirs) return none;
  // ahead only: the cycle's own push sends it
  if (git(root, ["merge-base", "--is-ancestor", theirs, head]).code === 0) return none;
  const behind = git(root, ["merge-base", "--is-ancestor", head, theirs]).code === 0;
  let reason: string;
  if (behind) {
    // porcelain lines are `XY path`: a leading space is part of the line
    const dirty = git(root, ["status", "--porcelain", "--untracked-files=no"]).stdout.split("\n").filter((l) => l.trim());
    if (dirty.length === 0) {
      const m = git(root, ["merge", "--ff-only", "-q", theirs]);
      if (m.code === 0) return { moved: true, item: null, why: null };
      reason = `the fast-forward failed: ${(m.stderr.split("\n").find((l) => l.trim()) ?? `exit ${m.code}`).trim().slice(0, 160)}`;
    } else {
      const n = dirty.length;
      reason = `${n} file${n === 1 ? " has" : "s have"} uncommitted changes (${dirty.slice(0, 3).map((l) => l.slice(3)).join(", ")}${n > 3 ? ", …" : ""})`;
    }
  } else {
    reason = "the two have diverged (commits here that the remote does not have)";
  }
  const text = `The checkout cannot fast-forward to its remote: ${branch} is at ${short(head)} here and ${short(theirs)} on origin; ${reason}. The cycle goes on with the program at ${short(head)}. A person resolves it (commit, push or rebase); it is said again only when origin/${branch} moves.`;
  return {
    moved: false,
    item: { key: `repo-sync:${theirs}`, at: nowIso(), conv: "repo", kind: "repo-sync", from: "opsbot-core", text },
    why: null,
  };
}

// ------------------------------------------------------------------ gitsheets' stale index

/**
 * gitsheets-axi writes a record as a commit through git plumbing and leaves the checkout's index
 * and working tree as they were. `git status` then shows each record it wrote as a staged change
 * that would undo it: the old content, the file it removed, or no file where it added one. `pull`
 * and `sync` would read that as a person's uncommitted work and never move again.
 *
 * The safe rule. A path is stale, and is put back to HEAD, only when all of these hold:
 *   - it is under the `root` of a sheet configured at HEAD (`.gitsheets/*.toml`; a sheet with no
 *     root, or the repo itself, adds nothing);
 *   - it has no conflict entry in the index;
 *   - the index and the working tree hold the same thing: the same blob, or neither has the file
 *     (an index entry with a different file, a missing file or an untracked one is a person's);
 *   - that thing differs from HEAD, and equals what the path held at some commit in HEAD's
 *     first-parent history (within its last STALE_HISTORY changes), "absent" counting as a state.
 * Anything else under a sheet root is left alone and stays dirty. What is put back is a state git
 * already has in a commit, so nothing that exists only in the working tree is ever discarded.
 */
const STALE_HISTORY = 200;
const ABSENT = "absent";

const lit = (p: string) => `:(literal)${p}`;

/** The `root` of every sheet configured at HEAD (`.gitsheets/*.toml`), as clean prefixes. */
export function sheetRoots(root: string): string[] {
  const ls = git(root, ["ls-tree", "-z", "--name-only", "HEAD", "--", ".gitsheets/"]);
  if (ls.code !== 0) return [];
  const out: string[] = [];
  for (const f of ls.stdout.split("\0").filter((x) => x.endsWith(".toml"))) {
    const cfg = git(root, ["show", `HEAD:${f}`]);
    const r = cfg.code === 0 ? sheetRoot(cfg.stdout) : null;
    const c = r === null ? "" : cleanPrefix(r);
    if (c && !c.split("/").includes("..")) out.push(c);
  }
  return [...new Set(out)];
}

/** The blob at HEAD, or ABSENT. */
function headBlob(root: string, path: string): string {
  const r = git(root, ["ls-tree", "-z", "HEAD", "--", lit(path)]);
  const entry = r.stdout.split("\0").find((l) => l.endsWith(`\t${path}`));
  const m = entry?.match(/^\d+ blob ([0-9a-f]+)\t/);
  return m ? m[1]! : ABSENT;
}

/** The index's blob, ABSENT, or null when it holds a conflict or something not a plain blob. */
function indexBlob(root: string, path: string): string | null {
  const entries = git(root, ["ls-files", "-s", "-z", "--", lit(path)]).stdout.split("\0").filter((l) => l.endsWith(`\t${path}`));
  if (entries.length === 0) return ABSENT;
  if (entries.length > 1) return null;
  const m = entries[0]!.match(/^(100644|100755) ([0-9a-f]+) 0\t/);
  return m ? m[2]! : null;
}

/** The working tree file's blob (git's filters applied), ABSENT, or null when not a plain file. */
function treeBlob(root: string, path: string): string | null {
  let st;
  try {
    st = lstatSync(join(root, path));
  } catch {
    return ABSENT;
  }
  if (!st.isFile()) return null;
  const h = git(root, ["hash-object", `--path=${path}`, "--", path]);
  return h.code === 0 ? h.stdout.trim() : null;
}

/** Every state the path held in HEAD's first-parent history, within its last STALE_HISTORY changes. */
function pastStates(root: string, path: string): Set<string> {
  const r = git(root, ["log", "--first-parent", "--no-renames", "--raw", "--no-abbrev", "--format=", "-n", String(STALE_HISTORY), "HEAD", "--", lit(path)]);
  const out = new Set<string>();
  for (const line of r.stdout.split("\n")) {
    const m = line.match(/^:\d+ \d+ ([0-9a-f]+) ([0-9a-f]+) /);
    if (!m) continue;
    for (const b of [m[1]!, m[2]!]) out.add(/^0+$/.test(b) ? ABSENT : b);
  }
  return out;
}

/**
 * The paths under a sheet root whose index and working tree hold an earlier committed state of
 * that path that HEAD has moved past (the rule above). Reads only.
 */
export function staleSheetPaths(root: string, roots: string[] = sheetRoots(root)): string[] {
  if (roots.length === 0) return [];
  const st = git(root, ["status", "--porcelain=v1", "-z", "--untracked-files=no", "--no-renames", "--", ...roots.map(lit)]);
  if (st.code !== 0) return [];
  const paths = [...new Set(st.stdout.split("\0").filter((l) => l.length > 3).map((l) => l.slice(3)))];
  const out: string[] = [];
  for (const p of paths) {
    if (!under(p, roots)) continue;
    const idx = indexBlob(root, p);
    if (idx === null || treeBlob(root, p) !== idx) continue;
    if (idx === headBlob(root, p)) continue;
    if (pastStates(root, p).has(idx)) out.push(p);
  }
  return out;
}

/**
 * Put every stale path (staleSheetPaths) back to HEAD in the index and the working tree: a file
 * HEAD has is written from HEAD, one it lacks is removed (and directories it leaves empty, below
 * the sheet root). Returns the paths put back.
 */
export function resetStaleSheetPaths(root: string): string[] {
  const roots = sheetRoots(root);
  const stale = staleSheetPaths(root, roots);
  if (stale.length === 0) return [];
  if (git(root, ["reset", "-q", "HEAD", "--", ...stale.map(lit)]).code !== 0) return [];
  const present = stale.filter((p) => headBlob(root, p) !== ABSENT);
  if (present.length && git(root, ["checkout-index", "-f", "-q", "--", ...present]).code !== 0) return [];
  for (const p of stale.filter((x) => !present.includes(x))) {
    try {
      unlinkSync(join(root, p));
    } catch {
      // already gone
    }
    const top = roots.find((r) => under(p, [r]))!;
    for (let d = dirname(p); d !== top && d !== "." && d.startsWith(`${top}/`); d = dirname(d)) {
      try {
        if (readdirSync(join(root, d)).length) break;
        rmdirSync(join(root, d));
      } catch {
        break;
      }
    }
  }
  return stale;
}

// ------------------------------------------------------------------ repo_sync: sync

/** A path prefix as the allowlist compares it: `/`-separated, no empty, `.` or trailing parts. */
function cleanPrefix(p: string): string {
  return p.split(/[\\/]+/).filter((x) => x !== "" && x !== ".").join("/");
}

/** The `root` of a gitsheets config (`[gitsheet] root = '…'`), or null when it has none. */
export function sheetRoot(config: string): string | null {
  let section = "";
  for (const raw of config.split("\n")) {
    const line = raw.trim();
    const sec = line.match(/^\[([^\]]+)\]$/);
    if (sec) {
      section = sec[1]!.trim();
      continue;
    }
    if (section !== "gitsheet") continue;
    const m = line.match(/^root\s*=\s*(?:'([^']*)'|"([^"]*)")/);
    if (m) return m[1] ?? m[2] ?? null;
  }
  return null;
}

/**
 * The path prefixes the checkout's own commits may change for `sync` to rebase them: the
 * `repo_sync_paths` setting when set; otherwise the memory directory (`memory.dir`, unless memory
 * is off) and the `root` of each sheet a `record.recall` entry names, read from
 * `.gitsheets/<sheet>.toml` as committed at HEAD. A sheet whose config is missing, or whose root is
 * unset or the repo itself, adds nothing: the allowlist never widens to the whole repo.
 */
export function syncPaths(root: string, s: Settings): string[] {
  if (s.repo_sync_paths) return [...new Set(s.repo_sync_paths.map(cleanPrefix).filter(Boolean))];
  const out: string[] = [];
  if (s.memory) out.push(cleanPrefix(s.memory.dir));
  for (const sheet of new Set(s.record.recall.map((r) => r.sheet))) {
    const cfg = sheetConfig(root, sheet, true);
    const r = cfg ? sheetRoot(cfg) : null;
    if (r !== null && cleanPrefix(r) && !cleanPrefix(r).split("/").includes("..")) out.push(cleanPrefix(r));
  }
  return [...new Set(out.filter(Boolean))];
}

const under = (path: string, prefixes: string[]) => prefixes.some((p) => path === p || path.startsWith(`${p}/`));

function fetchBranch(root: string, branch: string): { ok: true } | { ok: false; why: string | null } {
  const f = run("git", ["-C", root, "fetch", "-q", "--no-tags", "origin", `+refs/heads/${branch}:refs/remotes/origin/${branch}`], { timeoutMs: FETCH_TIMEOUT_MS });
  if (f.code === 0) return { ok: true };
  if (/couldn't find remote ref/i.test(f.stderr)) return { ok: false, why: null };
  const err = f.stderr.split("\n").filter((l) => l.trim()).pop() ?? `exit ${f.code}`;
  return { ok: false, why: `fetch failed: ${err.slice(0, 120)}` };
}

/** Tracked files with uncommitted changes, as `status --porcelain` lines. */
function dirtyLines(root: string): string[] {
  return git(root, ["status", "--porcelain", "--untracked-files=no"]).stdout.split("\n").filter((l) => l.trim());
}

function dirtyReason(dirty: string[]): string {
  const n = dirty.length;
  return `${n} file${n === 1 ? " has" : "s have"} uncommitted changes (${dirty.slice(0, 3).map((l) => l.slice(3)).join(", ")}${n > 3 ? ", …" : ""})`;
}

/** Why the checkout's own commits (theirs..head) cannot be rebased, or null when they can. */
function outsideReason(root: string, theirs: string, head: string, prefixes: string[]): string | null {
  const merges = git(root, ["rev-list", "--merges", `${theirs}..${head}`]).stdout.trim();
  if (merges) return `commit ${short(merges.split("\n")[0]!)} is a merge`;
  const commits = git(root, ["rev-list", "--reverse", `${theirs}..${head}`]).stdout.split("\n").filter(Boolean);
  for (const c of commits) {
    const files = git(root, ["diff-tree", "-r", "--no-commit-id", "--name-only", "--no-renames", "-z", c]).stdout.split("\0").filter(Boolean);
    const out = files.find((f) => !under(f, prefixes));
    if (out !== undefined) {
      const subject = git(root, ["log", "-1", "--format=%s", c]).stdout.trim().slice(0, 80);
      const allowed = prefixes.length ? prefixes.join(", ") : "none";
      return `commit ${short(c)} (${subject}) changes ${out}, outside repo_sync_paths (${allowed})`;
    }
  }
  return null;
}

function rebaseInProgress(root: string): boolean {
  return existsSync(gitPath(root, "rebase-merge")) || existsSync(gitPath(root, "rebase-apply"));
}

/** One commit's change to one file that the rebase dropped, origin's file kept. */
interface Dropped {
  file: string;
  commit: string;
  subject: string;
}

/**
 * A rebase stopped on a conflict: when every file in it is under `prefixes` (where another writer
 * has the last word), leave each as origin's side has it, commit what is left of the bot's commit
 * (or skip it when nothing is), and return what was dropped. Null when it is not ours to settle;
 * the caller then aborts.
 *
 * During a rebase the names are inverted: HEAD (index stage 2, "ours") is origin plus the bot's
 * commits already replayed, and stage 3 ("theirs") is the bot's commit. So a file is set to what
 * HEAD holds, and removed when HEAD has none.
 */
function settleForOrigin(root: string, prefixes: string[], env: NodeJS.ProcessEnv): Dropped[] | null {
  const stages = new Map<string, Set<string>>();
  for (const e of git(root, ["ls-files", "-u", "-z"]).stdout.split("\0").filter(Boolean)) {
    const [meta, path] = [e.slice(0, e.indexOf("\t")), e.slice(e.indexOf("\t") + 1)];
    stages.set(path, (stages.get(path) ?? new Set()).add(meta.split(" ")[2]!));
  }
  const c = git(root, ["rev-parse", "--verify", "-q", "REBASE_HEAD"]).stdout.trim();
  if (stages.size === 0 || !c) return null;
  // a file the bot's commit moved is two paths: dropping the change puts both back, or origin's
  // file would be lost (or left beside a copy of itself at the new path)
  const moves: Array<[string, string]> = [];
  const mv = git(root, ["diff-tree", "-r", "-M", "--no-commit-id", "--name-status", "--diff-filter=R", "-z", c]).stdout.split("\0");
  for (let i = 0; i + 2 < mv.length; i += 3) if (stages.has(mv[i + 1]!) || stages.has(mv[i + 2]!)) moves.push([mv[i + 1]!, mv[i + 2]!]);
  const paths = new Set([...stages.keys(), ...moves.flat()]);
  if (![...paths].every((p) => under(p, prefixes))) return null;

  const movedTo = new Set(moves.map(([, to]) => to));
  for (const p of paths) {
    const at = git(root, ["ls-tree", "-z", "HEAD", "--", lit(p)]).stdout.split("\0")[0]!;
    if (at) {
      if (at.split(" ")[1] !== "blob" || git(root, ["checkout", "-q", "HEAD", "--", lit(p)]).code !== 0) return null;
    } else {
      // origin's side is in the conflict under a name HEAD does not have (a file against a
      // directory): not a case to guess at
      if (stages.get(p)?.has("2") && !movedTo.has(p)) return null;
      if (git(root, ["rm", "-q", "-f", "--ignore-unmatch", "--", lit(p)]).code !== 0) return null;
    }
  }
  if (git(root, ["ls-files", "-u"]).stdout.trim() || dirtyLines(root).some((l) => l[1] !== " ")) return null;

  const subject = git(root, ["log", "-1", "--format=%s", c]).stdout.trim().slice(0, 80);
  const files = moves.map(([from, to]) => `${from} (moved to ${to})`);
  // only stage 2: where origin moved the file to, which the bot's commit never touched
  for (const [p, st] of stages) if (!moves.some((m) => m.includes(p)) && !(st.size === 1 && st.has("2"))) files.push(p);
  if (git(root, ["diff", "--cached", "--quiet", "HEAD"]).code !== 0) {
    // the message and the author as they were; no hook, as for every other commit a rebase replays
    if (run("git", ["-C", root, "commit", "-q", "--no-verify", "-C", c], { env, timeoutMs: FETCH_TIMEOUT_MS }).code !== 0) return null;
  }
  return files.map((file) => ({ file, commit: c, subject }));
}

/**
 * Rebase the checkout onto `theirs`; on any failure abort and say why. A conflict wholly under
 * `origins` is settled for origin and the rebase goes on; what that dropped is returned.
 */
function rebaseOnto(root: string, theirs: string, head: string, origins: string[]): { why: string } | { why: null; dropped: Dropped[] } {
  const env = { ...process.env, GIT_EDITOR: "true", GIT_SEQUENCE_EDITOR: "true" };
  // another writer that empties a directory has not moved the bot's new files out of it
  const cfg = origins.length ? ["-c", "merge.directoryRenames=false"] : [];
  const rebase = (args: string[]) => run("git", ["-C", root, ...cfg, "rebase", ...args], { env, timeoutMs: FETCH_TIMEOUT_MS });
  const dropped: Dropped[] = [];
  let r = rebase(["-q", "--no-autostash", "--no-autosquash", theirs]);
  if (origins.length) {
    // each stop is one commit, so there are never more of them than commits
    let left = Number.parseInt(git(root, ["rev-list", "--count", `${theirs}..${head}`]).stdout.trim(), 10) || 0;
    while (r.code !== 0 && rebaseInProgress(root) && left-- > 0) {
      const d = settleForOrigin(root, origins, env);
      if (!d) break;
      dropped.push(...d);
      r = rebase(["--continue"]);
    }
  }
  if (r.code === 0 && !rebaseInProgress(root)) return { why: null, dropped };
  const conflicted = git(root, ["diff", "--name-only", "--diff-filter=U"]).stdout.split("\n").filter(Boolean);
  if (rebaseInProgress(root)) run("git", ["-C", root, "rebase", "--abort"], { env });
  // the abort puts HEAD back; make sure, so nothing is ever left half-rebased
  if (git(root, ["rev-parse", "HEAD"]).stdout.trim() !== head) git(root, ["reset", "-q", "--keep", head]);
  const first = (r.stderr.split("\n").find((l) => l.trim()) ?? r.stdout.split("\n").find((l) => l.trim()) ?? `exit ${r.code}`).trim();
  return {
    why: conflicted.length
      ? `the rebase onto origin stopped on a conflict in ${conflicted.slice(0, 3).join(", ")}${conflicted.length > 3 ? ", …" : ""} and was aborted`
      : `the rebase onto origin failed and was aborted: ${first.slice(0, 160)}`,
  };
}

// The items for dropped changes wait in the git dir until a check has reported them: a sync at
// `cycle end`, or after a quiet check, has no check after it.
const DROPPED = "opsbot-sync-dropped.json";

export function droppedItems(root: string): SyncItem[] {
  try {
    const v = JSON.parse(readFileSync(gitPath(root, DROPPED), "utf8"));
    return Array.isArray(v) ? (v as SyncItem[]) : [];
  } catch {
    return [];
  }
}

/** The check has recorded every waiting item's key: none is waiting any more. */
export function clearDropped(root: string): void {
  rmSync(gitPath(root, DROPPED), { force: true });
}

function keepDropped(root: string, head: string, branch: string, dropped: Dropped[]): void {
  const list = dropped.map((d) => `${d.file} (commit ${short(d.commit)}, ${d.subject})`).join("; ");
  const n = dropped.length;
  const item: SyncItem = {
    key: `repo-sync:dropped:${head}`,
    at: nowIso(),
    conv: "repo",
    kind: "repo-sync",
    from: "opsbot-core",
    text: `Rebasing the checkout's own commits onto origin/${branch} dropped ${n} change${n === 1 ? "" : "s"} of yours, because another writer changed the same file first and has the last word there (repo_sync_theirs_paths): ${list}. Each file is as origin has it; the rest of your commits were kept. Read each file as it is now and, if your change still applies, make it again on top; \`git show <commit>\` still shows what it was.`,
  };
  writeFileSync(gitPath(root, DROPPED), `${JSON.stringify([...droppedItems(root), item])}\n`);
}

/** The commits the checkout has that its remote-tracking branch does not, without a fetch. */
export function unpushedCount(root: string): number {
  const b = git(root, ["symbolic-ref", "--short", "-q", "HEAD"]);
  if (b.code !== 0) return 0;
  const branch = b.stdout.trim();
  if (git(root, ["rev-parse", "--verify", "-q", `refs/remotes/origin/${branch}`]).code !== 0) return 0;
  const n = Number.parseInt(git(root, ["rev-list", "--count", `refs/remotes/origin/${branch}..HEAD`]).stdout.trim(), 10);
  return Number.isFinite(n) ? n : 0;
}

/**
 * `repo_sync: sync`: fetch; fast-forward when only origin moved (as `pull`); push when only the
 * checkout is ahead; when both moved, rebase the checkout's own commits onto origin and push, only
 * when the tracked tree is clean and every one of them changes only paths under `prefixes`. A
 * refusal changes nothing and is one item keyed by origin's head. A conflict wholly under `origins`
 * keeps origin's files instead; what that dropped waits for the next check (`droppedItems`).
 */
export function repoSyncPush(root: string, prefixes: string[], origins: string[] = []): SyncResult {
  const none: SyncResult = { moved: false, item: null, why: null, push: null };
  const b = git(root, ["symbolic-ref", "--short", "-q", "HEAD"]);
  if (b.code !== 0) return none;
  const branch = b.stdout.trim();
  if (git(root, ["remote", "get-url", "origin"]).code !== 0) return none;
  const f = fetchBranch(root, branch);
  if (!f.ok) {
    if (f.why === null) return none;
    // nothing was compared: whether there is anything to push is not known from here
    const ahead = unpushedCount(root);
    return { ...none, why: f.why, push: ahead ? { ok: false, why: f.why } : null };
  }
  resetStaleSheetPaths(root);
  const head = git(root, ["rev-parse", "HEAD"]).stdout.trim();
  const theirs = git(root, ["rev-parse", "--verify", "-q", `refs/remotes/origin/${branch}`]).stdout.trim();
  if (!head || !theirs || head === theirs) return none;
  // the checkout's own commits never carry a guarded path up, ahead or diverged
  if (git(root, ["merge-base", "--is-ancestor", head, theirs]).code !== 0) {
    const held = guardedHold(root, branch);
    if (held) return held;
  }
  const item = (reason: string) => ({
    key: `repo-sync:${theirs}`,
    at: nowIso(),
    conv: "repo",
    kind: "repo-sync",
    from: "opsbot-core",
    text: `The checkout's own commits cannot be pushed: ${branch} is at ${short(head)} here and ${short(theirs)} on origin; ${reason}. Nothing was changed: the checkout stays at ${short(head)} and the cycle goes on. A person resolves it (commit, push or rebase); it is said again only when origin/${branch} moves.`,
  });

  // ahead only: a plain push
  if (git(root, ["merge-base", "--is-ancestor", theirs, head]).code === 0) {
    const p = pushCommits(root);
    return { ...none, push: p ? { ok: false, why: p } : { ok: true } };
  }
  // behind only: what `pull` does
  if (git(root, ["merge-base", "--is-ancestor", head, theirs]).code === 0) {
    const dirty = dirtyLines(root);
    let reason: string;
    if (dirty.length === 0) {
      const m = git(root, ["merge", "--ff-only", "-q", theirs]);
      if (m.code === 0) return { ...none, moved: true };
      reason = `the fast-forward failed: ${(m.stderr.split("\n").find((l) => l.trim()) ?? `exit ${m.code}`).trim().slice(0, 160)}`;
    } else reason = dirtyReason(dirty);
    return {
      ...none,
      item: {
        key: `repo-sync:${theirs}`,
        at: nowIso(),
        conv: "repo",
        kind: "repo-sync",
        from: "opsbot-core",
        text: `The checkout cannot fast-forward to its remote: ${branch} is at ${short(head)} here and ${short(theirs)} on origin; ${reason}. The cycle goes on with the program at ${short(head)}. A person resolves it (commit, push or rebase); it is said again only when origin/${branch} moves.`,
      },
    };
  }
  // both moved
  const dirty = dirtyLines(root);
  const refused = dirty.length ? dirtyReason(dirty) : outsideReason(root, theirs, head, prefixes);
  if (refused) return { ...none, item: item(refused), push: { ok: false, why: refused } };
  const rb = rebaseOnto(root, theirs, head, origins);
  if (rb.why !== null) return { ...none, item: item(rb.why), push: { ok: false, why: rb.why } };
  const n = rb.dropped.length;
  // before the push: whatever happens next, the bot hears of it
  if (n) keepDropped(root, head, branch, rb.dropped);
  const gone = n ? { dropped: n } : {};
  if (n && git(root, ["rev-parse", "HEAD"]).stdout.trim() === theirs) return { ...none, moved: true, push: { ok: true, nothing: true, ...gone } };
  const p = pushCommits(root);
  return { ...none, moved: true, push: p ? { ok: false, why: p, ...gone } : { ok: true, ...gone } };
}

/**
 * `repo_sync: push`: push the checkout's own commits (what it has that its remote-tracking branch
 * lacks), and nothing else: never a merge, a fast-forward or a rebase, for a bot whose operator
 * pulls for it. A push refused because origin has commits the checkout lacks is one item keyed
 * by origin's head (fetched into the remote-tracking ref only, to name it), saying a person must
 * pull; any other failure is the closing line's `records not pushed: <why>`.
 */
export function repoPushOnly(root: string): SyncResult {
  const none: SyncResult = { moved: false, item: null, why: null, push: null };
  const b = git(root, ["symbolic-ref", "--short", "-q", "HEAD"]);
  if (b.code !== 0) return none;
  const branch = b.stdout.trim();
  if (git(root, ["remote", "get-url", "origin"]).code !== 0) return none;
  if (unpushedCount(root) === 0) return none;
  const held = guardedHold(root, branch);
  if (held) return held;
  const r = run("git", ["-C", root, "push", "-q", "origin", `HEAD:refs/heads/${branch}`], { timeoutMs: FETCH_TIMEOUT_MS });
  if (r.code === 0) return { ...none, push: { ok: true } };
  // git's hints come last; the line that says why is the one naming the ref
  if (!/\[rejected\]|non-fast-forward|fetch first/i.test(r.stderr)) {
    const err = r.stderr.split("\n").filter((l) => l.trim() && !l.startsWith("hint:")).pop();
    return { ...none, push: { ok: false, why: `push failed: ${(err ?? "timed out").trim().slice(0, 120)}` } };
  }
  const f = fetchBranch(root, branch);
  const head = git(root, ["rev-parse", "HEAD"]).stdout.trim();
  const theirs = f.ok ? git(root, ["rev-parse", "--verify", "-q", `refs/remotes/origin/${branch}`]).stdout.trim() : "";
  const refused = `origin/${branch} has commits this checkout does not, so the push was refused`;
  return {
    ...none,
    push: { ok: false, why: refused },
    item: {
      key: `repo-sync:${theirs || "unknown"}`,
      at: nowIso(),
      conv: "repo",
      kind: "repo-sync",
      from: "opsbot-core",
      text: `The checkout's own commits cannot be pushed: ${branch} is at ${short(head)} here and origin has moved${theirs ? ` to ${short(theirs)}` : ""}. With repo_sync: push the loop never pulls, merges or rebases. A person must pull (or rebase) this checkout; the commits are pushed at the next cycle after that. It is said again only when origin/${branch} moves.`,
    },
  };
}

/** The closing line's note on the checkout's own commits: empty when there was nothing to push. */
export function pushNote(push: SyncResult["push"]): string {
  if (!push) return "";
  const dropped = push.dropped ? ` · dropped ${push.dropped} change${push.dropped === 1 ? "" : "s"} for origin's` : "";
  return `${push.ok ? (push.nothing ? "" : " · records pushed") : ` · records not pushed: ${push.why}`}${dropped}`;
}

/** The repository sync as `repo_sync` sets it (never `never`). */
export function syncRepo(root: string, s: Settings): SyncResult {
  if (s.repo_sync === "sync") return repoSyncPush(root, syncPaths(root, s), s.repo_sync_theirs_paths);
  return s.repo_sync === "push" ? repoPushOnly(root) : repoSync(root);
}
