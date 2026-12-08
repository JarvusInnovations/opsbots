/**
 * `repo_sync: sync` (specs/skills/opsbot-core.md, The checkout and its remote): the bot's own
 * commits on its program branch reach origin, rebased onto origin when both moved and every one
 * stays under `repo_sync_paths`; anything else changes nothing and is one item. Real repos: a bare
 * remote, the bot's checkout, and a person's clone.
 */
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BASE_SETTINGS, cli, git, makeBot, writeStream, type Bot } from "./helpers";
import { syncPaths, sheetRoot } from "../src/opsbot-core/sync";
import { withDefaults } from "../src/opsbot-core/settings";

setDefaultTimeout(120_000);

const T = "2026-03-02T15:00:00Z";
const T2 = "2026-03-02T15:20:00Z";
const T3 = "2026-03-02T15:40:00Z";
let bots: Bot[] = [];
afterEach(() => {
  for (const b of bots) b.cleanup();
  bots = [];
});

const WORK_SHEET = "[gitsheet]\nroot = 'records/work'\npath = '${{ id }}'\n";

/** A bot with `repo_sync: sync`, a `work` sheet a recall names, a remote, and a person's clone. */
function synced(settings: Record<string, unknown> = {}): { b: Bot; person: string; remote: string } {
  const b = makeBot({
    settings: {
      ...BASE_SETTINGS,
      repo_sync: "sync",
      record: { recall: [{ sheet: "work", filter: "status=open", at: "cold-start", title: "In progress" }] },
      ...settings,
    },
    commit: false,
  });
  bots.push(b);
  mkdirSync(join(b.root, ".gitsheets"), { recursive: true });
  writeFileSync(join(b.root, ".gitsheets", "work.toml"), WORK_SHEET);
  git(b.root, "add", "-A");
  git(b.root, "commit", "-q", "-m", "init");
  const remote = join(b.home, "remote.git");
  git(b.home, "init", "-q", "--bare", remote);
  git(b.root, "remote", "add", "origin", remote);
  git(b.root, "push", "-q", "-u", "origin", "main");
  const person = join(b.home, "person");
  git(b.home, "clone", "-q", "-b", "main", remote, person);
  for (const [k, v] of [["user.name", "P"], ["user.email", "p@example.invalid"], ["commit.gpgsign", "false"]]) git(person, "config", k!, v!);
  return { b, person, remote };
}

function commitFile(root: string, file: string, text: string, msg = `write ${file}`): string {
  mkdirSync(join(root, file, ".."), { recursive: true });
  writeFileSync(join(root, file), text);
  git(root, "add", file);
  git(root, "commit", "-q", "-m", msg);
  return git(root, "rev-parse", "HEAD").trim();
}

const push = (person: string, file: string, text: string) => {
  git(person, "pull", "-q", "--rebase", "origin", "main");
  const h = commitFile(person, file, text, `a person's ${file}`);
  git(person, "push", "-q", "origin", "main");
  return h;
};
const head = (root: string) => git(root, "rev-parse", "HEAD").trim();
const originHead = (remote: string) => git(remote, "rev-parse", "main").trim();
const record = (b: Bot, id: string) => commitFile(b.root, `records/work/${id}.toml`, `title = "${id}"\nstatus = "open"\n`, `work: ${id}`);
const rebasing = (b: Bot) => existsSync(join(b.root, ".git", "rebase-merge")) || existsSync(join(b.root, ".git", "rebase-apply"));

describe("repo_sync: sync", () => {
  test("ahead only: the bot's record commit is pushed by a quiet cycle begin", () => {
    const { b, remote } = synced();
    const mine = record(b, "a");
    const r = cli(b, ["cycle", "begin"], { now: T });
    expect(r.code).toBe(0);
    expect(r.out).toContain("records pushed");
    expect(originHead(remote)).toBe(mine);
  });

  test("behind only: fast-forwarded as pull does, and nothing is said about records", () => {
    const { b, person } = synced();
    const theirs = push(person, "notes.md", "a note\n");
    const r = cli(b, ["cycle", "begin"], { now: T });
    expect(r.code).toBe(0);
    expect(head(b.root)).toBe(theirs);
    expect(r.out).not.toContain("records pushed");
    expect(r.out).not.toContain("records not pushed");
    expect(r.out).not.toContain("repo-sync");
  });

  test("diverged and clean, every commit under the derived allowlist: rebased onto origin and pushed by a quiet cycle", () => {
    const { b, person, remote } = synced();
    record(b, "a");
    record(b, "b");
    const theirs = push(person, "notes.md", "a note\n");
    const r = cli(b, ["cycle", "begin"], { now: T });
    expect(r.code).toBe(0);
    expect(r.out).toContain("records pushed");
    // origin's commit is under the bot's two, which kept their content and order
    expect(originHead(remote)).toBe(head(b.root));
    expect(git(b.root, "log", "--format=%s", "-3").trim().split("\n")).toEqual(["work: b", "work: a", "a person's notes.md"]);
    expect(git(b.root, "rev-parse", "HEAD~2").trim()).toBe(theirs);
    expect(readFileSync(join(b.root, "notes.md"), "utf8")).toBe("a note\n");
    expect(git(b.root, "status", "--porcelain", "--untracked-files=no").trim()).toBe("");
  });

  test("diverged with a commit outside the allowlist: nothing changes, one item, said again only when origin moves", () => {
    const { b, person, remote } = synced();
    record(b, "a");
    const mine = commitFile(b.root, "rules.md", "a rule the bot should not push\n", "edit the rule card");
    const theirs = push(person, "notes.md", "x\n");
    const r = cli(b, ["cycle", "begin"], { now: T });
    expect(r.code).toBe(10);
    expect(r.out).toContain(`repo-sync:${theirs}`);
    expect(r.out).toContain("changes rules.md, outside repo_sync_paths (memory, records/work)");
    expect(r.out).toContain("records not pushed:");
    expect(head(b.root)).toBe(mine);
    expect(originHead(remote)).toBe(theirs);
    expect(cli(b, ["cycle", "end", "--records", "0"], { now: "2026-03-02T15:01:00Z" }).code).toBe(0);
    // the same origin head: no item again, and the line still says why
    const quiet = cli(b, ["cycle", "begin"], { now: T2 });
    expect(quiet.code).toBe(0);
    expect(quiet.out).toContain("records not pushed:");
    expect(head(b.root)).toBe(mine);
    const next = push(person, "more.md", "y\n");
    const again = cli(b, ["cycle", "begin"], { now: T3 });
    expect(again.code).toBe(10);
    expect(again.out).toContain(`repo-sync:${next}`);
  });

  test("an explicit repo_sync_paths replaces the default", () => {
    const { b, person, remote } = synced({ repo_sync_paths: ["notes/bot"] });
    commitFile(b.root, "notes/bot/a.md", "mine\n");
    push(person, "notes.md", "x\n");
    const r = cli(b, ["cycle", "begin"], { now: T });
    expect(r.code).toBe(0);
    expect(r.out).toContain("records pushed");
    expect(originHead(remote)).toBe(head(b.root));
    // a record under the default's sheet root is now outside
    record(b, "c");
    const theirs = push(person, "more.md", "y\n");
    const r2 = cli(b, ["cycle", "begin"], { now: T2 });
    expect(r2.code).toBe(10);
    expect(r2.out).toContain("outside repo_sync_paths (notes/bot)");
    expect(originHead(remote)).toBe(theirs);
  });

  test("a rebase that conflicts is aborted: the checkout stays as it was, one item", () => {
    const { b, person, remote } = synced({ repo_sync_paths: ["notes"] });
    const mine = commitFile(b.root, "notes/a.md", "mine\n");
    const theirs = push(person, "notes/a.md", "theirs\n");
    const r = cli(b, ["cycle", "begin"], { now: T });
    expect(r.code).toBe(10);
    expect(r.out).toContain(`repo-sync:${theirs}`);
    expect(r.out).toContain("stopped on a conflict in notes/a.md and was aborted");
    expect(head(b.root)).toBe(mine);
    expect(rebasing(b)).toBe(false);
    expect(readFileSync(join(b.root, "notes", "a.md"), "utf8")).toBe("mine\n");
    expect(git(b.root, "status", "--porcelain", "--untracked-files=no").trim()).toBe("");
    expect(originHead(remote)).toBe(theirs);
  });

  test("a dirty tree is never rebased: one item, the edit kept", () => {
    const { b, person, remote } = synced();
    const mine = record(b, "a");
    writeFileSync(join(b.root, "rules.md"), "an edit not committed\n");
    const theirs = push(person, "notes.md", "x\n");
    const r = cli(b, ["cycle", "begin"], { now: T });
    expect(r.code).toBe(10);
    expect(r.out).toContain("uncommitted changes (rules.md)");
    expect(r.out).toContain("records not pushed:");
    expect(head(b.root)).toBe(mine);
    expect(readFileSync(join(b.root, "rules.md"), "utf8")).toBe("an edit not committed\n");
    expect(originHead(remote)).toBe(theirs);
  });

  test("cycle end pushes what the bot committed during the cycle, rebased when origin moved", () => {
    const { b, person, remote } = synced();
    writeStream(b, [{ key: "chat:c:1", at: "2026-03-02T14:59:00Z", conv: "c", kind: "group", from: "p", text: "hi" }]);
    expect(cli(b, ["cycle", "begin"], { now: T }).code).toBe(10);
    record(b, "during");
    push(person, "notes.md", "x\n");
    const e = cli(b, ["cycle", "end", "--records", "1"], { now: "2026-03-02T15:05:00Z" });
    expect(e.code).toBe(0);
    expect(e.out).toContain("records pushed");
    expect(originHead(remote)).toBe(head(b.root));
    expect(git(b.root, "log", "-1", "--format=%s").trim()).toBe("work: during");
    // nothing to push: nothing said
    writeStream(b, [{ key: "chat:c:2", at: "2026-03-02T15:19:00Z", conv: "c", kind: "group", from: "p", text: "hi" }]);
    expect(cli(b, ["cycle", "begin"], { now: T2 }).code).toBe(10);
    const e2 = cli(b, ["cycle", "end", "--records", "0"], { now: "2026-03-02T15:21:00Z" });
    expect(e2.out).not.toContain("records pushed");
    expect(e2.out).not.toContain("records not pushed");
  });

  test("pull is unchanged: a diverged checkout is an item and nothing is pushed", () => {
    const { b, person, remote } = synced({ repo_sync: "pull" });
    const mine = record(b, "a");
    const theirs = push(person, "notes.md", "x\n");
    const r = cli(b, ["cycle", "begin"], { now: T });
    expect(r.code).toBe(10);
    expect(r.out).toContain("diverged");
    expect(r.out).not.toContain("records pushed");
    expect(head(b.root)).toBe(mine);
    expect(originHead(remote)).toBe(theirs);
  });
});

describe("the allowlist", () => {
  test("derived from memory.dir and the roots of the recalled sheets at HEAD; a root-less sheet adds nothing", () => {
    const { b } = synced({ memory: { dir: "notes/memory" } });
    mkdirSync(join(b.root, ".gitsheets"), { recursive: true });
    writeFileSync(join(b.root, ".gitsheets", "promises.toml"), "[gitsheet]\npath = '${{ id }}'\n");
    git(b.root, "add", "-A");
    git(b.root, "commit", "-q", "-m", "a sheet with no root");
    const raw = JSON.parse(readFileSync(join(b.root, "opsbot.json"), "utf8"));
    raw.record.recall.push({ sheet: "promises", filter: "status=open", at: "cycle-end", title: "Due" });
    expect(syncPaths(b.root, withDefaults(raw, b.root))).toEqual(["notes/memory", "records/work"]);
    expect(syncPaths(b.root, withDefaults({ ...raw, memory: false }, b.root))).toEqual(["records/work"]);
    expect(syncPaths(b.root, withDefaults({ ...raw, repo_sync_paths: ["a/", "./b"] }, b.root))).toEqual(["a", "b"]);
    expect(sheetRoot('[gitsheet]\nroot = "x/y"\n[gitsheet.schema]\nroot = "no"\n')).toBe("x/y");
    expect(sheetRoot("[other]\nroot = 'z'\n")).toBeNull();
  });

  test("settings validate accepts sync and a list of prefixes, and refuses a bad value", () => {
    const { b } = synced();
    expect(cli(b, ["settings", "validate"]).code).toBe(0);
    const raw = JSON.parse(readFileSync(join(b.root, "opsbot.json"), "utf8"));
    writeFileSync(join(b.root, "opsbot.json"), JSON.stringify({ ...raw, repo_sync: "push" }));
    const bad = cli(b, ["settings", "validate"]);
    expect(bad.code).toBe(1);
    expect(bad.out).toContain("repo_sync must be pull, sync or never");
    writeFileSync(join(b.root, "opsbot.json"), JSON.stringify({ ...raw, repo_sync_paths: ["../x", "."] }));
    const paths = cli(b, ["settings", "validate"]);
    expect(paths.code).toBe(1);
    expect(paths.out).toContain("repo_sync_paths[0]");
    expect(paths.out).toContain("repo_sync_paths[1]");
  });
});
