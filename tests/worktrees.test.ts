/**
 * Worktrees and stray processes (specs/skills/opsbot-core.md): `opsbot-core worktrees` against
 * real git worktrees and stub processes (`sleep`), the pack section, and the one line on a cycle's
 * close (at most once a day) and in the cold-start pack.
 */
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BASE_SETTINGS, REPO, cli, git, makeBot, writeStream, type Bot } from "./helpers";
import { keepReason, lockPidOf, type Worktree } from "../src/opsbot-core/worktrees";

setDefaultTimeout(120_000);

const T = "2026-03-02T15:00:00Z";
let bots: Bot[] = [];
let procs: ChildProcess[] = [];
afterEach(() => {
  for (const p of procs) {
    try {
      p.kill("SIGKILL");
    } catch {
      // already gone
    }
  }
  procs = [];
  for (const b of bots) b.cleanup();
  bots = [];
});

/** A bot with a remote whose HEAD is main, so merged is read against origin/main. */
function bot(): { b: Bot; remote: string } {
  const b = makeBot({ settings: { ...BASE_SETTINGS } });
  bots.push(b);
  const remote = join(b.home, "remote.git");
  git(b.home, "init", "-q", "--bare", "-b", "main", remote);
  git(b.root, "remote", "add", "origin", remote);
  git(b.root, "push", "-q", "-u", "origin", "main");
  git(b.root, "remote", "set-head", "origin", "main");
  // the pool's root in the bot's own home, and no treehouse: these are all strays
  const settings = JSON.parse(readFileSync(join(b.root, "opsbot.json"), "utf8"));
  writeFileSync(join(b.root, "opsbot.json"), JSON.stringify({ ...settings, host: { worktrees: { root: join(b.home, "wt") } } }, null, 2));
  git(b.root, "commit", "-q", "-am", "root");
  git(b.root, "push", "-q", "origin", "main");
  Object.assign(b.env, { OPSBOT_VOLATILE_DIRS: "", OPSBOT_TREEHOUSE: join(b.home, "no-treehouse"), OPSBOT_CLONE_DIRS: join(b.home, "tmp") });
  return { b, remote };
}

/** A worktree under .claude/worktrees/<name> on a new branch with one commit, pushed. */
function worktree(b: Bot, name: string, opts: { push?: boolean; commit?: boolean } = {}): string {
  const path = join(b.root, ".claude", "worktrees", name);
  git(b.root, "worktree", "add", "-q", "-b", name, path);
  if (opts.commit !== false) {
    writeFileSync(join(path, `${name}.md`), `${name}\n`);
    git(path, "add", `${name}.md`);
    git(path, "commit", "-q", "-m", `feat: ${name}`);
  }
  if (opts.push !== false) git(path, "push", "-q", "-u", "origin", name);
  return path;
}

/** Merge a branch into main with a merge commit, as a pull request would, and push main. */
function merge(b: Bot, branch: string): void {
  git(b.root, "merge", "-q", "--no-ff", "-m", `Merge ${branch}`, branch);
  git(b.root, "push", "-q", "origin", "main");
}

function stub(cwd: string, args: string[] = ["300"]): ChildProcess {
  const p = spawn("sleep", args, { cwd, stdio: "ignore", detached: true });
  procs.push(p);
  return p;
}

const run = (b: Bot, args: string[] = []) => {
  const f = join(b.home, "wt.json");
  const r = cli(b, ["worktrees", ...args, "--json-out", f], { now: T });
  return { ...r, json: existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : null };
};
const exists = (p: string) => existsSync(p);
const branches = (b: Bot) => git(b.root, "branch", "--format=%(refname:short)").trim().split("\n");

describe("worktrees", () => {
  test("lists each worktree with branch, merged or gone, dirty, unpushed, lock and age", () => {
    const { b } = bot();
    worktree(b, "merged-one");
    merge(b, "merged-one");
    const dirty = worktree(b, "dirty-one");
    merge(b, "dirty-one");
    writeFileSync(join(dirty, "scratch.txt"), "not committed\n");
    worktree(b, "open-one");
    const local = worktree(b, "local-one", { push: false });
    const r = run(b);
    expect(r.code).toBe(0);
    expect(r.out).toContain("4 strays (1 removable) · 0 temp clones · 0 stray processes");
    const byBranch = Object.fromEntries(r.json.strays.map((w: Worktree) => [w.branch, w]));
    expect(byBranch["merged-one"]).toMatchObject({ merged: true, dirty: 0, unpushed: 0, locked: null });
    expect(byBranch["dirty-one"]).toMatchObject({ merged: true, dirty: 1 });
    expect(byBranch["open-one"]).toMatchObject({ merged: false, gone: false, unpushed: 0 });
    expect(byBranch["local-one"]).toMatchObject({ merged: false, unpushed: 1 });
    expect(byBranch.main).toBeUndefined();
    expect(r.out).toContain(".claude/worktrees/merged-one,merged-one,merged");
    expect(typeof byBranch["merged-one"].ageS).toBe("number");
    expect(exists(local)).toBe(true);
  });

  test("--prune removes only merged-or-gone, clean, pushed, unlocked worktrees and deletes their merged branches", () => {
    const { b, remote } = bot();
    const merged = worktree(b, "merged-one");
    merge(b, "merged-one");
    const dirty = worktree(b, "dirty-one");
    merge(b, "dirty-one");
    writeFileSync(join(dirty, "scratch.txt"), "not committed\n");
    // gone from origin, with one more commit that never went up
    const ahead = worktree(b, "ahead-one");
    merge(b, "ahead-one");
    writeFileSync(join(ahead, "more.md"), "more\n");
    git(ahead, "add", "more.md");
    git(ahead, "commit", "-q", "-m", "more");
    git(b.home, "--git-dir", remote, "branch", "-D", "ahead-one");
    // gone from origin, its commits on main
    const gone = worktree(b, "gone-one");
    merge(b, "gone-one");
    git(b.home, "--git-dir", remote, "branch", "-D", "gone-one");
    const open = worktree(b, "open-one");
    // locked by a process that is still running, and by one that has ended
    const live = worktree(b, "live-lock");
    merge(b, "live-lock");
    const holder = stub(b.home);
    git(b.root, "worktree", "lock", "--reason", `claude agent (pid ${holder.pid})`, live);
    const dead = worktree(b, "dead-lock");
    merge(b, "dead-lock");
    git(b.root, "worktree", "lock", "--reason", "claude agent (pid 4194303)", dead);

    const r = run(b, ["--prune"]);
    expect(r.code).toBe(0);
    expect(exists(merged)).toBe(false);
    expect(exists(gone)).toBe(false);
    expect(exists(dead)).toBe(false);
    expect(exists(dirty)).toBe(true);
    expect(exists(ahead)).toBe(true);
    expect(exists(open)).toBe(true);
    expect(exists(live)).toBe(true);
    expect(readFileSync(join(dirty, "scratch.txt"), "utf8")).toBe("not committed\n");
    const left = branches(b);
    expect(left).not.toContain("merged-one");
    expect(left).not.toContain("dead-lock");
    expect(left).toContain("ahead-one");
    expect(left).toContain("open-one");
    expect(r.out).toContain("removed 3");
    expect(r.json.removed.map((x: { path: string }) => x.path).sort()).toEqual([".claude/worktrees/dead-lock", ".claude/worktrees/gone-one", ".claude/worktrees/merged-one"]);
    expect(r.out).toContain("uncommitted changes");
    expect(r.out).toContain("not on any remote branch");
    expect(r.out).toContain(`locked by pid ${holder.pid}, still running`);
    // the holder was never touched
    expect(() => process.kill(holder.pid!, 0)).not.toThrow();
  });

  test("lists processes started from a worktree, from .scratch/ or from a directory that is gone, and never stops them", () => {
    const { b } = bot();
    const wt = worktree(b, "merged-one");
    merge(b, "merged-one");
    const inWt = stub(wt);
    mkdirSync(join(b.root, ".scratch", "job"), { recursive: true });
    writeFileSync(join(b.root, ".scratch", "job", "out.log"), "");
    const inScratch = spawn("tail", ["-f", join(b.root, ".scratch", "job", "out.log")], { cwd: b.home, stdio: "ignore", detached: true });
    procs.push(inScratch);
    const scratchCwd = stub(join(b.root, ".scratch", "job"));
    const doomed = join(b.root, ".scratch", "doomed");
    mkdirSync(doomed, { recursive: true });
    const inGone = stub(doomed);
    rmSync(doomed, { recursive: true });
    const elsewhere = stub(b.home);
    // a directory gone outside the checkout is not this checkout's to report
    const outside = join(b.home, "outside");
    mkdirSync(outside);
    const goneOutside = stub(outside);
    rmSync(outside, { recursive: true });
    const r = run(b);
    const pids = r.json.processes.map((p: { pid: number }) => p.pid);
    expect(pids).toContain(inWt.pid);
    expect(pids).toContain(scratchCwd.pid);
    expect(pids).toContain(inGone.pid);
    expect(pids).not.toContain(elsewhere.pid);
    expect(pids).not.toContain(goneOutside.pid);
    expect(pids).toContain(inScratch.pid);
    const where = Object.fromEntries(r.json.processes.map((p: { pid: number; where: string }) => [p.pid, p.where]));
    expect(where[inWt.pid!]).toBe("stray .claude/worktrees/merged-one");
    expect(where[scratchCwd.pid!]).toBe(".scratch/");
    expect(where[inGone.pid!]).toBe("path gone");
    expect(r.out).toContain("sleep 300");
    // prune removes the worktree (it is clean and merged); it stops nothing
    const pruned = run(b, ["--prune"]);
    expect(pruned.out).toContain("removed 1");
    expect(pruned.json.processes.find((p: { pid: number }) => p.pid === inWt.pid).where).toBe("path gone");
    for (const p of [inWt, scratchCwd, inGone, inScratch]) expect(() => process.kill(p.pid!, 0)).not.toThrow();
  });

  test("a process whose command line names a path in a worktree is listed", () => {
    const { b } = bot();
    const wt = worktree(b, "open-one");
    const tailer = spawn("tail", ["-f", join(wt, "open-one.md")], { cwd: b.home, stdio: "ignore", detached: true });
    procs.push(tailer);
    const r = run(b);
    expect(r.json.processes.map((p: { pid: number }) => p.pid)).toContain(tailer.pid);
  });

  test("lock reasons and keep reasons", () => {
    expect(lockPidOf("claude agent agent-a1b2 (pid 12345)")).toBe(12345);
    expect(lockPidOf("pid: 77")).toBe(77);
    expect(lockPidOf("")).toBeNull();
    const base: Worktree = { path: "/x", branch: "b", main: false, missing: false, merged: true, gone: false, dirty: 0, unpushed: 0, locked: null, lockPid: null, lockLive: false, ageS: 1 };
    expect(keepReason(base)).toBeNull();
    expect(keepReason({ ...base, locked: "in use" })).toContain("by nothing that can be checked");
    expect(keepReason({ ...base, merged: false })).toContain("neither merged nor gone");
    expect(keepReason({ ...base, main: true })).toBe("the checkout itself");
  });
});

describe("the line on a cycle's close and in the pack", () => {
  test("cycle end says it at most once a day; the cold-start pack says it every time", () => {
    const { b } = bot();
    worktree(b, "merged-one");
    merge(b, "merged-one");
    writeStream(b, [{ key: "chat:c:1", at: "2026-03-02T14:59:00Z", conv: "c", kind: "group", from: "p", text: "hi" }]);
    expect(cli(b, ["cycle", "begin"], { now: T }).code).toBe(10);
    const e1 = cli(b, ["cycle", "end", "--records", "0"], { now: "2026-03-02T15:01:00Z" });
    expect(e1.out).toContain("worktrees: 1 stale stray worktree");
    writeStream(b, [{ key: "chat:c:2", at: "2026-03-02T15:19:00Z", conv: "c", kind: "group", from: "p", text: "hi" }]);
    expect(cli(b, ["cycle", "begin"], { now: "2026-03-02T15:20:00Z" }).code).toBe(10);
    const e2 = cli(b, ["cycle", "end", "--records", "0"], { now: "2026-03-02T15:21:00Z" });
    expect(e2.out).not.toContain("worktrees:");
    const pack = cli(b, ["cold-start"], { now: "2026-03-02T15:22:00Z" });
    expect(pack.out).toContain("worktrees: 1 stale stray worktree");
    expect(pack.out).toContain("Worktrees come from the pool (the kit's");
    // the next day: said again
    writeStream(b, [{ key: "chat:c:3", at: "2026-03-03T15:19:00Z", conv: "c", kind: "group", from: "p", text: "hi" }]);
    expect(cli(b, ["cycle", "begin"], { now: "2026-03-03T15:20:00Z" }).code).toBe(10);
    expect(cli(b, ["cycle", "end", "--records", "0"], { now: "2026-03-03T15:21:00Z" }).out).toContain("worktrees: 1 stale stray worktree");
  });

  test("nothing stale: nothing said", () => {
    const { b } = bot();
    writeStream(b, [{ key: "chat:c:1", at: "2026-03-02T14:59:00Z", conv: "c", kind: "group", from: "p", text: "hi" }]);
    expect(cli(b, ["cycle", "begin"], { now: T }).code).toBe(10);
    expect(cli(b, ["cycle", "end", "--records", "0"], { now: "2026-03-02T15:01:00Z" }).out).not.toContain("worktrees:");
    expect(cli(b, ["cold-start"], { now: T }).out).not.toContain("worktrees:");
  });
});

describe("the pack section", () => {
  const PACK = join(REPO, "skills", "opsbot-core", "references", "pack");
  test("22-worktrees.md carries the spec's text verbatim and sorts right after the delegation section", () => {
    const spec = readFileSync(join(REPO, "specs", "skills", "opsbot-core.md"), "utf8").split("\n");
    const i = spec.indexOf("**`references/pack/22-worktrees.md`**, verbatim:");
    expect(i).toBeGreaterThan(0);
    const out: string[] = [];
    for (let j = i + 2; j < spec.length && spec[j]!.startsWith(">"); j++) out.push(spec[j]!.replace(/^> ?/, ""));
    const [header, ...rest] = readFileSync(join(PACK, "22-worktrees.md"), "utf8").split("\n");
    expect(header).toMatch(/^<!-- .* -->$/);
    expect(rest.join("\n")).toBe(`${out.join("\n")}\n`);
    const files = readdirSync(PACK).filter((f) => f.endsWith(".md")).sort();
    expect(files.indexOf("22-worktrees.md")).toBe(files.indexOf("20-delegation.md") + 1);
  });
});
