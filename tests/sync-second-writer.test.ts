/**
 * A repository with a second writer (specs/skills/opsbot-core.md, The checkout and its remote):
 * `repo_sync_fast` runs the sync on a fast cycle, and under `repo_sync_theirs_paths` origin's file
 * wins a conflict, the bot hearing once what was dropped. Real repos: a bare remote, the bot's
 * checkout, and the other writer's clone.
 */
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BASE_SETTINGS, cli, git, logOf, makeBot, makeExecutable, setSettings, type Bot } from "./helpers";

setDefaultTimeout(120_000);

const T0 = "2026-03-02T15:00:00Z";
const at = (min: number) => new Date(Date.parse(T0) + min * 60_000).toISOString().replace(/\.\d{3}Z$/, "Z");
let bots: Bot[] = [];
afterEach(() => {
  for (const b of bots) b.cleanup();
  bots = [];
});

const CARD = "one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\n";
const THEIRS = { repo_sync: "sync", repo_sync_paths: ["records", "notes"], repo_sync_theirs_paths: ["records/shared"] };

/** A bot, its bare remote and another writer's clone, which start with the files in `seed`. */
function pair(settings: Record<string, unknown>, seed: Record<string, string> = {}) {
  const b = makeBot({ settings: { ...BASE_SETTINGS, ...settings }, commit: false });
  bots.push(b);
  const wake = join(b.home, "wake.jsonl");
  setSettings(b, { loop: { ...BASE_SETTINGS.loop, prompt: "testbot cycle", schedule: "monitor" }, wake: { files: [{ file: wake, inputs: ["10-stream"] }] } }, false);
  for (const s of readdirSync(join(b.root, "opsbot.d", "heartbeat.d"))) git(b.root, "rm", "-q", "-f", "--ignore-unmatch", `opsbot.d/heartbeat.d/${s}`);
  makeExecutable(join(b.root, "opsbot.d", "heartbeat.d", "10-stream"), "#!/usr/bin/env bash\nexit 0\n");
  for (const [f, text] of Object.entries(seed)) put(b.root, f, text);
  git(b.root, "add", "-A");
  git(b.root, "commit", "-q", "-m", "init");
  const remote = join(b.home, "remote.git");
  git(b.home, "init", "-q", "--bare", remote);
  git(b.root, "remote", "add", "origin", remote);
  git(b.root, "push", "-q", "-u", "origin", "main");
  const app = join(b.home, "app");
  git(b.home, "clone", "-q", "-b", "main", remote, app);
  for (const [k, v] of [["user.name", "App"], ["user.email", "app@example.invalid"], ["commit.gpgsign", "false"]]) git(app, "config", k!, v!);
  return {
    b,
    app,
    remote,
    wakeUp: () => appendFileSync(wake, "{}\n"),
    /** The other writer changes files (null deletes) in one commit and pushes it. */
    theirs(files: Record<string, string | null>) {
      git(app, "pull", "-q", "--rebase", "origin", "main");
      const h = change(app, files, "the app's change");
      git(app, "push", "-q", "origin", "main");
      return h;
    },
    mine: (files: Record<string, string | null>, msg: string) => change(b.root, files, msg),
  };
}

function put(root: string, file: string, text: string): void {
  mkdirSync(join(root, file, ".."), { recursive: true });
  writeFileSync(join(root, file), text);
}

function change(root: string, files: Record<string, string | null>, msg: string): string {
  for (const [f, text] of Object.entries(files)) {
    if (text === null) git(root, "rm", "-q", f);
    else {
      put(root, f, text);
      git(root, "add", "-f", f);
    }
  }
  git(root, "commit", "-q", "-m", msg);
  return head(root);
}

const head = (root: string) => git(root, "rev-parse", "HEAD").trim();
const originHead = (remote: string) => git(remote, "rev-parse", "main").trim();
const onOrigin = (remote: string, file: string) => git(remote, "show", `main:${file}`);
const filesOnOrigin = (remote: string, dir: string) => git(remote, "ls-tree", "-r", "--name-only", "main", "--", dir).trim().split("\n").filter(Boolean);
const clean = (b: Bot) => {
  expect(git(b.root, "status", "--porcelain", "--untracked-files=no").trim()).toBe("");
  expect(existsSync(join(b.root, ".git", "rebase-merge"))).toBe(false);
};
const lastCheck = (b: Bot) => String(logOf(b).filter((l) => ["new", "nothing-new", "degraded"].includes(String(l.outcome))).at(-1)!.check);
const keys = (out: string) => [...out.matchAll(/repo-sync:[a-z0-9:]+/g)].map((m) => m[0]);

describe("repo_sync_fast", () => {
  for (const mode of ["pull", "sync"]) {
    test(`on, with ${mode}: a fast cycle pulls the other writer's commit before the check, and says so`, () => {
      const p = pair({ repo_sync: mode, repo_sync_fast: true });
      expect(cli(p.b, ["cycle", "begin"], { now: T0 }).code).toBe(0);
      const theirs = p.theirs({ "records/shared/a.toml": "a = 1\n" });
      p.wakeUp();
      const r = cli(p.b, ["cycle", "begin"], { now: at(2) });
      expect(r.code).toBe(0);
      expect(r.out).toContain('fast: "10-stream; full check due 15:10Z; repo sync ran"');
      expect(lastCheck(p.b)).toBe("fast");
      expect(head(p.b.root)).toBe(theirs);
      expect(readFileSync(join(p.b.root, "records/shared/a.toml"), "utf8")).toBe("a = 1\n");
    });
  }

  test("off: a fast cycle leaves the checkout for the next full one, and its line is as before", () => {
    const p = pair({ repo_sync: "pull" });
    const before = head(p.b.root);
    expect(cli(p.b, ["cycle", "begin"], { now: T0 }).code).toBe(0);
    const theirs = p.theirs({ "records/shared/a.toml": "a = 1\n" });
    p.wakeUp();
    const r = cli(p.b, ["cycle", "begin"], { now: at(2) });
    expect(r.code).toBe(0);
    expect(r.out).toContain('fast: "10-stream; full check due 15:10Z"');
    expect(head(p.b.root)).toBe(before);
    expect(cli(p.b, ["cycle", "begin", "--full"], { now: at(3) }).code).toBe(0);
    expect(head(p.b.root)).toBe(theirs);
  });

  test("a fetch that fails is said on the fast line, and the fast check still runs", () => {
    const p = pair({ repo_sync: "pull", repo_sync_fast: true });
    expect(cli(p.b, ["cycle", "begin"], { now: T0 }).code).toBe(0);
    git(p.b.root, "remote", "set-url", "origin", join(p.b.home, "gone.git"));
    p.wakeUp();
    const r = cli(p.b, ["cycle", "begin"], { now: at(2) });
    expect(r.out).toContain("; repo sync failed");
    expect(r.out).toContain("not pulled: fetch failed");
    expect(lastCheck(p.b)).toBe("fast");
  });

  test("a pull that takes away the input the wake named makes the cycle full", () => {
    const p = pair({ repo_sync: "pull", repo_sync_fast: true });
    expect(cli(p.b, ["cycle", "begin"], { now: T0 }).code).toBe(0);
    git(p.app, "mv", "opsbot.d/heartbeat.d/10-stream", "opsbot.d/heartbeat.d/20-renamed");
    git(p.app, "commit", "-q", "-m", "rename the input");
    git(p.app, "push", "-q", "origin", "main");
    p.wakeUp();
    const r = cli(p.b, ["cycle", "begin"], { now: at(2) });
    expect(r.code).toBe(0);
    expect(r.out).not.toContain("fast:");
    expect(Object.keys(logOf(p.b).at(-1)!.inputs as object)).not.toContain("10-stream");
  });
});

describe("repo_sync_theirs_paths", () => {
  test("a conflict there keeps origin's file, applies the rest of the commit, pushes, and is one item said once", () => {
    const p = pair(THEIRS, { "records/shared/a.toml": "n = 0\n" });
    const c = p.mine({ "records/shared/a.toml": "n = 1\n", "notes/why.md": "because\n" }, "#1: set a to 1");
    p.mine({ "records/own.toml": "o = 1\n" }, "my own record");
    const before = head(p.b.root);
    const theirs = p.theirs({ "records/shared/a.toml": "n = 2\n" });
    const r = cli(p.b, ["cycle", "begin"], { now: T0 });
    expect(r.code).toBe(10);
    expect(keys(r.out)).toEqual([`repo-sync:dropped:${before}`]);
    expect(r.out).toContain(`records/shared/a.toml (commit ${c.slice(0, 12)}, #1: set a to 1)`);
    expect(r.out).not.toContain("records/own.toml");
    expect(r.out).toContain("records pushed · dropped 1 change for origin's");
    expect(originHead(p.remote)).toBe(head(p.b.root));
    expect(onOrigin(p.remote, "records/shared/a.toml")).toBe("n = 2\n");
    expect(readFileSync(join(p.b.root, "records/shared/a.toml"), "utf8")).toBe("n = 2\n");
    expect(onOrigin(p.remote, "notes/why.md")).toBe("because\n");
    expect(git(p.b.root, "log", "--format=%an %s", `${theirs}..HEAD`).trim().split("\n")).toEqual(["Test my own record", "Test #1: set a to 1"]);
    clean(p.b);
    expect(cli(p.b, ["cycle", "end", "--records", "0"], { now: at(1) }).code).toBe(0);
    const again = cli(p.b, ["cycle", "begin"], { now: at(20) });
    expect(again.code).toBe(0);
    expect(again.out).not.toContain("dropped");
  });

  test("a commit with nothing left is skipped; each conflicting commit is listed in the one item", () => {
    const p = pair(THEIRS, { "records/shared/a.toml": "n = 0\n", "records/shared/b.toml": "n = 0\n" });
    const c1 = p.mine({ "records/shared/a.toml": "n = 1\n" }, "a to 1");
    const c2 = p.mine({ "records/shared/b.toml": "n = 1\n" }, "b to 1");
    const theirs = p.theirs({ "records/shared/a.toml": "n = 2\n", "records/shared/b.toml": "n = 2\n" });
    const r = cli(p.b, ["cycle", "begin"], { now: T0 });
    expect(r.code).toBe(10);
    expect(keys(r.out)).toHaveLength(1);
    expect(r.out).toContain(`records/shared/a.toml (commit ${c1.slice(0, 12)}, a to 1); records/shared/b.toml (commit ${c2.slice(0, 12)}, b to 1)`);
    expect(r.out).not.toContain("records pushed");
    expect(head(p.b.root)).toBe(theirs);
    expect(originHead(p.remote)).toBe(theirs);
    clean(p.b);
  });

  test("an earlier change of the bot's that merged cleanly into the file is kept", () => {
    const p = pair(THEIRS, { "records/shared/a.md": CARD });
    p.mine({ "records/shared/a.md": CARD.replace("eight", "EIGHT") }, "the end");
    const c = p.mine({ "records/shared/a.md": CARD.replace("eight", "EIGHT").replace("one", "mine") }, "the start");
    p.theirs({ "records/shared/a.md": CARD.replace("one", "theirs") });
    const r = cli(p.b, ["cycle", "begin"], { now: T0 });
    expect(r.out).toContain(`records/shared/a.md (commit ${c.slice(0, 12)}, the start)`);
    expect(r.out).not.toContain("the end");
    expect(onOrigin(p.remote, "records/shared/a.md")).toBe(CARD.replace("one", "theirs").replace("eight", "EIGHT"));
  });

  test("origin deleted the file the bot changed: it stays deleted", () => {
    const p = pair(THEIRS, { "records/shared/a.toml": "n = 0\n", "records/shared/keep.toml": "k = 1\n" });
    const c = p.mine({ "records/shared/a.toml": "n = 1\n", "notes/n.md": "n\n" }, "a to 1");
    p.theirs({ "records/shared/a.toml": null });
    const r = cli(p.b, ["cycle", "begin"], { now: T0 });
    expect(r.code).toBe(10);
    expect(r.out).toContain(`records/shared/a.toml (commit ${c.slice(0, 12)}, a to 1)`);
    expect(existsSync(join(p.b.root, "records/shared/a.toml"))).toBe(false);
    expect(filesOnOrigin(p.remote, "records")).toEqual(["records/shared/keep.toml"]);
    expect(onOrigin(p.remote, "notes/n.md")).toBe("n\n");
    clean(p.b);
  });

  test("origin changed the file the bot deleted: origin's file stays", () => {
    const p = pair(THEIRS, { "records/shared/a.toml": "n = 0\n" });
    const c = p.mine({ "records/shared/a.toml": null }, "remove a");
    const theirs = p.theirs({ "records/shared/a.toml": "n = 2\n" });
    const r = cli(p.b, ["cycle", "begin"], { now: T0 });
    expect(r.code).toBe(10);
    expect(r.out).toContain(`records/shared/a.toml (commit ${c.slice(0, 12)}, remove a)`);
    expect(readFileSync(join(p.b.root, "records/shared/a.toml"), "utf8")).toBe("n = 2\n");
    expect(originHead(p.remote)).toBe(theirs);
    clean(p.b);
  });

  test("the bot moved a file origin changed: origin's stays where it was, with no second copy", () => {
    const p = pair(THEIRS, { "records/shared/open/a.md": CARD });
    p.mine({ "records/shared/open/a.md": null, "records/shared/done/a.md": CARD.replace("one", "mine") }, "close a");
    p.theirs({ "records/shared/open/a.md": CARD.replace("one", "theirs") });
    const r = cli(p.b, ["cycle", "begin"], { now: T0 });
    expect(r.code).toBe(10);
    expect(r.out).toContain("records/shared/open/a.md (moved to records/shared/done/a.md)");
    expect(filesOnOrigin(p.remote, "records")).toEqual(["records/shared/open/a.md"]);
    expect(onOrigin(p.remote, "records/shared/open/a.md")).toBe(CARD.replace("one", "theirs"));
    clean(p.b);
  });

  test("both moved the same file: it stays where origin put it", () => {
    const p = pair(THEIRS, { "records/shared/open/a.md": CARD, "records/shared/open/z.md": "z\n" });
    p.mine({ "records/shared/open/a.md": null, "records/shared/done/a.md": CARD }, "close a");
    p.theirs({ "records/shared/open/a.md": null, "records/shared/waiting/a.md": CARD });
    const r = cli(p.b, ["cycle", "begin"], { now: T0 });
    expect(r.code).toBe(10);
    expect(filesOnOrigin(p.remote, "records")).toEqual(["records/shared/open/z.md", "records/shared/waiting/a.md"]);
    clean(p.b);
  });

  test("origin empties a folder the bot adds a record to: the new record stays where the bot put it", () => {
    const p = pair(THEIRS, { "records/shared/open/a.md": CARD });
    p.mine({ "records/shared/open/b.md": "new\n" }, "open b");
    p.theirs({ "records/shared/open/a.md": null, "records/shared/done/a.md": CARD });
    const r = cli(p.b, ["cycle", "begin"], { now: T0 });
    expect(r.code).toBe(0);
    expect(r.out).toContain("records pushed");
    expect(filesOnOrigin(p.remote, "records")).toEqual(["records/shared/done/a.md", "records/shared/open/b.md"]);
  });

  test("a conflict outside, alone or after one inside, aborts as before and drops nothing", () => {
    const p = pair(THEIRS, { "records/shared/a.toml": "n = 0\n", "records/own.toml": "o = 0\n" });
    p.mine({ "records/shared/a.toml": "n = 1\n" }, "a to 1");
    const mine = p.mine({ "records/own.toml": "o = 1\n" }, "own to 1");
    const theirs = p.theirs({ "records/shared/a.toml": "n = 2\n", "records/own.toml": "o = 2\n" });
    const r = cli(p.b, ["cycle", "begin"], { now: T0 });
    expect(r.code).toBe(10);
    expect(keys(r.out)).toEqual([`repo-sync:${theirs}`]);
    expect(r.out).toContain("stopped on a conflict in records/own.toml and was aborted");
    expect(r.out).not.toContain("dropped");
    expect(head(p.b.root)).toBe(mine);
    expect(originHead(p.remote)).toBe(theirs);
    expect(readFileSync(join(p.b.root, "records/shared/a.toml"), "utf8")).toBe("n = 1\n");
    clean(p.b);
  });

  test("one commit in conflict both inside and outside aborts", () => {
    const p = pair(THEIRS, { "records/shared/a.toml": "n = 0\n", "records/own.toml": "o = 0\n" });
    const mine = p.mine({ "records/shared/a.toml": "n = 1\n", "records/own.toml": "o = 1\n" }, "both");
    const theirs = p.theirs({ "records/shared/a.toml": "n = 2\n", "records/own.toml": "o = 2\n" });
    const r = cli(p.b, ["cycle", "begin"], { now: T0 });
    expect(keys(r.out)).toEqual([`repo-sync:${theirs}`]);
    expect(head(p.b.root)).toBe(mine);
    clean(p.b);
  });

  test("dropped at cycle end: the closing line says so, and the next begin, fast, reports it once", () => {
    const p = pair(THEIRS, { "records/shared/a.toml": "n = 0\n" });
    // a full check to start from, held open by an item
    makeExecutable(join(p.b.root, "opsbot.d/heartbeat.d/10-stream"), `#!/usr/bin/env bash\necho '{"key":"chat:1","at":"${T0}","conv":"c","kind":"dm","from":"p","text":"hi"}'\n`);
    git(p.b.root, "commit", "-q", "-am", "an item");
    git(p.b.root, "push", "-q", "origin", "main");
    expect(cli(p.b, ["cycle", "begin"], { now: T0 }).code).toBe(10);
    const c = p.mine({ "records/shared/a.toml": "n = 1\n" }, "a to 1");
    p.theirs({ "records/shared/a.toml": "n = 2\n" });
    const e = cli(p.b, ["cycle", "end", "--records", "1"], { now: at(1) });
    expect(e.code).toBe(0);
    expect(e.out).toContain("dropped 1 change for origin's");
    p.wakeUp();
    const r = cli(p.b, ["cycle", "begin"], { now: at(2) });
    expect(r.code).toBe(10);
    expect(r.out).toContain("fast:");
    expect(keys(r.out)).toEqual([`repo-sync:dropped:${c}`]);
    expect(cli(p.b, ["cycle", "end", "--records", "0"], { now: at(3) }).code).toBe(0);
    expect(cli(p.b, ["cycle", "begin"], { now: at(20) }).code).toBe(0);
  });

  test("a begin script that fails after the sync does not lose the item", () => {
    const p = pair(THEIRS, { "records/shared/a.toml": "n = 0\n" });
    const c = p.mine({ "records/shared/a.toml": "n = 1\n" }, "a to 1");
    p.theirs({ "records/shared/a.toml": "n = 2\n" });
    const begin = join(p.b.root, "opsbot.d", "cycle.d", "begin");
    mkdirSync(begin, { recursive: true });
    makeExecutable(join(begin, "10-fails"), "#!/usr/bin/env bash\nexit 1\n");
    expect(cli(p.b, ["cycle", "begin"], { now: T0 }).code).toBe(20);
    expect(cli(p.b, ["cycle", "end", "--records", "0", "--degraded"], { now: at(1) }).code).toBe(0);
    makeExecutable(join(begin, "10-fails"), "#!/usr/bin/env bash\nexit 0\n");
    const r = cli(p.b, ["cycle", "begin"], { now: at(2) });
    expect(r.code).toBe(10);
    expect(keys(r.out)).toEqual([`repo-sync:dropped:${c}`]);
  });
});

describe("settings validate", () => {
  const validate = (patch: Record<string, unknown>) => {
    const b = makeBot({ settings: { ...BASE_SETTINGS, ...patch } });
    bots.push(b);
    return cli(b, ["settings", "validate"]);
  };

  test("accepts both settings", () => {
    expect(validate({ ...THEIRS, repo_sync_fast: true }).code).toBe(0);
    // unset, the allowlist is derived: memory.dir is in it
    expect(validate({ repo_sync: "sync", repo_sync_theirs_paths: ["memory/shared/"] }).code).toBe(0);
    expect(validate({ repo_sync: "push", repo_sync_fast: true }).code).toBe(0);
  });

  for (const [name, patch, says] of [
    ["repo_sync_fast with never", { repo_sync: "never", repo_sync_fast: true }, "repo_sync_fast has nothing to run with repo_sync: never"],
    ["repo_sync_fast that is not a boolean", { repo_sync_fast: "yes" }, "repo_sync_fast must be true or false"],
    ["theirs paths with the default pull", { repo_sync_paths: ["records"], repo_sync_theirs_paths: ["records"] }, "repo_sync_theirs_paths needs repo_sync: sync"],
    ["theirs paths with push", { ...THEIRS, repo_sync: "push" }, "repo_sync_theirs_paths needs repo_sync: sync"],
    ["theirs paths that are not a list", { ...THEIRS, repo_sync_theirs_paths: "records" }, "repo_sync_theirs_paths must be a list"],
    ["a theirs path outside the repo", { ...THEIRS, repo_sync_theirs_paths: ["../x"] }, "repo_sync_theirs_paths[0]"],
    ["a theirs path not under the list", { ...THEIRS, repo_sync_theirs_paths: ["records/a", "recordsx"] }, 'repo_sync_theirs_paths[1] \\"recordsx\\" is not under repo_sync_paths (records, notes)'],
    ["a theirs path wider than the list", { ...THEIRS, repo_sync_paths: ["records/shared"], repo_sync_theirs_paths: ["records"] }, "is not under repo_sync_paths (records/shared)"],
    ["a theirs path not under the derived list", { repo_sync: "sync", repo_sync_theirs_paths: ["records"] }, "is not under repo_sync_paths (memory)"],
  ] as Array<[string, Record<string, unknown>, string]>) {
    test(`refuses ${name}`, () => {
      const r = validate(patch);
      expect(r.code).toBe(1);
      expect(r.out).toContain(says);
    });
  }
});
