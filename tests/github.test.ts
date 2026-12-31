/**
 * opsbot-github: the inputs (20-github, 22-github-actions, 35-github-notifications), the start
 * pack's section, install, status and the watch list, against a stand-in `gh` that answers from a
 * world file (tests/fixtures/github/gh). No test reaches GitHub.
 */
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

import { CLI, SINCE, SKILL, T, botUser, comment, ev, issue, person, pr, rc, review, setup, type Env } from "./github-helpers";

setDefaultTimeout(60000);

const HB = join(SKILL, "templates/heartbeat.d/20-github");
const ACTIONS = join(SKILL, "templates/heartbeat.d/22-github-actions");
const NOTES = join(SKILL, "templates/heartbeat.d/35-github-notifications");
const WAKE = join(SKILL, "templates/wake.d/50-github");
const R = "example-org/app";
const R2 = "example-org/docs";

let envs: Env[] = [];
afterEach(() => { for (const e of envs) e.cleanup(); envs = []; });
const make = (world: any, settings: any, extra: any = {}) => {
  const e = setup(world, settings);
  if (Object.keys(extra).length) e.settings({ streams: { github: settings }, ...extra });
  envs.push(e);
  return e;
};
const hb = (e: Env, extra: Record<string, string> = {}) => e.run(HB, { OPSBOT_SINCE: SINCE, ...extra });
const graphqlCalls = (e: Env) => e.calls().filter((c) => c[0] === "api" && c[1] === "graphql");
const LONG = `A long comment. ${"word ".repeat(400)}THE END`;

/** One repo with one of everything. */
function rich() {
  return {
    viewer: "testbot-gh",
    repos: {
      [R]: {
        items: [
          issue(1, { createdAt: T(5), updatedAt: T(30), body: "Steps to reproduce: none", timeline: [comment(101, 6, "bob", LONG)] }),
          pr(2, {
            updatedAt: T(40),
            timeline: [
              review(201, 20, "carol", "CHANGES_REQUESTED", "Please rename this.", [rc(301, 20, "carol", "src/a.ts", 12, "This name is unclear.")]),
              review(202, 21, "carol", "COMMENTED", "", [rc(302, 21, "dave", "src/b.ts", null, "Agreed.", { originalLine: 7, replyTo: { databaseId: 301 } })]),
              review(203, 22, "erin", "PENDING", "draft thoughts"),
              review(204, 23, "erin", "APPROVED"),
            ],
          }),
          pr(3, { updatedAt: T(50), state: "MERGED", timeline: [ev("MergedEvent", 50, "frank"), ev("ClosedEvent", 50, "frank")] }),
          issue(4, { updatedAt: T(-120) }),
        ],
        releases: [
          { tagName: "v1.2.0", name: "Spring", publishedAt: T(15), isDraft: false, url: `https://github.com/${R}/releases/tag/v1.2.0`, author: { login: "frank" } },
          { tagName: "v1.3.0-rc", name: "", publishedAt: T(16), isDraft: true, url: "", author: { login: "frank" } },
          { tagName: "v1.1.0", name: "", publishedAt: T(-500), isDraft: false, url: "", author: { login: "frank" } },
        ],
      },
    },
  };
}

describe("heartbeat.d/20-github", () => {
  test("node --check passes for every node script of the skill", () => {
    for (const f of [HB, ACTIONS, NOTES, WAKE, join(SKILL, "templates/monitor.d/30-github-activity"), join(SKILL, "scripts/github-lib.mjs")]) {
      const r = spawnSync("node", ["--check", f], { encoding: "utf8" });
      expect(r.status, `${f}: ${r.stderr}`).toBe(0);
    }
  });

  test("every item kind, with its key, fields and whole text; pending and empty reviews are not items", () => {
    const e = make(rich(), { repos: [R] }, { references: { repos: { APP: R } } });
    const r = hb(e);
    expect(r.status, r.stderr).toBe(0);
    const by = Object.fromEntries(r.items.map((i) => [i.key, i]));
    // a new issue: its body is in the update; its comment whole
    const up1 = by[`github:${R}#1@${T(30)}`];
    expect(up1).toMatchObject({ event: "update", type: "issue", ref: "APP#1", conv: `github:${R}#1`, kind: "group", from: "alice", reply: `https://github.com/${R}/issues/1` });
    expect(up1.text).toContain("opened by alice");
    expect(up1.text).toContain("Steps to reproduce: none");
    const c = by["github:comment:101"];
    expect(c).toMatchObject({ event: "comment", from: "bob", ref: "APP#1", url: "https://github.com/x/c101" });
    expect(c.text).toBe(`comment on APP#1: ${LONG}`);
    // a review with its verdict and summary; its inline comment with path and line
    expect(by["github:review:201"]).toMatchObject({ event: "review", verdict: "changes requested", from: "carol", ref: "APP PR#2", type: "pr" });
    expect(by["github:review:201"].text).toBe("review of APP PR#2: changes requested: Please rename this.");
    expect(by["github:review-comment:301"]).toMatchObject({ event: "review_comment", path: "src/a.ts", line: 12, from: "carol" });
    // a reply in a thread, on a line the diff moved past: the original line
    expect(by["github:review-comment:302"]).toMatchObject({ path: "src/b.ts", line: 7, from: "dave" });
    expect(by["github:review-comment:302"].text).toContain("(a reply)");
    expect(by["github:review:204"]).toMatchObject({ verdict: "approved" });
    expect(by["github:review:202"]).toBeUndefined(); // commented, no summary: its comment is the item
    expect(by["github:review:203"]).toBeUndefined(); // pending
    // a merge says merged, once, and the close is folded into it
    const up3 = by[`github:${R}#3@${T(50)}`];
    expect(up3.text).toContain("merged by frank");
    expect(up3.text).not.toContain("closed by");
    expect(up3.state).toBe("merged");
    // a release in the window; a draft and an old one are not
    expect(by[`github:release:${R}@v1.2.0`]).toMatchObject({ event: "release", conv: `github:${R}`, from: "frank" });
    expect(Object.keys(by).some((k) => k.includes("v1.3.0") || k.includes("v1.1.0"))).toBe(false);
    // an issue updated before the window is not read
    expect(Object.keys(by).some((k) => k.includes("#4@"))).toBe(false);
    // oldest first
    const ats = r.items.map((i) => i.at);
    expect([...ats].sort()).toEqual(ats);
  });

  test("keys are the same on every run, and seen keys are not printed again", () => {
    const e = make(rich(), { repos: [R] });
    const a = hb(e).items.map((i) => i.key);
    const b = hb(e).items.map((i) => i.key);
    expect(a).toEqual(b);
    const seen = join(e.dir, "seen");
    writeFileSync(seen, `${a.slice(0, 3).join("\n")}\n`);
    expect(hb(e, { OPSBOT_SEEN: seen }).items.map((i) => i.key)).toEqual(a.slice(3));
  });

  test("a repo with no tag is written owner/repo in ref", () => {
    const e = make(rich(), { repos: [R] });
    expect(hb(e).items.find((i) => i.key === "github:comment:101").ref).toBe(`${R}#1`);
  });

  test("an idle check costs one query", () => {
    const w = rich();
    for (const it of w.repos[R].items) { it.updatedAt = T(-300); it.createdAt = T(-900); }
    w.repos[R].releases = [];
    const e = make(w, { repos: [R] });
    const r = hb(e);
    expect(r.status).toBe(0);
    expect(r.items).toEqual([]);
    expect(graphqlCalls(e).length).toBe(1);
  });

  test("small pages read on to the same items: changed lists, long timelines and long reviews", () => {
    const w = rich();
    const many = Array.from({ length: 7 }, (_, i) => comment(500 + i, 31 + i, "bob", `note ${i}`));
    w.repos[R].items[0].timeline.push(...many);
    w.repos[R].items[1].timeline[0].comments.push(...Array.from({ length: 5 }, (_, i) => rc(600 + i, 20, "carol", "src/c.ts", i + 1, `nit ${i}`)));
    for (let n = 10; n < 16; n++) w.repos[R].items.push(issue(n, { updatedAt: T(n) }));
    const e = make(w, { repos: [R] });
    const full = hb(e).items.map((i) => i.key).sort();
    const small = hb(e, { OPSBOT_GITHUB_PAGE: "2" });
    expect(small.status, small.stderr).toBe(0);
    expect(small.items.map((i) => i.key).sort()).toEqual(full);
    expect(full).toContain("github:comment:506");
    expect(full).toContain("github:review-comment:604");
  });

  test("scope: org and involves are searched; the watch list adds a repo and a single item", () => {
    const w: any = rich();
    w.repos[R2] = { items: [issue(7, { updatedAt: T(12), timeline: [comment(701, 12, "gina", "org-wide note")] }), issue(8, { updatedAt: T(13) }), issue(9, { updatedAt: T(-50) })] };
    w.repos["other-org/lib"] = { items: [pr(31, { updatedAt: T(14), timeline: [comment(3101, 14, "hal", "involved here")] }), issue(32, { updatedAt: T(15) })] };
    w.repos["third/tool"] = { items: [issue(41, { updatedAt: T(16), timeline: [comment(4101, 16, "ivy", "watched item")] }), issue(42, { updatedAt: T(17) })] };
    w.repos["fourth/site"] = { items: [issue(51, { updatedAt: T(18) })] };
    w.search = { "org:example-org": [`${R2}#7`, `${R2}#9`], "involves:@me": ["other-org/lib#31"] };
    const e = make(w, { org: "example-org", involves: true, watch_state: "github-watch" });
    const coreScript = join(e.dir, "core");
    writeFileSync(coreScript, `#!/bin/bash\n[ "$1 $2 $3 $4" = "log state get github-watch" ] || exit 9\necho '{"entries":[{"ref":"third/tool#41"},{"ref":"https://github.com/fourth/site"}]}' > "$6"\n`);
    chmodSync(coreScript, 0o755);
    const r = hb(e, { OPSBOT_CORE: coreScript });
    expect(r.status, r.stderr).toBe(0);
    const keys = r.items.map((i) => i.key);
    expect(keys).toContain("github:comment:701");
    expect(keys).toContain("github:comment:3101");
    expect(keys).toContain("github:comment:4101");
    expect(keys).toContain(`github:fourth/site#51@${T(18)}`);
    expect(keys.some((k) => k.startsWith("github:third/tool#42"))).toBe(false); // only the watched item of that repo
    expect(keys.some((k) => k.startsWith(`github:${R2}#9`))).toBe(false); // outside the window
    expect(keys.some((k) => k.includes(`${R}#`))).toBe(false); // not in scope
  });

  test("no scope with own_repo false is said out loud; a watch list that cannot be read degrades the input", () => {
    const e = make(rich(), { own_repo: false });
    const r = hb(e);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("sets no scope");
    const e2 = make(rich(), { repos: [R], watch_state: "github-watch" });
    const r2 = hb(e2, { OPSBOT_CORE: "/nonexistent/core" });
    expect(r2.status).toBe(1);
    expect(r2.stderr).toContain("the watch list (log state github-watch) could not be read");
    expect(r2.items.length).toBeGreaterThan(0); // what it read is still printed
  });

  test("who is who: automated, skipped, ignored, operator and bot", () => {
    const w = rich();
    w.repos[R].items[0].timeline.push(
      comment(110, 7, "op-login", "🧪 posted by the bot as the operator"),
      comment(111, 8, "op-login", "Ship it."),
      comment(112, 9, "ci-account", "coverage report"),
      comment(113, 10, "renovate-runner", "dependency bump"),
      comment(114, 11, "deploy-helper", "preview ready", botUser("deploy-helper")),
      comment(115, 12, "bob", "## Changelog\n- a"),
    );
    const e = make(w, { repos: [R], operator: "op-login", skip_authors: ["ci-account"], ignore_actors: ["^renovate-"], automated_prefixes: ["🧪", "## Changelog"] });
    const by = Object.fromEntries(hb(e).items.map((i) => [i.key, i]));
    expect(by["github:comment:110"]).toMatchObject({ automated: true, operator: true });
    expect(by["github:comment:111"]).toMatchObject({ operator: true });
    expect(by["github:comment:111"].automated).toBeUndefined();
    expect(by["github:comment:112"]).toBeUndefined();
    expect(by["github:comment:113"]).toMatchObject({ report: false });
    expect(by["github:comment:114"]).toMatchObject({ bot: true });
    expect(by["github:comment:115"]).toMatchObject({ automated: true });
    expect(by["github:comment:101"].operator).toBeUndefined();
  });

  test("the default automated prefix is the bot's mark", () => {
    const w = rich();
    w.repos[R].items[0].timeline.push(comment(120, 7, "bob", "  🧪 a status note"));
    const e = make(w, { repos: [R] });
    expect(hb(e).items.find((i) => i.key === "github:comment:120").automated).toBe(true);
  });

  test("an update whose only news is a comment shown as its own item is recorded, not shown", () => {
    const w = { repos: { [R]: { items: [issue(5, { updatedAt: T(20), timeline: [comment(501, 20, "bob", "hello")] })] } } };
    const e = make(w, { repos: [R] });
    const items = hb(e).items;
    expect(items.find((i) => i.event === "update").report).toBe(false);
    expect(items.find((i) => i.event === "comment").report).toBeUndefined();
  });

  test("cap and hold: the oldest cap items, then exit 1 saying how many wait; the next check prints the rest", () => {
    const w = { repos: { [R]: { items: [issue(5, { updatedAt: T(20), timeline: Array.from({ length: 6 }, (_, i) => comment(900 + i, 10 + i, "bob", `c${i}`)) })] } } };
    const e = make(w, { repos: [R], cap: 4 });
    const first = hb(e);
    expect(first.status).toBe(1);
    expect(first.items.map((i) => i.key)).toEqual(["github:comment:900", "github:comment:901", "github:comment:902", "github:comment:903"]);
    expect(first.stderr).toContain("3 more GitHub items past the cap of 4; the watermark holds");
    const seen = join(e.dir, "seen");
    writeFileSync(seen, first.items.map((i) => i.key).join("\n"));
    const second = hb(e, { OPSBOT_SEEN: seen });
    expect(second.status).toBe(0);
    expect(second.items.map((i) => i.key)).toEqual(["github:comment:904", "github:comment:905", `github:${R}#5@${T(20)}`]);
  });

  test("a failed read prints what was read, then exits 1 with the reason", () => {
    const w: any = rich();
    w.repos[R2] = { items: [issue(7, { updatedAt: T(12), timeline: [comment(701, 12, "gina", "x")] })] };
    const e = make(w, { repos: [R, "example-org/missing"] });
    const r = hb(e);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("example-org/missing: not found");
    expect(r.items.map((i) => i.key)).toContain("github:comment:101");
    // the second query failing: the releases from the first are still printed
    const w2 = rich();
    (w2 as any).fail = [{ match: "issueOrPullRequest", stderr: "HTTP 502: Bad Gateway" }];
    const e2 = make(w2, { repos: [R] });
    const r2 = hb(e2);
    expect(r2.status).toBe(1);
    expect(r2.stderr).toContain("502");
    expect(r2.items.map((i) => i.key)).toEqual([`github:release:${R}@v1.2.0`]);
    // the first query failing: nothing, and the reason
    const w3 = rich();
    (w3 as any).fail = [{ match: "graphql", stderr: "error connecting to api.github.com" }];
    const r3 = hb(make(w3, { repos: [R] }));
    expect(r3.status).toBe(1);
    expect(r3.stderr).toContain("GitHub could not be read: error connecting to api.github.com");
  });
});

// ------------------------------------------------------------------ failed runs

const run = (id: number, o: any = {}) => ({ id, run_attempt: 1, status: "completed", conclusion: "failure", head_branch: "feature/x", event: "pull_request", name: "CI",
  created_at: T(5), updated_at: T(8), html_url: `https://github.com/${R}/actions/runs/${id}`, actor: { login: "alice" }, ...o });

describe("heartbeat.d/20-github: failing checks on the PRs the bot owes", () => {
  const HEAD5 = "a5".repeat(20);
  const HEAD6 = "b6".repeat(20);
  function owed() {
    return {
      viewer: "testbot-gh",
      repos: {
        [R]: {
          items: [
            pr(5, { author: person("testbot-gh"), updatedAt: T(20), head: HEAD5, timeline: [comment(501, 20, "alice", "Looks red to me.")], rollup: "FAILURE", contexts: [
              { __typename: "CheckRun", name: "test", conclusion: "FAILURE", completedAt: T(18), detailsUrl: "https://github.com/x/run/1" },
              { __typename: "CheckRun", name: "lint", conclusion: "SUCCESS", completedAt: T(17), detailsUrl: "https://github.com/x/run/2" },
              { __typename: "CheckRun", name: "build", conclusion: "TIMED_OUT", completedAt: T(19), detailsUrl: "https://github.com/x/run/3" },
            ] }),
            pr(6, { author: person("oper"), updatedAt: T(-300), createdAt: T(-900), head: HEAD6, rollup: "ERROR", contexts: [
              { __typename: "StatusContext", context: "ci/legacy", state: "ERROR", createdAt: T(-310), targetUrl: "https://ci.example.invalid/6" },
            ] }),
            pr(7, { author: person("testbot-gh"), updatedAt: T(-300), createdAt: T(-900), head: "c7".repeat(20), rollup: "SUCCESS", contexts: [] }),
          ],
        },
      },
      search: {
        [`is:pr is:open author:@me repo:${R}`]: [`${R}#5`, `${R}#7`],
        [`is:pr is:open author:oper repo:${R}`]: [`${R}#6`],
      },
    };
  }

  test("check_failed once per head for the bot's and the operator's open PRs, mine on their items, still one query when idle", () => {
    const e = make(owed(), { repos: [R], operator: "oper" });
    const r = hb(e);
    expect(r.status).toBe(0);
    const failed = r.items.filter((i) => i.event === "check_failed");
    expect(failed.map((i) => i.key).sort()).toEqual([`github:check-failed:${R}#5@${HEAD5}`, `github:check-failed:${R}#6@${HEAD6}`]);
    const f5 = failed.find((i) => i.number === 5);
    expect(f5).toMatchObject({ ci: "failed", mine: "bot", sha: HEAD5, checks: ["test", "build"], from: "checks", at: T(19), url: "https://github.com/x/run/1", type: "pr" });
    expect(f5.text).toContain("test (failure), build (timed out)");
    expect(f5.text).toContain("your pull request");
    expect(failed.find((i) => i.number === 6)).toMatchObject({ mine: "operator", checks: ["ci/legacy"] });
    // a person's comment on the bot's PR carries mine too
    expect(r.items.find((i) => i.key === "github:comment:501").mine).toBe("bot");
    expect(graphqlCalls(e)[0]!.join(" ")).toContain("author:@me");
    // seen: not again for the same head; a new head is new
    const again = hb(e, { OPSBOT_SEEN: (() => { const f = join(e.dir, "seen"); writeFileSync(f, failed.map((i) => i.key).join("\n") + "\n"); return f; })() });
    expect(again.items.filter((i) => i.event === "check_failed")).toEqual([]);
    const w = e.world();
    w.repos[R].items[0].head = "d5".repeat(20);
    e.setWorld(w);
    const moved = hb(e, { OPSBOT_SEEN: join(e.dir, "seen") });
    expect(moved.items.filter((i) => i.event === "check_failed").map((i) => i.sha)).toEqual(["d5".repeat(20)]);
  });

  test("checks: false reads none; without an operator only the bot's are searched", () => {
    const off = make(owed(), { repos: [R], operator: "oper", checks: false });
    expect(hb(off).items.filter((i) => i.event === "check_failed")).toEqual([]);
    expect(graphqlCalls(off)[0]!.join(" ")).not.toContain("author:");
    const bot = make(owed(), { repos: [R] });
    const r = hb(bot);
    expect(r.items.filter((i) => i.event === "check_failed").map((i) => i.number)).toEqual([5]);
    expect(graphqlCalls(bot)[0]!.join(" ")).not.toContain("author:oper");
  });
});

describe("heartbeat.d/22-github-actions", () => {
  test("failed runs as items: attempt in the key, failed jobs named, default branch then deploy/release first; others left out", () => {
    const w = { repos: { [R]: { default_branch: "develop", runs: [
      run(1, { updated_at: T(9) }),
      run(2, { head_branch: "develop", updated_at: T(6) }),
      run(3, { name: "Release", head_branch: "release-bot", updated_at: T(7) }),
      run(4, { conclusion: "cancelled" }),
      run(5, { conclusion: "success" }),
      run(6, { conclusion: "timed_out", updated_at: T(10) }),
      run(7, { created_at: T(-300), updated_at: T(-200) }),
      run(8, { run_attempt: 2, created_at: T(-900), updated_at: T(11) }),
      run(9, { status: "in_progress", conclusion: null }),
    ], jobs: { "1:1": [{ name: "test", conclusion: "failure" }, { name: "lint", conclusion: "success" }] } } } };
    const e = make(w, { actions_repos: [R] });
    const r = e.run(ACTIONS, { OPSBOT_SINCE: SINCE });
    expect(r.status, r.stderr).toBe(0);
    expect(r.items.map((i) => i.key)).toEqual([`github-run:${R}:2:1`, `github-run:${R}:3:1`, `github-run:${R}:8:2`, `github-run:${R}:6:1`, `github-run:${R}:1:1`]);
    expect(r.items[0]).toMatchObject({ priority: "default-branch", branch: "develop" });
    expect(r.items[0].text).toStartWith("DEFAULT BRANCH ");
    expect(r.items[1]).toMatchObject({ priority: "deploy-release" });
    const one = r.items.find((i) => i.run_id === 1);
    expect(one).toMatchObject({ jobs: ["test"], workflow: "CI", conclusion: "failure", from: "alice", conv: `github:${R}` });
    expect(one.text).toContain('job "test"');
    expect(r.items.find((i) => i.run_id === 8).text).toContain("attempt 2");
  });

  test("cap and hold, a read failure, and no actions_repos are each said", () => {
    const w = { repos: { [R]: { runs: Array.from({ length: 5 }, (_, i) => run(i + 1)) } } };
    const r = make(w, { actions_repos: [R], cap: 2 }).run(ACTIONS, { OPSBOT_SINCE: SINCE });
    expect(r.status).toBe(1);
    expect(r.items.length).toBe(2);
    expect(r.stderr).toContain("3 more failed runs past the cap of 2");
    const r2 = make({ repos: { [R]: { runs: [run(1)] } }, fail: [{ match: "actions/runs\\?per_page", stderr: "HTTP 500" }] }, { actions_repos: [R] }).run(ACTIONS, { OPSBOT_SINCE: SINCE });
    expect(r2.status).toBe(1);
    expect(r2.stderr).toContain("HTTP 500");
    const r3 = make({}, { repos: [R] }).run(ACTIONS, { OPSBOT_SINCE: SINCE });
    expect(r3.status).toBe(1);
    expect(r3.stderr).toContain("actions_repos is not set");
  });
});

// ------------------------------------------------------------------ notifications

const note = (id: string, reason: string, min: number, o: any = {}) => ({ id, reason, updated_at: T(min), repository: { full_name: R },
  subject: { type: "PullRequest", title: `Thread ${id}`, url: `https://api.github.com/repos/${R}/pulls/${id}`, latest_comment_url: `https://api.github.com/repos/${R}/issues/comments/c${id}` }, ...o });

describe("heartbeat.d/35-github-notifications", () => {
  test("kept by reason, with the subject's state; an author thread only for a person's comment; never a write", () => {
    const w: any = {
      viewer: "the-person",
      notifications: [note("1", "review_requested", 5), note("2", "subscribed", 6), note("3", "author", 7), note("4", "author", 8), note("5", "author", 9), note("6", "mention", -100)],
      subjects: {
        [`repos/${R}/pulls/1`]: { state: "open" }, [`repos/${R}/pulls/3`]: { state: "closed", merged_at: T(7) }, [`repos/${R}/pulls/4`]: { state: "open" }, [`repos/${R}/pulls/5`]: { state: "open" },
        [`repos/${R}/issues/comments/c3`]: { user: { login: "bob", type: "User" } },
        [`repos/${R}/issues/comments/c4`]: { user: { login: "helper[bot]", type: "Bot" } },
        [`repos/${R}/issues/comments/c5`]: { user: { login: "the-person", type: "User" } },
      },
    };
    const e = make(w, { repos: [R] }, { references: { repos: { APP: R } } });
    const r = e.run(NOTES, { OPSBOT_SINCE: SINCE });
    expect(r.status, r.stderr).toBe(0);
    expect(r.items.map((i) => i.key)).toEqual([`github-notification:1:${T(5)}`, `github-notification:3:${T(7)}`]);
    expect(r.items[0]).toMatchObject({ kind: "dm", reason: "review_requested", state: "open", open: true, ref: "APP PR#1", url: `https://github.com/${R}/pull/1` });
    expect(r.items[1]).toMatchObject({ reason: "author", commenter: "bob", state: "merged" });
    for (const c of e.calls()) {
      expect(c.join(" ")).not.toMatch(/PATCH|PUT|DELETE|POST/);
      if (c[0] === "api") expect(c.slice(1, 3)).toEqual(["-X", "GET"]);
    }
  });

  test("cap and hold, oldest first", () => {
    const w: any = { notifications: Array.from({ length: 5 }, (_, i) => note(String(i + 1), "mention", 10 - i, { subject: { type: "Issue", title: "t" } })) };
    const r = make(w, { repos: [R], cap: 2 }).run(NOTES, { OPSBOT_SINCE: SINCE });
    expect(r.status).toBe(1);
    expect(r.items.map((i) => i.thread)).toEqual(["5", "4"]);
    expect(r.stderr).toContain("3 more GitHub notifications past the cap of 2");
  });
});

// ------------------------------------------------------------------ the start pack's section

describe("wake.d/50-github", () => {
  test("the operator's open work and what the records link to, in tag form, a dozen lines at most", () => {
    const items = Array.from({ length: 14 }, (_, i) => pr(100 + i, { updatedAt: T(i), author: person("op-login"), checks: i % 2 ? "FAILURE" : "SUCCESS" }));
    items.push(issue(200, { updatedAt: T(30) }), issue(201, { updatedAt: T(31), state: "CLOSED" }), pr(202, { updatedAt: T(32), isDraft: true }));
    const w: any = { repos: { [R]: { items } }, search: { [`is:open author:op-login repo:${R}`]: items.slice(0, 14).map((x) => `${R}#${x.number}`) } };
    const e = make(w, { repos: [R], operator: "op-login", wake_records: ["records/"] }, { references: { repos: { APP: R } } });
    mkdirSync(join(e.root, "records"));
    writeFileSync(join(e.root, "records", "req-1.md"), `Waiting on APP#200 and APP PR#202, and https://github.com/${R}/issues/201; not other/x#5\n`);
    const r = e.run(WAKE);
    expect(r.status).toBe(0);
    const lines = r.stdout.trim().split("\n");
    expect(lines[0]).toContain("16 open pull requests and issues");
    expect(lines.length).toBe(14); // header, 12 rows, the rest counted
    expect(lines[1]).toMatch(/^APP PR#202 · draft · .* · linked from req-1 · Change 202$/);
    expect(lines[2]).toMatch(/^APP#200 · issue open · .* · linked from req-1/);
    expect(lines[3]).toMatch(/^APP PR#113 · open · checks failing · .* · yours/);
    expect(lines[13]).toBe("… and 4 more: search GitHub for the rest");
    for (const l of lines) expect(l.length).toBeLessThanOrEqual(120);
    expect(r.stdout).not.toContain("#201"); // closed
  });

  test("GitHub unreadable: says so, exits 0", () => {
    const e = make({ fail: [{ match: "graphql", stderr: "HTTP 401: Bad credentials" }] }, { repos: [R], operator: "op-login" });
    const r = e.run(WAKE);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("GitHub could not be read: HTTP 401: Bad credentials");
  });
});

// ------------------------------------------------------------------ install, status, watch

function stubSystemctl(e: Env, state: string) {
  writeFileSync(join(e.dir, "bin", "systemctl"), `#!/bin/bash\necho ${state}\n`);
  chmodSync(join(e.dir, "bin", "systemctl"), 0o755);
}

describe("scripts/opsbot-github", () => {
  test("install copies the pieces and prints the settings and wake.files entry; it never writes opsbot.json", () => {
    const e = make({}, { repos: [R] });
    const before = readFileSync(join(e.root, "opsbot.json"), "utf8");
    const r = e.run(CLI, {}, ["install"]);
    expect(r.status, r.stderr).toBe(0);
    for (const p of ["heartbeat.d/20-github", "monitor.d/30-github-activity", "wake.d/50-github"]) {
      expect(readFileSync(join(e.root, "opsbot.d", p), "utf8")).toBe(readFileSync(join(SKILL, "templates", p), "utf8"));
    }
    expect(existsSync(join(e.root, "opsbot.d/heartbeat.d/22-github-actions"))).toBe(false);
    expect(r.stdout).toContain("No own repository: the checkout has no origin remote");
    expect(r.stdout).toContain('"inputs": ["20-github"]');
    expect(r.stdout).toContain("~/.cache/testbot/github-wake.jsonl");
    expect(readFileSync(join(e.root, "opsbot.json"), "utf8")).toBe(before);
    const r2 = e.run(CLI, {}, ["install", "--with", "actions,notifications"]);
    expect(r2.stdout).toContain("left         opsbot.d/heartbeat.d/20-github (already current)");
    expect(existsSync(join(e.root, "opsbot.d/heartbeat.d/35-github-notifications"))).toBe(true);
    expect(r2.stdout).toContain('"actions_repos"');
  });

  test("status: every row ok when all is in place, and it only reads", () => {
    const e = make({ viewer: "testbot-gh", repos: { [R2]: { items: [] } } }, { repos: [R] });
    e.settings({ streams: { github: { repos: [R] } }, wake: { files: [{ file: "~/.cache/testbot/github-wake.jsonl", inputs: ["20-github"] }] } });
    spawnSync("git", ["remote", "add", "origin", `git@github.com:${R2}.git`], { cwd: e.root });
    const inst = e.run(CLI, {}, ["install"]);
    expect(inst.stdout).toContain(`The bot's own repository is ${R2} (from origin)`);
    expect(inst.stdout).toContain("nothing to add to opsbot.json");
    stubSystemctl(e, "active");
    const r = e.run(CLI, {}, ["status"]);
    expect(r.status, r.stdout).toBe(0);
    expect(r.stdout).toContain("signed in as testbot-gh");
    expect(r.stdout).toMatch(/ok +gh-version +gh version 2\.83\.1/);
    expect(r.stdout).toMatch(/ok +account +the bot's own \(testbot-gh\)/);
    expect(r.stdout).toMatch(new RegExp(`ok +own-repo +${R2} \\(from origin\\): read by 20-github`));
    expect(r.stdout).toMatch(/rate-limit +core 4999\/5000, graphql 4999\/5000/);
    expect(r.stdout).toContain("opsbot-testbot-monitor-30-github-activity.service active");
    expect(r.stdout).toMatch(/status: all \d+ ok/);
    for (const c of e.calls()) expect(c.join(" ")).not.toMatch(/-X (PUT|POST|PATCH|DELETE)/);
  });

  test("status: each problem is a row with its fix", () => {
    const e = make({ gh_version: "2.4.0", rate: { resources: { core: { remaining: 12, limit: 5000 }, graphql: { remaining: 4000, limit: 5000 } } } }, { repos: ["not a repo"], color: "blue", actions_repos: [R] });
    e.run(CLI, {}, ["install"]);
    writeFileSync(join(e.root, "opsbot.d/heartbeat.d/20-github"), "#!/bin/sh\n");
    stubSystemctl(e, "inactive");
    const r = e.run(CLI, {}, ["status"]);
    expect(r.status).toBe(1);
    expect(r.stdout).toContain("not signed in");
    // an old gh, and no origin: each a row with its fix
    expect(r.stdout).toMatch(/differs +gh-version +gh version 2\.4\.0 .*the kit needs 2\.50\.0 or later/);
    expect(r.stdout).toContain("asdf install github-cli latest");
    expect(r.stdout).toMatch(/missing +own-repo +the checkout has no origin remote/);
    expect(r.stdout).toMatch(/differs +rate-limit +core 12\/5000/);
    expect(r.stdout).toContain("streams.github.color is not a setting of this skill");
    expect(r.stdout).toContain("streams.github.repos must be a list of owner/repo");
    expect(r.stdout).toMatch(/differs +heartbeat.d\/20-github +differs from the template/);
    expect(r.stdout).toMatch(/missing +heartbeat.d\/22-github-actions +actions_repos is set/);
    expect(r.stdout).toContain("inactive");
    expect(r.stdout).toContain("is not in wake.files");
    expect(r.stdout).toMatch(/fix: /);
  });

  test("watch add, list and remove keep the list on the log branch through the core", () => {
    const w: any = { repos: { "third/tool": { items: [issue(41, { title: "The fix we wait on" })] } } };
    const e = make(w, { repos: [R], watch_state: "github-watch" });
    const state = join(e.dir, "state.json");
    const core = join(e.dir, "core");
    writeFileSync(core, `#!/bin/bash
f=${JSON.stringify(state)}
if [ "$1 $2 $3" = "log state get" ]; then [ -f "$f" ] && cp "$f" "$6" || echo null > "$6"; exit 0; fi
if [ "$1 $2 $3" = "log state set" ]; then cat > "$f"; exit 0; fi
exit 9
`);
    chmodSync(core, 0o755);
    const x = { OPSBOT_CORE: core };
    expect(e.run(CLI, x, ["watch", "list"]).stdout).toContain("nothing on the watch list");
    const a = e.run(CLI, x, ["watch", "add", "https://github.com/third/tool/issues/41"]);
    expect(a.status, a.stderr).toBe(0);
    expect(JSON.parse(readFileSync(state, "utf8"))).toEqual({ entries: [{ ref: "third/tool#41", note: "The fix we wait on" }] });
    expect(e.run(CLI, x, ["watch", "add", "third/tool#41"]).stdout).toContain("already watched");
    const bad = e.run(CLI, x, ["watch", "add", "third/tool#99"]);
    expect(bad.status).toBe(1);
    expect(bad.stderr).toContain("--no-check adds it anyway");
    expect(e.run(CLI, x, ["watch", "add", "--no-check", "third/tool#99", "later"]).status).toBe(0);
    expect(e.run(CLI, x, ["watch", "list"]).stdout).toBe("third/tool#41  The fix we wait on\nthird/tool#99  later\n");
    expect(e.run(CLI, x, ["watch", "remove", "third/tool#41"]).status).toBe(0);
    expect(JSON.parse(readFileSync(state, "utf8")).entries.map((x: any) => x.ref)).toEqual(["third/tool#99"]);
  });
});
