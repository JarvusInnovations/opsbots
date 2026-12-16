/**
 * `opsbot-github merge` (specs/skills/opsbot-github.md#the-merge-command-opsbot-github-merge):
 * the skill installed into a throwaway bot checkout under .agents/skills/, a bare origin behind a
 * github.com URL (git's insteadOf), and the stand-in `gh` (tests/fixtures/github/gh) for every
 * GitHub read, the kit's release tree included. Never live GitHub. Every name is invented.
 */
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { NODE, setup, SKILL, type Env } from "./github-helpers";
import { currentHash } from "../src/opsbot-github/lockhash";
import * as shared from "../src/shared/guard";
import * as repoTs from "../src/opsbot-core/repo";
import { validateSettings } from "../src/opsbot-core/settings";

setDefaultTimeout(60000);

const KIT = "JarvusInnovations/opsbots";
const TAG = "v9.9.0";
const NEXT = "v9.9.1";
const KIT_SHA = "c0".repeat(20);
const NEXT_SHA = "c1".repeat(20);
const SELF = "example-org/testbot";
const APP = "example-org/app";
const SHA = "a1".repeat(20);
const BASE = "b0".repeat(20);
const BOT = "testbot-gh";
const INSTALLED = ".agents/skills/opsbot-github";

let envs: Env[] = [];
afterEach(() => { for (const e of envs) e.cleanup(); envs = []; });

const g = (cwd: string, ...a: string[]) => {
  const r = spawnSync("git", a, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${a.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
};
const blob = (cwd: string, file: string) => g(cwd, "hash-object", "--no-filters", file);
function filesUnder(dir: string, prefix = ""): string[] {
  const out: string[] = [];
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) out.push(...filesUnder(p, `${prefix}${n}/`));
    else out.push(`${prefix}${n}`);
  }
  return out;
}

const f = (filename: string, status = "modified", o: any = {}) => ({ filename, status, additions: 3, deletions: status === "added" ? 0 : 1, ...o });
function goodPr(repo: string, n: number, files: any[] = [f("docs/a.md"), f("protocols/inputs.md"), f("opsbot.d/heartbeat.d/40-x"), f(".agents/skills/x/SKILL.md"), f(".agents/skills/opsbot-core/SKILL.md"), f("CLAUDE.md"), f(".claude/CLAUDE.md"), f(".claude/skills/x/SKILL.md")]) {
  return {
    pr: {
      number: n, url: `https://github.com/${repo}/pull/${n}`, state: "OPEN", isDraft: false, title: "docs: a note", author: { login: BOT },
      baseRefName: "main", baseRefOid: BASE, headRefName: "feat/x", headRefOid: SHA, isCrossRepository: false,
      headRepositoryOwner: { login: repo.split("/")[0] }, headRepository: { name: repo.split("/")[1] },
      mergeable: "MERGEABLE", mergeStateStatus: "CLEAN", reviewDecision: "",
      statusCheckRollup: [{ __typename: "CheckRun", name: "test", status: "COMPLETED", conclusion: "SUCCESS" }, { __typename: "StatusContext", context: "ci/x", state: "SUCCESS" }],
      changedFiles: files.length,
    },
    files,
  };
}
const lockEntry = (name: string, o: any = {}) => ({ source: KIT, ref: TAG, sourceType: "github", skillPath: `skills/${name}/SKILL.md`, computedHash: "0".repeat(64), ...o });

interface Bot extends Env {
  cmd: string;
  skill: string;
  bare: string;
  kitTree: any[];
}

/** A bot checkout with the skill installed from the kit release TAG, committed and pushed. */
function bot(opts: { merge?: any; lock?: (l: any) => void; world?: (w: any, b: Bot) => void; noPush?: boolean } = {}): Bot {
  const w: any = { viewer: BOT, repos: { [SELF]: { default_branch: "main" }, [APP]: { default_branch: "main" } }, prs: {}, files: {}, trees: {}, commits: {}, contents: {}, tree: { truncated: false, tree: [{ path: ".github/workflows/ci.yml" }] } };
  for (const [repo, n] of [[SELF, 5], [APP, 12]] as const) { const p = goodPr(repo, n); w.prs[`${repo}#${n}`] = p.pr; w.files[`${repo}#${n}`] = p.files; }
  const e = setup(w, { repos: [APP] }) as Bot;
  envs.push(e);
  const root = e.root;
  e.skill = join(root, INSTALLED);
  mkdirSync(join(root, ".agents/skills"), { recursive: true });
  cpSync(SKILL, e.skill, { recursive: true });
  e.cmd = join(e.skill, "scripts/opsbot-github");
  e.settings({ streams: { github: { repos: [APP] } }, references: { repos: { APP } }, ...(opts.merge ? { merge: opts.merge } : {}) });
  const lock: any = { version: 1, skills: { "opsbot-github": lockEntry("opsbot-github", { computedHash: currentHash(e.skill) }), specops: { source: "example-org/specops", sourceType: "github", computedHash: "1".repeat(64) } } };
  opts.lock?.(lock);
  writeFileSync(join(root, "skills-lock.json"), JSON.stringify(lock, null, 2));
  e.bare = join(e.dir, "origin.git");
  g(e.dir, "init", "-q", "--bare", "-b", "main", e.bare);
  g(root, "remote", "add", "origin", `https://github.com/${SELF}.git`);
  g(root, "config", `url.${e.bare}.insteadOf`, `https://github.com/${SELF}.git`);
  g(root, "add", "-A");
  g(root, "commit", "-q", "-m", "a bot");
  if (!opts.noPush) g(root, "push", "-q", "origin", "main");
  // the kit's release tree: what the skill holds, at TAG
  e.kitTree = filesUnder(join(SKILL, "scripts")).map((p) => ({ path: `skills/opsbot-github/scripts/${p}`, mode: "100755", type: "blob", sha: blob(root, join(SKILL, "scripts", p)) }));
  const world = e.world();
  world.trees[`${KIT}@${TAG}`] = { truncated: false, tree: [{ path: "skills/opsbot-github/SKILL.md", mode: "100644", type: "blob", sha: "d".repeat(40) }, ...e.kitTree] };
  world.commits[`${KIT}@${TAG}`] = KIT_SHA;
  opts.world?.(world, e);
  e.setWorld(world);
  return e;
}

function merge(e: Bot, args: string[], env: Record<string, string> = {}, cmd = e.cmd) {
  const before = (e.world().merges || []).length;
  const calls = e.calls().length;
  const r = spawnSync(cmd, ["merge", ...args], { cwd: e.root, encoding: "utf8", timeout: 60000, env: { PATH: `${join(e.dir, "bin")}:${dirname(NODE)}:${process.env.PATH}`, HOME: e.home, ...env } });
  // TOON quotes a value with a comma or a colon; the tests read the text without the quoting
  const plain = (t: string) => t.replace(/\\"/g, '"').replace(/"/g, "");
  return { status: r.status, out: plain(`${r.stdout}${r.stderr}`), stdout: plain(r.stdout), merges: (e.world().merges || []).slice(before), calls: e.calls().slice(calls) };
}
const change = (e: Env, key: string, fn: (pr: any, files: any[], w: any) => void) => { const w = e.world(); fn(w.prs[key], w.files[key], w); w.prs[key].changedFiles = w.files[key].length; e.setWorld(w); };
const refused = (e: Bot, args: string[], re: RegExp, code = 2) => {
  const r = merge(e, args);
  expect(r.status, r.out).toBe(code);
  expect(r.out).toMatch(re);
  expect(r.merges.length).toBe(0);
  return r;
};
const A = `${APP}#12`;
const S = `${SELF}#5`;
const ok = ["5", "--head", SHA];

describe("opsbot-github merge: the happy path", () => {
  test("a ready PR merges once: a merge commit pinned to the reviewed head, never squash, never delete", () => {
    const e = bot();
    const r = merge(e, ok);
    expect(r.status, r.out).toBe(0);
    expect(r.merges.length).toBe(1);
    expect(r.merges[0].args).toEqual(["api", "-X", "PUT", `repos/${SELF}/pulls/5/merge`, "-f", "merge_method=merge", "-f", `sha=${SHA}`]);
    expect(r.stdout).toContain("decision: merged");
    expect(r.stdout).toContain(`merge_commit: ${"9".repeat(40)}`);
    expect(r.stdout).toContain(`release: ${TAG}`);
    expect(r.stdout).toContain("lock_hash: matches (current framing)");
    expect(r.calls.some((c) => c.join(" ").includes("delete"))).toBe(false);
  });

  test("--dry-run prints every check and the head to pass, and merges nothing; it needs no --head", () => {
    const e = bot();
    const r = merge(e, ["5", "--dry-run"]);
    expect(r.status, r.out).toBe(0);
    for (const c of ["author", "state", "draft", "head-repo", "base", "release", "head", "files", "guarded", "kit-code", "checks", "mergeable", "merge-state", "review"]) expect(r.stdout).toMatch(new RegExp(`\\n\\s+${c},ok,`));
    expect(r.stdout).toContain("would merge into main as a merge commit");
    expect(r.stdout).toContain(`opsbot-github merge ${S} --head ${SHA}`);
    expect(r.merges.length).toBe(0);
  });

  test("by number with --repo, owner/name#n, a URL and a references tag", () => {
    const e = bot({ merge: { repos: [APP] } });
    for (const a of [["12", "--repo", APP], [`${APP}#12`], [`https://github.com/${APP}/pull/12`], ["APP#12"]]) {
      const r = merge(e, [...a, "--head", SHA, "--dry-run"]);
      expect(r.status, r.out).toBe(0);
      expect(r.stdout).toContain(`pr: ${A}`);
    }
  });

  test("usage: --head is required to merge and a full SHA; unknown flags and two PRs are refused before GitHub is read", () => {
    const e = bot();
    for (const [a, re] of [[["5"], /--head <sha> is required/], [["5", "--head", "abc"], /40 hex/], [["5", "--head", SHA, "--squash"], /unknown flag --squash/], [["5", "6", "--head", SHA], /one pull request at a time/], [["5", "--head", SHA, "--delete-branch"], /unknown flag/]] as const) {
      const r = refused(e, [...a], re);
      expect(r.stdout).toContain("code: USAGE");
      expect(r.calls.length).toBe(0);
    }
  });
});

describe("opsbot-github merge: what it refuses", () => {
  const cases: Array<[string, (pr: any, files: any[], w: any) => void, RegExp]> = [
    ["not the bot's login", (pr) => { pr.author = { login: "mallory" }; }, /opened by mallory, not testbot-gh/],
    ["closed", (pr) => { pr.state = "CLOSED"; }, /closed, not open/],
    ["merged", (pr) => { pr.state = "MERGED"; }, /merged, not open/],
    ["a draft", (pr) => { pr.isDraft = true; }, /draft,(refused,)?a draft/],
    ["from a fork", (pr) => { pr.isCrossRepository = true; pr.headRepositoryOwner = { login: "fork-owner" }; }, /head in another repository/],
    ["not into the default branch", (pr) => { pr.baseRefName = "develop"; }, /into develop, not the default branch main/],
    ["a release title", (pr) => { pr.title = "Release: v1.4.0"; }, /a release pull request \(its title says release\)/],
    ["a release title, bracketed and loud", (pr) => { pr.title = "[RELEASE] 2.0"; }, /a release pull request/],
    ["a release head", (pr) => { pr.headRefName = "develop"; pr.title = "chore: sync"; }, /its head is develop/],
    ["a head other than the reviewed one", (pr) => { pr.headRefOid = "b2".repeat(20); }, /head is b2b2b2b, not the reviewed a1a1a1a/],
    [".github/", (_pr, files) => { files.push(f(".github/workflows/ci.yml")); }, /changes \.github\/workflows\/ci\.yml: a person merges it/],
    ["bin/", (_pr, files) => { files.push(f("bin/merge-pr", "removed")); }, /changes bin\/merge-pr/],
    ["bin/ in another case", (_pr, files) => { files.push(f("BIN/tool")); }, /changes BIN\/tool/],
    [".GitHub/ in another case", (_pr, files) => { files.push(f(".GitHub/workflows/x.yml")); }, /changes \.GitHub\/workflows\/x\.yml/],
    [".claude/settings.json", (_pr, files) => { files.push(f(".claude/settings.json")); }, /changes \.claude\/settings\.json/],
    ["a nested settings.local.json in another case", (_pr, files) => { files.push(f("app/.Claude/Settings.Local.json")); }, /changes app\/\.Claude\/Settings\.Local\.json/],
    ["a rename out of a guarded place", (_pr, files) => { files.push(f("docs/old.json", "renamed", { previous_filename: ".claude/settings.local.json" })); }, /changes \.claude\/settings\.local\.json/],
    ["a failing check", (pr) => { pr.statusCheckRollup[0].conclusion = "FAILURE"; }, /failing or pending: test COMPLETED\/FAILURE/],
    ["a pending check", (pr) => { pr.statusCheckRollup[0].status = "IN_PROGRESS"; pr.statusCheckRollup[0].conclusion = null; }, /test IN_PROGRESS\/none/],
    ["a failing status", (pr) => { pr.statusCheckRollup[1].state = "ERROR"; }, /ci\/x ERROR/],
    ["no check while the head has a workflow", (pr) => { pr.statusCheckRollup = []; }, /workflows but no check reported yet/],
    ["no check and a truncated tree", (pr, _f, w) => { pr.statusCheckRollup = []; w.tree = { truncated: true, tree: [] }; }, /too large to tell whether CI exists/],
    ["not mergeable", (pr) => { pr.mergeable = "CONFLICTING"; }, /not mergeable \(CONFLICTING\)/],
    ["blocked", (pr) => { pr.mergeStateStatus = "BLOCKED"; }, /merge state is BLOCKED/],
    ["changes requested", (pr) => { pr.reviewDecision = "CHANGES_REQUESTED"; }, /changes requested/],
    ["a required review missing", (pr) => { pr.reviewDecision = "REVIEW_REQUIRED"; }, /review decision is REVIEW_REQUIRED/],
  ];
  for (const [what, fn, re] of cases) {
    test(`refuses: ${what}`, () => {
      const e = bot();
      change(e, S, fn);
      const r = refused(e, ok, re);
      expect(r.stdout).toContain("decision: refused");
      // --dry-run shows the same refusal among every check
      const d = merge(e, [...ok, "--dry-run"]);
      expect(d.status).toBe(2);
      expect(d.stdout).toMatch(re);
    });
  }

  test("a file list shorter than changedFiles is refused", () => {
    const e = bot();
    const w = e.world(); w.prs[S].changedFiles = 3001; e.setWorld(w);
    refused(e, ok, /8 files listed but 3001 changed/);
  });

  test("more than 100 files: every page is read; a guarded file on the third page refuses", () => {
    const e = bot();
    change(e, S, (_pr, files) => { files.length = 0; for (let i = 0; i < 250; i++) files.push(f(`records/r-${i}.md`, "added")); files[230] = f("App/.claude/settings.json"); });
    refused(e, ok, /App\/\.claude\/settings\.json/);
    change(e, S, (_pr, files) => { files[230] = f("records/r-230.md", "added"); });
    expect(merge(e, ok).status).toBe(0);
  });

  test("not guarded: protocols, the rule card, routines, opsbot.d, skills, .claude/CLAUDE.md, .claude/skills, a non-kit skill's scripts", () => {
    const e = bot();
    change(e, S, (_pr, files) => { files.push(f("routines/weekly.md"), f("protocols/rule-card.md"), f(".agents/skills/other/scripts/tool"), f("binder/notes.md"), f("docs/bin/readme.md")); });
    expect(merge(e, ok).status).toBe(0);
  });

  test("no check at all passes only when the head has no workflow", () => {
    const e = bot({ world: (w) => { w.tree = { truncated: false, tree: [{ path: "README.md" }] }; } });
    change(e, S, (pr) => { pr.statusCheckRollup = []; });
    expect(merge(e, [...ok, "--dry-run"]).stdout).toContain("no checks, and the head has no workflow to report one");
    expect(merge(e, ok).status).toBe(0);
  });

  test("merge.ignore_checks lets a named check fail; every other check must still pass", () => {
    const e = bot({ merge: { ignore_checks: ["flaky-e2e"] } });
    change(e, S, (pr) => { pr.statusCheckRollup.push({ __typename: "CheckRun", name: "flaky-e2e", status: "COMPLETED", conclusion: "FAILURE" }); });
    expect(merge(e, ok).status).toBe(0);
    const x = bot({ merge: { ignore_checks: ["flaky-e2e"] } });
    change(x, S, (pr) => { pr.statusCheckRollup.push({ __typename: "CheckRun", name: "flaky-e2e", status: "COMPLETED", conclusion: "FAILURE" }); pr.statusCheckRollup[0].conclusion = "FAILURE"; });
    refused(x, ok, /test COMPLETED\/FAILURE/);
  });

  test("a head that moves between the checks and the merge is not merged (the PUT is pinned to the checked SHA)", () => {
    const e = bot();
    const w = e.world();
    w.fail = [{ match: "PUT", stderr: "gh: Head branch was modified. Review and try the merge again. (HTTP 409)" }];
    e.setWorld(w);
    const r = merge(e, ok);
    expect(r.status).toBe(1);
    expect(r.out).toContain("was not made");
    expect(r.out).toContain("code: TOOL_ERROR");
  });
});

describe("opsbot-github merge: its scope", () => {
  test("only its own repo by default; merge.repos adds others", () => {
    refused(bot(), [`${APP}#12`, "--head", SHA], /example-org\/app is not in scope: example-org\/testbot/);
    expect(merge(bot({ merge: { repos: [APP] } }), [`${APP}#12`, "--head", SHA]).status).toBe(0);
  });

  test("bin/ is guarded in every repo in scope, not only the bot's own", () => {
    const e = bot({ merge: { repos: [APP] } });
    change(e, A, (_pr, files) => { files.push(f("bin/tool")); });
    refused(e, [`${APP}#12`, "--head", SHA], /changes bin\/tool/);
  });

  test("merge.authors replaces the signed-in login", () => {
    const e = bot({ merge: { authors: ["helper-app[bot]"] } });
    refused(e, ok, /opened by testbot-gh, not helper-app\[bot\]/);
    change(e, S, (pr) => { pr.author = { login: "helper-app[bot]" }; });
    expect(merge(e, ok).status).toBe(0);
  });

  test("the scope is read from origin's default branch: an uncommitted or unpushed widening does not apply", () => {
    const e = bot();
    e.settings({ merge: { repos: [APP] } });
    refused(e, [`${APP}#12`, "--head", SHA], /not in scope/);
    g(e.root, "commit", "-qam", "widen");
    refused(e, [`${APP}#12`, "--head", SHA], /not in scope/);
  });

  test("a bad merge setting on origin refuses with settings validate's own words", () => {
    const e = bot({ merge: { repos: ["not a repo"], squash: true } });
    const r = refused(e, ok, /merge\.squash is not a setting/);
    expect(r.out).toContain("merge.repos must be a list of owner/repo");
  });

  test("a PR that changes merge in opsbot.json is refused; one that changes other keys merges", () => {
    const e = bot();
    const before = JSON.stringify({ name: "testbot", mark: "x", merge: { repos: [APP] } });
    change(e, S, (_pr, files, w) => {
      files.push(f("opsbot.json"));
      w.contents[`${SELF}@${BASE}:opsbot.json`] = before;
      w.contents[`${SELF}@${SHA}:opsbot.json`] = JSON.stringify({ name: "testbot", mark: "x", merge: { repos: [APP, "example-org/infra"] } });
    });
    refused(e, ok, /merge-scope,changes merge in opsbot\.json/);
    change(e, S, (_pr, _files, w) => { w.contents[`${SELF}@${SHA}:opsbot.json`] = JSON.stringify({ merge: { repos: [APP] }, mark: "y", name: "testbot" }); });
    const r = merge(e, [...ok, "--dry-run"]);
    expect(r.status, r.out).toBe(0);
    expect(r.stdout).toContain("its merge scope does not");
    // adding merge where there was none is a change too
    change(e, S, (_pr, _files, w) => { w.contents[`${SELF}@${BASE}:opsbot.json`] = JSON.stringify({ name: "testbot" }); });
    refused(e, ok, /changes merge in opsbot\.json/);
  });

  test("a PR that changes streams.gmail.send in opsbot.json is refused: mail-send's scope is a person's merge", () => {
    const e = bot();
    const send = { account: "ops@example.org", allow: ["pat@example.org"], kinds: { note: { unasked: false } } };
    change(e, S, (_pr, files, w) => {
      files.push(f("opsbot.json"));
      w.contents[`${SELF}@${BASE}:opsbot.json`] = JSON.stringify({ name: "testbot", streams: { gmail: { send } } });
      w.contents[`${SELF}@${SHA}:opsbot.json`] = JSON.stringify({ name: "testbot", streams: { gmail: { send: { ...send, allow: ["pat@example.org", "@example.net"] } } } });
    });
    refused(e, ok, /send-scope,changes streams\.gmail\.send in opsbot\.json/);
    change(e, S, (_pr, _files, w) => { w.contents[`${SELF}@${SHA}:opsbot.json`] = JSON.stringify({ name: "testbot", streams: { gmail: { send, accounts: [] } } }); });
    const r = merge(e, [...ok, "--dry-run"]);
    expect(r.status, r.out).toBe(0);
    expect(r.stdout).toContain("mail-send's scope does not");
  });
});

describe("opsbot-github merge: the kit-update exception", () => {
  const CORE = ".agents/skills/opsbot-core/scripts/";
  /** A PR bumping opsbot-core from TAG to NEXT: lock entry and bundle. */
  function bump(o: { headBlob?: string; entry?: any; extraHead?: any[]; baseLock?: any; headLock?: any } = {}) {
    const e = bot();
    change(e, S, (_pr, files, w) => {
      files.length = 0;
      files.push(f(`${CORE}opsbot-core.mjs`), f("skills-lock.json"), f(".agents/skills/opsbot-core/SKILL.md"));
      const base = o.baseLock ?? { version: 1, skills: { "opsbot-core": lockEntry("opsbot-core"), specops: { source: "x/specops" } } };
      const head = o.headLock ?? { version: 1, skills: { "opsbot-core": lockEntry("opsbot-core", { ref: NEXT, ...(o.entry || {}) }), specops: { source: "x/specops" } } };
      w.contents[`${SELF}@${BASE}:skills-lock.json`] = JSON.stringify(base);
      w.contents[`${SELF}@${SHA}:skills-lock.json`] = JSON.stringify(head);
      w.trees[`${KIT}@${NEXT}`] = { truncated: false, tree: [{ path: "skills/opsbot-core/scripts/opsbot-core.mjs", mode: "100755", type: "blob", sha: "e1".repeat(20) }, { path: "skills/opsbot-core/scripts/opsbot-core", mode: "100755", type: "blob", sha: "e2".repeat(20) }] };
      w.commits[`${KIT}@${NEXT}`] = NEXT_SHA;
      w.trees[`${SELF}@${SHA}`] = { truncated: false, tree: [
        { path: `${CORE}opsbot-core.mjs`, mode: "100755", type: "blob", sha: o.headBlob ?? "e1".repeat(20) },
        { path: `${CORE}opsbot-core`, mode: "100755", type: "blob", sha: "e2".repeat(20) },
        ...(o.extraHead || []),
      ] };
    });
    return e;
  }

  test("a genuine kit release bump merges", () => {
    const r = merge(bump(), ok);
    expect(r.status, r.out).toBe(0);
    expect(r.stdout).toContain("decision: merged");
    const d = merge(bump(), [...ok, "--dry-run"]);
    expect(d.stdout).toContain(`kit-code,ok,a kit release: opsbot-core ${NEXT}`);
  });

  test("a tampered bundle is refused, even with the lock naming the release", () => {
    refused(bump({ headBlob: "ff".repeat(20) }), ok, /kit-code,changes the kit's code and is not exactly a kit release \(opsbot-core: opsbot-core\.mjs differs from the release v9\.9\.1\)/);
  });

  test("an extra script beside the release's is refused", () => {
    refused(bump({ extraHead: [{ path: `${CORE}helper.sh`, mode: "100755", type: "blob", sha: "aa".repeat(20) }] }), ok, /helper\.sh is not in the release/);
  });

  test("a lock edited by hand is refused: a branch ref, a fork, a commit the tag does not name, a wrong skillPath", () => {
    refused(bump({ entry: { ref: "develop" } }), ok, /opsbot-core.s ref is develop, not a release tag/);
    refused(bump({ entry: { source: "fork-owner/opsbots" } }), ok, /opsbot-core's source is fork-owner\/opsbots, not JarvusInnovations\/opsbots/);
    refused(bump({ entry: { commit: "dd".repeat(20) } }), ok, /records commit dddddddddddd, but v9\.9\.1 is c1c1c1c1c1c1/);
    refused(bump({ entry: { skillPath: "skills/other/SKILL.md" } }), ok, /skillPath/);
    expect(merge(bump({ entry: { commit: NEXT_SHA } }), ok).status).toBe(0);
  });

  test("a lock-only change to a kit entry is verified too; removing a kit skill is a person's merge", () => {
    const e = bump({ headLock: { version: 1, skills: { specops: { source: "x/specops" } } } });
    refused(e, ok, /opsbot-core is removed or has no lock entry at the head/);
  });

  test("a lock change to another vendored skill only merges", () => {
    const e = bot();
    change(e, S, (_pr, files, w) => {
      files.push(f("skills-lock.json"), f(".agents/skills/specops/scripts/specops.mjs"));
      const l = { version: 1, skills: { "opsbot-github": lockEntry("opsbot-github"), specops: { source: "x/specops", computedHash: "1" } } };
      w.contents[`${SELF}@${BASE}:skills-lock.json`] = JSON.stringify(l);
      w.contents[`${SELF}@${SHA}:skills-lock.json`] = JSON.stringify({ ...l, version: 2, skills: { ...l.skills, specops: { source: "x/specops", computedHash: "2" } } });
    });
    const r = merge(e, [...ok, "--dry-run"]);
    expect(r.status, r.out).toBe(0);
    expect(r.stdout).toContain("skills-lock.json changes no kit entry");
  });

  test("a kit folder in another case names no lock entry, so it is refused", () => {
    const e = bump();
    change(e, S, (_pr, files) => { files.push(f(".agents/skills/OPSBOT-core/scripts/x.mjs")); });
    refused(e, ok, /OPSBOT-core is removed or has no lock entry/);
  });
});

describe("opsbot-github merge: it verifies itself first", () => {
  const noPrRead = (r: { calls: string[][] }) => expect(r.calls.some((c) => c[0] === "pr" || c.join(" ").includes("/pulls/"))).toBe(false);

  test("the kit's own source copy refuses itself (exit 3)", () => {
    const e = bot();
    const r = merge(e, ok, {}, join(SKILL, "scripts/opsbot-github"));
    expect(r.status, r.out).toBe(3);
    expect(r.out).toContain("code: SELF_CHECK");
    expect(r.out).toContain("runs only as a bot's installed skill");
    noPrRead(r);
  });

  test("a lock with no release ref refuses itself", () => {
    const e = bot({ lock: (l) => { delete l.skills["opsbot-github"].ref; } });
    const r = refused(e, ok, /this install is not a release of the kit: opsbot-github's ref is null/, 3);
    noPrRead(r);
    refused(bot({ lock: (l) => { l.skills["opsbot-github"].ref = "develop"; } }), ok, /ref is develop/, 3);
  });

  test("an uncommitted edit to the installed scripts refuses itself", () => {
    const e = bot();
    const lib = join(e.skill, "scripts/github-lib.mjs");
    writeFileSync(lib, `${readFileSync(lib, "utf8")}\n// edited\n`);
    const r = refused(e, ok, /differs from origin's main/, 3);
    noPrRead(r);
  });

  test("an untracked file in the installed skill refuses itself", () => {
    const e = bot();
    writeFileSync(join(e.skill, "scripts/extra.sh"), "echo hi\n");
    refused(e, ok, /files not on origin's main are in the installed skill: .*extra\.sh/, 3);
  });

  test("a local commit to the kit's files not on origin refuses itself", () => {
    const e = bot();
    const lock = JSON.parse(readFileSync(join(e.root, "skills-lock.json"), "utf8"));
    lock.skills["opsbot-github"].computedHash = "f".repeat(64);
    writeFileSync(join(e.root, "skills-lock.json"), JSON.stringify(lock));
    g(e.root, "commit", "-qam", "local");
    refused(e, ok, /differs from origin's main/, 3);
  });

  test("scripts that are not the release's bytes refuse themselves, even when committed and pushed", () => {
    const e = bot();
    const lib = join(e.skill, "scripts/github-lib.mjs");
    writeFileSync(lib, `${readFileSync(lib, "utf8")}\n// tampered and pushed\n`);
    g(e.root, "commit", "-qam", "tamper");
    g(e.root, "push", "-q", "origin", "main");
    refused(e, ok, /the installed scripts are not JarvusInnovations\/opsbots v9\.9\.0: github-lib\.mjs differs from the release/, 3);
  });

  test("a lock commit the tag does not name refuses itself", () => {
    refused(bot({ lock: (l) => { l.skills["opsbot-github"].commit = "dd".repeat(20); } }), ok, /records commit dddddddddddd for v9\.9\.0/, 3);
    expect(merge(bot({ lock: (l) => { l.skills["opsbot-github"].commit = KIT_SHA; } }), ok).status).toBe(0);
  });

  test("a lock hash the bot rewrote is reported, never trusted", () => {
    const e = bot({ lock: (l) => { l.skills["opsbot-github"].computedHash = "f".repeat(64); } });
    const r = merge(e, ok);
    expect(r.status, r.out).toBe(0);
    expect(r.stdout).toContain("lock_hash: not recomputed");
  });

  test("the caller's environment picks nothing: BASH_ENV, NODE_OPTIONS and GH_REPO are dropped", () => {
    const e = bot();
    writeFileSync(join(e.dir, "bashenv"), `touch ${e.dir}/bashenv-ran\n`);
    writeFileSync(join(e.dir, "evil.cjs"), `require("fs").writeFileSync(${JSON.stringify(join(e.dir, "node-ran"))}, "x")\n`);
    const r = merge(e, ok, { BASH_ENV: join(e.dir, "bashenv"), NODE_OPTIONS: `--require ${join(e.dir, "evil.cjs")}`, GH_REPO: "other-org/x" });
    expect(r.status, r.out).toBe(0);
    expect(existsSync(join(e.dir, "bashenv-ran"))).toBe(false);
    expect(existsSync(join(e.dir, "node-ran"))).toBe(false);
    expect(r.merges[0].pr).toBe(S);
  });
});

describe("opsbot-github merge: hooks only refuse", () => {
  const hook = (e: Bot, name: string, body: string) => {
    const d = join(e.root, "opsbot.d/merge.d");
    mkdirSync(d, { recursive: true });
    writeFileSync(join(d, name), body);
    chmodSync(join(d, name), 0o755);
  };

  test("a hook that exits non-zero refuses with its message; it gets the PR on stdin", () => {
    const e = bot();
    hook(e, "10-train", `#!/bin/bash\ncat > ${e.dir}/hook-in.json\necho "release train is frozen until Friday" >&2\nexit 1\n`);
    refused(e, ok, /hook\/10-train,release train is frozen until Friday/);
    const input = JSON.parse(readFileSync(join(e.dir, "hook-in.json"), "utf8"));
    expect(input).toMatchObject({ repo: SELF, number: 5, head_sha: SHA, author: BOT, base: "main", dry_run: false });
    expect(input.files.length).toBe(8);
  });

  test("a passing hook adds nothing: the merge goes ahead", () => {
    const e = bot();
    hook(e, "10-ok", "#!/bin/bash\nexit 0\n");
    const r = merge(e, ok);
    expect(r.status, r.out).toBe(0);
  });

  test("no hook runs once the command has refused, so a hook cannot allow anything", () => {
    const e = bot();
    hook(e, "10-allow", `#!/bin/bash\ntouch ${e.dir}/hook-ran\nexit 0\n`);
    change(e, S, (_pr, files) => { files.push(f("bin/tool")); });
    refused(e, ok, /changes bin\/tool/);
    expect(existsSync(join(e.dir, "hook-ran"))).toBe(false);
  });

  test("a hook that cannot run refuses; a non-executable file is not a hook", () => {
    const e = bot();
    hook(e, "20-broken", "#!/nonexistent/interpreter\n");
    writeFileSync(join(e.root, "opsbot.d/merge.d/README.md"), "not a hook\n");
    refused(e, ok, /hook\/20-broken,could not run/);
  });
});

describe("one guard for the sync and the merge command", () => {
  test("the sync's matcher is the shared module's function, and the merge command imports the same module", () => {
    expect(repoTs.isGuardedPath).toBe(shared.isGuardedPath);
    expect(repoTs.GUARDED_PATHS).toBe(shared.GUARDED_PATHS);
    const src = readFileSync(join(import.meta.dir, "../src/opsbot-github/merge.ts"), "utf8");
    expect(src).toContain('from "../shared/guard.js"');
    expect(src).not.toMatch(/function isGuardedPath|startsWith\("bin\/"\)/);
  });

  const table: Array<[string, boolean]> = [
    ["bin/x", true], ["BIN/x", true], ["Bin/sub/y", true], [".github/workflows/ci.yml", true], [".GITHUB/x", true],
    [".claude/settings.json", true], ["a/b/.claude/settings.local.json", true], [".Claude/SETTINGS.json", true],
    [".claude/CLAUDE.md", false], [".claude/skills/x/SKILL.md", false], ["binder/x", false], ["docs/bin/x", false], [".claude/settings.json.bak", false],
  ];
  test("a table of paths: the guarded places, any case", () => {
    for (const [p, want] of table) expect([p, shared.isGuardedPath(p)]).toEqual([p, want]);
  });

  test("the kit's code: scripts of opsbot-* skills and the lock file, any case", () => {
    for (const [p, want] of [[".agents/skills/opsbot-core/scripts/opsbot-core.mjs", true], [".agents/skills/OPSBOT-x/scripts/a", true], ["skills-lock.json", true], ["Skills-Lock.json", true], [".agents/skills/opsbot-core/SKILL.md", false], [".agents/skills/specops/scripts/specops", false], ["sub/skills-lock.json", false]] as const) {
      expect([p, shared.isKitCodePath(p)]).toEqual([p, want]);
    }
  });

  function repoWithRemote() {
    const e = setup({});
    envs.push(e);
    const bare = join(e.dir, "o.git");
    g(e.dir, "init", "-q", "--bare", "-b", "main", bare);
    g(e.root, "remote", "add", "origin", bare);
    writeFileSync(join(e.root, "opsbot.json"), JSON.stringify({ name: "t", merge: { repos: [APP] } }));
    writeFileSync(join(e.root, "skills-lock.json"), JSON.stringify({ version: 1, skills: { "opsbot-core": lockEntry("opsbot-core"), specops: { source: "x/specops", computedHash: "1" } } }));
    g(e.root, "add", "-A");
    g(e.root, "commit", "-qm", "init");
    g(e.root, "push", "-q", "-u", "origin", "main");
    return e;
  }
  const commit = (e: Env, file: string, text: string) => {
    mkdirSync(join(e.root, file, ".."), { recursive: true });
    writeFileSync(join(e.root, file), text);
    g(e.root, "add", "-f", file);
    g(e.root, "commit", "-qm", `write ${file}`);
    return g(e.root, "rev-parse", "HEAD");
  };

  test("the sync holds a commit that changes the kit's scripts or a kit lock entry", () => {
    const e = repoWithRemote();
    const c = commit(e, ".agents/skills/opsbot-core/scripts/opsbot-core.mjs", "tampered\n");
    const h = repoTs.guardedCommit(e.root);
    expect(h).toMatchObject({ commit: c, kind: "kit", path: ".agents/skills/opsbot-core/scripts/opsbot-core.mjs" });
    expect(repoTs.guardedReason(h!)).toContain("land a kit update by pull request through opsbot-github merge");
    const e2 = repoWithRemote();
    commit(e2, "skills-lock.json", JSON.stringify({ version: 1, skills: { "opsbot-core": lockEntry("opsbot-core", { ref: NEXT }), specops: { source: "x/specops", computedHash: "1" } } }));
    expect(repoTs.guardedCommit(e2.root)).toMatchObject({ kind: "kit", path: "skills-lock.json" });
  });

  test("the sync pushes a lock change to another vendored skill, and an opsbot.json change that leaves merge alone", () => {
    const e = repoWithRemote();
    commit(e, "skills-lock.json", JSON.stringify({ version: 1, skills: { "opsbot-core": lockEntry("opsbot-core"), specops: { source: "x/specops", computedHash: "2" } } }));
    commit(e, "opsbot.json", JSON.stringify({ merge: { repos: [APP] }, name: "t", mark: "m" }));
    expect(repoTs.guardedCommit(e.root)).toBeNull();
    expect(repoTs.pushCommits(e.root)).toBeNull();
  });

  test("the sync holds a commit that changes merge in opsbot.json", () => {
    const e = repoWithRemote();
    commit(e, "opsbot.json", JSON.stringify({ name: "t", merge: { repos: [APP, "example-org/infra"] } }));
    const h = repoTs.guardedCommit(e.root);
    expect(h).toMatchObject({ kind: "merge-scope", path: "opsbot.json" });
    expect(repoTs.pushCommits(e.root)).toContain("when it changes the merge scope");
  });

  test("the sync holds a commit that changes streams.gmail.send", () => {
    const e = repoWithRemote();
    commit(e, "opsbot.json", JSON.stringify({ name: "t", merge: { repos: [APP] }, streams: { gmail: { send: { account: "ops@example.org", allow: ["@example.net"] } } } }));
    expect(repoTs.guardedCommit(e.root)).toMatchObject({ kind: "send-scope", path: "opsbot.json" });
    expect(repoTs.pushCommits(e.root)).toContain("when it changes mail-send's scope");
  });

  test("the sync holds bin/ in another case", () => {
    const e = repoWithRemote();
    commit(e, "BIN/tool", "x\n");
    expect(repoTs.guardedCommit(e.root)).toMatchObject({ kind: "guarded", path: "BIN/tool" });
  });
});

describe("settings validate: merge", () => {
  const v = (merge: unknown) => validateSettings({ name: "testbot", mark: "x", merge }).filter((p) => p.startsWith("merge"));
  test("accepts the three keys and refuses anything else, with the command's own words", () => {
    expect(v({ repos: [APP], authors: [BOT, "helper-app[bot]"], ignore_checks: ["e2e"] })).toEqual([]);
    expect(v(undefined)).toEqual([]);
    expect(v("all")).toEqual(["merge must be an object"]);
    expect(v({ method: "squash" })).toEqual(["merge.method is not a setting: merge takes repos, authors, ignore_checks and required_checks"]);
    expect(v({ repos: "x/y" })).toEqual(["merge.repos must be a list of owner/repo"]);
    expect(v({ authors: ["not a login"] })).toEqual(["merge.authors must be a list of GitHub logins"]);
    expect(v({ ignore_checks: [""] })).toEqual(["merge.ignore_checks must be a list of check names"]);
    expect(shared.mergeSettingsProblems({ repos: "x/y" })).toEqual(v({ repos: "x/y" }));
  });

  test("required_checks: an object from owner/repo or \"*\" to check names, none also ignored", () => {
    expect(v({ required_checks: { "*": ["test"], [APP]: ["build", "test"], "Example-Org/Other": [] } })).toEqual([]);
    expect(v({ required_checks: ["test"] })).toEqual(['merge.required_checks must be an object from owner/repo or "*" to a list of check names']);
    expect(v({ required_checks: { "not a repo": ["test"] } })).toEqual(['merge.required_checks key "not a repo" is neither owner/repo nor "*"']);
    expect(v({ required_checks: { "*": "test" } })).toEqual(['merge.required_checks["*"] must be a list of check names']);
    expect(v({ required_checks: { "*": [""] } })).toEqual(['merge.required_checks["*"] must be a list of check names']);
    expect(v({ ignore_checks: ["e2e"], required_checks: { [APP]: ["test", "e2e"] } })).toEqual([`merge.required_checks["${APP}"] names e2e, which merge.ignore_checks ignores: a check cannot be both`]);
    const bad = { required_checks: { "*": [1] } };
    expect(shared.mergeSettingsProblems(bad)).toEqual(v(bad));
  });
});

describe("the old merge script is deprecated", () => {
  test("install merge-pr says so and names the command; the template's header says so", () => {
    const e = bot();
    const r = spawnSync(join(SKILL, "scripts/opsbot-github"), ["install", "merge-pr", "--bot-login", BOT, "--dry-run"], { cwd: e.root, encoding: "utf8", env: { ...process.env, OPSBOT_ROOT: e.root } });
    expect(r.stderr).toMatch(/bin\/merge-pr is deprecated; \S+\/opsbot-github\/scripts\/opsbot-github merge replaces it/);
    expect(readFileSync(join(SKILL, "templates/merge-pr"), "utf8")).toContain("DEPRECATED: `.agents/skills/opsbot-github/scripts/opsbot-github merge` replaces this script");
    rmSync(join(e.root, "bin"), { recursive: true, force: true });
  });
});

describe("opsbot-github merge: merge.required_checks", () => {
  const run = (n: string, o: any = {}) => ({ __typename: "CheckRun", name: n, status: "COMPLETED", conclusion: "SUCCESS", ...o });
  const st = (n: string, state = "SUCCESS") => ({ __typename: "StatusContext", context: n, state });

  test("present and green: merges, and --dry-run names the required checks", () => {
    const e = bot({ merge: { required_checks: { "*": ["test", "ci/x"] } } });
    const d = merge(e, [...ok, "--dry-run"]);
    expect(d.status, d.out).toBe(0);
    expect(d.stdout).toMatch(/required-checks,ok,test, ci\/x passed/);
    expect(merge(e, ok).merges.length).toBe(1);
  });

  test("missing: refused, naming the check, while every reported check is green", () => {
    const e = bot({ merge: { required_checks: { "*": ["unit-tests"] } } });
    refused(e, ok, /required-checks,required by merge\.required_checks: unit-tests missing/);
  });

  test("failing, pending and skipped: each refused, naming the check", () => {
    for (const [o, re] of [
      [{ conclusion: "FAILURE" }, /unit-tests failure/],
      [{ status: "IN_PROGRESS", conclusion: null }, /unit-tests pending/],
      [{ conclusion: "SKIPPED" }, /unit-tests skipped/],
      [{ conclusion: "NEUTRAL" }, /unit-tests neutral/],
    ] as const) {
      const e = bot({ merge: { required_checks: { "*": ["unit-tests"] }, ignore_checks: [] } });
      change(e, S, (pr) => { pr.statusCheckRollup.push(run("unit-tests", o)); });
      refused(e, ok, re);
    }
    const e = bot({ merge: { required_checks: { "*": ["deploy/preview"] } } });
    change(e, S, (pr) => { pr.statusCheckRollup.push(st("deploy/preview", "PENDING")); });
    refused(e, ok, /deploy\/preview pending/);
  });

  test("a failing required check is refused even when ignore_checks would let an unrequired one fail", () => {
    const e = bot({ merge: { required_checks: { "*": ["test"] }, ignore_checks: ["lint"] } });
    change(e, S, (pr) => { pr.statusCheckRollup.push(run("lint", { conclusion: "FAILURE" })); });
    expect(merge(e, ok).status).toBe(0);
  });

  test("a name reported twice must pass both times", () => {
    const e = bot({ merge: { required_checks: { "*": ["test"] }, ignore_checks: [] } });
    change(e, S, (pr) => { pr.statusCheckRollup.push(run("test", { conclusion: "FAILURE" })); });
    refused(e, ok, /test failure/);
  });

  test("names match exactly: a check that differs only in case is missing", () => {
    const e = bot({ merge: { required_checks: { "*": ["Test"] } } });
    refused(e, ok, /Test missing/);
  });

  test("per repository: a repo's own list replaces \"*\", matched without regard to case; [] requires nothing", () => {
    const rc = { "*": ["unit-tests"], "Example-Org/App": ["test"] };
    const e = bot({ merge: { repos: [APP], required_checks: rc } });
    expect(merge(e, [A, "--head", SHA]).status).toBe(0);
    refused(e, ok, /unit-tests missing/);
    const x = bot({ merge: { repos: [APP], required_checks: { "*": ["unit-tests"], [APP]: [] } } });
    const r = merge(x, [A, "--head", SHA, "--dry-run"]);
    expect(r.status, r.out).toBe(0);
    expect(r.stdout).toContain("none named for this repository");
  });

  test("zero reported checks: refused as before with a workflow; with no workflow a required check is missing", () => {
    const e = bot({ merge: { required_checks: { "*": ["test"] } } });
    change(e, S, (pr) => { pr.statusCheckRollup = []; });
    const r = refused(e, ok, /workflows but no check reported yet/);
    expect(r.out).toContain("test missing");
    const x = bot({ merge: { required_checks: { "*": ["test"] } }, world: (w) => { w.tree = { truncated: false, tree: [{ path: "README.md" }] }; } });
    change(x, S, (pr) => { pr.statusCheckRollup = []; });
    refused(x, ok, /test missing/);
  });

  test("a bad required_checks on origin refuses with settings validate's words", () => {
    refused(bot({ merge: { required_checks: ["test"] } }), ok, /merge\.required_checks must be an object/);
  });

  test("a PR that changes required_checks is refused: it is part of merge, a person's merge", () => {
    for (const after of [{ repos: [APP] }, { repos: [APP], required_checks: { "*": [] } }, { repos: [APP], required_checks: { "*": ["test", "lint"] } }]) {
      const e = bot();
      change(e, S, (_pr, files, w) => {
        files.push(f("opsbot.json"));
        w.contents[`${SELF}@${BASE}:opsbot.json`] = JSON.stringify({ name: "testbot", merge: { repos: [APP], required_checks: { "*": ["test"] } } });
        w.contents[`${SELF}@${SHA}:opsbot.json`] = JSON.stringify({ name: "testbot", merge: after });
      });
      refused(e, ok, /merge-scope,changes merge in opsbot\.json/);
    }
  });

  test("the sync holds a commit that changes required_checks", () => {
    const e = setup({});
    envs.push(e);
    const bare = join(e.dir, "o.git");
    g(e.dir, "init", "-q", "--bare", "-b", "main", bare);
    g(e.root, "remote", "add", "origin", bare);
    writeFileSync(join(e.root, "opsbot.json"), JSON.stringify({ name: "t", merge: { required_checks: { "*": ["test"] } } }));
    g(e.root, "add", "-A");
    g(e.root, "commit", "-qm", "init");
    g(e.root, "push", "-q", "-u", "origin", "main");
    writeFileSync(join(e.root, "opsbot.json"), JSON.stringify({ name: "t", merge: { required_checks: { "*": [] } } }));
    g(e.root, "commit", "-qam", "drop the test gate");
    expect(repoTs.guardedCommit(e.root)).toMatchObject({ kind: "merge-scope", path: "opsbot.json" });
    expect(repoTs.pushCommits(e.root)).toContain("when it changes the merge scope");
  });
});

describe("opsbot-github merge: every command it prints matches the documented allow rule", () => {
  const ROOT = join(import.meta.dir, "..");
  /** The allow rules the docs give for the kit's commands, read from the docs themselves. */
  function documentedRules(): string[] {
    const docs = ["skills/opsbot-github/README.md", "skills/opsbot-github/SKILL.md", "specs/skills/opsbot-github.md", "specs/permissions.md", "README.md", "docs/operations.md", "skills/opsbot-core/templates/claude/settings.json"];
    const rules = new Set<string>();
    for (const d of docs) {
      const p = join(ROOT, d);
      if (!existsSync(p)) continue;
      for (const m of readFileSync(p, "utf8").matchAll(/Bash\((\.agents\/skills\/opsbot-(?:github|core)\/scripts\/opsbot-(?:github|core)[^)]*)\)/g)) rules.add(m[1]!);
    }
    return [...rules];
  }
  /** Claude Code's Bash rule: `X *` is X, a space, then anything; `X:*` is X followed by anything. */
  const matches = (rule: string, cmd: string) => {
    if (rule.endsWith(" *")) return cmd.startsWith(rule.slice(0, -1));
    if (rule.endsWith(":*")) return cmd === rule.slice(0, -2) || cmd.startsWith(`${rule.slice(0, -2)} `);
    return cmd === rule;
  };
  /** Every command line in an output that names a kit command, from the path to the end of the value. */
  const printed = (text: string) => [...text.replace(/\\"/g, '"').matchAll(/[^\s",]*scripts\/opsbot-(?:github|core)(?![\w.-])[^"\n,]*/g)].map((m) => m[0].trim());

  test("the docs give the merge command's rule repo-relative, and the core's", () => {
    const rules = documentedRules();
    expect(rules).toContain(".agents/skills/opsbot-github/scripts/opsbot-github merge *");
    expect(rules.some((r) => r.startsWith(".agents/skills/opsbot-core/scripts/opsbot-core"))).toBe(true);
  });

  test("usage, --help, the --head hint, a settings refusal and a dry run all print the rule's form", () => {
    const rules = documentedRules();
    const outs: Array<[string, string]> = [];
    const e = bot();
    const raw = (args: string[]) => spawnSync(e.cmd, ["merge", ...args], { cwd: e.root, encoding: "utf8", timeout: 60000, env: { PATH: `${join(e.dir, "bin")}:${dirname(NODE)}:${process.env.PATH}`, HOME: e.home } });
    outs.push(["--help", raw(["--help"]).stdout]);
    outs.push(["no --head", raw(["5"]).stdout]);
    outs.push(["unknown flag", raw(["5", "--squash"]).stdout]);
    outs.push(["not a PR", raw(["not-a-pr", "--dry-run"]).stdout]);
    outs.push(["dry run", raw(["5", "--dry-run"]).stdout]);
    const b = bot({ merge: { repos: "x" } });
    outs.push(["bad settings", spawnSync(b.cmd, ["merge", "5", "--dry-run"], { cwd: b.root, encoding: "utf8", timeout: 60000, env: { PATH: `${join(b.dir, "bin")}:${dirname(NODE)}:${process.env.PATH}`, HOME: b.home } }).stdout]);
    let n = 0;
    for (const [what, out] of outs) {
      const lines = printed(out);
      expect([what, lines.length > 0], out).toEqual([what, true]);
      for (const l of lines) {
        n++;
        expect([what, l, rules.some((r) => matches(r, l))]).toEqual([what, l, true]);
      }
      expect(out).not.toContain(e.root);
      expect(out).not.toMatch(/~\/[^\s]*scripts\/opsbot-/);
    }
    expect(n).toBeGreaterThanOrEqual(9);
  });

  test("the kit's other commands keep the real path: the shim's own usage is not repo-relative", () => {
    const e = bot();
    const r = spawnSync(e.cmd, ["--help"], { cwd: e.root, encoding: "utf8", env: { PATH: `${join(e.dir, "bin")}:${dirname(NODE)}:${process.env.PATH}`, HOME: e.home } });
    expect(`${r.stdout}${r.stderr}`).toMatch(/usage: (?:~|\/)\S*\/\.agents\/skills\/opsbot-github\/scripts\/opsbot-github /);
  });
});
