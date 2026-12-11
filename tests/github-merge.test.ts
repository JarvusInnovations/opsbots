/**
 * opsbot-github's bin/merge-pr: rendered by `opsbot-github install merge-pr` into a throwaway bot
 * checkout whose `gh` is the stand-in (tests/fixtures/github/gh, through a wrapper with its world
 * baked in, since the script clears its environment and calls tools by absolute path). Every
 * refusal exits 2 and never asks GitHub to merge; --dry-run prints every check; the happy path
 * merges once, a merge commit pinned to the checked head. Every name is invented.
 */
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { CLI, setup, type Env } from "./github-helpers";

setDefaultTimeout(60000);

const SELF = "example-org/testbot";
const APP = "example-org/app";
const SHA = "a1".repeat(20);
const BOT = "testbot-gh";

let envs: Env[] = [];
afterEach(() => { for (const e of envs) e.cleanup(); envs = []; });

const f = (filename: string, status = "modified", o: any = {}) => ({ filename, status, additions: 3, deletions: status === "added" ? 0 : 1, ...o });
function goodPr(repo = APP, n = 12, files = [f("docs/a.md"), f("protocols/inputs.md"), f("opsbot.json"), f("opsbot.d/heartbeat.d/40-x"), f(".agents/skills/x/SKILL.md"), f("CLAUDE.md"), f("routines/weekly-check.md"), f("protocols/rule-card.md"), f(".claude/skills/x/SKILL.md"), f(".claude/CLAUDE.md")]) {
  return {
    pr: {
      number: n, url: `https://github.com/${repo}/pull/${n}`, state: "OPEN", isDraft: false, title: "docs: a note", author: { login: BOT },
      baseRefName: "develop", headRefName: "feat/x", headRefOid: SHA, isCrossRepository: false,
      headRepositoryOwner: { login: repo.split("/")[0] }, headRepository: { name: repo.split("/")[1] },
      mergeable: "MERGEABLE", mergeStateStatus: "CLEAN", reviewDecision: "",
      statusCheckRollup: [{ __typename: "CheckRun", name: "test", status: "COMPLETED", conclusion: "SUCCESS" }, { __typename: "StatusContext", context: "ci/x", state: "SUCCESS" }],
      changedFiles: files.length,
    },
    files,
  };
}

/** A bot checkout with bin/merge-pr installed and committed; the world's copy on origin matches. */
function bot(opts: { args?: string[]; world?: (w: any) => void } = {}) {
  const w: any = { viewer: BOT, repos: { [SELF]: { default_branch: "develop" }, [APP]: { default_branch: "develop" }, "example-org/infra": { default_branch: "main" } }, prs: {}, files: {}, tree: { truncated: false, tree: [{ path: ".github/workflows/ci.yml" }] } };
  for (const [repo, n] of [[APP, 12], [SELF, 5]] as const) { const g = goodPr(repo, n); w.prs[`${repo}#${n}`] = g.pr; w.files[`${repo}#${n}`] = g.files; }
  const e = setup(w, { repos: [APP] });
  envs.push(e);
  e.settings({ streams: { github: { repos: [APP] } }, references: { repos: { APP: APP, BOT: SELF } } });
  spawnSync("git", ["remote", "add", "origin", `https://github.com/${SELF}.git`], { cwd: e.root });
  const r = e.run(CLI, {}, ["install", "merge-pr", "--bot-login", BOT, "--repo", APP, "--repo", "example-org/infra", ...(opts.args || [])]);
  if (r.status !== 0) throw new Error(`install merge-pr: ${r.stdout}${r.stderr}`);
  spawnSync("git", ["add", "bin/merge-pr", "opsbot.json"], { cwd: e.root });
  spawnSync("git", ["commit", "-q", "-m", "merge-pr"], { cwd: e.root });
  const world = e.world();
  world.self_blob = spawnSync("git", ["rev-parse", "HEAD:bin/merge-pr"], { cwd: e.root, encoding: "utf8" }).stdout.trim();
  opts.world?.(world);
  e.setWorld(world);
  return e;
}
function merge(e: Env, args: string[], env: Record<string, string> = {}) {
  const before = (e.world().merges || []).length;
  const r = spawnSync(join(e.root, "bin/merge-pr"), args, { cwd: e.root, encoding: "utf8", env: { PATH: process.env.PATH, ...env } });
  const merges = (e.world().merges || []).slice(before);
  return { status: r.status, out: `${r.stdout}${r.stderr}`, stdout: r.stdout, merges };
}
const change = (e: Env, key: string, fn: (pr: any, files: any[], w: any) => void) => { const w = e.world(); fn(w.prs[key], w.files[key], w); e.setWorld(w); };
const refused = (e: Env, args: string[], re: RegExp) => {
  const r = merge(e, args);
  expect(r.status, r.out).toBe(2);
  expect(r.out).toMatch(re);
  expect(r.merges.length).toBe(0);
  return r;
};
const A = `${APP}#12`;
const ok = ["APP", "12", "--reviewed", SHA];

describe("install merge-pr", () => {
  test("the scope is written into the script: tools by absolute path, the repos, tags, account and guards", () => {
    const e = bot();
    const s = readFileSync(join(e.root, "bin/merge-pr"), "utf8");
    expect(s).toStartWith("#!/usr/bin/env -S -i PATH=/usr/bin:/bin LC_ALL=C.UTF-8 /bin/bash --noprofile --norc\n");
    expect(s).toContain(`GH=${e.gh}\n`);
    expect(s).toMatch(/^JQ=\/\S+jq$/m);
    expect(s).toContain(`SELF_REPO=${SELF}\nBOT_LOGIN=${BOT}\n`);
    expect(s).toContain(`REPOS=('${SELF}' '${APP}' 'example-org/infra')`);
    expect(s).toContain(`TAGS=('APP=${APP}' 'BOT=${SELF}')`);
    expect(s).toContain("GUARD=('.github/*' '.claude/settings.json' '.claude/settings.local.json' '*/.claude/settings.json' '*/.claude/settings.local.json')");
    expect(s).toContain("GUARD_SELF=('bin/*')");
    expect(s).toContain("RECORD=()");
    // status: the installed script matches its template outside the scope block
    const st = e.run(CLI, {}, ["status"]);
    expect(st.stdout).toMatch(/ok +bin\/merge-pr +matches the template/);
    writeFileSync(join(e.root, "bin/merge-pr"), s.replace("never squash", "maybe squash"));
    expect(e.run(CLI, {}, ["status"]).stdout).toMatch(/differs +bin\/merge-pr/);
  });

  test("a second install with a different scope is left unless --force", () => {
    const e = bot();
    const r = e.run(CLI, {}, ["install", "merge-pr", "--bot-login", BOT, "--guard", "protocols/*"]);
    expect(r.status).toBe(1);
    expect(r.stdout).toContain("--force replaces it");
    expect(e.run(CLI, {}, ["install", "merge-pr", "--bot-login", BOT, "--guard", "protocols/*", "--force"]).status).toBe(0);
    expect(readFileSync(join(e.root, "bin/merge-pr"), "utf8")).toContain("'protocols/*'");
    expect(e.run(CLI, {}, ["install", "merge-pr"]).status).toBe(2); // --bot-login is required
  });
});

describe("bin/merge-pr", () => {
  test("a ready PR merges once, a merge commit pinned to the reviewed head; protocols, the rule card, routines, opsbot.json, opsbot.d, skills and .claude/CLAUDE.md are not guarded", () => {
    const e = bot();
    const r = merge(e, ok);
    expect(r.status, r.out).toBe(0);
    expect(r.merges.length).toBe(1);
    expect(r.merges[0].args).toEqual(["api", "-X", "PUT", `repos/${APP}/pulls/12/merge`, "-f", "merge_method=merge", "-f", `sha=${SHA}`]);
    expect(r.stdout).toContain(`merged https://github.com/${APP}/pull/12`);
    expect(r.stdout).toContain(`merge commit ${"9".repeat(40)}`);
  });

  test("by owner/repo as well as by tag; a repo out of scope is refused", () => {
    expect(merge(bot(), [APP, "12", "--reviewed", SHA]).status).toBe(0);
    refused(bot(), ["other-org/app", "12", "--reviewed", SHA], /not in scope/);
  });

  test("--dry-run prints every check and merges nothing", () => {
    const e = bot();
    const r = merge(e, [...ok, "--dry-run"]);
    expect(r.status, r.out).toBe(0);
    for (const l of [`opened by ${BOT}`, "open", "not a draft", "into develop, the default branch", "not a release PR", "head is the reviewed commit", "all 10 changed files read", "nothing under", "2 checks passed", "mergeable", "no review outstanding"]) expect(r.stdout).toContain(`  ok: ${l}`);
    expect(r.stdout).toContain("would merge:");
    expect(r.merges.length).toBe(0);
    change(e, A, (pr) => { pr.isDraft = true; pr.author = { login: "someone" }; });
    const r2 = merge(e, [...ok, "--dry-run"]);
    expect(r2.status).toBe(2);
    expect(r2.stdout).toContain("  refused: example-org/app PR#12 is a draft");
    expect(r2.stdout).toContain("  refused: example-org/app PR#12 was opened by someone, not testbot-gh");
    expect(r2.stdout).toContain("would refuse: 2 check(s) failed");
  });

  test("usage: --reviewed is required and is a full SHA; --record needs record paths", () => {
    const e = bot();
    refused(e, ["APP", "12"], /--reviewed <head sha> is required/);
    refused(e, ["APP", "12", "--reviewed", "abc123"], /40 hex characters/);
    refused(e, ["APP", "12x", "--reviewed", SHA], /digits only/);
    refused(e, ["APP", "12", "--record"], /no record paths were installed/);
    refused(e, ["APP", "12", "--reviewed", SHA, "--squash"], /unknown flag/);
  });

  const cases: Array<[string, (pr: any, files: any[], w: any) => void, RegExp]> = [
    ["not the bot's account", (pr) => { pr.author = { login: "mallory" }; }, /opened by mallory, not testbot-gh/],
    ["closed", (pr) => { pr.state = "CLOSED"; }, /is closed, not open/],
    ["merged", (pr) => { pr.state = "MERGED"; }, /is merged, not open/],
    ["a draft", (pr) => { pr.isDraft = true; }, /is a draft/],
    ["from a fork", (pr) => { pr.isCrossRepository = true; pr.headRepositoryOwner = { login: "fork-owner" }; }, /head in another repository/],
    ["not into the default branch", (pr) => { pr.baseRefName = "main"; }, /targets main, not the default branch develop/],
    ["a release title", (pr) => { pr.title = "Release: v1.4.0"; }, /release PR \(its title says Release\)/],
    ["a release head", (pr) => { pr.headRefName = "develop"; pr.title = "chore: sync"; }, /release PR \(its head is develop\)/],
    ["a head other than the reviewed one", (pr) => { pr.headRefOid = "b2".repeat(20); }, /head is b2b2b2b, not the reviewed a1a1a1a: review the new head/],
    ["a file list shorter than changedFiles", (pr) => { pr.changedFiles = 3001; }, /lists 10 files but changes 3001/],
    [".github/", (_pr, files) => { files.push(f(".github/workflows/ci.yml")); }, /guarded path, so a person merges it: \.github\/workflows\/ci\.yml/],
    [".claude/settings.json", (_pr, files) => { files.push(f(".claude/settings.json")); }, /guarded path, so a person merges it: \.claude\/settings\.json/],
    [".claude/settings.local.json in a subdirectory", (_pr, files) => { files.push(f("app/.claude/settings.local.json")); }, /guarded path.*app\/\.claude\/settings\.local\.json/],
    ["a rename out of a guarded path", (_pr, files) => { files.push(f("docs/old-settings.json", "renamed", { previous_filename: ".claude/settings.local.json" })); }, /guarded path.*\.claude\/settings\.local\.json/],
    ["a failing check", (pr) => { pr.statusCheckRollup[0].conclusion = "FAILURE"; }, /checks failing or pending: test COMPLETED\/FAILURE/],
    ["a pending check", (pr) => { pr.statusCheckRollup[0].status = "IN_PROGRESS"; pr.statusCheckRollup[0].conclusion = null; }, /checks failing or pending: test IN_PROGRESS\/none/],
    ["a failing status", (pr) => { pr.statusCheckRollup[1].state = "ERROR"; }, /ci\/x ERROR/],
    ["no check while the head has a workflow", (pr) => { pr.statusCheckRollup = []; }, /has workflows but no check reported yet/],
    ["no check and a truncated tree", (pr, _f, w) => { pr.statusCheckRollup = []; w.tree = { truncated: true, tree: [] }; }, /too large to tell whether CI exists/],
    ["not mergeable", (pr) => { pr.mergeable = "CONFLICTING"; pr.mergeStateStatus = "DIRTY"; }, /not mergeable \(CONFLICTING\)/],
    ["blocked", (pr) => { pr.mergeStateStatus = "BLOCKED"; }, /merge state is BLOCKED/],
    ["changes requested", (pr) => { pr.reviewDecision = "CHANGES_REQUESTED"; }, /changes requested/],
    ["a required review missing", (pr) => { pr.reviewDecision = "REVIEW_REQUIRED"; }, /review decision is REVIEW_REQUIRED/],
  ];
  for (const [what, fn, re] of cases) {
    test(`refuses: ${what}`, () => {
      const e = bot();
      change(e, A, (pr, files, w) => { fn(pr, files, w); pr.changedFiles = pr.changedFiles === 3001 ? 3001 : files.length; });
      refused(e, ok, re);
    });
  }

  test("more than 100 files: every page is read, and a guarded file on the third page is refused", () => {
    const e = bot();
    change(e, A, (pr, files) => { files.length = 0; for (let i = 0; i < 250; i++) files.push(f(`records/r-${i}.md`, "added")); files[230] = f("app/.claude/settings.json"); pr.changedFiles = 250; });
    refused(e, ok, /app\/\.claude\/settings\.json/);
    change(e, A, (_pr, files) => { files[230] = f("records/r-230.md", "added"); });
    expect(merge(e, ok).status).toBe(0);
  });

  test("bin/ is guarded in the bot's own repo only; --guard and --guard-self widen the list", () => {
    const e = bot();
    change(e, A, (pr, files) => { files.push(f("bin/tool")); pr.changedFiles = files.length; });
    const m0 = merge(e, ok);
    expect(m0.status, m0.out).toBe(0);
    change(e, `${SELF}#5`, (pr, files) => { files.push(f("bin/new-tool", "added")); pr.changedFiles = files.length; });
    refused(e, ["BOT", "5", "--reviewed", SHA], /guarded path.*bin\/new-tool/);
    const w = bot({ args: ["--guard", "secrets/*", "--guard-self", "protocols/*"] });
    change(w, A, (pr, files) => { files.push(f("secrets/key.txt")); pr.changedFiles = files.length; });
    refused(w, ok, /secrets\/key\.txt/);
    refused(w, ["BOT", "5", "--reviewed", SHA], /protocols\/inputs\.md/);
  });

  test("no check at all passes only when the head has no workflow", () => {
    const e = bot({ world: (w) => { w.tree = { truncated: false, tree: [{ path: "README.md" }] }; } });
    change(e, A, (pr) => { pr.statusCheckRollup = []; });
    const r = merge(e, [...ok, "--dry-run"]);
    expect(r.stdout).toContain("ok: no checks, and the head has no workflow to report one");
    expect(merge(e, ok).status).toBe(0);
  });

  test("a head that moves between the checks and the merge is not merged", () => {
    const e = bot();
    const w = e.world();
    w.fail = [{ match: "PUT", stderr: "gh: Head branch was modified. Review and try the merge again. (HTTP 409)" }];
    e.setWorld(w);
    const r = merge(e, ok);
    expect(r.status).toBe(1);
    expect(r.out).toContain("was not made");
  });

  test("record mode: only added lines under the record paths, without --reviewed", () => {
    const e = bot({ args: ["--record", "records/*", "--record", "evidence/*"] });
    change(e, A, (pr, files) => { files.length = 0; files.push(f("records/a.md", "added"), f("evidence/b.pdf", "added"), f("records/c.md", "modified", { deletions: 0 })); pr.changedFiles = 3; pr.statusCheckRollup = []; });
    const w = e.world(); w.tree = { truncated: false, tree: [] }; e.setWorld(w);
    expect(merge(e, ["APP", "12", "--record"]).status).toBe(0);
    for (const [file, re] of [
      [f("docs/readme.md", "added"), /outside the record paths: docs\/readme\.md/],
      [f("records/d.md", "modified"), /does more than add lines: records\/d\.md \(modified, 1 removed\)/],
      [f("records/e.md", "removed", { deletions: 4 }), /does more than add lines: records\/e\.md \(removed/],
      [f("records/f.md", "renamed", { deletions: 0, previous_filename: "notes/f.md" }), /outside the record paths: notes\/f\.md/],
    ] as const) {
      const x = bot({ args: ["--record", "records/*"] });
      change(x, A, (pr, files) => { files.length = 0; files.push(f("records/a.md", "added"), file); pr.changedFiles = 2; });
      refused(x, ["APP", "12", "--record"], re);
    }
  });

  test("it runs only as the committed copy that matches origin's default branch", () => {
    const e = bot();
    const p = join(e.root, "bin/merge-pr");
    writeFileSync(p, readFileSync(p, "utf8").replace("REPOS=(", "REPOS=('other-org/x' "));
    refused(e, ok, /bin\/merge-pr has uncommitted changes/);
    spawnSync("git", ["commit", "-qam", "widen"], { cwd: e.root });
    refused(e, ok, /differs from example-org\/testbot's develop: pull, or have a person merge the change/);
    // a copy elsewhere refuses itself
    const e2 = bot();
    mkdirSync(join(e2.dir, "elsewhere", "bin"), { recursive: true });
    const copy = join(e2.dir, "elsewhere", "bin", "merge-pr");
    writeFileSync(copy, readFileSync(join(e2.root, "bin/merge-pr")));
    chmodSync(copy, 0o755);
    const r = spawnSync(copy, ok, { encoding: "utf8" });
    expect(r.status).toBe(2);
    expect(`${r.stdout}${r.stderr}`).toMatch(/is not a git checkout|runs only from the main checkout/);
  });

  test("the caller's environment reaches nothing: BASH_ENV, PATH, GH_TOKEN and GH_REPO are dropped", () => {
    const e = bot();
    const evil = join(e.dir, "evil");
    mkdirSync(evil);
    for (const b of ["gh", "jq", "git", "node"]) { writeFileSync(join(evil, b), `#!/bin/bash\ntouch ${e.dir}/evil-ran\n`); chmodSync(join(evil, b), 0o755); }
    writeFileSync(join(e.dir, "bashenv"), `touch ${e.dir}/bashenv-ran\n`);
    const r = merge(e, ok, { PATH: `${evil}:/usr/bin:/bin`, BASH_ENV: join(e.dir, "bashenv"), GH_TOKEN: "ghp_stolen", GH_REPO: "other-org/x", GH_HOST: "evil.example" });
    expect(r.status, r.out).toBe(0);
    expect(existsSync(join(e.dir, "evil-ran"))).toBe(false);
    expect(existsSync(join(e.dir, "bashenv-ran"))).toBe(false);
    expect(r.merges[0].pr).toBe(A);
  });
});
