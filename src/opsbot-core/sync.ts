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
 * remote head.
 */
import { existsSync } from "node:fs";
import { git, gitPath, nowIso, pushCommits, run } from "./repo.js";
import { sheetConfig } from "./record.js";
import type { Settings } from "./settings.js";

const FETCH_TIMEOUT_MS = 60_000;

export interface SyncResult {
  /** `sync` only: null when there was nothing of the checkout's own to push; else whether it was
   * pushed, and why not. */
  push?: { ok: true } | { ok: false; why: string } | null;
  /** HEAD moved: the program changed under the loop. */
  moved: boolean;
  /** The item to report when the checkout cannot fast-forward. */
  item: { key: string; at: string; conv: string; kind: string; from: string; text: string } | null;
  /** Why nothing was compared (no remote, the fetch failed); said on the cycle's line. */
  why: string | null;
}

const short = (h: string) => h.slice(0, 12);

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

/** Rebase the checkout onto `theirs`; on any failure abort and say why. Null when it applied. */
function rebaseOnto(root: string, theirs: string, head: string): string | null {
  const env = { ...process.env, GIT_EDITOR: "true", GIT_SEQUENCE_EDITOR: "true" };
  const r = run("git", ["-C", root, "rebase", "-q", "--no-autostash", "--no-autosquash", theirs], { env, timeoutMs: FETCH_TIMEOUT_MS });
  if (r.code === 0 && !rebaseInProgress(root)) return null;
  const conflicted = git(root, ["diff", "--name-only", "--diff-filter=U"]).stdout.split("\n").filter(Boolean);
  if (rebaseInProgress(root)) run("git", ["-C", root, "rebase", "--abort"], { env });
  // the abort puts HEAD back; make sure, so nothing is ever left half-rebased
  if (git(root, ["rev-parse", "HEAD"]).stdout.trim() !== head) git(root, ["reset", "-q", "--keep", head]);
  const first = (r.stderr.split("\n").find((l) => l.trim()) ?? r.stdout.split("\n").find((l) => l.trim()) ?? `exit ${r.code}`).trim();
  return conflicted.length
    ? `the rebase onto origin stopped on a conflict in ${conflicted.slice(0, 3).join(", ")}${conflicted.length > 3 ? ", …" : ""} and was aborted`
    : `the rebase onto origin failed and was aborted: ${first.slice(0, 160)}`;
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
 * refusal changes nothing and is one item keyed by origin's head.
 */
export function repoSyncPush(root: string, prefixes: string[]): SyncResult {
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
  const head = git(root, ["rev-parse", "HEAD"]).stdout.trim();
  const theirs = git(root, ["rev-parse", "--verify", "-q", `refs/remotes/origin/${branch}`]).stdout.trim();
  if (!head || !theirs || head === theirs) return none;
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
  const rb = rebaseOnto(root, theirs, head);
  if (rb) return { ...none, item: item(rb), push: { ok: false, why: rb } };
  const p = pushCommits(root);
  return { ...none, moved: true, push: p ? { ok: false, why: p } : { ok: true } };
}

/** The closing line's note on the checkout's own commits: empty when there was nothing to push. */
export function pushNote(push: SyncResult["push"]): string {
  if (!push) return "";
  return push.ok ? " · records pushed" : ` · records not pushed: ${push.why}`;
}
