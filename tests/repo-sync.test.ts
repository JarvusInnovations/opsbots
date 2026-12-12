/**
 * `repo_sync: sync` (specs/skills/opsbot-core.md, The checkout and its remote): the bot's own
 * commits on its program branch reach origin, rebased onto origin when both moved and every one
 * stays under `repo_sync_paths`; anything else changes nothing and is one item. Real repos: a bare
 * remote, the bot's checkout, and a person's clone.
 */
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BASE_SETTINGS, cli, git, makeBot, realBin, writeStream, type Bot } from "./helpers";
import { resetStaleSheetPaths, sheetRoots, staleSheetPaths, syncPaths, sheetRoot } from "../src/opsbot-core/sync";
import { listWorktrees } from "../src/opsbot-core/worktrees";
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
function synced(settings: Record<string, unknown> = {}, sheet = WORK_SHEET): { b: Bot; person: string; remote: string } {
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
  writeFileSync(join(b.root, ".gitsheets", "work.toml"), sheet);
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
  git(root, "add", "-f", file);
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

  test("a commit of the bot's own under bin/ is never pushed: one item keyed by the commit, the rest held", () => {
    const { b, remote } = synced();
    const before = originHead(remote);
    const tool = commitFile(b.root, "bin/new-tool", "#!/bin/sh\n", "a new tool");
    record(b, "after");
    const r = cli(b, ["cycle", "begin"], { now: T });
    expect(r.code).toBe(10);
    expect(r.out).toContain(`repo-sync:guarded:${tool}`);
    expect(r.out).toContain("changes bin/new-tool, a path a person merges");
    expect(r.out).toContain("records not pushed:");
    expect(originHead(remote)).toBe(before);
    expect(cli(b, ["cycle", "end", "--records", "0"], { now: "2026-03-02T15:01:00Z" }).code).toBe(0);
    // said once: the same commit is no item again
    const quiet = cli(b, ["cycle", "begin"], { now: T2 });
    expect(quiet.code).toBe(0);
    expect(quiet.out).toContain("records not pushed:");
    expect(originHead(remote)).toBe(before);
  });

  for (const path of [".github/workflows/ci.yml", ".claude/settings.json", "app/.claude/settings.local.json"]) {
    test(`a commit of the bot's own changing ${path} is held, diverged or not`, () => {
      const { b, person, remote } = synced({ repo_sync_paths: ["records/work", ".claude/skills"] });
      const mine = commitFile(b.root, path, "{}\n");
      const theirs = push(person, "notes.md", "x\n");
      const r = cli(b, ["cycle", "begin"], { now: T });
      expect(r.code).toBe(10);
      expect(r.out).toContain(`repo-sync:guarded:${mine}`);
      expect(head(b.root)).toBe(mine);
      expect(originHead(remote)).toBe(theirs);
    });
  }

  test(".claude/CLAUDE.md and .claude/skills are the bot's own: listed in repo_sync_paths, rebased and pushed", () => {
    const { b, person, remote } = synced({ repo_sync_paths: ["records/work", ".claude/CLAUDE.md", ".claude/skills"] });
    commitFile(b.root, ".claude/CLAUDE.md", "# the bot\n", "a better CLAUDE.md");
    commitFile(b.root, ".claude/skills/x/SKILL.md", "a better skill\n", "a better skill");
    push(person, "notes.md", "x\n");
    const r = cli(b, ["cycle", "begin"], { now: T });
    expect(r.code).toBe(0);
    expect(r.out).toContain("records pushed");
    expect(originHead(remote)).toBe(head(b.root));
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
    writeFileSync(join(b.root, "opsbot.json"), JSON.stringify({ ...raw, repo_sync: "fetch" }));
    const bad = cli(b, ["settings", "validate"]);
    expect(bad.code).toBe(1);
    expect(bad.out).toContain("repo_sync must be pull, sync, push or never");
    writeFileSync(join(b.root, "opsbot.json"), JSON.stringify({ ...raw, repo_sync_paths: ["../x", "."] }));
    const paths = cli(b, ["settings", "validate"]);
    expect(paths.code).toBe(1);
    expect(paths.out).toContain("repo_sync_paths[0]");
    expect(paths.out).toContain("repo_sync_paths[1]");
    // the bot's own corners of .claude/ are fine; a path a person merges is not
    writeFileSync(join(b.root, "opsbot.json"), JSON.stringify({ ...raw, repo_sync_paths: [".claude/CLAUDE.md", ".claude/skills"] }));
    expect(cli(b, ["settings", "validate"]).code).toBe(0);
    writeFileSync(join(b.root, "opsbot.json"), JSON.stringify({ ...raw, repo_sync_paths: [".claude", "bin", ".github/workflows", ".claude/settings.json", ".claude/settings.local.json"] }));
    const guarded = cli(b, ["settings", "validate"]);
    expect(guarded.code).toBe(1);
    for (let i = 0; i < 5; i++) expect(guarded.out).toContain(`repo_sync_paths[${i}]`);
    expect(guarded.out).toContain("which a person merges");
  });
});

// ------------------------------------------------------------------ gitsheets' stale index

const GS = realBin("gitsheets-axi");
/** The real gitsheets-axi, run in the bot's checkout: it commits through plumbing and leaves the
 * index and working tree behind HEAD. */
const gs = (b: Bot, ...args: string[]) => {
  const r = spawnSync(GS ?? "gitsheets-axi", args, { cwd: b.root, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`gitsheets-axi ${args.join(" ")}: ${r.stdout}${r.stderr}`);
};
/** A bucketed sheet: a status change moves the record's file. */
const BUCKETED = "[gitsheet]\nroot = 'records/work'\npath = '${{ status }}/${{ id }}'\n";
const status = (root: string) => git(root, "status", "--porcelain", "--untracked-files=all").trim();
const at = (b: Bot, p: string) => existsSync(join(b.root, p));

/** A bot whose sheet already holds record `a` (open), pushed, with a clean tree. */
function withRecord(settings: Record<string, unknown> = {}) {
  const s = synced(settings, BUCKETED);
  gs(s.b, "upsert", "work", "--data", JSON.stringify({ id: "a", status: "open", title: "first" }));
  git(s.b.root, "reset", "-q", "--hard");
  git(s.b.root, "push", "-q", "origin", "main");
  expect(status(s.b.root)).toBe("");
  return s;
}

const WRITES: Array<[string, (b: Bot) => void, string, Array<[string, boolean]>]> = [
  ["an upsert of a new record", (b) => gs(b, "upsert", "work", "--data", JSON.stringify({ id: "b", status: "open", title: "new" })), "D  records/work/open/b.toml", [["records/work/open/b.toml", true]]],
  ["a patch", (b) => gs(b, "patch", "work", JSON.stringify({ id: "a" }), "--patch", JSON.stringify({ title: "changed" })), "M  records/work/open/a.toml", [["records/work/open/a.toml", true]]],
  ["a move between buckets", (b) => gs(b, "patch", "work", JSON.stringify({ id: "a" }), "--patch", JSON.stringify({ status: "done" })), "R  records/work/done/a.toml -> records/work/open/a.toml", [["records/work/open/a.toml", false], ["records/work/done/a.toml", true]]],
  ["a delete", (b) => gs(b, "delete", "work", "open/a"), "A  records/work/open/a.toml", [["records/work/open/a.toml", false]]],
];

describe("gitsheets' stale index", () => {
  test.skipIf(!GS)("the sheet roots are read from every .gitsheets/*.toml at HEAD", () => {
    const { b } = synced({}, BUCKETED);
    writeFileSync(join(b.root, ".gitsheets", "loose.toml"), "[gitsheet]\npath = '${{ id }}'\n");
    writeFileSync(join(b.root, ".gitsheets", "other.toml"), "[gitsheet]\nroot = './notes/other/'\npath = '${{ id }}'\n");
    git(b.root, "add", "-A");
    git(b.root, "commit", "-q", "-m", "two more sheets");
    expect(sheetRoots(b.root)).toEqual(["notes/other", "records/work"]);
  });

  for (const [name, write, shown, files] of WRITES) {
    test.skipIf(!GS)(`${name} followed by a diverged origin: records pushed, the tree clean`, () => {
      const { b, person, remote } = withRecord();
      write(b);
      // the reproduction: git status shows the write as a staged change that would undo it
      expect(status(b.root)).toBe(shown);
      const mine = head(b.root);
      const theirs = push(person, "notes.md", "a note\n");
      const r = cli(b, ["cycle", "begin"], { now: T });
      expect(r.code).toBe(0);
      expect(r.out).toContain("records pushed");
      expect(r.out).not.toContain("repo-sync");
      expect(originHead(remote)).toBe(head(b.root));
      expect(git(b.root, "rev-parse", "HEAD~1").trim()).toBe(theirs);
      expect(git(b.root, "diff", mine, "HEAD", "--name-only").trim()).toBe("notes.md");
      expect(status(b.root)).toBe("");
      for (const [f, present] of files) expect([f, at(b, f)]).toEqual([f, present]);
    });
  }

  test.skipIf(!GS)("several writes, pushed while the index stayed behind, then only origin moves: fast-forwarded", () => {
    const { b, person, remote } = withRecord();
    WRITES[0]![1](b);
    WRITES[2]![1](b);
    expect(status(b.root)).not.toBe("");
    // a plain push leaves the index where it was
    git(b.root, "push", "-q", "origin", "main");
    const theirs = push(person, "notes.md", "a note\n");
    const r = cli(b, ["cycle", "begin"], { now: T });
    expect(r.code).toBe(0);
    expect(r.out).not.toContain("repo-sync");
    expect(head(b.root)).toBe(theirs);
    expect(originHead(remote)).toBe(theirs);
    expect(status(b.root)).toBe("");
    expect(at(b, "records/work/open/b.toml")).toBe(true);
    // the delete named open/a, which the move had already emptied: done/a stays
    expect(at(b, "records/work/open/a.toml")).toBe(false);
    expect(at(b, "records/work/done/a.toml")).toBe(true);
  });

  test.skipIf(!GS)("pull gets the same: the stale index does not stop a fast-forward", () => {
    const { b, person } = withRecord({ repo_sync: "pull" });
    gs(b, "patch", "work", JSON.stringify({ id: "a" }), "--patch", JSON.stringify({ status: "done" }));
    git(b.root, "push", "-q", "origin", "main");
    const theirs = push(person, "notes.md", "a note\n");
    const r = cli(b, ["cycle", "begin"], { now: T });
    expect(r.code).toBe(0);
    expect(head(b.root)).toBe(theirs);
    expect(status(b.root)).toBe("");
  });

  test.skipIf(!GS)("a person's edit to a record gitsheets wrote is refused and left untouched", () => {
    const { b, person, remote } = withRecord();
    gs(b, "patch", "work", JSON.stringify({ id: "a" }), "--patch", JSON.stringify({ title: "changed" }));
    const edit = 'id = "a"\nstatus = "open"\ntitle = "a person typed this"\n';
    writeFileSync(join(b.root, "records/work/open/a.toml"), edit);
    expect(staleSheetPaths(b.root)).toEqual([]);
    const mine = head(b.root);
    const theirs = push(person, "notes.md", "x\n");
    const r = cli(b, ["cycle", "begin"], { now: T });
    expect(r.code).toBe(10);
    expect(r.out).toContain("uncommitted changes (records/work/open/a.toml)");
    expect(r.out).toContain("records not pushed:");
    expect(head(b.root)).toBe(mine);
    expect(originHead(remote)).toBe(theirs);
    expect(readFileSync(join(b.root, "records/work/open/a.toml"), "utf8")).toBe(edit);
  });

  test.skipIf(!GS)("a person's edit to a record gitsheets never touched is refused and left untouched; the stale one beside it is put back", () => {
    const { b, person } = withRecord();
    gs(b, "upsert", "work", "--data", JSON.stringify({ id: "c", status: "open", title: "c" }));
    git(b.root, "reset", "-q", "--hard");
    gs(b, "upsert", "work", "--data", JSON.stringify({ id: "b", status: "open", title: "new" }));
    const edit = 'id = "a"\nstatus = "open"\ntitle = "by hand"\n';
    writeFileSync(join(b.root, "records/work/open/a.toml"), edit);
    // a hand edit staged with git add holds content no commit has: a person's, too
    const staged = 'id = "c"\nstatus = "open"\ntitle = "staged by hand"\n';
    writeFileSync(join(b.root, "records/work/open/c.toml"), staged);
    git(b.root, "add", "records/work/open/c.toml");
    const mine = head(b.root);
    push(person, "notes.md", "x\n");
    const r = cli(b, ["cycle", "begin"], { now: T });
    expect(r.code).toBe(10);
    expect(r.out).toContain("records/work/open/a.toml");
    expect(r.out).toContain("2 files have uncommitted changes");
    expect(head(b.root)).toBe(mine);
    expect(readFileSync(join(b.root, "records/work/open/a.toml"), "utf8")).toBe(edit);
    expect(readFileSync(join(b.root, "records/work/open/c.toml"), "utf8")).toBe(staged);
    expect(at(b, "records/work/open/b.toml")).toBe(true);
    expect(git(b.root, "status", "--porcelain", "--untracked-files=all").split("\n").filter(Boolean).sort()).toEqual(["M  records/work/open/c.toml", " M records/work/open/a.toml"].sort());
  });

  test.skipIf(!GS)("an edit outside the sheet roots is unchanged behavior: refused, kept, named alone", () => {
    const { b, person, remote } = withRecord();
    gs(b, "patch", "work", JSON.stringify({ id: "a" }), "--patch", JSON.stringify({ status: "done" }));
    writeFileSync(join(b.root, "rules.md"), "an edit not committed\n");
    const mine = head(b.root);
    const theirs = push(person, "notes.md", "x\n");
    const r = cli(b, ["cycle", "begin"], { now: T });
    expect(r.code).toBe(10);
    expect(r.out).toContain("1 file has uncommitted changes (rules.md)");
    expect(head(b.root)).toBe(mine);
    expect(originHead(remote)).toBe(theirs);
    expect(readFileSync(join(b.root, "rules.md"), "utf8")).toBe("an edit not committed\n");
  });

  test.skipIf(!GS)("what is put back is a state a commit holds: nothing is lost from history", () => {
    const { b } = withRecord();
    const before = readFileSync(join(b.root, "records/work/open/a.toml"), "utf8");
    gs(b, "patch", "work", JSON.stringify({ id: "a" }), "--patch", JSON.stringify({ title: "changed" }));
    expect(resetStaleSheetPaths(b.root)).toEqual(["records/work/open/a.toml"]);
    expect(status(b.root)).toBe("");
    expect(readFileSync(join(b.root, "records/work/open/a.toml"), "utf8")).not.toBe(before);
    expect(git(b.root, "show", "HEAD~1:records/work/open/a.toml")).toBe(before);
    // so is a hand-staged removal of a record a recent commit created: HEAD's file comes back
    git(b.root, "rm", "-q", "records/work/open/a.toml");
    expect(resetStaleSheetPaths(b.root)).toEqual(["records/work/open/a.toml"]);
    expect(status(b.root)).toBe("");
  });

  test.skipIf(!GS)("worktrees does not count the stale paths as the checkout's uncommitted changes", () => {
    const { b } = withRecord();
    for (const [, write] of WRITES) write(b);
    writeFileSync(join(b.root, "rules.md"), "an edit not committed\n");
    const main = listWorktrees(b.root, Date.now()).find((w) => w.main)!;
    expect(main.dirty).toBe(1);
  });
});

describe("repo_sync: push", () => {
  test("ahead: the bot's commit is pushed by a quiet cycle begin; any commit, no allowlist", () => {
    const { b, remote } = synced({ repo_sync: "push" });
    const mine = commitFile(b.root, "rules.md", "a rule the operator asked for\n", "edit the rule card");
    const r = cli(b, ["cycle", "begin"], { now: T });
    expect(r.code).toBe(0);
    expect(r.out).toContain("records pushed");
    expect(originHead(remote)).toBe(mine);
  });

  test("ahead with a commit changing a settings file: held, one item, nothing pushed", () => {
    const { b, remote } = synced({ repo_sync: "push" });
    const before = originHead(remote);
    const mine = commitFile(b.root, ".claude/settings.local.json", "{}\n", "a wider allow");
    const r = cli(b, ["cycle", "begin"], { now: T });
    expect(r.code).toBe(10);
    expect(r.out).toContain(`repo-sync:guarded:${mine}`);
    expect(r.out).toContain("records not pushed:");
    expect(originHead(remote)).toBe(before);
  });

  test("behind: never fast-forwarded, nothing said", () => {
    const { b, person } = synced({ repo_sync: "push" });
    const before = head(b.root);
    push(person, "notes.md", "a note\n");
    const r = cli(b, ["cycle", "begin"], { now: T });
    expect(r.code).toBe(0);
    expect(head(b.root)).toBe(before);
    expect(r.out).not.toContain("repo-sync");
    expect(r.out).not.toContain("records");
  });

  test("diverged: the push is refused, nothing rebased or merged, one item saying a person must pull, once per origin head", () => {
    const { b, person, remote } = synced({ repo_sync: "push" });
    const mine = record(b, "a");
    const theirs = push(person, "notes.md", "x\n");
    const r = cli(b, ["cycle", "begin"], { now: T });
    expect(r.code).toBe(10);
    expect(r.out).toContain(`repo-sync:${theirs}`);
    expect(r.out).toContain("A person must pull");
    expect(r.out).toContain("records not pushed: origin/main has commits this checkout does not");
    expect(head(b.root)).toBe(mine);
    expect(git(b.root, "log", "--format=%s", "-2").trim().split("\n")).toEqual(["work: a", "init"]);
    expect(rebasing(b)).toBe(false);
    expect(originHead(remote)).toBe(theirs);
    expect(cli(b, ["cycle", "end", "--records", "0"], { now: "2026-03-02T15:01:00Z" }).code).toBe(0);
    const quiet = cli(b, ["cycle", "begin"], { now: T2 });
    expect(quiet.code).toBe(0);
    expect(quiet.out).toContain("records not pushed:");
    expect(head(b.root)).toBe(mine);
    expect(cli(b, ["cycle", "end", "--records", "0"], { now: "2026-03-02T15:21:00Z" }).code).toBe(0);
    // the operator pulls for it: the next cycle pushes
    git(b.root, "pull", "-q", "--rebase", "origin", "main");
    const after = cli(b, ["cycle", "begin"], { now: T3 });
    expect(after.out).toContain("records pushed");
    expect(originHead(remote)).toBe(head(b.root));
  });

  test("cycle end pushes a record committed during the cycle", () => {
    const { b, remote } = synced({ repo_sync: "push" });
    writeStream(b, [{ key: "chat:c:1", at: "2026-03-02T14:58:00Z", conv: "c", kind: "group", from: "p", text: "hi" }]);
    expect(cli(b, ["cycle", "begin"], { now: T }).code).toBe(10);
    const mine = record(b, "during");
    const r = cli(b, ["cycle", "end", "--records", "1"], { now: "2026-03-02T15:01:00Z" });
    expect(r.code).toBe(0);
    expect(r.out).toContain("records pushed");
    expect(originHead(remote)).toBe(mine);
  });

  test("settings validate accepts push", () => {
    const { b } = synced({ repo_sync: "push" });
    expect(cli(b, ["settings", "validate"]).code).toBe(0);
    expect(withDefaults({ ...BASE_SETTINGS, repo_sync: "push" }).repo_sync).toBe("push");
  });
});

// ------------------------------------------------------- record status, record refresh, cycle end

describe("what gitsheets leaves, outside pull and sync", () => {
  test.skipIf(!GS)("record status explains it, record refresh puts it back, a person's edit stays", () => {
    const { b } = withRecord();
    const clean = cli(b, ["record", "status"], { now: T });
    expect(clean.out).not.toContain("stale");
    expect(cli(b, ["record", "refresh"], { now: T }).out).toContain("nothing to refresh");
    for (const [, write] of WRITES) write(b);
    const dirty = status(b.root);
    expect(dirty).not.toBe("");
    // a person's own file under the sheet root, which no commit holds, is theirs
    writeFileSync(join(b.root, "records/work/mine.toml"), "id = 'mine'\n");
    const st = cli(b, ["record", "status"], { now: T });
    expect(st.code).toBe(0);
    expect(st.out).toMatch(/stale: "\d+ record paths? in git status as staged changes that would undo/);
    expect(st.out).toContain("gitsheets-axi commits records without updating");
    expect(st.out).toContain("record refresh");
    const r = cli(b, ["record", "refresh"], { now: T });
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/refreshed \d+ record paths? to HEAD/);
    expect(status(b.root)).toBe("?? records/work/mine.toml");
    // what HEAD holds is on disk: the delete and the move landed
    expect(at(b, "records/work/open/b.toml")).toBe(true);
    expect(at(b, "records/work/open/a.toml")).toBe(false);
    expect(at(b, "records/work/done/a.toml")).toBe(true);
    expect(cli(b, ["record", "status"], { now: T }).out).not.toContain("stale");
  });

  test.skipIf(!GS)("cycle end puts it back with no repo_sync set", () => {
    const { b } = withRecord({ repo_sync: "never" });
    writeStream(b, [{ key: "chat:c:1", at: "2026-03-02T14:59:00Z", conv: "c", kind: "dm", from: "p", text: "hi" }]);
    expect(cli(b, ["cycle", "begin"], { now: T }).code).toBe(10);
    gs(b, "upsert", "work", "--data", JSON.stringify({ id: "c", status: "open", title: "during the cycle" }));
    expect(status(b.root)).toBe("D  records/work/open/c.toml");
    const end = cli(b, ["cycle", "end", "--records", "1"], { now: T2 });
    expect(end.code).toBe(0);
    expect(status(b.root)).toBe("");
    expect(at(b, "records/work/open/c.toml")).toBe(true);
  });
});
