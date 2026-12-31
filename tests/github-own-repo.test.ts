/**
 * opsbot-github: the bot's own repository, read and watched with no setting, and the bot's own
 * actions not reported back to it (specs/skills/opsbot-github.md, The bot's own repository; Who is
 * the bot). Against the stand-in `gh`; no test reaches GitHub. Every name here is invented.
 */
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { repoOfUrl } from "../src/shared/github-repo";
import { CLI, SINCE, SKILL, T, comment, ev, issue, person, pr, review, setup, type Env } from "./github-helpers";

setDefaultTimeout(60000);

const HB = join(SKILL, "templates/heartbeat.d/20-github");
const WAKE = join(SKILL, "templates/wake.d/50-github");
const LIB = join(SKILL, "scripts/github-lib.mjs");
const OWN = "myorg/mybot";
const UP = "upstream-org/mybot";
const OTHER = "myorg/app";
const BOT = "mybot-gh";

let envs: Env[] = [];
afterEach(() => { for (const e of envs) e.cleanup(); envs = []; });
const git = (e: Env, ...a: string[]) => spawnSync("git", a, { cwd: e.root, encoding: "utf8" });
/** A bot checkout whose origin is `url` (none when null), with `github` as streams.github (none when undefined). */
function bot(world: any, url: string | null, github?: any, extra: any = {}): Env {
  const e = setup(world, {});
  envs.push(e);
  e.settings({ ...(github === undefined ? {} : { streams: { github } }), ...extra });
  if (url) git(e, "remote", "add", "origin", url);
  return e;
}
const hb = (e: Env) => e.run(HB, { OPSBOT_SINCE: SINCE });
const queries = (e: Env) => e.calls().filter((c) => c[0] === "api" && c[1] === "graphql").map((c) => c.join(" "));

// ------------------------------------------------------------------ the parse, one rule

const TABLE: Array<[string, string | null]> = [
  ["https://github.com/myorg/mybot", OWN],
  ["https://github.com/myorg/mybot.git", OWN],
  ["https://github.com/myorg/mybot/", OWN],
  ["git@github.com:myorg/mybot.git", OWN],
  ["git@github.com:myorg/mybot", OWN],
  ["ssh://git@github.com/myorg/mybot.git", OWN],
  ["  git@github.com:my.org/my_bot-2.git\n", "my.org/my_bot-2"],
  ["git@github-mybot:myorg/mybot.git", null], // an ssh host alias is not a GitHub URL
  ["https://gitlab.example.invalid/myorg/mybot.git", null],
  ["https://github.com/myorg", null],
  ["", null],
];

describe("the bot's own repository: one parse", () => {
  test("repoOfUrl reads https and ssh remotes, and refuses the rest", () => {
    for (const [url, want] of TABLE) expect(repoOfUrl(url), url).toBe(want);
  });

  test("every plain-Node copy is the same rule as src/shared/github-repo.ts", () => {
    const re = (text: string, where: string) => {
      const m = /function repoOfUrl\(url\)[^]*?(\/\^\(\?:https[^\n]*?\$\/)\.exec/.exec(text) || /export function repoOfUrl\(url: string\)[^]*?(\/\^\(\?:https[^\n]*?\$\/)\.exec/.exec(text);
      expect(m, `${where} has repoOfUrl`).not.toBeNull();
      return m![1];
    };
    const shared = re(readFileSync(resolve(import.meta.dir, "..", "src/shared/github-repo.ts"), "utf8"), "src/shared/github-repo.ts");
    for (const f of [HB, WAKE, LIB, join(SKILL, "templates/monitor.d/30-github-activity")]) expect(re(readFileSync(f, "utf8"), f)).toBe(shared);
  });

  test("the lib's own-repo line: a repo, none with why, or off", () => {
    const line = (e: Env) => spawnSync("node", [LIB, "own-repo"], { cwd: e.root, encoding: "utf8", env: { ...process.env, OPSBOT_ROOT: e.root, OPSBOT_CONFIG: join(e.root, "opsbot.json") } }).stdout.trim();
    expect(line(bot({}, "https://github.com/myorg/mybot.git"))).toBe(`repo ${OWN}`);
    expect(line(bot({}, null))).toBe("none the checkout has no origin remote");
    expect(line(bot({}, "https://gitlab.example.invalid/myorg/mybot.git"))).toBe("none origin (https://gitlab.example.invalid/myorg/mybot.git) is not a GitHub URL");
    expect(line(bot({}, "git@github.com:myorg/mybot.git", { own_repo: false }))).toBe("off");
  });

  test("settings: none at all is sane; own_repo must be a boolean; no scope only with own_repo false", () => {
    const check = (e: Env) => spawnSync("node", [LIB, "settings-check"], { encoding: "utf8", env: { ...process.env, OPSBOT_ROOT: e.root, OPSBOT_CONFIG: join(e.root, "opsbot.json") } }).stdout.trim();
    expect(check(bot({}, null))).toBe("");
    expect(check(bot({}, null, {}))).toBe("");
    expect(check(bot({}, null, { own_repo: "yes" }))).toContain("streams.github.own_repo must be true or false");
    expect(check(bot({}, null, { own_repo: false }))).toContain("sets no scope and own_repo is false");
  });
});

// ------------------------------------------------------------------ the input

/** The own repo with one of each kind of activity, by the bot and by people. */
function world(o: any = {}): any {
  return {
    viewer: BOT,
    repos: {
      [OWN]: {
        items: [
          // the bot opened PR 1 in the window and pushed to it: not news
          pr(1, { author: person(BOT), createdAt: T(5), updatedAt: T(12), headRefName: "kit-update", headRefOid: "a1".repeat(20) }),
          // a person merged the bot's PR 2: news, with who did it
          pr(2, { author: person(BOT), updatedAt: T(30), state: "MERGED", timeline: [ev("MergedEvent", 30, "oper"), ev("ClosedEvent", 30, "oper")] }),
          // the bot merged its own PR 3 (the merge command): not news
          pr(3, { author: person(BOT), updatedAt: T(31), state: "MERGED", timeline: [ev("MergedEvent", 31, BOT), ev("ClosedEvent", 31, BOT)] }),
          // on the bot's PR 4, the bot commented, then a person; the person asked a review of the bot
          pr(4, { author: person(BOT), updatedAt: T(40), timeline: [
            comment(401, 20, BOT, "Rebased on the base branch."),
            comment(402, 21, "oper", "Please also update the notes."),
            review(403, 22, BOT, "COMMENTED", "Answering inline."),
            { __typename: "ReviewRequestedEvent", id: "RR404", createdAt: T(23), actor: person("oper"), requestedReviewer: { __typename: "User", login: "carol" } },
            { __typename: "ReviewRequestedEvent", id: "RR405", createdAt: T(24), actor: person(BOT), requestedReviewer: { __typename: "User", login: "oper" } },
          ] }),
          // a person opened issue 5
          issue(5, { author: person("alice"), createdAt: T(8), updatedAt: T(9), body: "The digest is late." }),
        ],
        head: { name: "main", oid: "f0".repeat(20), rollup: "FAILURE", contexts: [
          { __typename: "CheckRun", name: "test", conclusion: "FAILURE", completedAt: T(33), detailsUrl: "https://github.com/x/run/9" },
        ] },
      },
      [UP]: { items: [issue(9, { createdAt: T(5), updatedAt: T(6), author: person("alice") })] },
      [OTHER]: { items: [issue(7, { createdAt: T(5), updatedAt: T(6), author: person("alice") })] },
      ...o,
    },
    search: {
      [`is:pr is:open author:@me repo:${OWN}`]: [],
    },
  };
}

describe("heartbeat.d/20-github: the bot's own repository", () => {
  test("with no streams.github at all, it reads the repository origin names (https)", () => {
    const e = bot(world(), "https://github.com/myorg/mybot.git");
    const r = hb(e);
    expect(r.status, r.stderr).toBe(0);
    expect(r.items.length).toBeGreaterThan(0);
    expect(r.items.every((i) => i.repo === OWN)).toBe(true);
    expect(queries(e)[0]).toContain('repository(owner: "myorg", name: "mybot")');
  });

  test("an ssh remote is read the same way; a repo also in repos is read once", () => {
    const e = bot(world(), "git@github.com:myorg/mybot.git", { repos: [OWN, OTHER] });
    const r = hb(e);
    expect(r.status, r.stderr).toBe(0);
    expect((queries(e)[0]!.match(/name: "mybot"\) \{ issues/g) || []).length).toBe(1);
    expect(r.items.some((i) => i.repo === OTHER)).toBe(true);
    expect(r.items.some((i) => i.repo === OWN)).toBe(true);
  });

  test("a fork: origin is the fork, so the fork is read and the upstream is not", () => {
    const w = world();
    w.repos["myfork/mybot"] = w.repos[OWN];
    w.search[`is:pr is:open author:@me repo:myfork/mybot`] = [];
    const e = bot(w, "git@github.com:myfork/mybot.git");
    const r = hb(e);
    expect(r.status, r.stderr).toBe(0);
    expect(queries(e)[0]).toContain('repository(owner: "myfork", name: "mybot")');
    expect(queries(e)[0]).not.toContain("upstream-org");
  });

  test("no origin, nothing else set: no failure, nothing printed, no call", () => {
    const e = bot(world(), null);
    const r = hb(e);
    expect(r.status).toBe(0);
    expect(r.stdout).toBe("");
    expect(queries(e)).toEqual([]);
    // with repos set it reads those and says nothing of the missing origin
    const e2 = bot(world(), "https://gitlab.example.invalid/myorg/mybot.git", { repos: [OTHER] });
    const r2 = hb(e2);
    expect(r2.status, r2.stderr).toBe(0);
    expect(r2.items.map((i) => i.repo)).toEqual([OTHER]);
  });

  test("own_repo false: the own repo is not read", () => {
    const e = bot(world(), "git@github.com:myorg/mybot.git", { own_repo: false, repos: [OTHER] });
    const r = hb(e);
    expect(r.status, r.stderr).toBe(0);
    expect(queries(e)[0]).not.toContain('name: "mybot"');
    expect(r.items.map((i) => i.repo)).toEqual([OTHER]);
  });

  test("on its own account: its own actions are dropped, a person's are kept, its PR merged by someone else is kept", () => {
    const e = bot(world(), "git@github.com:myorg/mybot.git");
    const r = hb(e);
    expect(r.status, r.stderr).toBe(0);
    const keys = r.items.map((i) => i.key);
    // opened and pushed by the bot; merged by the bot: not news
    expect(keys.some((k) => k.startsWith(`github:${OWN}#1@`))).toBe(false);
    expect(keys.some((k) => k.startsWith(`github:${OWN}#3@`))).toBe(false);
    // merged by a person: news, saying who
    const merged = r.items.find((i) => i.key.startsWith(`github:${OWN}#2@`));
    expect(merged).toMatchObject({ event: "update", state: "merged", from: "oper", mine: "bot" });
    expect(merged.text).toContain("merged by oper");
    // the bot's comment and review dropped; the person's comment kept, on the bot's PR
    expect(keys).not.toContain("github:comment:401");
    expect(keys).not.toContain("github:review:403");
    expect(r.items.find((i) => i.key === "github:comment:402")).toMatchObject({ from: "oper", mine: "bot" });
    // a review a person asked for is an item; one the bot asked for is not
    expect(r.items.find((i) => i.key === "github:review-request:RR404")).toMatchObject({ event: "review_requested", requested: "carol", from: "oper" });
    expect(keys).not.toContain("github:review-request:RR405");
    // a person's issue, whole
    expect(r.items.find((i) => i.key.startsWith(`github:${OWN}#5@`)).text).toContain("The digest is late.");
    // the default branch failing at its head
    expect(r.items.find((i) => i.key === `github:check-failed:${OWN}@main@${"f0".repeat(20)}`)).toMatchObject({ event: "check_failed", branch: "main", ci: "failed", checks: ["test"], from: "checks", url: "https://github.com/x/run/9" });
  });

  test("the default branch: passing is no item; checks false turns it off; only the own repo's", () => {
    const w = world();
    w.repos[OWN].head.rollup = "SUCCESS";
    const e = bot(w, "git@github.com:myorg/mybot.git");
    expect(hb(e).items.some((i) => i.event === "check_failed")).toBe(false);
    const off = bot(world(), "git@github.com:myorg/mybot.git", { checks: false });
    expect(hb(off).items.some((i) => i.event === "check_failed")).toBe(false);
    const other = bot(world(), null, { repos: [OTHER] });
    hb(other);
    expect(queries(other)[0]).not.toContain("defaultBranchRef");
  });

  test("a shared account (operator is the signed-in login): the operator's actions are kept; marked posts and the checkout's own branches are dropped", () => {
    const w = world();
    // signed in as the operator: what was the bot's login above is now the operator's
    w.viewer = "oper";
    const own = w.repos[OWN].items;
    own[0].author = person("oper"); // PR 1, from a branch this checkout holds at that commit
    own[2] = pr(3, { author: person("oper"), updatedAt: T(31), state: "MERGED", timeline: [ev("MergedEvent", 31, "oper")] });
    own[3].timeline = [comment(401, 20, "oper", "🧪 Rebased on the base branch."), comment(402, 21, "oper", "Please also update the notes.")];
    own.push(pr(6, { author: person("oper"), createdAt: T(6), updatedAt: T(7), headRefName: "oper-fix", headRefOid: "b6".repeat(20) }));
    const e = bot(w, "git@github.com:myorg/mybot.git", { operator: "oper" });
    git(e, "commit", "-q", "--allow-empty", "-m", "base");
    git(e, "branch", "kit-update");
    const tip = git(e, "rev-parse", "kit-update").stdout.trim();
    own[0].headRefOid = tip;
    e.setWorld(w);
    const r = hb(e);
    expect(r.status, r.stderr).toBe(0);
    const keys = r.items.map((i) => i.key);
    expect(keys.some((k) => k.startsWith(`github:${OWN}#1@`))).toBe(false); // the checkout's own branch, at its tip
    expect(keys.some((k) => k.startsWith(`github:${OWN}#6@`))).toBe(true); // a branch it does not hold
    expect(keys.some((k) => k.startsWith(`github:${OWN}#3@`))).toBe(true); // the operator's merge
    expect(keys).not.toContain("github:comment:401"); // marked: the bot's
    expect(r.items.find((i) => i.key === "github:comment:402")).toMatchObject({ from: "oper", operator: true });
  });

  test("a shared account by 35-github-notifications installed with no operator", () => {
    const w = world();
    w.viewer = "alice";
    const e = bot(w, "git@github.com:myorg/mybot.git");
    mkdirSync(join(e.root, "opsbot.d/heartbeat.d"), { recursive: true });
    writeFileSync(join(e.root, "opsbot.d/heartbeat.d/35-github-notifications"), "#!/bin/sh\n");
    const r = hb(e);
    // alice's issue is kept: her account is not taken for the bot's
    expect(r.items.some((i) => i.key.startsWith(`github:${OWN}#5@`))).toBe(true);
  });
});

describe("wake.d/50-github and install: the own repository", () => {
  test("the start pack lists the own repo's open work with no settings", () => {
    const w = world();
    w.search[`is:open repo:${OWN}`] = [`${OWN}#4`, `${OWN}#5`];
    const e = bot(w, "git@github.com:myorg/mybot.git");
    const r = e.run(WAKE);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain(`open pull requests and issues in ${OWN}`);
    expect(r.stdout).toMatch(/myorg\/mybot PR#4 .* own repo/);
  });

  test("install with zero settings: the pieces, the own repository named, opsbot.json untouched", () => {
    const e = bot(world(), "https://github.com/myorg/mybot");
    const before = readFileSync(join(e.root, "opsbot.json"), "utf8");
    const r = e.run(CLI, {}, ["install"]);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain(`The bot's own repository is ${OWN} (from origin)`);
    expect(r.stdout).toContain("wrote        opsbot.d/heartbeat.d/20-github");
    expect(r.stdout).toContain("wrote        opsbot.d/monitor.d/30-github-activity");
    expect(r.stdout).toContain("wrote        opsbot.d/wake.d/50-github");
    expect(readFileSync(join(e.root, "opsbot.json"), "utf8")).toBe(before);
    // and the installed input runs with those zero settings
    const run = e.run(join(e.root, "opsbot.d/heartbeat.d/20-github"), { OPSBOT_SINCE: SINCE });
    expect(run.status, run.stderr).toBe(0);
    expect(run.items.length).toBeGreaterThan(0);
  });

  test("status on a shared account says so", () => {
    const e = bot({ viewer: "oper", repos: { [OWN]: { items: [] } } }, "git@github.com:myorg/mybot.git", { operator: "oper" });
    const r = e.run(CLI, {}, ["status"]);
    expect(r.stdout).toMatch(/ok +account +shared with the operator \(oper\)/);
    expect(r.stdout).toMatch(/ok +own-repo +myorg\/mybot \(from origin\)/);
  });
});
