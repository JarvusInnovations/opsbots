/**
 * opsbot-github's watcher, monitor.d/30-github-activity, against a stand-in GitHub REST API (a
 * local HTTP server started here, named to the watcher by GITHUB_API_URL) and a stand-in core that
 * logs each `wake backstop`. What is there at start wakes nothing; an unchanged list is asked with
 * its ETag and answers 304; a person's comment, review comment, review, merge and new issue each
 * wake within a poll; a bot, a skipped or ignored login and a marked body do not; a burst is one
 * line per debounce window; a 5xx, a rate limit, a refused token and a dead network are logged once
 * and survived; the token is never printed. Every name is invented.
 */
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

setDefaultTimeout(60000);

const SCRIPT = resolve(import.meta.dir, "..", "skills", "opsbot-github", "templates", "monitor.d", "30-github-activity");
const NODE = spawnSync("node", ["-p", "process.execPath"], { encoding: "utf8" }).stdout.trim();
const TICK = 150;
const TOKEN = "ghs_STUBTOKEN0123456789secret";
const R = "example-org/app";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async <T>(f: () => T, ms = 6000): Promise<T> => { const end = Date.now() + ms; while (Date.now() < end) { const v = f(); if (v) return v; await sleep(20); } return f(); };
const user = (login: string, type = "User") => ({ login, type });

interface Stub {
  url: string;
  lists: { comments: any[]; reviewComments: any[]; events: any[]; issues: any[]; reviews: Record<string, any[]>; pulls: Record<string, any>; login: string | null };
  stats: { ok: number; notModified: number; unconditional: number; auths: Set<string> };
  /** Fail the next `n` requests; with `from`, starting at the first request for that path. */
  fail(n: number, status?: number, headers?: Record<string, string>, from?: string): void;
  close(): Promise<void>;
}
let cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => { for (const c of cleanups.reverse()) await c(); cleanups = []; });

function startGitHub(): Promise<Stub> {
  const lists = { comments: [] as any[], reviewComments: [] as any[], events: [] as any[], issues: [] as any[], reviews: {} as Record<string, any[]>, pulls: {} as Record<string, any>, login: null as string | null };
  const stats = { ok: 0, notModified: 0, unconditional: 0, auths: new Set<string>() };
  let failNext = 0;
  let failWith: { status: number; headers?: Record<string, string> } = { status: 500 };
  let failFrom: string | null = null;
  const server: Server = createServer((req, res) => {
    stats.auths.add(String(req.headers.authorization));
    if (failFrom !== null && String(req.url).split("?")[0] === failFrom) failFrom = null;
    if (failNext > 0 && failFrom === null) {
      failNext--;
      res.writeHead(failWith.status, failWith.headers || {});
      return res.end(JSON.stringify({ message: "stub failure" }));
    }
    const p = String(req.url).split("?")[0] ?? "";
    let body: any;
    if (p === `/repos/${R}/issues/comments`) body = lists.comments;
    else if (p === `/repos/${R}/pulls/comments`) body = lists.reviewComments;
    else if (p === `/repos/${R}/issues/events`) body = lists.events;
    else if (p === `/repos/${R}/issues`) body = lists.issues;
    else if (/^\/repos\/example-org\/app\/pulls\/\d+\/reviews$/.test(p)) body = lists.reviews[p.split("/")[5]!] || [];
    else if (/^\/repos\/example-org\/app\/pulls\/\d+$/.test(p) && lists.pulls[p.split("/")[5]!]) body = lists.pulls[p.split("/")[5]!];
    else if (p === "/user" && lists.login) body = { login: lists.login };
    else { res.writeHead(404); return res.end("{}"); }
    const text = JSON.stringify(body);
    const etag = `"${createHash("sha1").update(text).digest("hex")}"`;
    if (req.headers["if-none-match"] === etag) { stats.notModified++; res.writeHead(304, { etag }); return res.end(); }
    if (!req.headers["if-none-match"] && !p.endsWith("/reviews")) stats.unconditional++;
    stats.ok++;
    res.writeHead(200, { "content-type": "application/json", etag, "x-ratelimit-remaining": "4900", "x-ratelimit-reset": String(Math.floor(Date.now() / 1000) + 3600) });
    res.end(text);
  });
  return new Promise((ok) => server.listen(0, "127.0.0.1", () => {
    let closed = false;
    const close = () => new Promise<void>((r) => { if (closed) return r(); closed = true; server.closeAllConnections(); server.close(() => r()); });
    cleanups.push(close);
    ok({
      url: `http://127.0.0.1:${(server.address() as any).port}`, lists, stats,
      fail(n, status = 500, headers, from) { failNext = n; failWith = { status, headers }; failFrom = from ?? null; },
      close,
    });
  }));
}

function startMonitor(gh: Stub, { debounce = 0, github = null as any, origin = null as string | null } = {}) {
  const tmp = mkdtempSync(join(tmpdir(), "ghmon-"));
  if (origin) {
    spawnSync("git", ["init", "-q", "-b", "main", tmp]);
    spawnSync("git", ["-C", tmp, "remote", "add", "origin", origin]);
  }
  const wake = join(tmp, "cache", "github-wake.jsonl");
  const calls = join(tmp, "core.log");
  const core = join(tmp, "opsbot-core");
  writeFileSync(core, `#!/usr/bin/env bash\necho "$*" >> ${JSON.stringify(calls)}\necho "backstop: woken by monitor"\n`);
  chmodSync(core, 0o755);
  const bin = join(tmp, "bin");
  mkdirSync(bin);
  const tokenCalls = join(tmp, "token.log");
  writeFileSync(join(bin, "gh"), `#!/usr/bin/env bash\n[ "$1 $2" = "auth token" ] || exit 1\necho x >> ${JSON.stringify(tokenCalls)}\necho ${TOKEN}\n`);
  chmodSync(join(bin, "gh"), 0o755);
  const cfg = join(tmp, "opsbot.json");
  writeFileSync(cfg, JSON.stringify({ name: "testbot", mark: "🧪", streams: { github: github ? { wake_file: wake, debounce_seconds: debounce, ...github } : {
    repos: [R], skip_authors: ["ci-person"], ignore_actors: ["^renovate-"], automated_prefixes: ["🧪", "## Changelog"], wake_file: wake, debounce_seconds: debounce,
  } } }));
  const env: Record<string, string> = { PATH: `${bin}:${dirname(NODE)}:${process.env.PATH}`, HOME: tmp, OPSBOT_ROOT: tmp, OPSBOT_CONFIG: cfg, OPSBOT_CORE: core, OPSBOT_GH_TICK_MS: String(TICK), GITHUB_API_URL: gh.url };
  const out: string[] = [];
  const child: ChildProcess = spawn(SCRIPT, [], { env, stdio: ["ignore", "pipe", "pipe"] });
  child.stdout!.on("data", (d) => out.push(String(d)));
  child.stderr!.on("data", (d) => out.push(String(d)));
  const lines = (): any[] => (existsSync(wake) ? readFileSync(wake, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
  const m = {
    wake, child, lines,
    keys: () => lines().flatMap((l) => l.events.map((e: any) => e.key)),
    log: () => out.join(""),
    coreCalls: () => (existsSync(calls) ? readFileSync(calls, "utf8") : ""),
    tokenReads: () => (existsSync(tokenCalls) ? readFileSync(tokenCalls, "utf8").trim().split("\n").length : 0),
  };
  cleanups.push(async () => { child.kill("SIGTERM"); await sleep(50); rmSync(tmp, { recursive: true, force: true }); });
  return m;
}

const later = (s = 60) => new Date(Date.now() + s * 1000).toISOString();
const comment = (id: number, login: string, body = "a person writes", type = "User") =>
  ({ id, user: user(login, type), body, created_at: later(), issue_url: `https://api.github.com/repos/${R}/issues/7` });

describe("monitor.d/30-github-activity", () => {
  test("a person wakes the loop within a poll; unchanged lists cost 304s; bots, skipped, ignored and marked do not wake", async () => {
    const gh = await startGitHub();
    gh.lists.comments.push(comment(100, "alice", "there before start"));
    gh.lists.issues.push({ number: 7, user: user("alice"), body: "x", updated_at: "2026-11-01T00:00:00Z" });
    gh.lists.issues.push({ number: 8, user: user("bob"), body: "x", updated_at: "2026-11-01T00:00:00Z", pull_request: {} });
    gh.lists.events.push({ id: 500, event: "merged", actor: user("bob"), issue: { number: 6 } });
    const m = startMonitor(gh);
    expect(await until(() => m.log().includes("primed"))).toBe(true);
    expect(statSync(m.wake).mode & 0o777).toBe(0o600);
    await sleep(4 * TICK);
    expect(m.lines()).toEqual([]); // what was there at start wakes nothing
    expect(gh.stats.unconditional).toBe(4); // each list asked once without an ETag, then always with one
    expect(gh.stats.notModified).toBeGreaterThanOrEqual(8);
    const okBefore = gh.stats.ok;
    await sleep(4 * TICK);
    expect(gh.stats.ok).toBe(okBefore); // an idle poll costs no 200s

    gh.lists.comments.unshift(comment(101, "preview[bot]", "preview", "Bot"), comment(102, "ci-person"), comment(103, "renovate-runner"), comment(104, "op-login", "🧪 from the bot"), comment(106, "op-login", "## Changelog\n- x"));
    gh.lists.events.unshift({ id: 501, event: "labeled", actor: user("alice"), issue: { number: 7 } }, { id: 502, event: "closed", actor: user("helper[bot]", "Bot"), issue: { number: 9 } });
    await sleep(5 * TICK);
    expect(m.lines()).toEqual([]);

    const t0 = Date.now();
    gh.lists.comments.unshift(comment(107, "op-login", "6 and 7 both sound good to me"));
    expect(await until(() => m.lines().length === 1), `${JSON.stringify(m.lines())} ${m.log()}`).toBe(true);
    const took = Date.now() - t0;
    expect(m.lines()[0].events).toEqual([{ key: "github:comment:107", kind: "comment", n: 7, who: "op-login", repo: R }]);
    expect(took).toBeLessThanOrEqual(2 * TICK + 300);
    expect(await until(() => m.coreCalls())).toMatch(/^wake backstop --key github:comment:107 --at \S+ --grace 20 --reason github activity$/m);
    expect(readFileSync(m.wake, "utf8")).not.toContain("6 and 7");

    gh.lists.reviewComments.unshift({ id: 900, user: user("carol"), body: "too broad", created_at: later(), pull_request_url: `https://api.github.com/repos/${R}/pulls/8`, path: "a.tf", line: 3 });
    expect(await until(() => m.keys().includes("github:review-comment:900"))).toBe(true);
    gh.lists.reviews["8"] = [{ id: 7001, user: user("carol"), state: "CHANGES_REQUESTED", body: "two blockers", submitted_at: later() },
      { id: 7002, user: user("op-login"), state: "COMMENTED", body: "🧪 review pass", submitted_at: later() }];
    gh.lists.issues[1] = { ...gh.lists.issues[1], updated_at: later() };
    expect(await until(() => m.keys().includes("github:review:7001"))).toBe(true);
    expect(m.keys()).not.toContain("github:review:7002");
    expect(m.lines().flatMap((l) => l.events).find((e: any) => e.key === "github:review:7001").kind).toBe("review changes requested");
    const upd = later(5);
    gh.lists.events.unshift({ id: 503, event: "merged", actor: user("dana"), issue: { number: 8, updated_at: upd } });
    gh.lists.issues.unshift({ number: 10, user: user("erin"), body: "new issue", updated_at: upd }, { number: 11, user: user("op-login"), body: "🧪 filed by the bot", updated_at: upd });
    // the keys are the input's: a merge and an opening carry the item's update key
    expect(await until(() => m.keys().includes(`github:${R}#8@${upd}`) && m.keys().includes(`github:${R}#10@${upd}`))).toBe(true);
    await sleep(3 * TICK);
    expect(m.keys()).not.toContain(`github:${R}#11@${upd}`);
    expect(new Set(m.keys()).size).toBe(m.keys().length);
    expect(m.child.exitCode).toBe(null);
  });

  test("a burst is one wake per debounce window: the first at once, the rest in one more line", async () => {
    const gh = await startGitHub();
    const m = startMonitor(gh, { debounce: 1.2 });
    expect(await until(() => m.log().includes("primed"))).toBe(true);
    gh.lists.comments.unshift(comment(1, "alice"));
    expect(await until(() => m.lines().length === 1)).toBe(true);
    for (let i = 2; i <= 4; i++) { gh.lists.comments.unshift(comment(i, "bob")); await sleep(2 * TICK); }
    expect(m.lines().length).toBe(1);
    expect(await until(() => m.lines().length === 2, 3000)).toBe(true);
    expect(m.lines()[1].events.map((e: any) => e.key)).toEqual(["github:comment:2", "github:comment:3", "github:comment:4"]);
    await sleep(1500);
    expect(m.lines().length).toBe(2);
    gh.lists.comments.unshift(comment(5, "alice"), comment(6, "bob"));
    expect(await until(() => m.lines().length === 3)).toBe(true);
    expect(m.lines()[2].events.length).toBe(2);
  });

  test("a 5xx, a rate limit and a refused token are logged once, survived, and never print the token", async () => {
    const gh = await startGitHub();
    const m = startMonitor(gh);
    expect(await until(() => m.log().includes("primed"))).toBe(true);
    expect([...gh.stats.auths].every((a) => a === `Bearer ${TOKEN}`)).toBe(true);

    // The outage starts part way through a poll (at its second list), as a real one can: the
    // first failure names that list and every later one the first list, and it is still one
    // outage, logged once. Left to chance, this was where the test raced the poll.
    gh.fail(4, 502, {}, `/repos/${R}/pulls/comments`);
    // four failures back off 2, 4, 8 and 15 ticks (4.35 s) before reads work again; the default
    // 6 s left a loaded runner under 2 s of slack
    expect(await until(() => m.log().includes("reading GitHub again"), 15_000)).toBe(true);
    expect(m.log().split("HTTP 502").length - 1).toBe(1);

    // x-ratelimit-reset is whole seconds: a reset one second ahead can already be past when the
    // watcher reads it, which sends it to the ordinary backoff and polls within the 400 ms below.
    // Two seconds ahead is always a pause of more than one.
    gh.fail(1, 403, { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(Math.floor(Date.now() / 1000) + 2) });
    expect(await until(() => /rate limited/.test(m.log()))).toBe(true);
    const at = gh.stats.ok + gh.stats.notModified;
    await sleep(400);
    expect(gh.stats.ok + gh.stats.notModified).toBeLessThanOrEqual(at + 1);
    gh.lists.comments.unshift(comment(42, "alice"));
    expect(await until(() => m.keys().includes("github:comment:42"), 10_000)).toBe(true);

    const reads = m.tokenReads();
    gh.fail(2, 401);
    expect(await until(() => m.log().includes("HTTP 401"))).toBe(true);
    expect(await until(() => m.tokenReads() > reads)).toBe(true);
    gh.lists.comments.unshift(comment(43, "bob"));
    expect(await until(() => m.keys().includes("github:comment:43"))).toBe(true);

    expect(m.child.exitCode).toBe(null);
    expect(m.log()).not.toContain("STUBTOKEN");
    expect(readFileSync(m.wake, "utf8")).not.toContain("STUBTOKEN");
  });

  test("a network error is survived, logged once, and backs off", async () => {
    const gh = await startGitHub();
    const m = startMonitor(gh);
    expect(await until(() => m.log().includes("primed"))).toBe(true);
    await gh.close();
    expect(await until(() => m.log().includes("cannot read GitHub"))).toBe(true);
    await sleep(6 * TICK);
    expect(m.log().split("cannot read GitHub").length - 1).toBe(1);
    expect(m.child.exitCode).toBe(null);
  });

  test("nothing to poll (no origin, no repos): it says so once and waits, polling nothing, without exiting", async () => {
    const gh = await startGitHub();
    const m = startMonitor(gh, { github: { org: "example-org" } });
    expect(await until(() => m.log().includes("nothing to poll: origin names no GitHub repository"))).toBe(true);
    await sleep(4 * TICK);
    expect(m.child.exitCode).toBeNull();
    expect(gh.stats.ok + gh.stats.notModified).toBe(0);
  });

  test("the own repo from origin, with no settings: polled; the bot's own login wakes nothing; its PR merged by someone else wakes it", async () => {
    const gh = await startGitHub();
    gh.lists.login = "testbot-gh";
    gh.lists.issues.push({ number: 7, user: user("alice"), body: "x", updated_at: "2026-11-01T00:00:00Z" });
    const m = startMonitor(gh, { github: {}, origin: `git@github.com:${R}.git` });
    expect(await until(() => m.log().includes("primed"))).toBe(true);
    expect(m.log()).toContain(`for people on ${R}`);
    expect(m.log()).toContain("signed in as testbot-gh: the bot's own account");
    // the bot opens a PR, comments, and merges its own PR: nothing wakes
    gh.lists.issues.unshift({ number: 20, user: user("testbot-gh"), body: "kit update", updated_at: later(), pull_request: {} });
    gh.lists.comments.unshift(comment(300, "testbot-gh", "Rebased."));
    gh.lists.events.unshift({ id: 600, event: "merged", actor: user("testbot-gh"), issue: { number: 19, updated_at: later() } });
    await sleep(5 * TICK);
    expect(m.lines()).toEqual([]);
    // a person merges the bot's PR 20 and comments on it: both wake
    gh.lists.events.unshift({ id: 601, event: "merged", actor: user("oper"), issue: { number: 20, updated_at: later(61) } });
    gh.lists.comments.unshift(comment(301, "oper", "Merged, thanks."));
    expect(await until(() => m.keys().includes("github:comment:301"))).toBe(true);
    expect(m.lines().flatMap((l) => l.events).map((e: any) => `${e.kind} ${e.who}`).sort()).toEqual(["comment oper", "merged oper"]);
  });

  test("a shared account: a PR opened from the checkout's own branch wakes nothing; the operator's own PR does", async () => {
    const gh = await startGitHub();
    gh.lists.login = "oper";
    const m = startMonitor(gh, { github: { operator: "oper" }, origin: `https://github.com/${R}` });
    expect(await until(() => m.log().includes("primed"))).toBe(true);
    expect(m.log()).toContain("signed in as oper: a shared account");
    // the checkout's own branch, at a commit it has
    const root = dirname(dirname(m.wake));
    spawnSync("git", ["-C", root, "-c", "user.name=T", "-c", "user.email=t@example.invalid", "commit", "-q", "--allow-empty", "-m", "x"]);
    spawnSync("git", ["-C", root, "branch", "kit-update"]);
    const tip = spawnSync("git", ["-C", root, "rev-parse", "kit-update"], { encoding: "utf8" }).stdout.trim();
    gh.lists.pulls["21"] = { number: 21, head: { ref: "kit-update", sha: tip } };
    gh.lists.issues.unshift({ number: 21, user: user("oper"), body: "kit update", updated_at: later(), pull_request: {} });
    await sleep(5 * TICK);
    expect(m.lines()).toEqual([]);
    gh.lists.pulls["22"] = { number: 22, head: { ref: "oper-fix", sha: "c".repeat(40) } };
    gh.lists.issues.unshift({ number: 22, user: user("oper"), body: "a fix", updated_at: later(), pull_request: {} });
    expect(await until(() => m.lines().length > 0)).toBe(true);
    expect(m.lines()[0].events.map((e: any) => `${e.kind} ${e.n}`)).toEqual(["pr-opened 22"]);
  });
});
