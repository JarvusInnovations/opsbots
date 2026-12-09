/**
 * The log client library (skills/opsbot-core/lib/opsbot-log.cjs and opsbot-log.sh), the test
 * double (skills/opsbot-core/testing/bin/opsbot-core), `log read --ndjson` and `log writer`
 * (plans/log-client.md). The library runs under node as a bot's script would, against the real
 * core (through coreForScripts) or the double.
 */
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { BASE_SETTINGS, cli, coreForScripts, git, makeBot, type Bot } from "./helpers";
import { markWriter, writerOf } from "../src/opsbot-core/commands/logbranch";

setDefaultTimeout(120_000);

const SKILL = resolve(import.meta.dir, "..", "skills", "opsbot-core");
const LIB = join(SKILL, "lib", "opsbot-log.cjs");
const SH = join(SKILL, "lib", "opsbot-log.sh");
const FAKE = join(SKILL, "testing", "bin", "opsbot-core");
const NODE = spawnSync("node", ["-p", "process.execPath"], { encoding: "utf8" }).stdout.trim();
const LOG = { log: { branch: "opsbot/log", ledgers: { mail: ["to"], labels: ["thread", "label"] }, state: { inbox: ["cursor"] } } };

let bots: Bot[] = [];
let dirs: string[] = [];
afterEach(() => {
  for (const b of bots) b.cleanup();
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  bots = [];
  dirs = [];
});

function bot(): Bot {
  const b = makeBot({ settings: { ...BASE_SETTINGS, ...LOG } });
  bots.push(b);
  return b;
}
function tmp(): string {
  const d = mkdtempSync(join(tmpdir(), "opsbot-logclient-"));
  dirs.push(d);
  return d;
}

/** Run a script under node with the library loaded as `log`; its stdout parsed as JSON. */
function lib(b: Bot | { root: string }, code: string, env: Record<string, string> = {}, real = true): { code: number; out: any; err: string } {
  const extra: Record<string, string> = {};
  let path = process.env.PATH ?? "";
  if (real) {
    const c = coreForScripts(tmp());
    Object.assign(extra, c.env);
    path = `${c.path}:${path}`;
  }
  const r = spawnSync(NODE, ["-e", `const log = require(${JSON.stringify(LIB)});\n(async () => { const out = await (async () => { ${code} })(); process.stdout.write(JSON.stringify(out ?? null)); })().catch((e) => { process.stderr.write(e.message); process.exit(3); });`], {
    cwd: b.root,
    encoding: "utf8",
    env: { ...cleanEnv(), PATH: path, ...extra, ...env },
  });
  return { code: r.status ?? -1, out: r.stdout ? JSON.parse(r.stdout) : null, err: r.stderr };
}
function cleanEnv(): Record<string, string> {
  const e: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith("OPSBOT_") && !k.startsWith("CLAUDE")) e[k] = v;
  return e;
}
const ledger = (b: Bot, name: string) => {
  const f = join(tmp(), "r.json");
  expect(cli(b, ["log", "read", `ledgers/${name}`, "--json-out", f]).code).toBe(0);
  return JSON.parse(readFileSync(f, "utf8"));
};

describe("log read --ndjson", () => {
  test("every record, one JSON object per line and nothing else; none prints nothing", () => {
    const b = bot();
    expect(cli(b, ["log", "read", "ledgers/mail", "--ndjson"]).out).toBe("");
    for (const to of ["a", "b"]) expect(cli(b, ["log", "append", "mail"], { input: JSON.stringify({ to }), now: `2026-03-02T15:0${to === "a" ? 1 : 2}:00Z` }).code).toBe(0);
    const r = cli(b, ["log", "read", "ledgers/mail", "--ndjson"]);
    expect(r.code).toBe(0);
    expect(r.out.trim().split("\n").map((l) => JSON.parse(l))).toEqual([
      { to: "a", at: "2026-03-02T15:01:00Z" },
      { to: "b", at: "2026-03-02T15:02:00Z" },
    ]);
    expect(cli(b, ["log", "read", "ledgers/mail", "--ndjson", "--json-out", join(tmp(), "x")]).code).toBe(2);
  });
});

describe("log writer", () => {
  test("git config opsbot.writer decides; unset, the checkout where a cycle ran", () => {
    const b = bot();
    let r = cli(b, ["log", "writer"]);
    expect(r.code).toBe(1);
    expect(r.out).toContain("never run a cycle");
    writeFileSync(join(b.root, ".git", "opsbot-loop-session"), "11111111-2222-3333-4444-555555555555\n");
    expect(cli(b, ["log", "writer"]).code).toBe(0);
    git(b.root, "config", "opsbot.writer", "false");
    r = cli(b, ["log", "writer"]);
    expect(r.code).toBe(1);
    expect(r.out).toContain("is false");
    git(b.root, "config", "opsbot.writer", "true");
    expect(cli(b, ["log", "writer"]).code).toBe(0);
    expect(writerOf(b.root).writer).toBe(true);
  });

  test("markWriter sets true where unset and keeps an explicit value", () => {
    const b = bot();
    expect(markWriter(b.root)).toBe("set");
    expect(git(b.root, "config", "--get", "opsbot.writer").trim()).toBe("true");
    git(b.root, "config", "opsbot.writer", "false");
    expect(markWriter(b.root)).toBe("kept");
    expect(git(b.root, "config", "--get", "opsbot.writer").trim()).toBe("false");
  });
});

describe("the library against the real core", () => {
  test("append: null fields dropped, at stamped with milliseconds, order kept within a second", () => {
    const b = bot();
    git(b.root, "config", "opsbot.writer", "true");
    const r = lib(b, `return [log.append("mail", {to: "a", cc: null, note: undefined}), log.append("ledgers/mail", [{to: "b"}, {to: "c", at: "2026-01-01T00:00:00Z"}])];`);
    expect(r.code).toBe(0);
    expect(r.out[0].where).toBe("log");
    expect(r.out[0].said).toContain("appended: 1 to ledgers/mail");
    const recs = ledger(b, "mail");
    expect(recs.map((x: any) => x.to)).toEqual(["c", "a", "b"]);
    expect(recs[1]).not.toHaveProperty("cc");
    expect(recs[1].at).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
    expect(recs[2].at >= recs[1].at).toBe(true);
    expect(recs[0].at).toBe("2026-01-01T00:00:00Z");
  });

  test("read: parsed records oldest first, since and filter, a bare name is a ledger; core sheets by name", () => {
    const b = bot();
    git(b.root, "config", "opsbot.writer", "true");
    for (const [i, label] of ["waiting", "done", "waiting"].entries()) {
      expect(cli(b, ["log", "append", "labels"], { input: JSON.stringify({ thread: `t${i}`, label }), now: `2026-03-02T15:0${i}:00Z` }).code).toBe(0);
    }
    const r = lib(b, `return {
      all: log.read("labels").map((x) => x.thread),
      since: log.read("ledgers/labels", {since: "2026-03-02T15:01:00Z"}).map((x) => x.thread),
      waiting: log.read("labels", {filter: "label=waiting"}).map((x) => x.thread),
      both: log.read("labels", {filter: ["label=waiting", "thread!=t0"]}).map((x) => x.thread),
      cycles: log.read("cycles"),
      none: log.read("mail"),
    };`);
    expect(r.code).toBe(0);
    expect(r.out).toEqual({ all: ["t0", "t1", "t2"], since: ["t1", "t2"], waiting: ["t0", "t2"], both: ["t2"], cycles: [], none: [] });
  });

  test("stateGet, stateSet and seen", () => {
    const b = bot();
    git(b.root, "config", "opsbot.writer", "true");
    const r = lib(b, `const before = log.stateGet("inbox"); const set = log.stateSet("inbox", {cursor: 41, gone: null}); return {before, set, after: log.stateGet("inbox"), seen: log.seen("chat:c:1")};`);
    expect(r.code).toBe(0);
    expect(r.out.before).toBeNull();
    expect(r.out.set.where).toBe("log");
    expect(r.out.after).toEqual({ cursor: 41 });
    expect(r.out.seen).toBe(false);
  });

  test("not the writer: an append is kept in .scratch/log and said so; a read adds it; force writes the log", () => {
    const b = bot();
    const r = lib(b, `return {a: log.append("mail", {to: "x"}), s: log.stateSet("inbox", {cursor: 1}), read: log.read("mail", {local: true}).map((x) => x.to), w: log.writer()};`);
    expect(r.code).toBe(0);
    expect(r.out.a.where).toBe("scratch");
    expect(r.out.a.said).toContain("kept in .scratch/log/mail.jsonl, not on the log branch");
    expect(r.out.s.where).toBe("none");
    expect(r.out.read).toEqual(["x"]);
    expect(r.out.w.writer).toBe(false);
    expect(readFileSync(join(b.root, ".scratch/log/mail.jsonl"), "utf8")).toContain('"to":"x"');
    expect(ledger(b, "mail")).toEqual([]);
    const f = lib(b, `return log.append("mail", {to: "y"}, {force: true});`);
    expect(f.out.where).toBe("log");
    expect(ledger(b, "mail").map((x: any) => x.to)).toEqual(["y"]);
  });

  test("a core refusal throws with its message", () => {
    const b = bot();
    git(b.root, "config", "opsbot.writer", "true");
    const r = lib(b, `return log.append("nope", {to: "x"});`);
    expect(r.code).toBe(3);
    expect(r.err).toContain("opsbot-core log append nope failed (exit 2)");
    expect(r.err).toContain("no ledger nope");
  });

  test("outside a bot's repo: a clear error", () => {
    const d = tmp();
    git(d, "init", "-q");
    const r = lib({ root: d }, `return log.read("mail");`);
    expect(r.code).toBe(3);
    expect(r.err).toContain("not inside a bot's repo: no opsbot.json");
  });
});

describe("the test double", () => {
  function fakeRoot(): { root: string } {
    const root = tmp();
    writeFileSync(join(root, "opsbot.json"), "{}");
    return { root };
  }
  const FAKE_ENV = (root: string, more: Record<string, string> = {}) => ({ OPSBOT_CORE: FAKE, OPSBOT_ROOT: root, ...more });

  test("appends land in a file, reads come from fixtures, every call is recorded", () => {
    const b = fakeRoot();
    mkdirSync(join(b.root, ".fake-log", "ledgers"), { recursive: true });
    writeFileSync(join(b.root, ".fake-log", "ledgers", "mail.jsonl"), `${JSON.stringify({ at: "2026-01-02T00:00:00Z", to: "old" })}\n`);
    const r = lib(b, `log.append("mail", {to: "new", x: null}); return {recs: log.read("mail").map((x) => x.to), filtered: log.read("mail", {filter: "to=old"}).length};`, FAKE_ENV(b.root), false);
    expect(r.code).toBe(0);
    expect(r.out).toEqual({ recs: ["old", "new"], filtered: 1 });
    const lines = readFileSync(join(b.root, ".fake-log", "ledgers", "mail.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    expect(lines[1]).not.toHaveProperty("x");
    const calls = readFileSync(join(b.root, ".fake-log", "calls.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    expect(calls.map((c) => c.argv.slice(0, 2).join(" "))).toEqual(["log writer", "log append", "log read", "log read"]);
  });

  test("state, seen, a failing core and a checkout that is not the writer", () => {
    const b = fakeRoot();
    mkdirSync(join(b.root, ".fake-log"), { recursive: true });
    writeFileSync(join(b.root, ".fake-log", "seen.jsonl"), `${JSON.stringify({ key: "k1", at: "2026-01-01T00:00:00Z" })}\n`);
    let r = lib(b, `log.stateSet("inbox", {cursor: 2}); return {v: log.stateGet("inbox"), k1: log.seen("k1"), k2: log.seen("k2")};`, FAKE_ENV(b.root), false);
    expect(r.out).toEqual({ v: { cursor: 2 }, k1: true, k2: false });
    r = lib(b, `return log.read("mail");`, FAKE_ENV(b.root, { OPSBOT_FAKE_CORE_FAIL: "1" }), false);
    expect(r.code).toBe(3);
    expect(r.err).toContain("fake core told to fail");
    r = lib(b, `return log.append("mail", {to: "z"});`, FAKE_ENV(b.root, { OPSBOT_FAKE_WRITER: "0" }), false);
    expect(r.out.where).toBe("scratch");
    expect(existsSync(join(b.root, ".fake-log", "ledgers", "mail.jsonl"))).toBe(false);
  });

  test("a read from a checkout that is not the writer reads origin's log branch", () => {
    const b = fakeRoot();
    git(b.root, "init", "-q");
    git(b.root, "remote", "add", "origin", "https://example.invalid/bot.git");
    lib(b, `return log.read("mail");`, FAKE_ENV(b.root, { OPSBOT_FAKE_WRITER: "0" }), false);
    const calls = readFileSync(join(b.root, ".fake-log", "calls.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    expect(calls[1].argv).toEqual(["log", "read", "ledgers/mail", "--repo", "https://example.invalid/bot.git", "--ndjson"]);
  });
});

describe("the shell file", () => {
  for (const shell of ["sh", "bash"]) {
    test(`${shell}: append, read as lines, state, seen and writer`, () => {
      const root = tmp();
      writeFileSync(join(root, "opsbot.json"), "{}");
      const script = `
        ${shell === "sh" ? `OPSBOT_LOG_LIB=${JSON.stringify(LIB)}` : ""}
        . ${JSON.stringify(SH)}
        echo '{"to":"a","cc":null}' | opsbot_log_append mail || exit 10
        printf '%s\\n' '{"to":"b"}' '{"to":"c"}' | opsbot_log_append mail >/dev/null || exit 11
        opsbot_log_read mail
        n=$(opsbot_log_read labels | wc -l); [ "$n" -eq 0 ] || exit 12
        echo '{"cursor":3}' | opsbot_log_state_set inbox >/dev/null || exit 13
        opsbot_log_state_get inbox
        opsbot_log_seen k9; echo "seen=$?"
        opsbot_log_writer; echo "writer=$?"
        opsbot_log_append "Bad Name" </dev/null; echo "bad=$?"
      `;
      const r = spawnSync(shell, ["-c", script], { cwd: root, encoding: "utf8", env: { ...cleanEnv(), OPSBOT_CORE: FAKE, OPSBOT_ROOT: root } });
      expect(r.stderr).toContain("opsbot-log:");
      const lines = r.stdout.trim().split("\n");
      expect(lines[0]).toContain("appended: 1 to ledgers/mail");
      expect(lines.slice(1, 4).map((l) => JSON.parse(l).to)).toEqual(["a", "b", "c"]);
      expect(JSON.parse(lines[1]!)).not.toHaveProperty("cc");
      expect(JSON.parse(lines[4]!)).toEqual({ cursor: 3 });
      expect(lines.slice(5)).toEqual(["seen=1", "writer=0", "bad=2"]);
    });
  }
});
