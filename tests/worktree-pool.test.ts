/**
 * Worktrees from the pool (specs/skills/opsbot-core.md, Worktrees): the root setting, the Bash
 * guard's matcher, `worktree get` / `return` and the Claude Code worktree hooks against a REAL
 * treehouse binary in temporary repositories, `worktrees` with the pool, strays and a temp
 * clone, `start`'s hooks and session drift.
 *
 * The treehouse binary: `OPSBOT_TEST_TREEHOUSE`, else `treehouse` on PATH, used only when it
 * reports the pinned version; without one the treehouse tests are skipped (and say so).
 * `OPSBOT_TEST_TREEHOUSE_IF_CLEAN` names a build that has `return --if-clean` (treehouse's main
 * branch after 3.1.8), for the delegated path.
 */
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BASE_SETTINGS, cli, git, makeBot, type Bot } from "./helpers";
import { runsWorktreeAdd } from "../src/opsbot-core/guard";
import { rootProblems, TREEHOUSE_VERSION } from "../src/opsbot-core/treehouse";
import { validateSettings, withDefaults } from "../src/opsbot-core/settings";
import { sessionDrift } from "../src/opsbot-core/drift";

setDefaultTimeout(120_000);

function findTreehouse(name: string | undefined, version: string | null): string | null {
  const cands = [name ? process.env[name] : undefined, version ? "treehouse" : undefined].filter(Boolean) as string[];
  for (const c of cands) {
    const r = spawnSync(c, ["--version"], { encoding: "utf8", env: { ...process.env, TREEHOUSE_NO_UPDATE_CHECK: "1" } });
    if (r.status !== 0) continue;
    const v = r.stdout.trim().replace(/^v/, "");
    if (version === null || v === version) return c;
  }
  return null;
}
const TH = findTreehouse("OPSBOT_TEST_TREEHOUSE", TREEHOUSE_VERSION);
const TH_IF_CLEAN = findTreehouse("OPSBOT_TEST_TREEHOUSE_IF_CLEAN", null);
if (!TH) console.warn(`worktree-pool: no treehouse v${TREEHOUSE_VERSION} (set OPSBOT_TEST_TREEHOUSE); the treehouse tests are skipped`);

let bots: Bot[] = [];
let procs: ChildProcess[] = [];
afterEach(() => {
  for (const p of procs) {
    try {
      p.kill("SIGKILL");
    } catch {
      // gone
    }
  }
  procs = [];
  for (const b of bots) b.cleanup();
  bots = [];
});

/** A bot with a pushed `main`, its root in the bot's temp home, and HOME there too. */
function bot(bin: string | null = TH): { b: Bot; root: string; remote: string } {
  const b = makeBot({ settings: { ...BASE_SETTINGS } });
  bots.push(b);
  const root = join(realpathSync(b.home), "wt");
  const settings = JSON.parse(readFileSync(join(b.root, "opsbot.json"), "utf8"));
  writeFileSync(join(b.root, "opsbot.json"), JSON.stringify({ ...settings, host: { worktrees: { root } } }, null, 2));
  git(b.root, "add", "opsbot.json");
  git(b.root, "commit", "-q", "-m", "root");
  const remote = join(b.home, "remote.git");
  git(b.home, "init", "-q", "--bare", "-b", "main", remote);
  git(b.root, "remote", "add", "origin", remote);
  git(b.root, "push", "-q", "-u", "origin", "main");
  git(b.root, "remote", "set-head", "origin", "main");
  Object.assign(b.env, {
    HOME: b.home,
    OPSBOT_VOLATILE_DIRS: "",
    OPSBOT_CLONE_DIRS: join(b.home, "tmp"),
    GIT_AUTHOR_NAME: "Test",
    GIT_AUTHOR_EMAIL: "test@example.invalid",
    GIT_COMMITTER_NAME: "Test",
    GIT_COMMITTER_EMAIL: "test@example.invalid",
    ...(bin ? { OPSBOT_TREEHOUSE: bin } : {}),
  });
  return { b, root, remote };
}

const field = (out: string, k: string) => ((out.match(new RegExp(`^${k}: (.*)$`, "m")) ?? [])[1]?.trim() ?? "").replace(/^"(.*)"$/, "$1");

describe("the root setting", () => {
  test("absolute, ~ expanded, no variables, not volatile, not the checkout", () => {
    const home = "/home/bot";
    expect(rootProblems(undefined)).toEqual([]);
    expect(rootProblems("/mnt/data/bot", { home })).toEqual([]);
    expect(rootProblems("~", { home })).toEqual([]);
    expect(rootProblems("~/wt", { home })).toEqual([]);
    expect(rootProblems("wt", { home })[0]).toContain("absolute");
    expect(rootProblems("$HOME/wt", { home })[0]).toContain("variable");
    expect(rootProblems("~other/wt", { home })[0]).toContain("only ~ and ~/");
    expect(rootProblems("", { home })[0]).toContain("non-empty");
    expect(rootProblems("/tmp/wt", { home })[0]).toContain("does not keep its contents");
    expect(rootProblems("/dev/shm", { home })[0]).toContain("does not keep its contents");
    expect(rootProblems("/srv/bot/repo/wt", { home, checkout: "/srv/bot/repo" })[0]).toContain("inside");
    expect(rootProblems("/srv/bot/repo", { home, checkout: "/srv/bot/repo" })[0]).toContain("checkout");
    expect(rootProblems("/srv/bot/repo-wt", { home, checkout: "/srv/bot/repo" })).toEqual([]);
  });

  test("settings validate refuses a bad root and an unknown key, and reads host.worktrees.root", () => {
    const base = { ...BASE_SETTINGS };
    expect(validateSettings({ ...base, host: { display: 101, worktrees: { root: "/mnt/data/bot" } } })).toEqual([]);
    expect(validateSettings({ ...base, host: { worktrees: { root: "relative" } } }).join("\n")).toContain("absolute");
    expect(validateSettings({ ...base, host: { worktrees: { root: "/x", where: 1 } } }).join("\n")).toContain("unknown key host.worktrees.where");
    expect(validateSettings({ ...base, host: { worktrees: "/x" } }).join("\n")).toContain("host.worktrees must be an object");
    expect(withDefaults({ ...base, host: { worktrees: { root: "~/wt" } } }).worktrees.root).toBe("~/wt");
    expect(withDefaults({ ...base }).worktrees.root).toBeNull();
    const b = makeBot({ settings: { ...base, host: { worktrees: { root: "/placeholder" } } } });
    bots.push(b);
    const inside = join(realpathSync(b.root), "wt");
    writeFileSync(join(b.root, "opsbot.json"), JSON.stringify({ ...base, host: { worktrees: { root: inside } } }));
    const r = cli(b, ["settings", "validate"], { env: { OPSBOT_VOLATILE_DIRS: "" } });
    expect(r.code).toBe(1);
    expect(r.out).toContain("the bot's checkout or inside it");
  });
});

describe("the guard", () => {
  const blocked = [
    "git worktree add ../x -b feat",
    "git -C /repo worktree add /tmp/x",
    "git -c core.hooksPath=/dev/null worktree add x",
    "git --git-dir=.git --work-tree . worktree add x",
    "GIT_DIR=.git git worktree add x",
    "cd repo && git worktree add x",
    "make; git worktree add x",
    "(git worktree add x)",
    "true || git worktree add x",
    "ls | git worktree add x",
    'bash -c "git worktree add x"',
    "sh -lc 'cd r && git worktree add x'",
    "eval 'git worktree add x'",
    "/usr/bin/git worktree add x",
    "env -i PATH=/usr/bin git worktree add x",
    "sudo -u bot git worktree add x",
    "timeout 30 git worktree add x",
    "nohup git worktree add x &",
    'x="$(git worktree add y)"',
    "x=$(git worktree add y)",
    "git worktree add --detach x",
    'git "worktree" add x',
    "echo start\ngit worktree add x",
  ];
  const allowed = [
    "git worktree list",
    "git worktree remove .claude/worktrees/x",
    "git worktree prune",
    "git worktree unlock x",
    "git worktree lock x",
    "git worktree move a b",
    "git worktree repair",
    'grep -r "git worktree add" .',
    "echo git worktree add",
    "# git worktree add x",
    'git commit -m "git worktree add"',
    "git log --grep 'worktree add'",
    "cat <<EOF > notes.md\ngit worktree add x\nEOF",
    "opsbot-core worktree get --branch x",
    "treehouse get --lease --json",
    "git add worktree",
    "rg 'worktree add' src | head",
    "",
  ];
  for (const c of blocked) test(`refuses: ${JSON.stringify(c)}`, () => expect(runsWorktreeAdd(c)).toBe(true));
  for (const c of allowed) test(`allows: ${JSON.stringify(c)}`, () => expect(runsWorktreeAdd(c)).toBe(false));

  test("misses, by design: an alias, a variable, a here-document fed to a shell", () => {
    expect(runsWorktreeAdd("git wt add x")).toBe(false);
    expect(runsWorktreeAdd("$GIT worktree add x")).toBe(false);
    expect(runsWorktreeAdd("bash <<EOF\ngit worktree add x\nEOF")).toBe(false);
  });

  test("the hook body: exit 2 with the reason on stderr for a refusal, exit 0 and silent otherwise", () => {
    const b = makeBot();
    bots.push(b);
    const hit = cli(b, ["worktree", "guard"], { input: JSON.stringify({ tool_name: "Bash", tool_input: { command: "git worktree add ../x" } }) });
    expect(hit.code).toBe(2);
    expect(hit.err).toContain("Refused");
    expect(hit.err).toContain("worktree get --branch");
    const ok = cli(b, ["worktree", "guard"], { input: JSON.stringify({ tool_name: "Bash", tool_input: { command: "git worktree list" } }) });
    expect(ok.code).toBe(0);
    expect(ok.out.trim()).toBe("");
    const other = cli(b, ["worktree", "guard"], { input: JSON.stringify({ tool_name: "Read", tool_input: { file_path: "x" } }) });
    expect(other.code).toBe(0);
    expect(cli(b, ["worktree", "guard"], { input: "not json" }).code).toBe(0);
  });
});

describe.skipIf(!TH)("worktree get and return (real treehouse)", () => {
  test("get leases a slot under the root, on a new branch, and records it; return gives it back", () => {
    const { b, root } = bot();
    const r = cli(b, ["worktree", "get", "--branch", "feat-a", "--label", "pr-a"]);
    expect(r.code).toBe(0);
    const path = field(r.out, "worktree");
    expect(path.startsWith(join(root, ".treehouse"))).toBe(true);
    expect(field(r.out, "holder")).toBe("testbot:pr-a");
    expect(git(path, "rev-parse", "--abbrev-ref", "HEAD").trim()).toBe("feat-a");
    const leases = JSON.parse(readFileSync(join(b.root, ".git", "opsbot-worktree-leases.json"), "utf8"));
    expect(leases).toHaveLength(1);
    expect(leases[0].label).toBe("pr-a");
    const back = cli(b, ["worktree", "return", path]);
    expect(back.code).toBe(0);
    expect(back.out).toContain("returned");
    expect(JSON.parse(readFileSync(join(b.root, ".git", "opsbot-worktree-leases.json"), "utf8"))).toHaveLength(0);
    // the branch stays
    expect(git(b.root, "branch", "--list", "feat-a").trim()).toContain("feat-a");
  });

  test("return refuses uncommitted changes, unpushed commits and a running process, naming each, and keeps the lease", () => {
    const { b } = bot();
    const path = field(cli(b, ["worktree", "get", "--branch", "feat-b"]).out, "worktree");
    writeFileSync(join(path, "draft.md"), "draft\n");
    let r = cli(b, ["worktree", "return", path]);
    expect(r.code).toBe(1);
    expect(r.out).toContain("dirty: 1 file");
    expect(r.out).toContain("draft.md");
    git(path, "add", "draft.md");
    git(path, "commit", "-q", "-m", "draft");
    r = cli(b, ["worktree", "return", path]);
    expect(r.code).toBe(1);
    expect(r.out).toContain("unpushed: 1 commit");
    git(path, "push", "-q", "-u", "origin", "feat-b");
    const p = spawn("sleep", ["300"], { cwd: path, stdio: "ignore" });
    procs.push(p);
    r = cli(b, ["worktree", "return", path]);
    expect(r.code).toBe(1);
    expect(r.out).toContain("processes:");
    expect(r.out).toContain("sleep");
    // nothing was stopped
    expect(p.exitCode).toBeNull();
    expect(JSON.parse(readFileSync(join(b.root, ".git", "opsbot-worktree-leases.json"), "utf8"))).toHaveLength(1);
  });

  test("--force discards uncommitted work and stops the processes there; it refuses commits a reset would orphan", async () => {
    const { b } = bot();
    const path = field(cli(b, ["worktree", "get"]).out, "worktree");
    expect(cli(b, ["worktree", "get"]).code).toBe(0); // a second slot: the pool grows
    writeFileSync(join(path, "x.md"), "x\n");
    git(path, "add", "x.md");
    git(path, "commit", "-q", "-m", "on no branch");
    let r = cli(b, ["worktree", "return", path, "--force"]);
    expect(r.code).toBe(1);
    expect(r.out).toContain("orphan");
    git(path, "switch", "-q", "-c", "keep-it");
    writeFileSync(join(path, "scratch.md"), "scratch\n");
    const p = spawn("sleep", ["300"], { cwd: path, stdio: "ignore" });
    procs.push(p);
    r = cli(b, ["worktree", "return", path, "--force"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("forced");
    await new Promise((res) => setTimeout(res, 300));
    expect(p.exitCode !== null || p.signalCode !== null).toBe(true);
    expect(existsSync(join(path, "scratch.md"))).toBe(false);
    expect(git(b.root, "branch", "--list", "keep-it").trim()).toContain("keep-it");
  });

  test("a lease id works as the argument; a stray and another holder's lease are refused", () => {
    const { b, root } = bot();
    const r = cli(b, ["worktree", "get", "--label", "by-id"]);
    const id = field(r.out, "lease");
    expect(cli(b, ["worktree", "return", id]).code).toBe(0);
    const stray = join(b.root, ".claude", "worktrees", "s");
    git(b.root, "worktree", "add", "-q", "-b", "s", stray);
    const s = cli(b, ["worktree", "return", stray]);
    expect(s.code).toBe(1);
    expect(s.out).toContain("not in the pool");
    expect(s.out).toContain("stray");
    // a lease another holder took
    const env = { ...process.env, HOME: b.home, TREEHOUSE_NO_UPDATE_CHECK: "1" };
    const o = spawnSync(TH!, ["--root", root, "get", "--lease", "--json", "--lease-holder", "someone:else"], { cwd: b.root, encoding: "utf8", env });
    const other = JSON.parse(o.stdout).path;
    const t = cli(b, ["worktree", "return", other]);
    expect(t.code).toBe(1);
    expect(t.out).toContain("someone:else");
  });

  test("--repo leases from another repository and worktrees looks there too", () => {
    const { b } = bot();
    const other = join(b.home, "other");
    mkdirSync(other);
    git(other, "init", "-q", "-b", "main");
    git(other, "-c", "user.name=T", "-c", "user.email=t@example.invalid", "commit", "-q", "--allow-empty", "-m", "init");
    const r = cli(b, ["worktree", "get", "--repo", other, "--label", "other", "--no-fetch"]);
    expect(r.code).toBe(0);
    const w = cli(b, ["worktrees"]);
    expect(w.out).toContain("testbot:other");
  });

  test("treehouse missing: get says how to install it", () => {
    const { b } = bot();
    const r = cli(b, ["worktree", "get"], { env: { OPSBOT_TREEHOUSE: join(b.home, "no-such-treehouse") } });
    expect(r.code).toBe(1);
    expect(r.out).toContain("not installed");
    expect(r.out).toContain("worktrees install");
  });
});

describe.skipIf(!TH_IF_CLEAN)("worktree return with a treehouse that has --if-clean", () => {
  test("delegates and still names the blockers", () => {
    const { b } = bot(TH_IF_CLEAN);
    const path = field(cli(b, ["worktree", "get", "--branch", "feat-c"]).out, "worktree");
    writeFileSync(join(path, "draft.md"), "draft\n");
    const r = cli(b, ["worktree", "return", path]);
    expect(r.code).toBe(1);
    expect(r.out).toContain("dirty: 1 file");
    spawnSync("rm", [join(path, "draft.md")]);
    expect(cli(b, ["worktree", "return", path]).code).toBe(0);
  });
});

describe.skipIf(!TH)("Claude Code's worktree hooks (real treehouse)", () => {
  test("create-hook leases a slot as <bot>:agent:<slug> on worktree-<slug> and prints the path last; remove-hook returns it and drops the merged branch", () => {
    const { b, root } = bot();
    const input = JSON.stringify({ session_id: "s", transcript_path: "/x", cwd: b.root, hook_event_name: "WorktreeCreate", name: "bold-oak-a3f2" });
    const c = cli(b, ["worktree", "create-hook"], { input });
    expect(c.code).toBe(0);
    const lines = c.out.split("\n").filter((l) => l.trim());
    const path = lines[lines.length - 1]!.trim();
    expect(path.startsWith(join(root, ".treehouse"))).toBe(true);
    expect(c.err).toContain("testbot:agent:bold-oak-a3f2");
    expect(git(path, "rev-parse", "--abbrev-ref", "HEAD").trim()).toBe("worktree-bold-oak-a3f2");
    const rm = cli(b, ["worktree", "remove-hook"], { input: JSON.stringify({ hook_event_name: "WorktreeRemove", cwd: b.root, worktree_path: path }) });
    expect(rm.code).toBe(0);
    expect(git(b.root, "branch", "--list", "worktree-bold-oak-a3f2").trim()).toBe("");
  });

  test("remove-hook keeps a worktree with work in it (exit 1, the directory there, still leased)", () => {
    const { b } = bot();
    const c = cli(b, ["worktree", "create-hook"], { input: JSON.stringify({ cwd: b.root, name: "keep" }) });
    const path = c.out.trim().split("\n").pop()!.trim();
    writeFileSync(join(path, "work.md"), "work\n");
    const rm = cli(b, ["worktree", "remove-hook"], { input: JSON.stringify({ cwd: b.root, worktree_path: path }) });
    expect(rm.code).toBe(1);
    expect(rm.err).toContain("dirty");
    expect(rm.err).toContain("stays leased");
    expect(existsSync(join(path, "work.md"))).toBe(true);
    expect(cli(b, ["worktrees"]).out).toContain("testbot:agent:keep");
  });

  test("create-hook fails closed when treehouse is missing, and remove-hook leaves a path outside the pool alone", () => {
    const { b } = bot();
    const c = cli(b, ["worktree", "create-hook"], { input: JSON.stringify({ cwd: b.root, name: "x" }), env: { OPSBOT_TREEHOUSE: join(b.home, "none") } });
    expect(c.code).toBe(1);
    expect(c.out.trim()).toBe("");
    expect(c.err).toContain("not installed");
    const outside = join(b.root, ".claude", "worktrees", "y");
    git(b.root, "worktree", "add", "-q", "-b", "y", outside);
    const rm = cli(b, ["worktree", "remove-hook"], { input: JSON.stringify({ cwd: b.root, worktree_path: outside }) });
    expect(rm.code).toBe(1);
    expect(existsSync(outside)).toBe(true);
  });
});

describe.skipIf(!TH)("worktrees: the pool, the strays, a temp clone", () => {
  test("lists each, --prune removes the safe stray and runs treehouse's prune, a clone is never removed", () => {
    const { b, remote } = bot();
    const leased = field(cli(b, ["worktree", "get", "--branch", "feat-p", "--label", "pr-p"]).out, "worktree");
    // a merged stray, in the old place
    const stray = join(b.root, ".claude", "worktrees", "old");
    git(b.root, "worktree", "add", "-q", "-b", "old", stray);
    writeFileSync(join(stray, "old.md"), "old\n");
    git(stray, "add", "old.md");
    git(stray, "commit", "-q", "-m", "old");
    git(stray, "push", "-q", "-u", "origin", "old");
    git(b.root, "merge", "-q", "--no-ff", "-m", "Merge old", "old");
    git(b.root, "push", "-q", "origin", "main");
    // an open stray with unpushed work
    const open = join(b.root, ".scratch", "wip");
    git(b.root, "worktree", "add", "-q", "-b", "wip", open);
    writeFileSync(join(open, "wip.md"), "wip\n");
    // a temp clone
    mkdirSync(join(b.home, "tmp"), { recursive: true });
    git(join(b.home, "tmp"), "clone", "-q", remote, "clone1");
    const w = cli(b, ["worktrees"]);
    expect(w.code).toBe(0);
    expect(w.out).toContain("testbot:pr-p");
    expect(w.out).toContain(".claude/worktrees/old");
    expect(w.out).toContain(".scratch/wip");
    expect(w.out).toContain("clone1");
    expect(w.out).toMatch(/2 strays \(1 removable\)/);
    const p = cli(b, ["worktrees", "--prune"]);
    expect(p.code).toBe(0);
    expect(existsSync(stray)).toBe(false);
    expect(existsSync(open)).toBe(true);
    expect(existsSync(join(b.home, "tmp", "clone1"))).toBe(true);
    expect(existsSync(leased)).toBe(true);
    expect(p.out).toContain("pool_prune");
  });

  test("a leased worktree whose branch merged is due back, in the listing and in the cold-start line", () => {
    const { b } = bot();
    const path = field(cli(b, ["worktree", "get", "--branch", "feat-m"]).out, "worktree");
    writeFileSync(join(path, "m.md"), "m\n");
    git(path, "add", "m.md");
    git(path, "commit", "-q", "-m", "m");
    git(path, "push", "-q", "-u", "origin", "feat-m");
    git(b.root, "merge", "-q", "--no-ff", "-m", "Merge feat-m", "feat-m");
    git(b.root, "push", "-q", "origin", "main");
    const w = cli(b, ["worktrees"]);
    expect(w.out).toContain("return it: its branch merged");
    const pack = cli(b, ["cold-start"]);
    expect(pack.out).toContain("1 leased worktree whose branch merged or is gone");
  });
});

describe("start and drift", () => {
  test("start --dry-run passes the three hooks and the root in its one --settings", () => {
    const { b, root } = bot(null);
    const r = cli(b, ["start", "--dry-run"]);
    expect(r.code).toBe(0);
    expect(r.out.match(/"--settings"/g)?.length).toBe(1);
    expect(r.out).toContain("worktree guard");
    expect(r.out).toContain("worktree create-hook");
    expect(r.out).toContain("worktree remove-hook");
    expect(r.out).toContain('\\"matcher\\":\\"Bash\\"');
    expect(r.out).toContain(`\\"TREEHOUSE_ROOT\\":\\"${root}\\"`);
    expect(r.out).toContain('\\"OPSBOT_WORKTREE_HOOKS\\":\\"on\\"');
    expect(r.out).toContain('\\"TREEHOUSE_NO_UPDATE_CHECK\\":\\"1\\"');
  });

  test("a bad root stops start: the settings do not load", () => {
    const { b } = bot(null);
    const s = JSON.parse(readFileSync(join(b.root, "opsbot.json"), "utf8"));
    writeFileSync(join(b.root, "opsbot.json"), JSON.stringify({ ...s, host: { worktrees: { root: "/tmp/wt" } } }));
    git(b.root, "commit", "-q", "-am", "bad root");
    const r = cli(b, ["start", "--dry-run"], { env: { OPSBOT_VOLATILE_DIRS: "/tmp" } });
    expect(r.code).toBe(1);
    expect(r.out).toContain("settings validate");
    const v = cli(b, ["settings", "validate"], { env: { OPSBOT_VOLATILE_DIRS: "/tmp" } });
    expect(v.out).toContain("does not keep its contents");
  });

  test("drift names a session without the hooks or with another root, once each", () => {
    const s = withDefaults({ ...BASE_SETTINGS, loop: { prompt: "p" } });
    const env = { CLAUDECODE: "1", OPSBOT_IDLE_COMPACTION: "off", CLAUDE_CODE_AUTO_COMPACT_WINDOW: "750000" };
    expect(sessionDrift(s, env, null)).toEqual([]);
    const wt = { root: "/mnt/data/bot", hooksInFiles: false };
    const both = sessionDrift(s, env, null, wt);
    expect(both).toHaveLength(2);
    expect(both[0]).toContain("worktree hooks");
    expect(both[1]).toContain("/mnt/data/bot");
    expect(sessionDrift(s, { ...env, OPSBOT_WORKTREE_HOOKS: "on", TREEHOUSE_ROOT: "/mnt/data/bot" }, null, wt)).toEqual([]);
    expect(sessionDrift(s, { ...env, TREEHOUSE_ROOT: "/mnt/data/bot" }, null, { ...wt, hooksInFiles: true })).toEqual([]);
  });

  test("hook status lists the three worktree hooks as passed by start", () => {
    const { b } = bot(null);
    const r = cli(b, ["hook", "status"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("WorktreeCreate");
    expect(r.out).toContain("WorktreeRemove");
    expect(r.out).toContain("PreToolUse (Bash)");
    expect(r.out).toContain("passed by start");
  });
});

