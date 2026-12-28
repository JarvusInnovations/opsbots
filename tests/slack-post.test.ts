/**
 * `opsbot-slack post` and `classify`: the destination class from `slack-axi audience`, the
 * screen, the told-once escalation, the posting identity, the decision log. slack-axi is a
 * stand-in script that prints canned `audience` reports (built with the TOON encoder slack-axi
 * itself uses), Slack's auth.test is a fetch stub preloaded into every node process
 * (NODE_OPTIONS), the screen is a tiny script in the bot's repo, and HOME, XDG_CONFIG_HOME and
 * PATH point into a temp dir: nothing reaches a real workspace, a model, the real home directory
 * or a real tool.
 */
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { encode } from "@toon-format/toon";
import { commitOnBranch, coreForScripts } from "./helpers";

const SKILL = resolve(import.meta.dir, "..", "skills", "opsbot-slack");
const CLI = join(SKILL, "scripts/opsbot-slack");
const NODE = spawnSync("node", ["-p", "process.execPath"], { encoding: "utf8" }).stdout.trim();

// Obviously fake ids throughout.
const TEAM = "T0TEAM0001";
const BOT = "U0BOT00001";
const ANN = "U0ANN00001";
const OPER = "U0OPER0001";
const GUEST = "U0GUEST001";
const EXT = "U0EXT00001";
const GONE = "U0GONE0001";
const ESC = "D0ESC00001"; // escalate_dm
const DMOP = "D0DMOP0001"; // a DM with an operator named in `operators`
const DMANN = "D0DMANN001"; // a DM with a full member who is not an operator
const DMGUEST = "D0DMGST001";
const CHAN = "C0CHAN0001"; // internal, members over two pages
const CONNECT = "C0CONN0001";
const GUESTS = "C0GUES0001";
const BIG = "C0BIG00001"; // num_members over the bound
const BIGPAGES = "C0BIGP0001"; // no num_members; the bound is found while paging
const MPIM = "G0MPIM0001";
const MISSING = "C0MISS0001"; // conversations.info fails
const BADUSER = "C0BADU0001"; // a member's users.info fails
const DOWN = "C0DOWN0001"; // the network fails
const TS = "1794400000.000100";

/**
 * One `slack-axi audience` report, as slack-axi 1.6.0 prints it: the workspace header, the
 * conversation block, the audience summary, the non-full members (or the definitive empty line).
 * `members` are [id, category, why]; counts are derived from them, so they always add up.
 */
type Member = [string, "full" | "guest" | "external" | "other_workspace" | "deactivated" | "bot" | "unresolved", string];
function report(conversation: Record<string, unknown>, members: Member[], opts: { truncated?: boolean; total?: number | string } = {}) {
  const count = (c: string) => members.filter((m) => m[1] === c).length;
  const total = opts.total ?? members.length;
  const nonFull = members.filter((m) => m[1] !== "full");
  const flags = conversation.kind === "im" ? {} : { is_shared: false, is_ext_shared: false, is_org_shared: false, is_pending_ext_shared: false };
  return [
    encode({ workspace: `Example (${TEAM})` }),
    encode({ conversation: { is_member: true, ...flags, ...conversation } }),
    encode({ audience: { members_checked: `${members.length} of ${total}`, truncated: opts.truncated ?? false, full: count("full"), guests: count("guest"), external: count("external"), other_workspace: count("other_workspace"), deactivated: count("deactivated"), bots: count("bot"), unresolved: count("unresolved") } }),
    nonFull.length
      ? encode({ non_full_members: nonFull.map(([id, , why]) => ({ id, name: `Name of ${id}`, why })) })
      : encode({ non_full_members: "0 (every checked member is a full member of this workspace)" }),
  ].join("\n") + "\n";
}
const many = (prefix: string, n: number): Member[] => Array.from({ length: n }, (_, i) => [`${prefix}${String(i).padStart(4, "0")}`, "full", ""]);
const bot_: Member = [BOT, "bot", "bot"];
const im = (id: string, other: string, extra: Member[] = []) => report({ id, name: `@${other}`, kind: "im", user: other }, [bot_, [other, "full", ""], ...extra]);
const fail = (msg: string) => `error: "${msg}"\ncode: SLACK_ERROR\n`;

// slack-axi audience output per conversation; `<conv>@<max>` wins when --max-members is <max>.
const AUDIENCE: Record<string, string> = {
  [ESC]: im(ESC, ANN),
  [DMOP]: im(DMOP, OPER),
  [DMANN]: im(DMANN, ANN),
  [DMGUEST]: report({ id: DMGUEST, name: "@guest", kind: "im", user: GUEST }, [bot_, [GUEST, "guest", "multi-channel guest"]]),
  [CHAN]: report({ id: CHAN, name: "#ops", kind: "channel", num_members: 2 }, [bot_, [ANN, "full", ""]]),
  [CONNECT]: report({ id: CONNECT, name: "#shared", kind: "channel", is_shared: true, is_ext_shared: true }, [bot_, [EXT, "external", "other organization (team T0OTHER001)"]]),
  [GUESTS]: report({ id: GUESTS, name: "#guests", kind: "channel" }, [bot_, [ANN, "full", ""], [GUEST, "guest", "multi-channel guest"]]),
  [BIG]: report({ id: BIG, name: "#all", kind: "channel", num_members: 5000 }, many("U0B", 100), { truncated: true, total: 5000 }),
  [BIGPAGES]: report({ id: BIGPAGES, name: "#many", kind: "channel" }, many("U0P", 100), { truncated: true, total: "more than 100" }),
  [`${BIGPAGES}@1000`]: report({ id: BIGPAGES, name: "#many", kind: "channel" }, many("U0P", 180).map(([id]) => [id, "unresolved", "unresolved (user_not_found)"] as Member)),
  [MPIM]: report({ id: MPIM, name: "ann, ext", kind: "mpim" }, [bot_, [ANN, "full", ""], [EXT, "external", "other organization (team T0OTHER001)"]]),
  [MISSING]: fail("conversations.info: not_in_fixture"),
  [BADUSER]: report({ id: BADUSER, name: "#bad", kind: "channel" }, [bot_, ["U0NOSUCH01", "unresolved", "unresolved (user_not_found)"]]),
  [DOWN]: fail("conversations.info: network down"),
};

// The Web API answers only auth.test now: the posting identity.
const FIXTURE: Record<string, unknown> = {
  "auth.test": { ok: true, team_id: TEAM, user_id: BOT },
};

// Each test spawns bash, node and git several times; the timeout cases wait a second each.
setDefaultTimeout(120000);

let dirs: string[] = [];
afterEach(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); dirs = []; });

const PRELOAD = `
import { appendFileSync, readFileSync } from "node:fs";
const fx = JSON.parse(readFileSync(process.env.FAKE_SLACK, "utf8"));
globalThis.fetch = async (url, init) => {
  const u = String(url);
  if (!u.startsWith("https://slack.com/api/")) throw new Error("the stub only answers Slack: " + u);
  const method = u.slice("https://slack.com/api/".length);
  const p = Object.fromEntries(new URLSearchParams(init.body));
  appendFileSync(process.env.FAKE_SLACK_LOG, JSON.stringify({ method, p, auth: init.headers.Authorization }) + "\\n");
  let v = fx[method];
  // auth.test's granted scopes ride a header; _scopes null sends none
  const scopes = fx._scopes === undefined ? "chat:write,files:write,reactions:write" : fx._scopes;
  const headers = { get: (k) => (k.toLowerCase() === "x-oauth-scopes" ? scopes : null) };
  // A list is pages: the cursor names the page, the first page has none.
  if (Array.isArray(v)) v = v[Number(p.cursor || 0)];
  if (v === "network") throw new Error("network down");
  return { status: 200, headers, json: async () => v ?? { ok: false, error: "not_in_fixture" } };
};
`;

// The screen stand-in: logs exactly what it got on stdin, then does what screen-mode says.
const SCREEN = `#!/usr/bin/env node
import { appendFileSync, existsSync, readFileSync } from "node:fs";
const dir = process.env.TEST_DIR;
const input = readFileSync(0, "utf8");
appendFileSync(dir + "/screen-calls.jsonl", input + "\\n");
const mode = existsSync(dir + "/screen-mode") ? readFileSync(dir + "/screen-mode", "utf8").trim() : "pass";
if (mode === "pass") console.log(JSON.stringify({ verdict: "pass" }));
else if (mode === "block") console.log(JSON.stringify({ verdict: "block", passage: "the rate is 180 an hour", reason: "prices are not said outside" }));
else if (mode === "garbage") console.log("looks fine to me");
else if (mode === "maybe") console.log(JSON.stringify({ verdict: "maybe" }));
else if (mode === "block-file") console.log(JSON.stringify(JSON.parse(input).draft.includes("confidential") ? { verdict: "block", passage: "confidential", reason: "not for this channel" } : { verdict: "pass" }));
else if (mode === "sleep") setTimeout(() => console.log(JSON.stringify({ verdict: "pass" })), 5000);
else { console.error("model gateway refused the key"); process.exit(1); }
`;

// `slack-axi members <conv>`: [id, the name it lists]; `slack-axi user @handle`: [id, name, display_name].
const SAM1 = "U0SAM00001";
const SAM2 = "U0SAM00002";
const MEMBERS: Record<string, Array<[string, string]>> = {
  [CHAN]: [[BOT, "examplebot"], [ANN, "Ann"], [SAM1, "sam"], [SAM2, "Sam"], [OPER, "Oper Ator"]],
};
const USERS: Record<string, Array<[string, string, string]>> = {
  "@ann": [[ANN, "Ann Example", "Ann"]],
  "@oper": [[OPER, "Oper Ator", ""]],
  "@outsider": [["U0OUTSIDE1", "Out Sider", "outsider"]],
};

function bot(slack: Record<string, unknown> = {}, opts: { fixture?: Record<string, unknown>; audience?: Record<string, string>; escalate?: boolean; members?: Record<string, Array<[string, string]>>; users?: Record<string, Array<[string, string, string]>> } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "opsbot-slack-post-test-"));
  dirs.push(dir);
  const root = join(dir, "bot");
  mkdirSync(root);
  spawnSync("git", ["init", "-q"], { cwd: root });
  writeFileSync(join(root, "opsbot.json"), JSON.stringify({
    name: "examplebot", mark: "🧪",
    streams: { slack: { bot_user: BOT, escalate_dm: ESC, events_file: join(dir, "cache", "slack-events.jsonl"), ...slack } },
  }, null, 2));
  mkdirSync(join(root, "bin"));
  writeFileSync(join(root, "bin", "screen"), SCREEN);
  chmodSync(join(root, "bin", "screen"), 0o755);
  mkdirSync(join(root, "policy"));
  writeFileSync(join(root, "policy", "internal.md"), "- no personal information\n");
  writeFileSync(join(root, "policy", "external.md"), "- no prices\n");
  if (opts.escalate !== false) {
    mkdirSync(join(root, "opsbot.d", "escalate.d"), { recursive: true });
    writeFileSync(join(root, "opsbot.d", "escalate.d", "10-test"), `#!/usr/bin/env bash\n[ -e "${dir}/escalate-fail" ] && exit 1\n{ cat; echo "---"; } >> "${dir}/escalations.log"\n`);
    chmodSync(join(root, "opsbot.d", "escalate.d", "10-test"), 0o755);
  }
  // the slack-axi stand-in; an `old-axi` file in the temp dir makes it a 1.4 without audience
  const bin = join(dir, "pathbin");
  mkdirSync(bin);
  const aud = join(dir, "audience");
  mkdirSync(aud);
  for (const [k, v] of Object.entries(opts.audience ?? AUDIENCE)) writeFileSync(join(aud, k), v);
  writeFileSync(join(bin, "slack-axi"), `#!/usr/bin/env bash
# audience and --version are reads, logged apart so the post path's calls stay as they were
case "$1" in audience|--version) printf '%s\\n' "$*" >> "${dir}/audience-calls.log" ;; *) printf '%s\\n' "$*" >> "${dir}/axi-calls.log" ;; esac
if [ "$1" = --version ]; then if [ -e "${dir}/old-axi" ]; then echo 1.4.1; else echo 1.6.0; fi; exit 0; fi
if [ "$1" = audience ]; then
  if [ -e "${dir}/old-axi" ]; then printf 'error: "Unknown command: audience"\\ncode: VALIDATION_ERROR\\n'; exit 1; fi
  if [ "$2" = --help ]; then echo "usage: slack-axi audience <channel> [flags]"; exit 0; fi
  f="${aud}/$2@$4"; [ -f "$f" ] || f="${aud}/$2"
  if [ -f "$f" ]; then cat "$f"; grep -q '^error:' "$f" && exit 1; exit 0; fi
  echo 'error: "no canned audience"'; exit 1
fi
case "$1 $2" in
  "auth mode") if [ -e "${dir}/human-mode" ]; then printf 'mode:\\n  mode: human\\n'; else printf 'mode:\\n  workspace: Example (${TEAM})\\n  mode: bot\\n'; fi ;;
  "draft send") if [ -e "${dir}/fail-send" ]; then echo 'error: "stand-in failure for send"'; exit 1; fi
    if [ -e "${dir}/scope-send" ]; then printf 'error: "Cannot upload attachments: token is missing the \`files:write\` scope; nothing was posted"\\ncode: SCOPE_MISSING\\n'; exit 1; fi; printf 'sent: d_1a2b3c4d\\nts: "1794400999.000100"\\n' ;;
  draft*) printf 'draft: d_1a2b3c4d\\nmode: bot\\n' ;;
  "members "*) f="${dir}/members/$2"; if [ -f "$f" ]; then cat "$f"; else echo 'error: "no canned members"'; exit 1; fi ;;
  "user "*) f="${dir}/users/$2"; if [ -f "$f" ]; then cat "$f"; else printf 'error: "No user found for %s"\\ncode: USER_NOT_FOUND\\n' "$2"; exit 1; fi ;;
  *) echo "error: no canned output for $*"; exit 1 ;;
esac
`);
  chmodSync(join(bin, "slack-axi"), 0o755);
  // members and user lookups for typed @names, in the TOON slack-axi prints
  mkdirSync(join(dir, "members"));
  mkdirSync(join(dir, "users"));
  for (const [conv, rows] of Object.entries(opts.members ?? MEMBERS)) writeFileSync(join(dir, "members", conv), `${encode({ channel: `#x (${conv})` })}\n${encode({ members: rows.map(([user, name]) => ({ user, name })) })}\n`);
  for (const [handle, rows] of Object.entries(opts.users ?? USERS)) writeFileSync(join(dir, "users", handle), `${encode({ workspace: `Example (${TEAM})` })}\n${encode({ users: rows.map(([id, name, display_name]) => ({ id, name, display_name, kind: "member" })) })}\n`);
  symlinkSync(NODE, join(bin, "node"));
  const preload = join(dir, "fake-slack.mjs");
  writeFileSync(preload, PRELOAD);
  writeFileSync(join(dir, "fixture.json"), JSON.stringify(opts.fixture ?? FIXTURE));
  const env: Record<string, string> = {
    PATH: `${bin}:/usr/bin:/bin`, HOME: dir, XDG_CONFIG_HOME: join(dir, "config"), XDG_CACHE_HOME: join(dir, "cache"),
    OPSBOT_SLACK_AXI: join(bin, "slack-axi"), SLACK_AXI_TOKEN: "xoxb-fake-test-token",
    NODE_OPTIONS: `--import ${preload}`, FAKE_SLACK: join(dir, "fixture.json"), FAKE_SLACK_LOG: join(dir, "slack-api.log"), TEST_DIR: dir,
  };
  const run = (args: string[], o: { input?: string; env?: Record<string, string> } = {}) => {
    const r = spawnSync("bash", [CLI, ...args], { cwd: root, encoding: "utf8", input: o.input ?? "", env: { ...env, ...(o.env ?? {}) }, timeout: 30000 });
    let json: Record<string, any> = {};
    try { json = JSON.parse(r.stdout.trim().split("\n").pop() || "{}"); } catch { json = {}; }
    return { code: r.status, out: r.stdout, err: r.stderr, json };
  };
  const lines = (f: string) => (existsSync(join(dir, f)) ? readFileSync(join(dir, f), "utf8").trim().split("\n").filter(Boolean) : []);
  const b = {
    dir, root, env, run,
    api: () => lines("slack-api.log").map((l) => JSON.parse(l)),
    axi: () => lines("axi-calls.log"),
    audience: () => lines("audience-calls.log"),
    screens: () => lines("screen-calls.jsonl").map((l) => JSON.parse(l)),
    escalations: () => (existsSync(join(dir, "escalations.log")) ? readFileSync(join(dir, "escalations.log"), "utf8").split("---\n").filter((s) => s.trim()) : []),
    /** The decision log: the posts/slack records of the log branch, read through the core. */
    log: () => readPosts(),
    mode: (m: string) => writeFileSync(join(dir, "screen-mode"), m),
  };
  // the log is the log branch's posts/slack sheet: the real core and gitsheets-axi behind the script
  commitOnBranch(root, { branch: "opsbot/log" });
  const c = coreForScripts(dir);
  Object.assign(env, c.env, { PATH: `${env.PATH}:${c.path}` });
  function readPosts(): Array<Record<string, any>> {
    const f = join(dir, "posts.json");
    rmSync(f, { force: true });
    const r = spawnSync(c.env.OPSBOT_CORE!, ["log", "read", "posts/slack", "--json-out", f], { cwd: root, encoding: "utf8", env });
    expect(r.status).toBe(0);
    return JSON.parse(readFileSync(f, "utf8")) as Array<Record<string, any>>;
  }
  return b;
}

/** Records written straight to the post log through the core, as an earlier post would have. */
function appendPosts(b: ReturnType<typeof bot>, lines: Array<Record<string, unknown>>): void {
  const r = spawnSync(b.env.OPSBOT_CORE!, ["log", "append", "posts/slack"], { cwd: b.root, encoding: "utf8", env: b.env, input: lines.map((l) => JSON.stringify(l)).join("\n") });
  expect(r.status).toBe(0);
}

/** A bot on the log branch (every bot is now): what the older tests called it. */
function onBranch(b: ReturnType<typeof bot>) {
  return { read: () => b.log() };
}

const SCREEN_ALL = { screen: { command: "bin/screen", policy: { internal: ["policy/internal.md"], external: ["policy/internal.md", "policy/external.md"] } } };
const posted = (b: ReturnType<typeof bot>) => b.axi().filter((l) => l.startsWith("draft send"));

test("node --check passes for the post script and the reference screen (which no test runs)", () => {
  expect(spawnSync(NODE, ["--check", join(SKILL, "scripts/slack-post.mjs")]).status).toBe(0);
  expect(spawnSync(NODE, ["--check", join(SKILL, "templates/screen/screen")]).status).toBe(0);
});

describe("classify: the destination from Slack's own data", () => {
  test("each class from fixtures, with the reason", () => {
    const b = bot({ operators: [OPER] });
    const cls = (conv: string) => { const r = b.run(["classify", conv]); expect(r.code).toBe(0); return r.json; };
    expect(cls(DMOP)).toMatchObject({ class: "operator-dm", why: `a DM with the operator ${OPER}` });
    expect(cls(ESC)).toMatchObject({ class: "operator-dm" });
    expect(cls(DMANN)).toMatchObject({ class: "internal", why: `a DM with ${ANN}, a full member` });
    expect(cls(DMGUEST)).toMatchObject({ class: "external", why: `a DM with ${GUEST}, a guest` });
    expect(cls(CHAN)).toMatchObject({ class: "internal", why: "not shared; all 2 members are full members" });
    expect(cls(CONNECT)).toMatchObject({ class: "external", why: "is_ext_shared is true" });
    expect(cls(GUESTS)).toMatchObject({ class: "external", why: `${GUEST} is a guest` });
    expect(cls(MPIM)).toMatchObject({ class: "external", why: `${EXT} is from another organization` });
    expect(cls(MISSING)).toMatchObject({ class: "unknown", why: "lookup failed: conversations.info: not_in_fixture" });
    expect(cls(BADUSER)).toMatchObject({ class: "unknown" });
    expect(cls(DOWN)).toMatchObject({ class: "unknown", why: "lookup failed: conversations.info: network down" });
  });

  test("a DM with a non-operator who is not in operators is internal; with no operators set, only escalate_dm is operator-dm", () => {
    const b = bot();
    expect(b.run(["classify", DMOP]).json.class).toBe("internal");
    expect(b.run(["classify", ESC]).json.class).toBe("operator-dm");
  });

  test("slack-axi audience is asked once, with max_members as its bound and the team when set", () => {
    const b = bot();
    b.run(["classify", CHAN]);
    expect(b.audience()).toEqual([`audience ${CHAN} --max-members 100`]);
    expect(b.api()).toEqual([]);
    const t = bot({ team: TEAM, screen: { max_members: 7 } });
    t.run(["classify", CHAN]);
    expect(t.audience()).toEqual([`audience ${CHAN} --max-members 7 --team ${TEAM}`]);
  });

  test("a large channel is external without listing everyone: by num_members, or once paging passes the bound", () => {
    const b = bot();
    expect(b.run(["classify", BIG]).json).toMatchObject({ class: "external", why: "5000 members, over max_members 100; not all checked" });
    expect(b.run(["classify", BIGPAGES]).json).toMatchObject({ class: "external", why: "over max_members 100 members; not all checked" });
    const raised = bot({ screen: { max_members: 1000 } });
    expect(raised.run(["classify", BIGPAGES]).json.class).toBe("unknown"); // 180 members, none resolved: not established
  });

  test("a class is cached for cache_seconds; unknown is never cached", () => {
    const b = bot();
    expect(b.run(["classify", CHAN]).json.cached).toBe(false);
    const n = b.audience().length;
    expect(b.run(["classify", CHAN]).json).toMatchObject({ class: "internal", cached: true });
    expect(b.audience().length).toBe(n);
    b.run(["classify", MISSING]);
    const m = b.audience().length;
    expect(b.run(["classify", MISSING]).json.cached).toBe(false);
    expect(b.audience().length).toBeGreaterThan(m);
    const cache = JSON.parse(readFileSync(join(b.dir, "cache", "slack-classes.json"), "utf8"));
    expect(Object.keys(cache.convs)).toEqual([CHAN]);
    expect(cache.team).toBe(TEAM);
    const off = bot({ screen: { cache_seconds: 0.001 } });
    off.run(["classify", CHAN]);
    const k = off.audience().length;
    spawnSync("sleep", ["0.05"]);
    expect(off.run(["classify", CHAN]).json.cached).toBe(false);
    expect(off.audience().length).toBeGreaterThan(k);
  });

  test("classify reads no token itself; the post's identity check reads slack-axi's store when SLACK_AXI_TOKEN is unset, and never prints it", () => {
    const b = bot();
    const store = join(b.dir, "config", "slack-axi");
    mkdirSync(join(store, "workspaces", TEAM), { recursive: true });
    writeFileSync(join(store, "config.json"), JSON.stringify({ default_team: TEAM }));
    writeFileSync(join(store, "workspaces", TEAM, "token.json"), JSON.stringify({ token: "xoxb-stored-fake-0000", team_id: TEAM }));
    expect(b.run(["classify", CHAN], { env: { SLACK_AXI_TOKEN: "" } }).json.class).toBe("internal");
    expect(b.api()).toEqual([]);
    const r = b.run(["post", CHAN, "x"], { env: { SLACK_AXI_TOKEN: "" } });
    expect(r.code).toBe(0);
    expect(new Set(b.api().map((c) => c.auth))).toEqual(new Set(["Bearer xoxb-stored-fake-0000"]));
    expect(r.out + r.err).not.toContain("xoxb-");
    const none = bot();
    expect(none.run(["classify", CHAN], { env: { SLACK_AXI_TOKEN: "" } }).json.class).toBe("internal");
    expect(none.run(["post", CHAN, "x"], { env: { SLACK_AXI_TOKEN: "" } }).json.error).toBe("could not confirm the posting identity: no slack-axi workspace to read the bot token from; nothing posted");
  });

  test("bots of the workspace are full members; another workspace of the same org, a deactivated account and an external bot are not", () => {
    const ch = (id: string, members: Member[]) => report({ id, name: "#x", kind: "channel" }, members);
    const b = bot({}, { audience: {
      C0BOTS0001: ch("C0BOTS0001", [bot_, ["U0OTHERB01", "bot", "bot"], [ANN, "full", ""]]),
      C0SIBL0001: ch("C0SIBL0001", [bot_, ["U0SIB00001", "other_workspace", "same org, other workspace (team T0SIB00001)"]]),
      C0GONE0001: ch("C0GONE0001", [bot_, [GONE, "deactivated", "deactivated"]]),
      C0EXTB0001: ch("C0EXTB0001", [bot_, ["U0EXTBOT01", "external", "other organization (team T0OTHER001)"]]),
      C0EMPT0001: ch("C0EMPT0001", []),
      D0NOUSER01: report({ id: "D0NOUSER01", name: "@x", kind: "im" }, [bot_]),
      C0BROKEN01: "workspace: Example (T0TEAM0001)\nconversation:\n  id: C0BROKEN01\n",
    } });
    const cls = (c: string) => b.run(["classify", c]).json;
    expect(cls("C0BOTS0001")).toMatchObject({ class: "internal", why: "not shared; all 3 members are full members" });
    expect(cls("C0SIBL0001")).toMatchObject({ class: "external", why: "U0SIB00001 is from another organization" });
    expect(cls("C0GONE0001")).toMatchObject({ class: "external", why: `${GONE} is deactivated` });
    expect(cls("C0EXTB0001")).toMatchObject({ class: "external", why: "U0EXTBOT01 is from another organization" });
    expect(cls("C0EMPT0001")).toMatchObject({ class: "unknown", why: "lookup failed: slack-axi audience listed no one" });
    expect(cls("D0NOUSER01")).toMatchObject({ class: "unknown", why: "lookup failed: slack-axi audience gave no user for the DM" });
    expect(cls("C0BROKEN01")).toMatchObject({ class: "unknown", why: "lookup failed: slack-axi audience printed no audience block" });
  });

  test("the report as slack-axi's own spec prints it parses: quoted names, a comma in a name, a single-channel guest", () => {
    const sample = [
      "workspace: \"Acme, Inc (T0TEAM0001)\"",
      "conversation:",
      "  id: C0SPEC0001",
      "  name: \"#proj-shared\"",
      "  kind: channel",
      "  is_member: true",
      "  is_shared: false",
      "  is_ext_shared: false",
      "  is_org_shared: false",
      "  is_pending_ext_shared: false",
      "  num_members: 4",
      "audience:",
      "  members_checked: 4 of 4",
      "  truncated: false",
      "  full: 2",
      "  guests: 1",
      "  external: 0",
      "  other_workspace: 0",
      "  deactivated: 0",
      "  bots: 1",
      "  unresolved: 0",
      "non_full_members[2]{id,name,why}:",
      "  U0GUEST002,\"Pat, \\\"P\\\" Partner\",single-channel guest",
      "  U0BUILD001,Build Bot,bot",
      "help[1]:",
      "  Add `--members` to list every member with its flags",
      "",
    ].join("\n");
    const b = bot({}, { audience: { C0SPEC0001: sample } });
    expect(b.run(["classify", "C0SPEC0001"]).json).toMatchObject({ class: "external", why: "U0GUEST002 is a single-channel guest" });
  });

  test("an older slack-axi without audience: every class is unknown, with the upgrade named", () => {
    const b = bot();
    writeFileSync(join(b.dir, "old-axi"), "");
    expect(b.run(["classify", CHAN]).json).toMatchObject({ class: "unknown", why: "lookup failed: slack-axi has no audience command; it needs 1.6.0 or later (npm install -g slack-axi@latest)" });
    // operator-dm needs audience too: unknown, so a screen still runs as external
    expect(b.run(["classify", ESC]).json.class).toBe("unknown");
  });
});

describe("status: the slack-axi audience row", () => {
  test("1.6.0 with audience is ok; an older one is missing with the upgrade", () => {
    expect(bot().run(["status"]).out).toMatch(/^ok\s+slack-axi-audience\s+slack-axi 1\.6\.0 has audience/m);
    const old = bot();
    writeFileSync(join(old.dir, "old-axi"), "");
    const out = old.run(["status"]).out;
    expect(out).toMatch(/^missing\s+slack-axi-audience\s+slack-axi 1\.4\.1 is older than 1\.6\.0/m);
    expect(out).toContain("fix: npm install -g slack-axi@latest");
  });
});

describe("post without a screen: posting as before, the class logged", () => {
  test("posts once through slack-axi at the reply address; the class and a hash are logged, never the text", () => {
    const b = bot();
    const r = b.run(["post", CHAN, "--reply", TS, "the report is attached"]);
    expect(r.code).toBe(0);
    expect(r.json).toMatchObject({ posted: true, conv: CHAN, ts: "1794400999.000100", class: "internal", screen: "skipped" });
    expect(b.axi()).toEqual(["auth mode", `draft ${CHAN} --reply ${TS} the report is attached`, "draft send d_1a2b3c4d"]);
    expect(b.screens()).toEqual([]);
    const [line] = b.log();
    expect(line).toMatchObject({ conv: CHAN, reply_to: TS, class: "internal", screen: "skipped", posted: true, ts: "1794400999.000100" });
    expect(line!.draft_sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(b.log())).not.toContain("report is attached");
  });

  test("a failed lookup does not stop the post; the text can come on stdin", () => {
    const b = bot();
    const r = b.run(["post", MISSING, "-"], { input: "from stdin\nsecond line" });
    expect(r.code).toBe(0);
    expect(r.json).toMatchObject({ posted: true, class: "unknown", screen: "skipped" });
    expect(posted(b)).toHaveLength(1);
  });

  test("bad usage posts nothing and asks Slack nothing: exit 2", () => {
    const b = bot();
    expect(b.run(["post"]).code).toBe(2);
    expect(b.run(["post", "general", "x"]).code).toBe(2);
    expect(b.run(["post", CHAN, "--reply", "yesterday", "x"]).code).toBe(2);
    expect(b.run(["post", CHAN, "  \n"]).code).toBe(2);
    expect(b.run(["post", CHAN, "one", "two"]).code).toBe(2);
    expect(b.run(["post", CHAN, "--loud", "x"]).code).toBe(2);
    expect(b.axi()).toEqual([]);
    expect(b.api()).toEqual([]);
    rmSync(join(b.root, "opsbot.json"));
    expect(b.run(["post", CHAN, "x"]).code).toBe(2);
  });

  test("slack-axi in human mode, or a failed send: exit 1, logged as not posted", () => {
    const b = bot();
    writeFileSync(join(b.dir, "human-mode"), "");
    const r = b.run(["post", CHAN, "x"]);
    expect(r.code).toBe(1);
    expect(r.json.error).toContain("bot mode");
    expect(b.axi()).toEqual(["auth mode"]);
    rmSync(join(b.dir, "human-mode"));
    writeFileSync(join(b.dir, "fail-send"), "");
    const s = b.run(["post", CHAN, "x"]);
    expect(s.code).toBe(1);
    expect(s.json.error).toContain("stand-in failure for send");
    expect(b.log().map((l) => l.posted)).toEqual([false, false]);
  });
});

describe("post with a screen", () => {
  test("the screen gets exactly the draft, the class and the policy files joined in order; pass posts", () => {
    const b = bot(SCREEN_ALL);
    const r = b.run(["post", GUESTS, "--reply", TS, "draft for the channel"]);
    expect(r.code).toBe(0);
    expect(r.json).toMatchObject({ posted: true, class: "external", screen: "pass" });
    expect(b.screens()).toEqual([{ draft: "draft for the channel", destination_class: "external", policy: "- no personal information\n\n- no prices" }]);
    expect(posted(b)).toHaveLength(1);
    const i = bot(SCREEN_ALL);
    i.run(["post", CHAN, "x"]);
    expect(i.screens()).toEqual([{ draft: "x", destination_class: "internal", policy: "- no personal information" }]);
  });

  test("operator-dm never calls the screen, by operators or by escalate_dm", () => {
    const b = bot({ ...SCREEN_ALL, operators: [OPER] });
    b.mode("error");
    expect(b.run(["post", DMOP, "x"]).json).toMatchObject({ posted: true, class: "operator-dm", screen: "skipped" });
    expect(b.run(["post", ESC, "y"]).json).toMatchObject({ posted: true, class: "operator-dm", screen: "skipped" });
    expect(b.screens()).toEqual([]);
    expect(b.escalations()).toEqual([]);
  });

  test("a class with no policy list is not screened: only external named, an internal DM posts unscreened", () => {
    const b = bot({ screen: { command: "bin/screen", policy: { external: ["policy/internal.md", "policy/external.md"] } } });
    expect(b.run(["post", DMANN, "x"]).json).toMatchObject({ posted: true, class: "internal", screen: "skipped" });
    expect(b.screens()).toEqual([]);
  });

  test("unknown is screened with the external policy, as unknown", () => {
    const b = bot(SCREEN_ALL);
    b.run(["post", MISSING, "x"]);
    expect(b.screens()).toEqual([{ draft: "x", destination_class: "unknown", policy: "- no personal information\n\n- no prices" }]);
  });

  test("a blocked draft is never posted: exit 3 with the passage and the reason; the log has the reason, not the passage", () => {
    const b = bot(SCREEN_ALL);
    b.mode("block");
    const r = b.run(["post", CONNECT, "--reply", TS, "sure, the rate is 180 an hour"]);
    expect(r.code).toBe(3);
    expect(r.json).toMatchObject({ posted: false, class: "external", screen: "block", passage: "the rate is 180 an hour", reason: "prices are not said outside" });
    expect(b.axi()).toEqual([]);
    expect(b.log()).toEqual([expect.objectContaining({ class: "external", screen: "block", reason: "prices are not said outside", posted: false })]);
    expect(JSON.stringify(b.log())).not.toContain("180");
    expect(b.escalations()).toEqual([]);
  });

  for (const [mode, error] of [["error", "exit 1: model gateway refused the key"], ["garbage", "the output was not JSON"], ["maybe", 'unknown verdict: "maybe"'], ["sleep", "timed out after 1 s"]] as const) {
    test(`a screen that fails (${mode}) posts nothing: exit 4, the operator told once per outage`, () => {
      const b = bot({ screen: { ...SCREEN_ALL.screen, timeout_seconds: 1 } });
      b.mode(mode);
      const first = b.run(["post", CONNECT, "x"]);
      expect(first.code).toBe(4);
      expect(first.json).toMatchObject({ posted: false, class: "external", screen: "error", error, operator: "the operator was told" });
      const second = b.run(["post", GUESTS, "y"]);
      expect(second.code).toBe(4);
      expect(second.json.operator).toBe("the operator was already told about this outage");
      expect(b.axi()).toEqual([]);
      const told = b.escalations();
      expect(told).toHaveLength(1);
      expect(told[0]).toStartWith("🧪 examplebot could not screen a reply to a external conversation");
      expect(told[0]).toContain(error);
      expect(told[0]).not.toContain("x\n");
      expect(b.log().map((l) => [l.screen, l.posted])).toEqual([["error", false], ["error", false]]);
    });
  }

  test("a verdict ends the outage: the next failure tells the operator again", () => {
    const b = bot(SCREEN_ALL);
    b.mode("error");
    b.run(["post", CONNECT, "x"]);
    expect(existsSync(join(b.root, ".git", "opsbot-slack-screen"))).toBe(true);
    b.mode("block");
    expect(b.run(["post", CONNECT, "x"]).code).toBe(3);
    expect(existsSync(join(b.root, ".git", "opsbot-slack-screen"))).toBe(false);
    b.mode("error");
    b.run(["post", CONNECT, "x"]);
    expect(b.escalations()).toHaveLength(2);
  });

  test("when no escalation script succeeds the marker is not kept, so the next failure tries again", () => {
    const b = bot(SCREEN_ALL);
    b.mode("error");
    writeFileSync(join(b.dir, "escalate-fail"), "");
    expect(b.run(["post", CONNECT, "x"]).json.operator).toBe("could not tell the operator: every escalation script failed");
    expect(existsSync(join(b.root, ".git", "opsbot-slack-screen"))).toBe(false);
    rmSync(join(b.dir, "escalate-fail"));
    expect(b.run(["post", CONNECT, "x"]).json.operator).toBe("the operator was told");
    const none = bot(SCREEN_ALL, { escalate: false });
    none.mode("error");
    expect(none.run(["post", CONNECT, "x"]).json.operator).toBe("could not tell the operator: no script in opsbot.d/escalate.d/");
  });

  test("an unusable screen setting posts nothing for a screened class: exit 2", () => {
    const outside = bot({ screen: { command: "/bin/true", policy: { external: ["policy/external.md"] } } });
    const r = outside.run(["post", CONNECT, "x"]);
    expect(r.code).toBe(2);
    expect(r.json.error).toContain("must be a path inside the repo");
    expect(outside.axi()).toEqual([]);
    const missing = bot({ screen: { command: "bin/screen", policy: { external: ["policy/nope.md"] } } });
    expect(missing.run(["post", CONNECT, "x"]).code).toBe(2);
    expect(missing.screens()).toEqual([]);
    // the operator's DM is never screened, so a broken setting does not stop it
    expect(missing.run(["post", ESC, "x"]).code).toBe(0);
  });

  test("--dry-run classifies and screens, and posts nothing", () => {
    const b = bot(SCREEN_ALL);
    const r = b.run(["post", CONNECT, "--dry-run", "x"]);
    expect(r.code).toBe(0);
    expect(r.json).toMatchObject({ posted: false, dry_run: true, would_post: true, class: "external", screen: "pass" });
    expect(b.screens()).toHaveLength(1);
    expect(b.axi()).toEqual([]);
    expect(b.log()).toEqual([expect.objectContaining({ dry_run: true, posted: false })]);
  });
});

describe("status: the screen row", () => {
  test("absent screen adds no row; a usable one is ok; a broken one is differs", () => {
    const b = bot(SCREEN_ALL);
    expect(b.run(["status"]).out).toMatch(/^ok\s+screen\s+bin\/screen; screens internal and external/m);
    const broken = bot({ screen: { command: "bin/nope", policy: { external: ["policy/gone.md"] } } });
    const out = broken.run(["status"]).out;
    expect(out).toMatch(/^differs\s+screen\s+command is not an executable file: bin\/nope; policy file missing: policy\/gone\.md/m);
    expect(bot().run(["status"]).out).not.toMatch(/\bscreen\b/);
  });
});

describe("the posting identity", () => {
  const someone = { ...FIXTURE, "auth.test": { ok: true, team_id: TEAM, user_id: ANN, user: "ann" } };
  const authCalls = (b: ReturnType<typeof bot>) => b.api().filter((c) => c.method === "auth.test");

  test("a token that is not bot_user's refuses the post: exit 5, nothing sent, logged", () => {
    const b = bot({}, { fixture: someone });
    const r = b.run(["post", CHAN, "--reply", TS, "hello"]);
    expect(r.code).toBe(5);
    expect(r.json).toMatchObject({ posted: false, conv: CHAN, identity: { user: ANN, name: "ann" } });
    expect(r.json.error).toContain(`slack-axi would post as ${ANN} (ann), not as bot_user ${BOT}`);
    expect(b.axi()).toEqual([]);
    expect(b.log()).toEqual([expect.objectContaining({ posted: false, error: r.json.error })]);
    expect(r.out + r.err).not.toContain("xoxb-fake");
  });

  test("an auth.test that fails refuses too", () => {
    const b = bot({}, { fixture: { ...FIXTURE, "auth.test": { ok: false, error: "invalid_auth" } } });
    const r = b.run(["post", ESC, "hello"]);
    expect(r.code).toBe(5);
    expect(r.json.error).toBe("could not confirm the posting identity: auth.test: invalid_auth; nothing posted");
    expect(b.axi()).toEqual([]);
  });

  test("a match posts, and is cached under the token: a changed token is asked again", () => {
    const b = bot();
    expect(b.run(["post", ESC, "one"]).code).toBe(0);
    const first = authCalls(b).length;
    expect(b.run(["post", ESC, "two"]).code).toBe(0);
    expect(authCalls(b).length).toBe(first); // class and identity both cached
    const cache = JSON.parse(readFileSync(join(b.dir, "cache", "slack-classes.json"), "utf8"));
    expect(cache.identity).toMatchObject({ user: BOT, team: TEAM });
    expect(cache.identity.token).toMatch(/^[0-9a-f]{16}$/);
    expect(JSON.stringify(cache)).not.toContain("xoxb-");
    expect(b.run(["post", ESC, "three"], { env: { SLACK_AXI_TOKEN: "xoxb-another-fake-token" } }).code).toBe(0);
    expect(authCalls(b).length).toBe(first + 1);
    expect(authCalls(b).at(-1)!.auth).toBe("Bearer xoxb-another-fake-token");
  });

  test("a mismatch is never cached: the next post asks again", () => {
    const b = bot({}, { fixture: someone });
    b.run(["post", ESC, "x"]);
    const n = authCalls(b).length;
    expect(b.run(["post", ESC, "x"]).code).toBe(5);
    expect(authCalls(b).length).toBe(n + 1);
  });

  test("with bot_user unset nothing is checked; --dry-run does not check", () => {
    const b = bot({ bot_user: undefined }, { fixture: someone });
    expect(b.run(["post", ESC, "x"]).code).toBe(0);
    const d = bot({}, { fixture: someone });
    expect(d.run(["post", ESC, "--dry-run", "x"]).json).toMatchObject({ dry_run: true, would_post: true });
  });

  test("the token is resolved in slack-axi's order: team, then default, then the only one", () => {
    const b = bot({ team: "T0SECOND01" });
    const store = join(b.dir, "config", "slack-axi");
    for (const [team, tok] of [[TEAM, "xoxb-default-fake"], ["T0SECOND01", "xoxb-second-fake"]]) {
      mkdirSync(join(store, "workspaces", team!), { recursive: true });
      writeFileSync(join(store, "workspaces", team!, "token.json"), JSON.stringify({ token: tok, team_id: team }));
    }
    writeFileSync(join(store, "config.json"), JSON.stringify({ default_team: TEAM }));
    b.run(["post", ESC, "x"], { env: { SLACK_AXI_TOKEN: "", SLACK_AXI_TEAM: TEAM } });
    expect(new Set(authCalls(b).map((c) => c.auth))).toEqual(new Set(["Bearer xoxb-second-fake"]));
  });

  test("status: the identity row is ok on a match, differs on a mismatch, missing without a token", () => {
    expect(bot().run(["status"]).out).toMatch(new RegExp(`^ok\\s+identity\\s+posts as ${BOT}, bot_user`, "m"));
    expect(bot({}, { fixture: someone }).run(["status"]).out).toMatch(new RegExp(`^differs\\s+identity\\s+posts as ${ANN} \\(ann\\), not bot_user ${BOT}`, "m"));
    const none = bot().run(["status"], { env: { SLACK_AXI_TOKEN: "" } });
    expect(none.out).toMatch(/^missing\s+identity\s+no posting identity: no slack-axi workspace to read the bot token from/m);
    expect(none.out + none.err).not.toContain("xoxb-fake");
  });

  test("streams.slack.config_dir: the bot's own store wins over the caller's, and status checks it", () => {
    const b = bot({ config_dir: "~/bot-slack-axi" });
    const store = (base: string, tok: string) => {
      mkdirSync(join(base, "workspaces", TEAM), { recursive: true });
      writeFileSync(join(base, "workspaces", TEAM, "token.json"), JSON.stringify({ token: tok, team_id: TEAM }));
      writeFileSync(join(base, "config.json"), JSON.stringify({ default_team: TEAM }));
    };
    const person = join(b.dir, "config", "slack-axi");
    store(person, "xoxb-person-fake");
    // before the bot's store exists: status says so, with the login that makes it
    const before = b.run(["status"], { env: { SLACK_AXI_TOKEN: "" } });
    expect(before.out).toMatch(/^missing\s+config_dir\s+~\/bot-slack-axi does not exist/m);
    expect(before.out).toContain("fix: SLACK_AXI_CONFIG_DIR=~/bot-slack-axi slack-axi auth login");
    store(join(b.dir, "bot-slack-axi"), "xoxb-botstore-fake");
    // a caller whose shell points slack-axi at the person's store still posts from the bot's
    b.run(["post", ESC, "x"], { env: { SLACK_AXI_TOKEN: "", SLACK_AXI_CONFIG_DIR: person } });
    expect(new Set(authCalls(b).map((c) => c.auth))).toEqual(new Set(["Bearer xoxb-botstore-fake"]));
    const st = b.run(["status"], { env: { SLACK_AXI_TOKEN: "", SLACK_AXI_CONFIG_DIR: person } });
    expect(st.out).toMatch(/^ok\s+config_dir\s+slack-axi uses ~\/bot-slack-axi/m);
    expect(st.out).toMatch(new RegExp(`^ok\\s+identity\\s+posts as ${BOT}, bot_user`, "m"));
  });
});

describe("peer bots: the loop guard", () => {
  // Another bot the same operator runs, heard in one shared channel. Invented ids throughout.
  const PEER = "U0PEER0001";
  const PEER_BOT = "B0PEER0001";
  const OWN_BOT = "B0BOT00001";
  const PCHAN = "C0PEERCH01";
  const ROOT = "1794402000.002000";
  const PEERS = { peers: [{ name: "deskbot", user: PEER, bot_id: PEER_BOT, channels: [PCHAN] }], operators: [OPER] };
  const audience = { ...AUDIENCE, [PCHAN]: report({ id: PCHAN, name: "#bots", kind: "channel" }, [bot_, [PEER, "bot", "bot"], [ANN, "full", ""]]) };
  let n = 0;
  const msg = (who: "me" | "peer" | "ann" | "oper-app" | "other", text = "words") => {
    const ts = `1794402${String(100 + n++).padStart(3, "0")}.000100`;
    if (who === "me") return { type: "message", user: BOT, bot_id: OWN_BOT, text, ts };
    if (who === "peer") return { type: "message", user: PEER, bot_id: PEER_BOT, text, ts };
    if (who === "oper-app") return { type: "message", user: OPER, bot_id: "B0ASSIST01", text, ts };
    if (who === "other") return { type: "message", subtype: "bot_message", bot_id: "B0OTHER001", text, ts };
    return { type: "message", user: ANN, text, ts };
  };
  const thread = (...who: Parameters<typeof msg>[0][]) => ({ ...FIXTURE, "conversations.replies": { ok: true, messages: who.map((w) => msg(w)), has_more: false } });
  const replies = (b: ReturnType<typeof bot>) => b.api().filter((c) => c.method === "conversations.replies");

  test("a reply in a peer thread is posted while the run is under peer_turns; the next bot-only turn is refused: exit 6, nothing sent, logged", () => {
    // root by a person, then five bot turns: this post is the sixth
    const b = bot(PEERS, { fixture: thread("ann", "peer", "me", "peer", "me", "peer"), audience });
    const ok = b.run(["post", PCHAN, "--reply", ROOT, "done, the batch is filed"]);
    expect(ok.code).toBe(0);
    expect(ok.json).toMatchObject({ posted: true, peer: "deskbot" });
    expect(replies(b)).toEqual([expect.objectContaining({ p: expect.objectContaining({ channel: PCHAN, ts: ROOT, limit: "200" }), auth: "Bearer xoxb-fake-test-token" })]);
    const no = b.run(["post", PCHAN, "--reply", ROOT, "anything else?"]);
    expect(no.code).toBe(6);
    expect(no.json).toMatchObject({ posted: false, conv: PCHAN, screen: "skipped", peer_guard: "turns", peer: "deskbot", error: "6 turns between bots with no person; ask the operator" });
    expect(no.json.next).toContain("@mention of an operator");
    expect(posted(b)).toHaveLength(1);
    // the thread was read once: the bot's own post was added to the cached thread
    expect(replies(b)).toHaveLength(1);
    const log = b.log();
    expect(log.at(-1)).toMatchObject({ conv: PCHAN, reply_to: ROOT, peer: "deskbot", peer_guard: "turns", posted: false, screen: "skipped" });
    expect(log[0]).toMatchObject({ peer: "deskbot", posted: true });
    expect(JSON.stringify(b.log())).not.toContain("anything else");
    const cache = readFileSync(join(b.dir, "cache", "slack-classes.json"), "utf8");
    expect(JSON.parse(cache).threads[`${PCHAN}:${ROOT}`].senders).toEqual(["h", "p:deskbot", "s", "p:deskbot", "s", "p:deskbot", "s"]);
    expect(cache).not.toContain("words");
  });

  describe("a peer named by bot id alone (a webhook's posts)", () => {
    const HOOK = "B0PEER0002";
    const HOOK_PEERS = { peers: [{ name: "hookbot", bot_id: HOOK, channels: [PCHAN] }], operators: [OPER] };
    // a webhook post: no user, the webhook's bot_id, subtype bot_message
    const hookThread = (...who: ("hook" | "me" | "ann")[]) => ({
      ...FIXTURE,
      "conversations.replies": { ok: true, has_more: false, messages: who.map((w) => (w === "hook" ? { type: "message", subtype: "bot_message", bot_id: HOOK, text: "words", ts: `1794402${String(100 + n++).padStart(3, "0")}.000100` } : msg(w === "me" ? "me" : "ann"))) },
    });

    test("its posts count in the loop guard: under peer_turns posts, the next bot-only turn is refused; the senders are cached", () => {
      const b = bot(HOOK_PEERS, { fixture: hookThread("ann", "hook", "me", "hook", "me", "hook"), audience });
      const ok = b.run(["post", PCHAN, "--reply", ROOT, "done"]);
      expect(ok.code).toBe(0);
      expect(ok.json).toMatchObject({ posted: true, peer: "hookbot" });
      const no = b.run(["post", PCHAN, "--reply", ROOT, "anything else?"]);
      expect(no.code).toBe(6);
      expect(no.json).toMatchObject({ peer_guard: "turns", peer: "hookbot", error: "6 turns between bots with no person; ask the operator" });
      expect(replies(b)).toHaveLength(1);
      const cache = JSON.parse(readFileSync(join(b.dir, "cache", "slack-classes.json"), "utf8"));
      expect(cache.threads[`${PCHAN}:${ROOT}`].senders).toEqual(["h", "p:hookbot", "s", "p:hookbot", "s", "p:hookbot", "s"]);
      expect(b.log()[0]).toMatchObject({ peer: "hookbot", posted: true });
    });

    test("its threads count toward the hourly cap; another bot's bot_id is not the peer, but is guarded as an app", () => {
      const b = bot({ ...HOOK_PEERS, peer_posts_per_hour: 2 }, { fixture: hookThread("hook"), audience });
      const recent = new Date(Date.now() - 60000).toISOString().replace(/\.\d{3}Z$/, "Z");
      appendPosts(b, [1, 2].map((k) => ({ at: recent, conv: PCHAN, class: "internal", posted: true, peer: "hookbot", draft_sha256: String(k).repeat(64) })));
      expect(b.run(["post", PCHAN, "--reply", ROOT, "x"]).json).toMatchObject({ peer_guard: "hourly", peer: "hookbot" });
      const other = bot({ ...HOOK_PEERS, peer_posts_per_hour: 1 }, { fixture: thread("ann", "other", "me", "other"), audience });
      const r = other.run(["post", PCHAN, "--reply", ROOT, "x"]);
      expect(r.code).toBe(0);
      expect(r.json).toMatchObject({ posted: true, peer: "app" });
      expect(other.run(["post", PCHAN, "--reply", ROOT, "y"]).json).toMatchObject({ peer_guard: "hourly", peer: "app" });
    });

    test("the bot's own bot_id listed as a peer's is never a peer: the bot's own run is not a loop", () => {
      const b = bot({ bot_id: OWN_BOT, peers: [{ name: "mine", bot_id: OWN_BOT, channels: [PCHAN] }], operators: [OPER] }, {
        fixture: { ...FIXTURE, "conversations.replies": { ok: true, has_more: false, messages: Array.from({ length: 8 }, (_, k) => ({ type: "message", subtype: "bot_message", bot_id: OWN_BOT, text: "words", ts: `1794409${String(100 + k).padStart(3, "0")}.000100` })) } },
        audience,
      });
      const r = b.run(["post", PCHAN, "--reply", ROOT, "x"]);
      expect(r.code).toBe(0);
      expect(r.json).not.toHaveProperty("peer");
    });
  });

  test("the root counts: a peer's mention and five replies make six, refused", () => {
    const b = bot(PEERS, { fixture: thread("peer", "me", "peer", "me", "peer", "me"), audience });
    expect(b.run(["post", PCHAN, "--reply", ROOT, "x"]).json).toMatchObject({ peer_guard: "turns", error: "6 turns between bots with no person; ask the operator" });
  });

  test("a person's message resets the count, an operator's post through an app too; other apps count as bot turns and do not reset", () => {
    expect(bot(PEERS, { fixture: thread("peer", "me", "peer", "me", "peer", "me", "ann"), audience }).run(["post", PCHAN, "--reply", ROOT, "x"]).code).toBe(0);
    expect(bot(PEERS, { fixture: thread("peer", "me", "peer", "me", "peer", "me", "oper-app", "peer"), audience }).run(["post", PCHAN, "--reply", ROOT, "x"]).code).toBe(0);
    const other = bot(PEERS, { fixture: thread("ann", "peer", "me", "other", "peer", "me", "other", "peer", "me"), audience });
    expect(other.run(["post", PCHAN, "--reply", ROOT, "x"]).json).toMatchObject({ peer_guard: "turns", error: "8 turns between bots with no person; ask the operator" });
    // An app alone with the bot is a run too: five turns post, the sixth is refused.
    const app = bot(PEERS, { fixture: thread("ann", "other", "me", "other", "me", "other"), audience });
    expect(app.run(["post", PCHAN, "--reply", ROOT, "x"]).json).toMatchObject({ posted: true, peer: "app" });
    expect(app.run(["post", PCHAN, "--reply", ROOT, "y"]).json).toMatchObject({ peer_guard: "turns", peer: "app", error: "6 turns between bots with no person; ask the operator" });
  });

  test("peer_turns is the setting; a run of the bot alone, with no peer in it, is not a loop", () => {
    expect(bot({ ...PEERS, peer_turns: 2 }, { fixture: thread("ann", "peer", "me"), audience }).run(["post", PCHAN, "--reply", ROOT, "x"]).json).toMatchObject({ peer_guard: "turns", error: "2 turns between bots with no person; ask the operator" });
    const alone = bot(PEERS, { fixture: thread("peer", "ann", "me", "me", "me", "me", "me", "me", "me"), audience });
    expect(alone.run(["post", PCHAN, "--reply", ROOT, "x"]).code).toBe(0);
  });

  test("a draft that @mentions an operator gets through once per run; a second ask in the same run is refused", () => {
    const b = bot(PEERS, { fixture: thread("ann", "peer", "me", "peer", "me", "peer", "me"), audience });
    expect(b.run(["post", PCHAN, "--reply", ROOT, "x"]).code).toBe(6);
    const ask = b.run(["post", PCHAN, "--reply", ROOT, `<@${OPER}> we disagree on the rule; which way?`]);
    expect(ask.code).toBe(0);
    const again = b.run(["post", PCHAN, "--reply", ROOT, `<@${OPER}> still waiting`]);
    expect(again.code).toBe(6);
    expect(again.json.next).toContain("already asked the operator");
    expect(posted(b)).toHaveLength(1);
  });

  test("the hourly cap: posts to a peer in one channel are counted from the log; another channel and a post with no peer are not limited", () => {
    const b = bot({ ...PEERS, peer_posts_per_hour: 2 }, { audience });
    expect(b.run(["post", PCHAN, `<@${PEER}> can you take the batch?`]).code).toBe(0);
    expect(b.run(["post", PCHAN, `<@${PEER}> and the next one?`]).code).toBe(0);
    const third = b.run(["post", PCHAN, `<@${PEER}> one more?`]);
    expect(third.code).toBe(6);
    expect(third.json).toMatchObject({ peer_guard: "hourly", peer: "deskbot", error: `2 posts to bots in ${PCHAN} in the last hour; ask the operator` });
    expect(b.run(["post", PCHAN, "a note for the people here"]).code).toBe(0);
    expect(b.run(["post", CHAN, `<@${PEER}> elsewhere`]).code).toBe(0);
    expect(posted(b)).toHaveLength(4);
    // top-level posts read no thread
    expect(replies(b)).toEqual([]);
  });

  test("the hourly cap counts the last hour only: older posts to a peer do not count", () => {
    const b = bot({ ...PEERS, peer_posts_per_hour: 2 }, { audience });
    const old = new Date(Date.now() - 3700000).toISOString().replace(/\.\d{3}Z$/, "Z");
    appendPosts(b, [1, 2].map((n) => ({ at: old, conv: PCHAN, class: "internal", posted: true, peer: "deskbot", draft_sha256: String(n).repeat(64) })));
    expect(b.run(["post", PCHAN, `<@${PEER}> fresh hour`]).code).toBe(0);
  });

  test("a peer thread that cannot be read refuses the reply: exit 6, unreadable", () => {
    const b = bot(PEERS, { fixture: { ...FIXTURE, "conversations.replies": { ok: false, error: "missing_scope" } }, audience });
    const r = b.run(["post", PCHAN, "--reply", ROOT, "x"]);
    expect(r.code).toBe(6);
    expect(r.json).toMatchObject({ peer_guard: "unreadable", error: "could not read the thread to count turns between bots: conversations.replies: missing_scope; nothing posted" });
    expect(posted(b)).toEqual([]);
    expect(r.out + r.err).not.toContain("xoxb-fake");
  });

  test("a long thread is read page by page, and the newest messages decide", () => {
    const page1 = { ok: true, messages: ["ann", "peer", "me"].map((w) => msg(w as any)), has_more: true, response_metadata: { next_cursor: "1" } };
    const page2 = { ok: true, messages: ["peer", "me", "peer", "me", "peer", "me"].map((w) => msg(w as any)), has_more: false };
    const b = bot(PEERS, { fixture: { ...FIXTURE, "conversations.replies": [page1, page2] }, audience });
    expect(b.run(["post", PCHAN, "--reply", ROOT, "x"]).json).toMatchObject({ peer_guard: "turns" });
    expect(replies(b).map((c) => c.p.cursor ?? null)).toEqual([null, "1"]);
  });

  test("a thread with no peer in it, and any conversation outside the peers' channels, is posted as before with no extra read", () => {
    const b = bot(PEERS, { fixture: thread("ann", "me", "me", "me", "me", "me", "me", "me"), audience });
    const r = b.run(["post", PCHAN, "--reply", ROOT, "x"]);
    expect(r.code).toBe(0);
    expect(r.json).not.toHaveProperty("peer");
    expect(b.log()[0]).not.toHaveProperty("peer");
    const c = bot(PEERS, { fixture: thread("peer", "me", "peer", "me", "peer", "me", "peer"), audience });
    expect(c.run(["post", CHAN, "--reply", ROOT, "x"]).code).toBe(0);
    expect(replies(c)).toEqual([]);
  });

  test("--dry-run runs the guard and posts nothing", () => {
    const b = bot(PEERS, { fixture: thread("ann", "peer", "me", "peer", "me", "peer", "me"), audience });
    expect(b.run(["post", PCHAN, "--reply", ROOT, "--dry-run", "x"]).code).toBe(6);
    expect(posted(b)).toEqual([]);
  });

  test("peers do not change the destination class: a channel with a peer in it is internal", () => {
    const r = bot(PEERS, { audience }).run(["classify", PCHAN]);
    expect(r.json).toMatchObject({ class: "internal" });
  });

  test("status: a peer-channels row, ok when the bot is in each listed channel, differs when it is not", () => {
    expect(bot(PEERS, { audience }).run(["status"]).out).toMatch(new RegExp(`^ok\\s+peer-channels\\s+a member of ${PCHAN}`, "m"));
    const out = { ...audience, [PCHAN]: report({ id: PCHAN, name: "#bots", kind: "channel", is_member: false }, [[PEER, "bot", "bot"], [ANN, "full", ""]]) };
    const r = bot(PEERS, { audience: out }).run(["status"]);
    expect(r.out).toMatch(new RegExp(`^differs\\s+peer-channels\\s+not a member of ${PCHAN}`, "m"));
    expect(r.out).toMatch(/^\s+fix: invite the bot/m);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(new RegExp(`^ok\\s+peers\\s+deskbot \\(${PEER}\\) in ${PCHAN}`, "m"));
    expect(bot({ escalate_dm: ESC }, { audience }).run(["status"]).out).not.toMatch(/peer/);
  });

  test("the hourly cap counts from the branch; a log it cannot read refuses", () => {
    const b = bot({ ...PEERS, peer_posts_per_hour: 2 }, { audience });
    onBranch(b);
    expect(b.run(["post", PCHAN, `<@${PEER}> can you take the batch?`]).code).toBe(0);
    expect(b.run(["post", PCHAN, `<@${PEER}> and the next one?`]).code).toBe(0);
    const third = b.run(["post", PCHAN, `<@${PEER}> one more?`]);
    expect(third.code).toBe(6);
    expect(third.json).toMatchObject({ peer_guard: "hourly", error: `2 posts to bots in ${PCHAN} in the last hour; ask the operator` });
    const broken = join(b.dir, "broken-gitsheets");
    writeFileSync(broken, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    const blind = b.run(["post", PCHAN, `<@${PEER}> and?`], { env: { OPSBOT_GITSHEETS_AXI: broken } });
    expect(blind.code).toBe(6);
    expect(blind.json.error).toContain("cannot be read");
    expect(posted(b)).toHaveLength(2);
  });

  describe("an answer to a person is not a post to a peer", () => {
    const recent = () => new Date(Date.now() - 60000).toISOString().replace(/\.\d{3}Z$/, "Z");
    /** k earlier posts to the peer in PCHAN, in the log format from before peer_exempt. */
    let seq = 0;
    const counted = (b: ReturnType<typeof bot>, k: number, extra: Record<string, unknown> = {}) =>
      appendPosts(b, Array.from({ length: k }, () => ({ at: recent(), conv: PCHAN, class: "internal", posted: true, peer: "deskbot", draft_sha256: (++seq).toString(16).padStart(64, "0"), ...extra })));

    test("a reply where a person spoke last, in a thread with a peer in it, posts at the hourly limit and is not counted", () => {
      const b = bot({ ...PEERS, peer_posts_per_hour: 2 }, { fixture: thread("ann", "peer", "me", "peer", "ann"), audience });
      counted(b, 2);
      const r = b.run(["post", PCHAN, "--reply", ROOT, "yes, the batch went out at noon"]);
      expect(r.code).toBe(0);
      expect(r.json).toMatchObject({ posted: true, peer: "deskbot", peer_exempt: "answers_person" });
      expect(b.log().at(-1)).toMatchObject({ conv: PCHAN, reply_to: ROOT, posted: true, peer: "deskbot", peer_exempt: "answers_person" });
      // the bot's own posts after the person's message do not change who it is answering
      const again = b.run(["post", PCHAN, "--reply", ROOT, "and the second one at two"]);
      expect(again.json).toMatchObject({ posted: true, peer_exempt: "answers_person" });
      expect(posted(b)).toHaveLength(2);
      // neither counted: a post to the peer is still refused at 2, not 4
      expect(b.run(["post", PCHAN, `<@${PEER}> can you take the next batch?`]).json).toMatchObject({ peer_guard: "hourly", error: `2 posts to bots in ${PCHAN} in the last hour; ask the operator` });
    });

    test("an operator's post through an app is a person; another app after the person makes the reply one to that app, counted", () => {
      const oper = bot({ ...PEERS, peer_posts_per_hour: 1 }, { fixture: thread("peer", "me", "oper-app"), audience });
      counted(oper, 1);
      expect(oper.run(["post", PCHAN, "--reply", ROOT, "x"]).json).toMatchObject({ posted: true, peer_exempt: "answers_person" });
      const other = bot({ ...PEERS, peer_posts_per_hour: 1 }, { fixture: thread("peer", "ann", "other", "me"), audience });
      counted(other, 1);
      expect(other.run(["post", PCHAN, "--reply", ROOT, "x"]).json).toMatchObject({ peer_guard: "hourly", peer: "deskbot,app" });
    });

    test("an answer to a person does not need the post log: one it cannot read does not refuse it", () => {
      const b = bot({ ...PEERS, peer_posts_per_hour: 2 }, { fixture: thread("peer", "ann"), audience });
      const broken = join(b.dir, "broken-gitsheets");
      writeFileSync(broken, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
      const r = b.run(["post", PCHAN, "--reply", ROOT, "x"], { env: { OPSBOT_GITSHEETS_AXI: broken } });
      expect(r.code).toBe(0);
      expect(r.json).toMatchObject({ posted: true, peer_exempt: "answers_person" });
    });

    test("a reply where a peer spoke last is counted and refused at the limit, as before", () => {
      const at = bot({ ...PEERS, peer_posts_per_hour: 2 }, { fixture: thread("ann", "peer", "me", "peer"), audience });
      counted(at, 2);
      const no = at.run(["post", PCHAN, "--reply", ROOT, "x"]);
      expect(no.code).toBe(6);
      expect(no.json).toMatchObject({ peer_guard: "hourly", peer: "deskbot", error: `2 posts to bots in ${PCHAN} in the last hour; ask the operator` });
      const under = bot({ ...PEERS, peer_posts_per_hour: 3 }, { fixture: thread("ann", "peer", "me", "peer"), audience });
      counted(under, 2);
      const ok = under.run(["post", PCHAN, "--reply", ROOT, "x"]);
      expect(ok.json).toMatchObject({ posted: true, peer: "deskbot" });
      expect(ok.json).not.toHaveProperty("peer_exempt");
      expect(under.log().at(-1)).not.toHaveProperty("peer_exempt");
      expect(under.run(["post", PCHAN, "--reply", ROOT, "y"]).json).toMatchObject({ peer_guard: "hourly", error: `3 posts to bots in ${PCHAN} in the last hour; ask the operator` });
    });

    test("a top-level post that @mentions a peer is counted and refused at the limit, as before", () => {
      const b = bot({ ...PEERS, peer_posts_per_hour: 3 }, { audience });
      counted(b, 2);
      const ok = b.run(["post", PCHAN, `<@${PEER}> can you take the batch?`]);
      expect(ok.json).toMatchObject({ posted: true, peer: "deskbot" });
      expect(ok.json).not.toHaveProperty("peer_exempt");
      expect(b.run(["post", PCHAN, `<@${PEER}> and the next?`]).json).toMatchObject({ peer_guard: "hourly", error: `3 posts to bots in ${PCHAN} in the last hour; ask the operator` });
    });

    test("the turns rule is unchanged: a run of bot turns is refused, a person resets it, even with the hourly count at the limit", () => {
      const run = bot({ ...PEERS, peer_posts_per_hour: 1 }, { fixture: thread("ann", "peer", "me", "peer", "me", "peer", "me"), audience });
      expect(run.run(["post", PCHAN, "--reply", ROOT, "x"]).json).toMatchObject({ peer_guard: "turns", error: "6 turns between bots with no person; ask the operator" });
      const reset = bot({ ...PEERS, peer_posts_per_hour: 1 }, { fixture: thread("peer", "me", "peer", "me", "peer", "me", "ann"), audience });
      counted(reset, 1);
      expect(reset.run(["post", PCHAN, "--reply", ROOT, "x"]).json).toMatchObject({ posted: true, peer_exempt: "answers_person" });
    });

    test("a reply that answers a person but @mentions a peer is a post to that peer: counted, and refused at the limit", () => {
      const at = bot({ ...PEERS, peer_posts_per_hour: 2 }, { fixture: thread("peer", "ann"), audience });
      counted(at, 2);
      expect(at.run(["post", PCHAN, "--reply", ROOT, `<@${PEER}> can you answer her?`]).json).toMatchObject({ peer_guard: "hourly", peer: "deskbot" });
      const under = bot({ ...PEERS, peer_posts_per_hour: 3 }, { fixture: thread("peer", "ann"), audience });
      counted(under, 2);
      const ok = under.run(["post", PCHAN, "--reply", ROOT, `<@${PEER}> can you answer her?`]);
      expect(ok.json).toMatchObject({ posted: true, peer: "deskbot" });
      expect(ok.json).not.toHaveProperty("peer_exempt");
      // counted: the plain answer that follows still posts (exempt), a second ask of the peer does not
      expect(under.run(["post", PCHAN, "--reply", ROOT, "asked them"]).json).toMatchObject({ posted: true, peer_exempt: "answers_person" });
      expect(under.run(["post", PCHAN, "--reply", ROOT, `<@${PEER}> and?`]).json).toMatchObject({ peer_guard: "hourly", error: `3 posts to bots in ${PCHAN} in the last hour; ask the operator` });
    });

    test("log lines without peer_exempt count as before; lines with it do not", () => {
      const b = bot({ ...PEERS, peer_posts_per_hour: 3 }, { audience });
      counted(b, 2);
      counted(b, 3, { peer_exempt: "answers_person" });
      expect(b.run(["post", PCHAN, `<@${PEER}> one`]).code).toBe(0);
      expect(b.run(["post", PCHAN, `<@${PEER}> two`]).json).toMatchObject({ peer_guard: "hourly", error: `3 posts to bots in ${PCHAN} in the last hour; ask the operator` });
    });
  });
});

describe("the loop guard in a tagged thread, outside every peer's channels", () => {
  // A thread a person tagged the bot into hears peers and other apps from any channel; the guard
  // follows them there. The listener's events file says which threads hold a bot. Invented ids.
  const PEER = "U0PEER0001";
  const PEER_BOT = "B0PEER0001";
  const OWN_BOT = "B0BOT00001";
  const PCHAN = "C0PEERCH01";
  const ROOT = "1794403000.003000";
  const PEERS = { peers: [{ name: "deskbot", user: PEER, bot_id: PEER_BOT, channels: [PCHAN] }], operators: [OPER] };
  let n = 0;
  const msg = (who: "me" | "peer" | "ann" | "other") => {
    const ts = `1794403${String(100 + n++).padStart(3, "0")}.000100`;
    if (who === "me") return { type: "message", user: BOT, bot_id: OWN_BOT, text: "w", ts };
    if (who === "peer") return { type: "message", user: PEER, bot_id: PEER_BOT, text: "w", ts };
    if (who === "other") return { type: "message", subtype: "bot_message", bot_id: "B0CI000001", text: "w", ts };
    return { type: "message", user: ANN, text: "w", ts };
  };
  const thread = (...who: Parameters<typeof msg>[0][]) => ({ ...FIXTURE, "conversations.replies": { ok: true, messages: who.map((w) => msg(w)), has_more: false } });
  const replies = (b: ReturnType<typeof bot>) => b.api().filter((c) => c.method === "conversations.replies");
  /** What the listener recorded in CHAN's thread: a person's tag and a bot's reply. */
  const heard = (b: ReturnType<typeof bot>, mark: Record<string, string>) => {
    mkdirSync(join(b.dir, "cache"), { recursive: true });
    writeFileSync(join(b.dir, "cache", "slack-events.jsonl"), [
      { key: `slack:${CHAN}:${ROOT}:msg`, event: "app_mention", kind: "group", conv: CHAN, from: ANN, ts: ROOT, thread_ts: null, heard_as: "mention", from_operator: false },
      { key: `slack:${CHAN}:1794403050.003050:msg`, event: "message", kind: "group", conv: CHAN, from: "x", ts: "1794403050.003050", thread_ts: ROOT, heard_as: "tagged thread", ...mark },
    ].map((l) => JSON.stringify(l)).join("\n") + "\n");
  };

  test("two peers in one tagged thread outside the peer's channels stop at peer_turns", () => {
    const b = bot(PEERS, { fixture: thread("ann", "peer", "me", "peer", "me", "peer") });
    heard(b, { from_peer: "deskbot" });
    const ok = b.run(["post", CHAN, "--reply", ROOT, "done"]);
    expect(ok.json).toMatchObject({ posted: true, peer: "deskbot" });
    const no = b.run(["post", CHAN, "--reply", ROOT, "and?"]);
    expect(no.code).toBe(6);
    expect(no.json).toMatchObject({ peer_guard: "turns", peer: "deskbot", error: "6 turns between bots with no person; ask the operator" });
    expect(replies(b)).toHaveLength(1);
  });

  test("an unlisted app the listener heard in a tagged thread is guarded with no peers configured: turns, and the hourly cap as \"app\"", () => {
    const loop = bot({ operators: [OPER] }, { fixture: thread("ann", "other", "me", "other", "me", "other") });
    heard(loop, { from_bot: "B0CI000001" });
    expect(loop.run(["post", CHAN, "--reply", ROOT, "x"]).json).toMatchObject({ posted: true, peer: "app" });
    expect(loop.run(["post", CHAN, "--reply", ROOT, "y"]).json).toMatchObject({ peer_guard: "turns", peer: "app" });
    const capped = bot({ operators: [OPER], peer_posts_per_hour: 1 }, { fixture: thread("ann", "other") });
    heard(capped, { from_bot: "B0CI000001" });
    expect(capped.run(["post", CHAN, "--reply", ROOT, "x"]).json).toMatchObject({ posted: true, peer: "app" });
    expect(capped.log().at(-1)).toMatchObject({ peer: "app", posted: true });
    expect(capped.run(["post", CHAN, "--reply", ROOT, "y"]).json).toMatchObject({ peer_guard: "hourly", peer: "app", error: `1 posts to bots in ${CHAN} in the last hour; ask the operator` });
  });

  test("a thread where the listener heard no bot is not read; a draft that @mentions a peer is guarded anywhere", () => {
    const b = bot(PEERS, { fixture: thread("ann", "other", "me", "other", "me", "other", "me") });
    heard(b, {});
    expect(b.run(["post", CHAN, "--reply", ROOT, "x"]).code).toBe(0);
    expect(replies(b)).toEqual([]);
    const m = bot({ ...PEERS, peer_posts_per_hour: 1 });
    expect(m.run(["post", CHAN, `<@${PEER}> can you take it?`]).json).toMatchObject({ posted: true, peer: "deskbot" });
    expect(m.run(["post", CHAN, `<@${PEER}> and this?`]).json).toMatchObject({ peer_guard: "hourly", peer: "deskbot" });
  });
});

describe("the decision log is the posts/slack sheet of the log branch", () => {
  setDefaultTimeout(180000);
  const same = (lines: Array<Record<string, unknown>>) => lines.map(({ at: _at, ...l }) => l);

  test("a post and a blocked post each leave a record, the same on every bot; nothing in the working tree", () => {
    const steps = (b: ReturnType<typeof bot>) => {
      expect(b.run(["post", CHAN, "the batch is filed"]).code).toBe(0);
      b.mode("block");
      expect(b.run(["post", CONNECT, "--reply", TS, "sure, the rate is 180 an hour"]).code).toBe(3);
    };
    const files = bot(SCREEN_ALL);
    steps(files);
    const branch = bot(SCREEN_ALL);
    const { read } = onBranch(branch);
    steps(branch);
    const want = same(files.log());
    expect(want).toHaveLength(2);
    expect(same(read())).toEqual(want);
    expect(existsSync(join(branch.root, "logs"))).toBe(false);
    expect(spawnSync("git", ["status", "--porcelain"], { cwd: branch.root, encoding: "utf8" }).stdout.trim()).toBe("");
  });

  test("accepted means sent: a log write that fails after the post is a warning, exit 0", () => {
    const b = bot();
    onBranch(b);
    const broken = join(b.dir, "broken-gitsheets");
    writeFileSync(broken, "#!/bin/sh\necho 'error: \"the disk is full\"'; exit 1\n", { mode: 0o755 });
    const r = b.run(["post", CHAN, "the batch is filed"], { env: { OPSBOT_GITSHEETS_AXI: broken } });
    expect(r.code).toBe(0);
    expect(r.json).toMatchObject({ posted: true });
    expect(r.err).toContain("warning: could not write the post log on the log branch");
    expect(posted(b)).toHaveLength(1);
  });
});

describe("status: watched channels", () => {
  const WCH = "C0WATCH001";
  const WOUT = "C0WATCH002";
  const audience = {
    ...AUDIENCE,
    [WCH]: report({ id: WCH, name: "#proj", kind: "channel" }, [bot_, [ANN, "full", ""]]),
    [WOUT]: report({ id: WOUT, name: "#proj-two", kind: "channel", is_member: false }, [[ANN, "full", ""]]),
  };

  test("one ok row when the bot is in every watched channel", () => {
    const r = bot({ watch: [WCH] }, { audience }).run(["status"]);
    expect(r.out).toMatch(new RegExp(`^ok\\s+watch\\s+1 channel: ${WCH}; every message recorded`, "m"));
    expect(r.out).toMatch(new RegExp(`^ok\\s+watch-channels\\s+a member of all 1: ${WCH}`, "m"));
    expect(r.out).not.toMatch(/^\S+\s+watch-channel\s/m);
  });

  test("a row per channel the bot is not in, or could not tell, with the fix", () => {
    const r = bot({ watch: [WCH, WOUT, MISSING] }, { audience }).run(["status"]);
    expect(r.out).toMatch(new RegExp(`^differs\\s+watch-channel\\s+${WOUT} not a member: Slack delivers nothing from it`, "m"));
    expect(r.out).toMatch(new RegExp(`^\\s+fix: invite the bot to ${WOUT}`, "m"));
    expect(r.out).toMatch(new RegExp(`^missing\\s+watch-channel\\s+${MISSING} could not tell`, "m"));
    expect(r.out).not.toMatch(/^ok\s+watch-channels/m);
    expect(r.code).toBe(1);
  });

  test("a bad list is differs; no watch means no watch rows", () => {
    expect(bot({ watch: [DMANN] }, { audience }).run(["status"]).out).toMatch(/^differs\s+watch\s+not a channel id/m);
    expect(bot({}, { audience }).run(["status"]).out).not.toMatch(/watch/);
  });
});

describe("mentions that would notify nobody", () => {
  const sentDraft = (b: ReturnType<typeof bot>) => b.axi().find((l) => l.startsWith(`draft ${CHAN}`)) ?? "";

  test("a typed @name that is exactly one member is posted as a real mention, and the output says so", () => {
    const b = bot();
    const r = b.run(["post", CHAN, "Thanks @ann, that works. Mail a@b.com, `@notme`, @types/node."]);
    expect(r.code).toBe(0);
    expect(r.json).toMatchObject({ posted: true, resolved: [`@ann → <@${ANN}>`] });
    expect(sentDraft(b)).toContain(`Thanks <@${ANN}>, that works. Mail a@b.com, \`@notme\`, @types/node.`);
    // the hash is of the text as given
    expect(b.log().pop()!.draft_sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  test("a handle found by slack-axi's own lookup resolves when that user is a member", () => {
    const b = bot();
    const r = b.run(["post", CHAN, "**Blocked on @oper for the sign-off**"]);
    expect(r.code).toBe(0);
    expect(r.json.resolved).toEqual([`@oper → <@${OPER}>`]);
    expect(sentDraft(b)).toContain(`**Blocked on <@${OPER}> for the sign-off**`);
  });

  test("two members by one name, no member, a user who is not a member, a group word: refused with exit 7, nothing sent", () => {
    const b = bot();
    for (const [text, why] of [
      ["Over to @sam", "2 members"],
      ["Over to @nobody", "no member"],
      ["Over to @outsider", "no member"],
    ] as const) {
      const r = b.run(["post", CHAN, text]);
      expect(r.code).toBe(7);
      expect(r.json.posted).toBe(false);
      expect(r.json.mentions[0]).toMatchObject({ line: 1, problem: "typed name" });
      expect(r.json.help[0]).toContain(why);
      expect(r.json.help[0]).toContain("<@U…>");
    }
    const g = b.run(["post", CHAN, "@here the build is down"]);
    expect(g.code).toBe(7);
    expect(g.json.mentions[0]).toMatchObject({ mention: "@here", problem: "typed group mention" });
    expect(g.json.help[0]).toContain("<!here>");
    expect(posted(b)).toHaveLength(0);
    expect(b.axi().some((l) => l.startsWith("draft"))).toBe(false);
  });

  test("members that cannot be read refuse a typed name rather than guess", () => {
    const b = bot({}, { members: {} });
    const r = b.run(["post", CHAN, "Over to @ann"]);
    expect(r.code).toBe(7);
    expect(r.json.help[0]).toContain("could not be read");
  });

  test("a real mention in a list item is refused before any Slack call, with where to move it", () => {
    const b = bot();
    const r = b.run(["post", CHAN, `Need input.\n\n- <@${ANN}>: review the draft\n- <@${OPER}>: sign off`]);
    expect(r.code).toBe(7);
    expect(r.json.mentions).toEqual([
      { line: 3, mention: `<@${ANN}>`, where: "a list item", problem: "placement" },
      { line: 4, mention: `<@${OPER}>`, where: "a list item", problem: "placement" },
    ]);
    expect(r.json.help[0]).toContain("`•` lines");
    expect(b.axi()).toEqual([]);
    expect(b.audience()).toEqual([]);
  });

  test("a typed name resolved inside a list item is still refused, and says what it resolved to", () => {
    const b = bot();
    const r = b.run(["post", CHAN, "- @ann: review the draft"]);
    expect(r.code).toBe(7);
    expect(r.json.resolved).toEqual([`@ann → <@${ANN}>`]);
    expect(r.json.mentions[0]).toMatchObject({ mention: `<@${ANN}>`, where: "a list item", problem: "placement" });
    expect(posted(b)).toHaveLength(0);
  });

  test("--dry-run reports the same: the refusal, and on success what it resolved", () => {
    const b = bot();
    const bad = b.run(["post", CHAN, "--dry-run", `- <@${ANN}> first`]);
    expect(bad.code).toBe(7);
    expect(bad.json).toMatchObject({ posted: false, dry_run: true });
    const ok = b.run(["post", CHAN, "--dry-run", "Thanks @ann"]);
    expect(ok.code).toBe(0);
    expect(ok.json).toMatchObject({ dry_run: true, would_post: true, resolved: [`@ann → <@${ANN}>`] });
    expect(posted(b)).toHaveLength(0);
  });

  test("a real mention in a paragraph, in bold, or as • lines posts unchanged with no lookup", () => {
    const b = bot();
    const text = `Thanks <@${ANN}>.\n\n**Blocked on <@${OPER}>**\n\n• <@${ANN}>: review`;
    const r = b.run(["post", CHAN, text]);
    expect(r.code).toBe(0);
    expect(r.json).not.toHaveProperty("resolved");
    expect(b.axi().some((l) => l.startsWith("members") || l.startsWith("user"))).toBe(false);
  });
});

describe("the screen's API key: a file of mode 600 named by screen.key_file", () => {
  const KEY = "sk-ant-api03-fake-test-key-0000";

  test("post names the file to the screen command as ANTHROPIC_API_KEY_FILE, never the key", () => {
    const b = bot({ ...SCREEN_ALL, screen: { ...SCREEN_ALL.screen, key_file: "~/.config/examplebot/anthropic-api-key" } });
    writeFileSync(join(b.root, "bin", "screen"), `#!/usr/bin/env node
import { appendFileSync, readFileSync } from "node:fs";
readFileSync(0, "utf8");
appendFileSync(process.env.TEST_DIR + "/screen-env.log", (process.env.ANTHROPIC_API_KEY_FILE || "none") + "\\n");
console.log(JSON.stringify({ verdict: "pass" }));
`);
    const r = b.run(["post", CHAN, "hello"]);
    expect(r.code).toBe(0);
    expect(readFileSync(join(b.dir, "screen-env.log"), "utf8").trim()).toBe(join(b.dir, ".config/examplebot/anthropic-api-key"));
  });

  test("status: missing, inside the repo, a loose mode, the wrong prefix, then ok; the key is never printed", () => {
    const b = bot({ ...SCREEN_ALL, screen: { ...SCREEN_ALL.screen, key_file: "~/.config/examplebot/anthropic-api-key" } });
    const row = () => { const r = b.run(["status"]); expect(r.out + r.err).not.toContain(KEY.slice(0, 8)); return r.out; };
    expect(row()).toMatch(/^missing\s+screen-key\s+~\/.config\/examplebot\/anthropic-api-key/m);
    const f = join(b.dir, ".config", "examplebot", "anthropic-api-key");
    mkdirSync(join(f, ".."), { recursive: true });
    writeFileSync(f, `${KEY}\n`);
    chmodSync(f, 0o644);
    expect(row()).toMatch(/^differs\s+screen-key\s+.* is mode 644, not 600/m);
    chmodSync(f, 0o600);
    writeFileSync(f, "xoxb-not-an-api-key\n");
    expect(row()).toMatch(/^differs\s+screen-key\s+.* does not hold an Anthropic API key \(sk-an\.\.\.\)/m);
    writeFileSync(f, `${KEY}\n`);
    expect(row()).toMatch(/^ok\s+screen-key\s+~\/.config\/examplebot\/anthropic-api-key \(600, sk-an\.\.\.\)/m);
    const inRepo = bot({ ...SCREEN_ALL, screen: { ...SCREEN_ALL.screen, key_file: "~/bot/anthropic-api-key" } });
    expect(inRepo.run(["status"]).out).toMatch(/^differs\s+screen-key\s+~\/bot\/anthropic-api-key is inside the repo/m);
    // no key_file: no row (the command finds its own key)
    expect(bot(SCREEN_ALL).run(["status"]).out).not.toContain("screen-key");
  });

  test("the reference screen reads the key from the file and refuses a file others can read", () => {
    const dir = mkdtempSync(join(tmpdir(), "opsbot-screen-key-"));
    dirs.push(dir);
    const f = join(dir, "key");
    writeFileSync(f, `${KEY}\n`, { mode: 0o600 });
    const pre = join(dir, "fake-anthropic.mjs");
    writeFileSync(pre, `import { appendFileSync } from "node:fs";\nglobalThis.fetch = async (url, init) => { appendFileSync(${JSON.stringify(join(dir, "calls.log"))}, JSON.stringify({ url: String(url), key: init.headers["x-api-key"] }) + "\\n"); return { ok: true, status: 200, json: async () => ({ stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify({ verdict: "pass", passage: "", reason: "" }) }] }) }; };\n`);
    const run = (env: Record<string, string>) => spawnSync(NODE, [join(SKILL, "templates/screen/screen")], {
      input: JSON.stringify({ draft: "hi", destination_class: "external", policy: "- no prices" }), encoding: "utf8",
      env: { PATH: process.env.PATH ?? "", NODE_OPTIONS: `--import ${pre}`, ...env },
    });
    const ok = run({ ANTHROPIC_API_KEY_FILE: f });
    expect(ok.status).toBe(0);
    expect(JSON.parse(ok.stdout)).toEqual({ verdict: "pass" });
    expect(JSON.parse(readFileSync(join(dir, "calls.log"), "utf8").trim()).key).toBe(KEY);
    chmodSync(f, 0o640);
    const loose = run({ ANTHROPIC_API_KEY_FILE: f });
    expect(loose.status).toBe(1);
    expect(loose.stdout).toBe("");
    expect(loose.stderr).toContain("readable by others");
    expect(loose.stderr).not.toContain(KEY);
    const none = run({});
    expect(none.status).toBe(1);
    expect(none.stderr).toContain("no API key");
  });
});

describe("post with files: the guarded way to attach", () => {
  /** A file in the bot's checkout (under .scratch/work/ unless the path says otherwise). */
  const put = (b: ReturnType<typeof bot>, rel: string, body: string | Buffer) => {
    const p = join(b.root, rel.includes("/") ? rel : join(".scratch", "work", rel));
    mkdirSync(join(p, ".."), { recursive: true });
    writeFileSync(p, body);
    return p;
  };
  const PDF = Buffer.from("%PDF-1.7\n\u0000\u0001binary\n");
  const drafts = (b: ReturnType<typeof bot>) => b.axi().filter((l) => l.startsWith("draft ") && !l.startsWith("draft send"));

  test("a file and a snippet go with the text in one message, from a private copy; the log has name hashes, never names", () => {
    const b = bot();
    const md = put(b, "report.md", "# Weekly report\n\nAll good.\n");
    put(b, "query.sql.txt", "select 1;\n");
    const r = b.run(["post", CHAN, "--reply", TS, "--file", md, "--snippet", ".scratch/work/query.sql.txt", "The weekly report, and the query behind it."]);
    expect(r.code).toBe(0);
    expect(r.json).toMatchObject({ posted: true, class: "internal", screen: "skipped" });
    expect(r.json.files).toEqual([
      { name: "report.md", size: 27, mime: "text/markdown", kind: "file", screen: "skipped" },
      { name: "query.sql.txt", size: 10, mime: "text/plain", kind: "snippet", screen: "skipped" },
    ]);
    const [d] = drafts(b);
    expect(d).toMatch(new RegExp(`^draft ${CHAN} --reply ${TS} --file (\\S+)/0/report\\.md --snippet (\\S+)/1/query\\.sql\\.txt The weekly report, and the query behind it\\.$`));
    const copy = d!.split(" ")[4]!;
    expect(copy).not.toBe(md);
    expect(existsSync(copy)).toBe(false); // the private copy is gone once the command exits
    expect(posted(b)).toHaveLength(1);
    const [line] = b.log();
    expect(line!.files).toEqual([
      { name_sha256: createHash("sha256").update("report.md").digest("hex"), size: 27, mime: "text/markdown", kind: "file", screen: "skipped" },
      { name_sha256: createHash("sha256").update("query.sql.txt").digest("hex"), size: 10, mime: "text/plain", kind: "snippet", screen: "skipped" },
    ]);
    expect(JSON.stringify(b.log())).not.toContain("report.md");
  });

  test("the file rules refuse before any Slack call, exit 2, and write no log", () => {
    const b = bot({ attach: { max_bytes: 4096 } });
    const outside = join(b.dir, "outside.md");
    writeFileSync(outside, "x");
    put(b, "ok.md", "fine");
    symlinkSync(outside, join(b.root, ".scratch", "work", "link.md"));
    put(b, ".git/notes.md", "x");
    put(b, "empty.md", "");
    put(b, "big.bin", Buffer.alloc(5000, 1));
    put(b, ".env", "A=1");
    put(b, "id_ed25519", "x");
    put(b, "server.pem", "x");
    put(b, "deploy/.ssh/config", "x");
    put(b, "bot-token", "x");
    put(b, "notes.md", "the token is xoxb-1234567890-abcdefghij\n");
    put(b, "chart.png", PDF);
    const refused = (args: string[], problem: RegExp) => {
      const r = b.run(["post", CHAN, ...args, "here it is"]);
      expect(r.code).toBe(2);
      expect(r.json.posted).toBe(false);
      expect(r.json.files[0].problem).toMatch(problem);
      expect(JSON.stringify(r.json)).not.toContain("xoxb-1234567890");
    };
    refused(["--file", outside], /outside the bot's checkout/);
    refused(["--file", ".scratch/work/link.md"], /outside the bot's checkout/);
    refused(["--file", ".git/notes.md"], /inside \.git/);
    refused(["--file", ".scratch/work"], /not a regular file/);
    refused(["--file", ".scratch/work/missing.md"], /no such file/);
    refused(["--file", ".scratch/work/empty.md"], /empty file/);
    refused(["--file", ".scratch/work/big.bin"], /over attach\.max_bytes/);
    for (const f of [".scratch/work/.env", ".scratch/work/id_ed25519", ".scratch/work/server.pem", "deploy/.ssh/config", ".scratch/work/bot-token"]) refused(["--file", f], /deny list/);
    refused(["--file", ".scratch/work/notes.md"], /looks like a Slack token/);
    refused(["--snippet", ".scratch/work/chart.png"], /snippet must be a text file/);
    expect(b.run(["post", CHAN, ...Array.from({ length: 11 }, () => ["--file", ".scratch/work/ok.md"]).flat(), "x"]).code).toBe(2);
    expect(b.run(["post", CHAN, "--file", ".scratch/work/ok.md", "  "]).code).toBe(2);
    expect(b.axi()).toEqual([]);
    expect(b.audience()).toEqual([]);
    expect(b.log()).toEqual([]);
    const bad = bot({ attach: { max_bytes: "lots" } });
    put(bad, "ok.md", "fine");
    expect(bad.run(["post", CHAN, "--file", ".scratch/work/ok.md", "x"]).code).toBe(2);
  });

  test("a text file is screened with the destination's class after the message; a block names the file", () => {
    const b = bot(SCREEN_ALL);
    put(b, "summary.md", "Numbers for the quarter.\n");
    const r = b.run(["post", GUESTS, "--reply", TS, "--file", ".scratch/work/summary.md", "The summary."]);
    expect(r.code).toBe(0);
    expect(r.json.files[0].screen).toBe("pass");
    expect(b.screens()).toEqual([
      { draft: "The summary.", destination_class: "external", policy: "- no personal information\n\n- no prices" },
      { draft: "Numbers for the quarter.\n", destination_class: "external", policy: "- no personal information\n\n- no prices" },
    ]);
    b.mode("block-file");
    put(b, "plan.md", "This is confidential.\n");
    const x = b.run(["post", GUESTS, "--file", ".scratch/work/plan.md", "The plan."]);
    expect(x.code).toBe(3);
    expect(x.json).toMatchObject({ posted: false, screen: "block", file: "plan.md", passage: "confidential" });
    expect(posted(b)).toHaveLength(1);
    const last = b.log().at(-1)!;
    expect(last).toMatchObject({ screen: "block", file: createHash("sha256").update("plan.md").digest("hex"), posted: false });
    expect(JSON.stringify(last)).not.toContain("confidential");
  });

  test("a file the screen does not read is refused outside the team unless files_external; internal and the operator's DM take it", () => {
    const b = bot(SCREEN_ALL);
    put(b, "chart.pdf", PDF);
    const args = ["--file", ".scratch/work/chart.pdf", "The chart."];
    for (const conv of [GUESTS, MISSING]) {
      const r = b.run(["post", conv, ...args]);
      expect(r.code).toBe(3);
      expect(r.json).toMatchObject({ posted: false, screen: "block" });
      expect(r.json.reason).toContain("files_external is not true");
      expect(r.json.next).toContain("ask the operator");
    }
    expect(b.screens()).toEqual([]); // refused before the screen is asked
    const i = b.run(["post", CHAN, ...args]);
    expect(i.code).toBe(0);
    expect(i.json.files[0]).toMatchObject({ mime: "application/pdf", screen: "not screened" });
    const o = b.run(["post", ESC, ...args]);
    expect(o.code).toBe(0);
    expect(o.json).toMatchObject({ class: "operator-dm", screen: "skipped" });
    expect(o.json.files[0].screen).toBe("skipped");
    const allowed = bot({ screen: { ...SCREEN_ALL.screen, files_external: true } });
    put(allowed, "chart.pdf", PDF);
    expect(allowed.run(["post", GUESTS, ...args]).code).toBe(0);
    // no screen at all: a file outside the team is unread, so refused; files_external alone allows it
    const none = bot();
    put(none, "notes.md", "plain notes\n");
    expect(none.run(["post", GUESTS, "--file", ".scratch/work/notes.md", "Notes."]).code).toBe(3);
    const only = bot({ screen: { files_external: true } });
    put(only, "notes.md", "plain notes\n");
    expect(only.run(["post", GUESTS, "--file", ".scratch/work/notes.md", "Notes."]).code).toBe(0);
    expect(only.run(["status"]).out).toMatch(/^ok\s+screen\s+/m);
    // a text file over screen_max_bytes is not read either
    const big = bot({ ...SCREEN_ALL, attach: { screen_max_bytes: 8 } });
    put(big, "long.md", "more than eight bytes\n");
    expect(big.run(["post", GUESTS, "--file", ".scratch/work/long.md", "Long."]).code).toBe(3);
  });

  test("the dry run prints each file with the class and the screen, and uploads nothing", () => {
    const b = bot(SCREEN_ALL);
    put(b, "mock.html", "<h1>Mock</h1>\n");
    const r = b.run(["post", CHAN, "--dry-run", "--file", ".scratch/work/mock.html", "The mock."]);
    expect(r.code).toBe(0);
    expect(r.json).toMatchObject({ posted: false, dry_run: true, would_post: true, class: "internal", screen: "pass" });
    expect(r.json.files).toEqual([{ name: "mock.html", size: 14, mime: "text/html", kind: "file", screen: "pass" }]);
    expect(drafts(b)).toEqual([]);
    expect(b.log()[0]).toMatchObject({ dry_run: true, posted: false });
  });

  test("a token without files:write is refused before the upload, with one line on the fix; a missing scope at the upload says the same", () => {
    const b = bot({}, { fixture: { ...FIXTURE, _scopes: "chat:write,reactions:write" } });
    put(b, "a.md", "x\n");
    const r = b.run(["post", CHAN, "--file", ".scratch/work/a.md", "A file."]);
    expect(r.code).toBe(1);
    expect(r.json).toMatchObject({ posted: false, code: "SCOPE_MISSING" });
    expect(r.json.error).toContain("lacks the files:write scope");
    expect(r.json.help).toContain("reinstall the app");
    expect(r.json.help).toContain("A post with a file fails with `missing_scope`");
    expect(r.json.help).toContain("Do not deliver the file another way on your own");
    expect(drafts(b)).toEqual([]);
    expect(b.log()[0]).toMatchObject({ posted: false });
    // a text post needs no files:write
    expect(b.run(["post", CHAN, "text only"]).code).toBe(0);
    const u = bot({}, { fixture: { ...FIXTURE, _scopes: null } });
    put(u, "a.md", "x\n");
    writeFileSync(join(u.dir, "scope-send"), "");
    const s = u.run(["post", CHAN, "--file", ".scratch/work/a.md", "A file."]);
    expect(s.code).toBe(1);
    expect(s.json).toMatchObject({ posted: false, code: "SCOPE_MISSING" });
    expect(s.json.help).toContain("A post with a file fails with `missing_scope`");
  });

  test("status reads files:write from auth.test's scopes, without posting", () => {
    expect(bot().run(["status"]).out).toMatch(/^ok\s+files-write\s+the bot token has files:write/m);
    const out = bot({}, { fixture: { ...FIXTURE, _scopes: "chat:write" } }).run(["status"]).out;
    expect(out).toMatch(/^missing\s+files-write\s+the bot token lacks files:write/m);
    expect(out).toContain("reinstall the app");
  });
});
