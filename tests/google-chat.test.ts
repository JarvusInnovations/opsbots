/**
 * opsbot-google, the Chat source: the listener (one Workspace Events subscription per space, the
 * wake decision), the 16-chat-push health input, login, ensure, install and status, against a
 * stand-in Google (Workspace Events, Chat REST, Pub/Sub, the token endpoint) started here, the
 * scripts pointed at it by the test-only OPSBOT_GOOGLE_*_URL variables. No test touches Google.
 * The core is a stand-in that logs each `wake backstop`. HOME is a temp dir; every value is invented.
 */
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

setDefaultTimeout(60000);

const SKILL = resolve(import.meta.dir, "..", "skills", "opsbot-google");
const CLI = join(SKILL, "scripts/opsbot-google");
const LIB = join(SKILL, "scripts/google-push.mjs");
const LISTENER = join(SKILL, "templates/monitor.d/32-chat-push");
const HEALTH = join(SKILL, "templates/heartbeat.d/16-chat-push");
const NODE = spawnSync("node", ["-p", "process.execPath"], { encoding: "utf8" }).stdout.trim();

const ACCOUNT = "bot@example.org";
const BOT = "users/100000000000000000001";
const PERSON = "users/200000000000000000002";
const TOPIC = "projects/example-project/topics/example-chat-topic";
const SUB = "projects/example-project/subscriptions/example-chat-sub";
const CREATED = "google.workspace.chat.message.v1.created";
const UPDATED = "google.workspace.chat.message.v1.updated";
const G = "https://www.googleapis.com/auth/";
const SCOPES_CHAT = `${G}chat.messages.readonly ${G}chat.spaces.readonly ${G}pubsub`;
const MEMBERSHIPS = `${G}chat.memberships.readonly`;
const REACTIONS = `${G}chat.messages.reactions.create`;
const MEMBERSHIP_CREATED = "google.workspace.chat.membership.v1.created";
const SCOPES_GMAIL = `${G}gmail.metadata ${G}pubsub`;
const SCOPES_MEET = `${G}meetings.space.readonly ${G}pubsub`;
const MARK = "SECRET-WORDS-9c1d"; // only in a message's text, which must never reach a file or a log
const SETTINGS = { enabled: true, account: ACCOUNT, user_id: BOT, project: "example-project", topic: "example-chat-topic", subscription: "example-chat-sub", spaces: "all", new_space_events: false, problem_after_minutes: 0.01 };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (ok: () => boolean, ms = 15000) => { for (const t = Date.now(); !ok() && Date.now() - t < ms; ) await sleep(50); return ok(); };
const later = (days: number) => new Date(Date.now() + days * 86400000).toISOString();

// ------------------------------------------------------------------ the stand-in Google

type Sub = { name: string; state: string; expireTime: string; targetResource: string; eventTypes: string[]; notificationEndpoint: { pubsubTopic: string } };
type Msg = { name: string; sender: { name: string; type: string }; text: string; annotations?: unknown[]; thread?: { name: string }; createTime?: string };
interface Google {
  url: string;
  requests: Array<{ method: string; path: string; body: any }>;
  queue: Array<{ ackId: string; data: string; attributes: Record<string, string> }>;
  subs: Sub[];
  spaces: Array<{ name: string; spaceType: string }>;
  messages: Record<string, Msg>;
  refuse: Set<string>; // targets whose create is refused (400)
  deny: Set<string>; // targets whose create is denied (403 TARGET_RESOURCE_ACCESS_DENIED)
  reactions: Array<{ message: string; body: any }>;
  reactedAt: number[]; // when each reaction request arrived, 429s included
  reactStatus: number;
  react429: number; // answer this many reaction requests 429 before the rest
  refreshScope: string;
  pullStatus: number;
  onAck: () => void;
  grantScope: string;
  post(name: string, opts?: { event?: string; data?: unknown }): void;
  joined(space: string, member: string): void;
  lifecycle(kind: "expirationReminder" | "expired" | "suspended", sub: string): void;
  stop(): void;
}
let servers: Google[] = [];
let dirs: string[] = [];
let kids: Array<{ kill: () => void }> = [];
afterEach(() => {
  for (const k of kids) k.kill();
  kids = [];
  for (const s of servers) s.stop();
  servers = [];
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
});

const mention = (user: string) => ({ type: "USER_MENTION", startIndex: 0, length: 4, userMention: { user: { name: user, type: "HUMAN" }, type: "MENTION" } });

function google(): Google {
  let n = 0, made = 0;
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64");
  const g: Google = {
    url: "", requests: [], queue: [], subs: [], messages: {}, refuse: new Set(), deny: new Set(), reactions: [], reactedAt: [], reactStatus: 200, react429: 0, refreshScope: SCOPES_CHAT, pullStatus: 200, onAck: () => {}, grantScope: SCOPES_CHAT,
    spaces: [{ name: "spaces/room-1", spaceType: "SPACE" }, { name: "spaces/dm-1", spaceType: "DIRECT_MESSAGE" }],
    post(name, opts = {}) {
      const id = ++n;
      const space = name.split("/").slice(0, 2).join("/");
      const sub = g.subs.find((s) => s.targetResource === `//chat.googleapis.com/${space}`);
      g.queue.push({ ackId: `ack-${id}`, data: b64(opts.data ?? { message: { name } }), attributes: { "ce-type": opts.event ?? CREATED, "ce-subject": `//chat.googleapis.com/${space}`, "ce-source": `//workspaceevents.googleapis.com/${sub?.name || "subscriptions/x"}`, "ce-id": `${space}/spaceEvents/ev-${id}`, "ce-time": new Date().toISOString() } });
    },
    joined(space, member) {
      const id = ++n;
      const sub = g.subs.find((s) => s.eventTypes.includes(MEMBERSHIP_CREATED));
      g.queue.push({ ackId: `ack-${id}`, data: b64({ membership: { name: `${space}/members/${member.replace(/^users\//, "")}` } }), attributes: { "ce-type": MEMBERSHIP_CREATED, "ce-subject": `//chat.googleapis.com/${space}`, "ce-source": `//workspaceevents.googleapis.com/${sub?.name || "subscriptions/x"}`, "ce-id": `users/x/userEvents/ev-${id}` } });
    },
    lifecycle(kind, sub) {
      const id = ++n;
      g.queue.push({ ackId: `ack-${id}`, data: b64({ subscription: { name: sub, expireTime: later(0.04), ...(kind === "suspended" ? { suspensionReason: "ENDPOINT_PERMISSION_DENIED" } : {}) } }), attributes: { "ce-type": `google.workspace.events.subscription.v1.${kind}`, "ce-source": `//workspaceevents.googleapis.com/${sub}`, "ce-id": `ev-${id}` } });
    },
    stop: () => server.stop(true),
  };
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const u = new URL(req.url);
      const text = await req.text();
      let body: any = text;
      try { body = JSON.parse(text); } catch { body = Object.fromEntries(new URLSearchParams(text)); }
      g.requests.push({ method: req.method, path: u.pathname + u.search, body });
      const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "Content-Type": "application/json" } });
      const operation = (sub: Sub) => json({ name: `operations/op-${made}`, done: true, response: sub });
      if (u.pathname === "/token") {
        if (body.grant_type === "refresh_token") return json({ access_token: `at-${Date.now()}`, expires_in: 3600, scope: g.refreshScope, token_type: "Bearer" });
        if (body.grant_type === "authorization_code") return json({ access_token: "at-first", refresh_token: "rt-secret-1", expires_in: 3600, scope: g.grantScope, token_type: "Bearer" });
        return json({ error: "unsupported_grant_type" }, 400);
      }
      // Workspace Events
      if (u.pathname === "/v1/subscriptions" && req.method === "GET") {
        const f = u.searchParams.get("filter") || "";
        const hit = g.subs.filter((s) => s.eventTypes.some((e) => f.includes(`event_types:"${e}"`)));
        if (u.searchParams.get("pageToken") === "p2") return json({ subscriptions: hit.slice(1) });
        return json({ subscriptions: hit.slice(0, 1), ...(hit.length > 1 ? { nextPageToken: "p2" } : {}) });
      }
      if (u.pathname === "/v1/subscriptions" && req.method === "POST") {
        if (g.refuse.has(body.targetResource)) return json({ error: { code: 400, status: "FAILED_PRECONDITION" } }, 400);
        if (g.deny.has(body.targetResource)) return json({ error: { code: 403, status: "PERMISSION_DENIED", message: `Permission denied on target resource ${body.targetResource}, or the target resource doesn't exist.`, details: [{ "@type": "type.googleapis.com/google.rpc.ErrorInfo", reason: "TARGET_RESOURCE_ACCESS_DENIED" }] } }, 403);
        made++;
        const sub: Sub = { name: `subscriptions/made-${made}`, state: "ACTIVE", expireTime: later(7), targetResource: body.targetResource, eventTypes: body.eventTypes, notificationEndpoint: body.notificationEndpoint };
        g.subs.push(sub);
        return operation(sub);
      }
      const sm = /^\/v1\/(subscriptions\/[^/:]+)(:reactivate)?$/.exec(u.pathname);
      if (sm) {
        const sub = g.subs.find((s) => s.name === sm[1]);
        if (!sub) return json({ error: { code: 404, status: "NOT_FOUND" } }, 404);
        made++;
        if (sm[2] && req.method === "POST") { sub.state = "ACTIVE"; return operation(sub); }
        if (req.method === "PATCH") { sub.expireTime = later(7); if (body.eventTypes) sub.eventTypes = body.eventTypes; return operation(sub); }
      }
      // Chat REST
      if (u.pathname === "/v1/spaces" && req.method === "GET") return json({ spaces: g.spaces.map((s) => ({ ...s, displayName: `${MARK} room` })) });
      const sp = /^\/v1\/(spaces\/[^/]+)$/.exec(u.pathname);
      if (sp) {
        const s = g.spaces.find((x) => x.name === sp[1]);
        return s ? json({ ...s, displayName: `${MARK} room` }) : json({ error: { code: 404 } }, 404);
      }
      const rx = /^\/v1\/(spaces\/[^/]+\/messages\/[^/]+)\/reactions$/.exec(u.pathname);
      if (rx && req.method === "POST") {
        g.reactedAt.push(Date.now());
        if (g.react429 > 0) { g.react429--; return json({ error: { code: 429, status: "RESOURCE_EXHAUSTED" } }, 429); }
        g.reactions.push({ message: rx[1]!, body });
        return g.reactStatus === 200 ? json({ name: `${rx[1]}/reactions/r${g.reactions.length}`, emoji: body.emoji }) : json({ error: { code: g.reactStatus, status: "INTERNAL" } }, g.reactStatus);
      }
      const ml = /^\/v1\/(spaces\/[^/]+)\/messages$/.exec(u.pathname);
      if (ml && req.method === "GET") {
        const after = /createTime > "([^"]+)"/.exec(u.searchParams.get("filter") || "")?.[1] ?? "";
        const fields = u.searchParams.get("fields") || "";
        const list = Object.values(g.messages).filter((m) => m.name.startsWith(`${ml[1]}/`) && (m.createTime ?? "") > after).sort((x, y) => (x.createTime ?? "").localeCompare(y.createTime ?? ""));
        return json({ messages: list.map((m) => ({ name: m.name, createTime: m.createTime, ...(fields.includes("sender") ? { sender: m.sender } : {}), ...(fields.includes("annotations") && m.annotations ? { annotations: m.annotations } : {}), ...(/[(,]text[,)]/.test(fields) ? { text: m.text } : {}) })) });
      }
      const mm = /^\/v1\/(spaces\/[^/]+\/messages\/[^/]+)$/.exec(u.pathname);
      if (mm) {
        const m = g.messages[mm[1]!];
        if (!m) return json({ error: { code: 404, status: "NOT_FOUND" } }, 404);
        // honour the fields mask the way Google's system parameter does: only what was asked
        const fields = u.searchParams.get("fields") || "";
        const out: Record<string, unknown> = { name: m.name };
        if (fields.includes("sender")) out.sender = m.sender;
        if (fields.includes("annotations") && m.annotations) out.annotations = m.annotations;
        if (/(^|,)text(,|$)/.test(fields)) out.text = m.text;
        if (!fields) Object.assign(out, m);
        return json(out);
      }
      // Pub/Sub
      if (u.pathname === `/v1/${SUB}:pull`) {
        if (g.pullStatus !== 200) return json({ error: { code: g.pullStatus, status: "UNAVAILABLE" } }, g.pullStatus);
        if (!g.queue.length) { await sleep(body.returnImmediately ? 0 : 100); return json({}); }
        return json({ receivedMessages: g.queue.map((m) => ({ ackId: m.ackId, message: { data: m.data, attributes: m.attributes, messageId: m.ackId, publishTime: new Date().toISOString() } })) });
      }
      if (u.pathname === `/v1/${SUB}:acknowledge`) {
        g.onAck();
        g.queue = g.queue.filter((m) => !body.ackIds.includes(m.ackId));
        return json({});
      }
      if (u.pathname === `/v1/${SUB}:modifyAckDeadline`) return json({});
      return json({ error: { code: 404 } }, 404);
    },
  });
  g.url = `http://127.0.0.1:${server.port}`;
  servers.push(g);
  return g;
}

/** A message the stand-in serves, with the marker in its text. */
function message(g: Google, name: string, sender: string, annotations?: unknown[], text = `hello ${MARK}`) {
  g.messages[name] = { name, sender: { name: sender, type: "HUMAN" }, text, ...(annotations ? { annotations } : {}), thread: { name: `${name.split("/").slice(0, 2).join("/")}/threads/t1` }, createTime: new Date(Date.now() + 1000).toISOString() };
}

// ------------------------------------------------------------------ a bot

function bot(g: Google, chat: Record<string, unknown> = {}, opts: { token?: Record<string, unknown> | null; gmail?: Record<string, unknown>; wake?: unknown[] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "opsbot-google-chat-test-"));
  dirs.push(dir);
  const root = join(dir, "bot");
  mkdirSync(root);
  spawnSync("git", ["init", "-q"], { cwd: root });
  const wake = join(dir, ".cache/examplebot/chat-push.jsonl");
  const state = join(dir, ".cache/examplebot/chat-push-state.json");
  const tokenFile = join(dir, ".config/examplebot/google-push-token.json");
  const settings: Record<string, any> = { name: "examplebot", streams: { chat_push: { ...SETTINGS, ...chat } }, wake: { files: opts.wake ?? [{ file: "~/.cache/examplebot/chat-push.jsonl", inputs: ["16-chat-push", "20-chat"] }] } };
  if (opts.gmail) settings.streams.gmail_push = opts.gmail;
  writeFileSync(join(root, "opsbot.json"), JSON.stringify(settings, null, 2));
  if (opts.token !== null) {
    mkdirSync(join(dir, ".config/examplebot"), { recursive: true, mode: 0o700 });
    writeFileSync(tokenFile, JSON.stringify(opts.token ?? { client_id: "client-1.apps.example", client_secret: "cs-secret", refresh_token: "rt-secret-1", access_token: "", expires_at: 0, scope: SCOPES_CHAT }), { mode: 0o600 });
  }
  const core = join(dir, "core");
  // the core: `log seen <key>` answers from a file of seen keys; anything else is a backstop, logged
  writeFileSync(core, `#!/usr/bin/env bash\nif [ "$1" = log ] && [ "$2" = seen ]; then grep -qxF -- "$3" "${dir}/seen" 2>/dev/null; exit $?; fi\nprintf '%s\\n' "$*" >> "${dir}/core.log"\necho "backstop: nudged after 0s"\n`);
  chmodSync(core, 0o755);
  const bin = join(dir, "pathbin");
  mkdirSync(bin);
  writeFileSync(join(bin, "systemctl"), `#!/usr/bin/env bash\nif [ -e "${dir}/unit-active" ]; then echo active; else echo inactive; exit 3; fi\n`);
  chmodSync(join(bin, "systemctl"), 0o755);
  const env: Record<string, string> = {
    PATH: `${bin}:${resolve(NODE, "..")}:/usr/bin:/bin`, HOME: dir, OPSBOT_ROOT: root, OPSBOT_CORE: core, OPSBOT_GOOGLE_PUSH: LIB,
    OPSBOT_GOOGLE_AUTH_URL: `${g.url}/auth`, OPSBOT_GOOGLE_TOKEN_URL: `${g.url}/token`, OPSBOT_GOOGLE_PUBSUB_URL: g.url,
    OPSBOT_GOOGLE_EVENTS_URL: g.url, OPSBOT_GOOGLE_CHAT_URL: g.url, OPSBOT_GOOGLE_MEET_URL: g.url, OPSBOT_GOOGLE_GMAIL_URL: g.url,
    OPSBOT_GOOGLE_BACKOFF_MS: "50", OPSBOT_GOOGLE_SIGNIN_RETRY_MS: "400", OPSBOT_GOOGLE_ACK_TICK_MS: "100",
  };
  const lines = (f: string) => (existsSync(f) ? readFileSync(f, "utf8").trim().split("\n").filter(Boolean) : []);
  return {
    dir, root, wake, state, tokenFile, env,
    wakeLines: () => lines(wake).map((l) => JSON.parse(l)),
    readState: () => (existsSync(state) ? JSON.parse(readFileSync(state, "utf8")) : null),
    backstops: () => lines(join(dir, "core.log")),
    listen() {
      const child = spawn(NODE, [LISTENER], { cwd: root, env });
      let out = "";
      child.stdout.on("data", (d) => (out += d));
      child.stderr.on("data", (d) => (out += d));
      const exited = new Promise<number | null>((r) => child.on("exit", (c) => r(c)));
      kids.push({ kill: () => child.kill("SIGKILL") });
      return { out: () => out, exited, stop: async () => { child.kill("SIGTERM"); await exited; } };
    },
    run(cmd: string, args: string[], o: { env?: Record<string, string>; input?: string } = {}) {
      return new Promise<{ code: number | null; out: string; err: string }>((done) => {
        const child = spawn(cmd, args, { cwd: root, env: { ...env, ...(o.env ?? {}) } });
        let out = "", err = "";
        child.stdout.on("data", (d) => (out += d));
        child.stderr.on("data", (d) => (err += d));
        if (o.input !== undefined) child.stdin.end(o.input); else child.stdin.end();
        child.on("exit", (code) => done({ code, out, err }));
      });
    },
    health(env: Record<string, string> = {}) { return this.run(NODE, [HEALTH], { env }); },
  };
}
type Bot = ReturnType<typeof bot>;
const mode = (p: string) => statSync(p).mode & 0o777;
const ready = (b: Bot, l: { out: () => string }) => until(() => l.out().includes("spaces: ") && !!b.readState()?.spaces);
const creates = (g: Google) => g.requests.filter((r) => r.method === "POST" && r.path === "/v1/subscriptions" && String(r.body.targetResource).startsWith("//chat.googleapis.com/"));
const messageGets = (g: Google) => g.requests.filter((r) => r.method === "GET" && /\/messages\//.test(r.path));
const healthyState = (spaces: Record<string, unknown>) => JSON.stringify({ spaces, listed_at: new Date().toISOString(), renewed_at: new Date().toISOString(), last_pull: new Date().toISOString(), problems: {} });
const okSub = (name: string) => ({ name, state: "ACTIVE", expire_time: later(5), renewed_at: new Date().toISOString() });

// ------------------------------------------------------------------ settings and the decision

describe("the Chat source: settings and the wake decision", () => {
  test("node --check passes for the Chat scripts", () => {
    for (const f of [LISTENER, HEALTH]) expect(spawnSync(NODE, ["--check", f]).status).toBe(0);
  });

  test("settings: required keys have no default; bare ids are named; an alias is not an id", async () => {
    const m = await import(LIB);
    const none = m.chatSettings({ name: "examplebot", streams: { chat_push: { enabled: true } } });
    expect(none.missing).toEqual(["account", "user_id", "project", "topic", "subscription", "spaces"]);
    const s = m.chatSettings({ name: "examplebot", streams: { chat_push: { ...SETTINGS, user_id: "123", spaces: ["AAA", "spaces/BBB", "AAA"], wake_on_every_message: ["CCC"] } } });
    expect(s.missing).toEqual([]);
    expect(s.bad).toEqual([]);
    expect(s.userId).toBe("users/123");
    expect(s.spaces).toEqual(["spaces/AAA", "spaces/BBB"]);
    expect(s.wakeOnEvery).toEqual(["spaces/CCC"]);
    expect(s.renewMs).toBe(6 * 3600000);
    expect(s.relistMs).toBe(2 * 60000);
    expect(s.maxSpaces).toBe(100);
    expect(s.wakeFile).toEndWith(".cache/examplebot/chat-push.jsonl");
    const bad = m.chatSettings({ name: "examplebot", streams: { chat_push: { ...SETTINGS, user_id: "users/me", spaces: "some", mention_names: "bot", include_edits: "yes" } } });
    expect(bad.bad.join("\n")).toContain("is an alias");
    expect(bad.bad.join("\n")).toContain("spaces \"some\"");
    expect(bad.bad.join("\n")).toContain("mention_names");
    expect(bad.bad.join("\n")).toContain("include_edits");
    expect(m.SCOPES.chat).toEqual(SCOPES_CHAT.split(" "));
    expect(m.sources("gmail,chat")).toEqual({ run: ["gmail", "chat"] });
    expect(m.sources("all")).toEqual({ run: ["gmail", "meet", "chat"] });
    expect(m.sources("both")).toEqual({ run: ["gmail", "meet"] });
    expect(m.sources("chat,slack")).toBeNull();
  });

  test("the decision: a DM or a mention wakes; the account's own message, and other messages, do not unless a setting says so", async () => {
    const m = await import(LIB);
    const s = m.chatSettings({ name: "examplebot", streams: { chat_push: SETTINGS } });
    const msg = (sender: string, extra: Record<string, unknown> = {}) => ({ name: "spaces/room-1/messages/m1", sender: { name: sender, type: "HUMAN" }, ...extra });
    expect(m.chatWakeReason(msg(PERSON), "DIRECT_MESSAGE", s)).toBe("dm");
    expect(m.chatWakeReason(msg(BOT), "DIRECT_MESSAGE", s)).toBeNull();
    expect(m.chatWakeReason(msg(PERSON, { annotations: [mention(BOT)] }), "SPACE", s)).toBe("mention");
    expect(m.chatWakeReason(msg(PERSON, { annotations: [mention(PERSON)] }), "SPACE", s)).toBeNull();
    expect(m.chatWakeReason(msg(PERSON, { annotations: [mention("users/all")] }), "SPACE", s)).toBeNull();
    expect(m.chatWakeReason(msg(PERSON), "GROUP_CHAT", s)).toBeNull();
    expect(m.chatWakeReason(msg(PERSON), "SPACE", s)).toBeNull();
    expect(m.chatWakeReason({ name: "spaces/room-1/messages/m1" }, "SPACE", s)).toBe("unchecked");
    const t = m.chatSettings({ name: "examplebot", streams: { chat_push: { ...SETTINGS, mention_all: true, group_chat_is_dm: true, mention_names: ["Examplebot"], wake_on_every_message: ["room-2"] } } });
    expect(m.chatWakeReason(msg(PERSON, { annotations: [mention("users/all")] }), "SPACE", t)).toBe("mention");
    expect(m.chatWakeReason(msg(PERSON), "GROUP_CHAT", t)).toBe("dm");
    expect(m.chatWakeReason(msg(PERSON, { text: "hey @examplebot, a question" }), "SPACE", t)).toBe("mention");
    expect(m.chatWakeReason(msg(PERSON, { text: "examplebots are fine" }), "SPACE", t)).toBeNull();
    expect(m.chatWakeReason({ ...msg(PERSON), name: "spaces/room-2/messages/m9" }, "SPACE", t)).toBe("space");
    expect(m.chatMessageFields(s)).not.toContain("text");
    expect(m.chatMessageFields(t)).toContain(",text");
  });
});

// ------------------------------------------------------------------ ensure

describe("the Chat subscriptions: ensure", () => {
  test("ensure makes one subscription per space, extends and reactivates only its own, never one delivering elsewhere; --dry-run calls nothing", async () => {
    const g = google();
    g.subs = [{ name: "subscriptions/someone-elses", state: "ACTIVE", expireTime: later(1), targetResource: "//chat.googleapis.com/spaces/room-1", eventTypes: [CREATED], notificationEndpoint: { pubsubTopic: "projects/example-project/topics/another-topic" } }];
    const b = bot(g);
    const dry = await b.run("bash", [CLI, "ensure", "--source", "chat", "--dry-run"]);
    expect(dry.code).toBe(0);
    expect(dry.out).toContain(`would ensure one message subscription per space (every space the account is a member of) delivering to ${TOPIC}`);
    expect(g.requests).toEqual([]);

    const made = await b.run("bash", [CLI, "ensure", "--source", "chat"]);
    expect(made.code).toBe(0);
    expect(made.out).toContain("chat: spaces/room-1 (SPACE): subscription created");
    expect(made.out).toContain("chat: spaces/dm-1 (DIRECT_MESSAGE): subscription created");
    expect(made.out).toContain("1 other subscription(s)");
    const list = g.requests.find((r) => r.method === "GET" && r.path.startsWith("/v1/subscriptions?"))!;
    expect(new URL(`http://x${list.path}`).searchParams.get("filter")).toBe(`event_types:"${CREATED}"`);
    expect(creates(g).map((r) => r.body)).toEqual([
      { targetResource: "//chat.googleapis.com/spaces/room-1", eventTypes: [CREATED], notificationEndpoint: { pubsubTopic: TOPIC }, payloadOptions: { includeResource: false } },
      { targetResource: "//chat.googleapis.com/spaces/dm-1", eventTypes: [CREATED], notificationEndpoint: { pubsubTopic: TOPIC }, payloadOptions: { includeResource: false } },
    ]);
    const st = b.readState();
    expect(st.spaces["spaces/dm-1"]).toMatchObject({ type: "DIRECT_MESSAGE", subscription: { state: "ACTIVE", expire_time: expect.any(String) } });
    expect(mode(b.state)).toBe(0o600);
    expect(readFileSync(b.state, "utf8")).not.toContain(MARK); // a space's name (display name) is never kept

    // ours: extended (paged); suspended: reactivated; the other topic's never written to
    g.subs.find((s) => s.targetResource.endsWith("dm-1"))!.state = "SUSPENDED";
    g.requests = [];
    const again = await b.run("bash", [CLI, "ensure", "--source", "chat"]);
    expect(again.code).toBe(0);
    expect(g.requests.some((r) => r.path.includes("pageToken=p2"))).toBe(true);
    const writes = g.requests.filter((r) => r.method !== "GET" && r.path !== "/token").map((r) => `${r.method} ${r.path}`);
    expect(writes.sort()).toEqual(["PATCH /v1/subscriptions/made-1?updateMask=ttl", "POST /v1/subscriptions/made-2:reactivate"]);
    expect(g.requests.find((r) => r.method === "PATCH")!.body).toEqual({ ttl: "0s" });
    expect(g.requests.some((r) => r.path.includes("someone-elses"))).toBe(false);

    // include_edits: the edit event is added to our subscriptions, nowhere else
    const e = bot(g, { include_edits: true });
    writeFileSync(e.tokenFile, readFileSync(b.tokenFile, "utf8"), { mode: 0o600 });
    g.requests = [];
    expect((await e.run("bash", [CLI, "ensure", "--source", "chat"])).code).toBe(0);
    const patches = g.requests.filter((r) => r.method === "PATCH");
    expect(patches.map((p) => p.path)).toContain("/v1/subscriptions/made-1?updateMask=ttl,eventTypes");
    expect(patches[0]!.body).toEqual({ ttl: "0s", eventTypes: [CREATED, UPDATED] });
  });

  test("a space Google refuses fails loudly: ensure exits 1 naming it, the others are made, and the health input fails", async () => {
    const g = google();
    g.refuse.add("//chat.googleapis.com/spaces/dm-1");
    const b = bot(g);
    const r = await b.run("bash", [CLI, "ensure", "--source", "chat"]);
    expect(r.code).toBe(1);
    expect(r.err).toContain("error: chat: spaces/dm-1 (DIRECT_MESSAGE): HTTP 400 FAILED_PRECONDITION");
    expect(r.out).toContain("spaces/room-1 (SPACE): subscription created");
    const st = b.readState();
    st.last_pull = new Date().toISOString();
    writeFileSync(b.state, JSON.stringify(st), { mode: 0o600 });
    const h = await b.health();
    expect(h.code).toBe(1);
    expect(h.err).toContain("1 of 2 Chat space subscription(s) not healthy");
    expect(h.err).toContain("spaces/dm-1: HTTP 400");
  });

  test("named spaces: each space's type is read once, and only those spaces are subscribed", async () => {
    const g = google();
    const b = bot(g, { spaces: ["dm-1"] });
    expect((await b.run("bash", [CLI, "ensure", "--source", "chat"])).code).toBe(0);
    expect(g.requests.some((r) => r.path.startsWith("/v1/spaces?"))).toBe(false);
    expect(g.requests.filter((r) => r.path === "/v1/spaces/dm-1")).toHaveLength(1);
    expect(creates(g).map((r) => r.body.targetResource)).toEqual(["//chat.googleapis.com/spaces/dm-1"]);
    await b.run("bash", [CLI, "ensure", "--source", "chat"]);
    expect(g.requests.filter((r) => r.path === "/v1/spaces/dm-1")).toHaveLength(1); // the type is kept
  });
});

// ------------------------------------------------------------------ the listener

describe("monitor.d/32-chat-push and heartbeat.d/16-chat-push", () => {
  test("a DM and a mention are one line each, then state, then the ack, then the backstop; nothing of the message reaches a file or a log", async () => {
    const g = google();
    const b = bot(g);
    const l = b.listen();
    expect(await ready(b, l)).toBe(true);
    expect(creates(g)).toHaveLength(2);
    let atAck = null as { lines: number; pulled: boolean } | null;
    g.onAck = () => { atAck ??= { lines: b.wakeLines().length, pulled: !!b.readState()?.last_pull }; };
    message(g, "spaces/dm-1/messages/m1", PERSON);
    message(g, "spaces/room-1/messages/m2", PERSON, [mention(BOT)]);
    message(g, "spaces/room-1/messages/m3", PERSON); // a message in the room, not for the bot
    message(g, "spaces/dm-1/messages/m4", BOT); // the bot's own
    for (const m of ["spaces/dm-1/messages/m1", "spaces/room-1/messages/m2", "spaces/room-1/messages/m3", "spaces/dm-1/messages/m4"]) g.post(m);
    // one backstop at a time: the second line joins the first's pending wake
    expect(await until(() => b.backstops().length >= 1 && b.wakeLines().length === 2 && g.queue.length === 0)).toBe(true);
    await sleep(200);
    await l.stop();
    expect(b.wakeLines()).toEqual([
      { key: "gchat:spaces/dm-1/messages/m1", type: "message", reason: "dm", account: ACCOUNT, space: "spaces/dm-1", message: "spaces/dm-1/messages/m1", recorded_at: expect.any(String) },
      { key: "gchat:spaces/room-1/messages/m2", type: "message", reason: "mention", account: ACCOUNT, space: "spaces/room-1", message: "spaces/room-1/messages/m2", recorded_at: expect.any(String) },
    ]);
    expect(atAck as unknown).toEqual({ lines: 2, pulled: true });
    expect(b.backstops()[0]).toMatch(/^wake backstop --key gchat:spaces\/dm-1\/messages\/m1 --at \S+ --grace 20 --reason chat$/);
    // the lookups asked for sender and mentions only: Google never sent the text
    expect(messageGets(g)).toHaveLength(4);
    for (const r of messageGets(g)) expect(new URL(`http://x${r.path}`).searchParams.get("fields")).toBe("name,sender(name,type),annotations(type,userMention),thread(name)");
    for (const f of [b.wake, b.state]) {
      const t = readFileSync(f, "utf8");
      expect(t).not.toContain(MARK);
      expect(t).not.toContain(PERSON);
    }
    expect(l.out()).not.toContain(MARK);
    expect(l.out()).not.toContain(PERSON);
    expect(l.out()).toContain("2 message(s) not for the bot");
    expect(mode(b.wake)).toBe(0o600);
    // healthy now
    const h = await b.health();
    expect(h.code).toBe(0);
    expect(h.out).toBe("");
  });

  test("mention_names: the text is asked for and matched in memory, and still never written", async () => {
    const g = google();
    const b = bot(g, { mention_names: ["examplebot"] });
    const l = b.listen();
    expect(await ready(b, l)).toBe(true);
    message(g, "spaces/room-1/messages/m5", PERSON, undefined, `can examplebot look at ${MARK}?`);
    g.post("spaces/room-1/messages/m5");
    expect(await until(() => b.wakeLines().length === 1)).toBe(true);
    await l.stop();
    expect(b.wakeLines()[0]).toMatchObject({ reason: "mention", message: "spaces/room-1/messages/m5" });
    expect(new URL(`http://x${messageGets(g)[0]!.path}`).searchParams.get("fields")).toContain(",text");
    expect(readFileSync(b.wake, "utf8") + readFileSync(b.state, "utf8") + l.out()).not.toContain(MARK);
  });

  test("a new space found at a listing is subscribed without waiting for renew_hours, and a new DM wakes once (the floor); a lifecycle event makes the listener ensure again and writes no line", async () => {
    const g = google();
    const b = bot(g, { relist_minutes: 0.005 });
    const l = b.listen();
    expect(await ready(b, l)).toBe(true);
    expect(creates(g)).toHaveLength(2);
    g.spaces.push({ name: "spaces/dm-2", spaceType: "DIRECT_MESSAGE" });
    expect(await until(() => creates(g).some((r) => r.body.targetResource === "//chat.googleapis.com/spaces/dm-2"))).toBe(true);
    expect(g.requests.some((r) => r.method === "PATCH")).toBe(false); // a listing does not renew what is healthy
    const sub = g.subs.find((s) => s.targetResource.endsWith("room-1"))!;
    sub.state = "SUSPENDED";
    g.lifecycle("suspended", sub.name);
    expect(await until(() => g.requests.some((r) => r.path === `/v1/${sub.name}:reactivate`))).toBe(true);
    // a named space joined since the last listing is subscribed, and wakes nothing
    g.spaces.push({ name: "spaces/room-9", spaceType: "SPACE" });
    expect(await until(() => creates(g).some((r) => r.body.targetResource === "//chat.googleapis.com/spaces/room-9"))).toBe(true);
    await sleep(100);
    await l.stop();
    // the first listing wakes nothing; the DM opened since does, once, with no text and no sender
    expect(b.wakeLines()).toEqual([{ key: "gchat:new-space:spaces/dm-2", type: "space", reason: "new-space", account: ACCOUNT, space: "spaces/dm-2", recorded_at: expect.any(String) }]);
    expect(b.backstops()).toHaveLength(1);
    expect(b.backstops()[0]).toContain("--key gchat:new-space:spaces/dm-2");
    expect(l.out()).toContain(`subscription ${sub.name} suspended: ENDPOINT_PERMISSION_DENIED`);
  });

  test("the unknown fails loudly: an event naming no message wakes as unchecked and raises the payload problem; a message gone is skipped and acknowledged", async () => {
    const g = google();
    const b = bot(g);
    const l = b.listen();
    expect(await ready(b, l)).toBe(true);
    g.post("spaces/room-1/messages/gone"); // no such message: 404
    g.post("spaces/room-1/messages/x", { data: { something: "else" } });
    expect(await until(() => g.queue.length === 0 && b.wakeLines().some((x) => x.type === "problem"))).toBe(true);
    await l.stop();
    const lines = b.wakeLines();
    expect(lines.filter((x) => x.type === "message")).toEqual([{ key: expect.stringMatching(/^gchat:unchecked:/), type: "message", reason: "unchecked", account: ACCOUNT, recorded_at: expect.any(String) }]);
    expect(lines.filter((x) => x.type === "problem").map((x) => x.kind)).toEqual(["payload"]);
    expect(l.out()).toContain("a message gone or no longer readable (HTTP 404), skipped");
    const h = await b.health();
    expect(h.code).toBe(1);
    expect(h.err).toContain("the payload problem stands");
  });

  test("a batch event names several messages; a message from a space no longer wanted is not looked up", async () => {
    const g = google();
    const b = bot(g, { spaces: ["room-1"] });
    const l = b.listen();
    expect(await ready(b, l)).toBe(true);
    message(g, "spaces/room-1/messages/b1", PERSON, [mention(BOT)]);
    message(g, "spaces/room-1/messages/b2", PERSON, [mention(BOT)]);
    g.post("spaces/room-1/messages/b1", { event: "google.workspace.chat.message.v1.batchCreated", data: { messages: [{ message: { name: "spaces/room-1/messages/b1" } }, { message: { name: "spaces/room-1/messages/b2" } }] } });
    g.post("spaces/dm-1/messages/z1");
    expect(await until(() => b.wakeLines().length === 2 && g.queue.length === 0)).toBe(true);
    await l.stop();
    expect(b.wakeLines().map((x) => x.key)).toEqual(["gchat:spaces/room-1/messages/b1", "gchat:spaces/room-1/messages/b2"]);
    expect(messageGets(g).some((r) => r.path.includes("dm-1"))).toBe(false);
  });

  test("problems once each: a failing pull is raised once and clears; a grant without the Chat scopes is sign-in at once, naming the fix", async () => {
    const g = google();
    g.pullStatus = 503;
    const b = bot(g);
    const l = b.listen();
    expect(await until(() => b.wakeLines().some((x) => x.type === "problem"))).toBe(true);
    await sleep(600);
    expect(b.wakeLines().filter((x) => x.type === "problem")).toEqual([{ key: expect.stringMatching(/^chat:problem:pull:\d{4}-/), type: "problem", kind: "pull", recorded_at: expect.any(String) }]);
    g.pullStatus = 200;
    expect(await until(() => !b.readState().problems.pull)).toBe(true);
    await l.stop();

    const h = google();
    const c = bot(h, { problem_after_minutes: 60 }, { token: { client_id: "c", refresh_token: "r", scope: SCOPES_MEET } });
    const m = c.listen();
    expect(await until(() => c.wakeLines().some((x) => x.type === "problem"))).toBe(true);
    await m.stop();
    expect(c.wakeLines().filter((x) => x.type === "problem").map((x) => x.kind)).toEqual(["sign-in"]);
    expect(c.readState().problems["sign-in"].detail).toContain("lacks chat.messages.readonly, chat.spaces.readonly");
    expect(m.out()).toContain("opsbot-google login --source chat");
  });

  test("a required key missing: the listener refuses to start and names it; the health input fails without state, with a lapsed subscription, past max_spaces, or a stale pull, and only reads", async () => {
    const g = google();
    const b = bot(g, { spaces: undefined });
    const l = b.listen();
    expect(await l.exited).toBe(1);
    expect(l.out()).toContain("streams.chat_push.spaces is required");
    expect(g.requests).toEqual([]);

    const c = bot(g);
    const r0 = await c.health();
    expect(r0.code).toBe(1);
    expect(r0.err).toContain("no state at");
    mkdirSync(join(c.dir, ".cache/examplebot"), { recursive: true, mode: 0o700 });
    writeFileSync(c.state, JSON.stringify({ spaces: { "spaces/room-1": { type: "SPACE", subscription: { ...okSub("subscriptions/a"), expire_time: later(-1) } } }, over: 3, last_pull: new Date(Date.now() - 3600000).toISOString(), problems: {} }), { mode: 0o600 });
    const before = readFileSync(c.state, "utf8");
    const r1 = await c.health({ OPSBOT_PEEK: "1" });
    expect(r1.code).toBe(1);
    expect(r1.err).toContain("spaces/room-1: lapsed");
    expect(r1.err).toContain("3 space(s) past max_spaces");
    expect(r1.err).toContain("no pull since");
    expect(readFileSync(c.state, "utf8")).toBe(before);
    writeFileSync(c.state, healthyState({ "spaces/room-1": { type: "SPACE", subscription: okSub("subscriptions/a") } }), { mode: 0o600 });
    expect((await c.health()).code).toBe(0);
    expect(g.requests).toEqual([]);
  });
});

// ------------------------------------------------------------------ login, install, status

describe("scripts/opsbot-google for the Chat source", () => {
  async function login(b: Bot, g: Google, source: string) {
    const client = join(b.dir, "client.json");
    writeFileSync(client, JSON.stringify({ installed: { client_id: "client-1.apps.example", client_secret: "cs-secret" } }));
    const child = spawn("bash", [CLI, "login", "--source", source, "--client", client, "--paste"], { cwd: b.root, env: b.env });
    let out = "", err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    const exited = new Promise<number | null>((r) => child.on("exit", (c) => r(c)));
    kids.push({ kill: () => child.kill("SIGKILL") });
    await until(() => /https?:\/\/\S+\/auth\?\S+/.test(out) || err.length > 0);
    if (!/https?:\/\/\S+\/auth\?\S+/.test(out)) return { consent: null, code: await exited, out, err };
    const consent = new URL(/(https?:\/\/\S+\/auth\?\S+)/.exec(out)![1]!);
    child.stdin.end(`${consent.searchParams.get("redirect_uri")}/?code=code-1&state=${consent.searchParams.get("state")}\n`);
    return { consent, code: await exited, out, err };
  }

  test("login --source chat asks for exactly the Chat scopes; a comma list asks for the union; a sign-in that would drop an enabled source sharing the file is refused, naming the list", async () => {
    const g = google();
    const b = bot(g, {}, { token: null });
    const c = await login(b, g, "chat");
    expect(c.code).toBe(0);
    expect(c.consent!.searchParams.get("scope")!.split(" ").sort()).toEqual(SCOPES_CHAT.split(" ").sort());
    expect(c.consent!.searchParams.get("login_hint")).toBe(ACCOUNT);
    expect(mode(b.tokenFile)).toBe(0o600);

    const d = bot(g, {}, { token: null, gmail: { enabled: true, account: ACCOUNT, project: "example-project", topic: "t", subscription: "s" } });
    const refused = await login(d, g, "chat");
    expect(refused.code).toBe(1);
    expect(refused.err).toContain("Run login --source gmail,chat");
    g.grantScope = `${SCOPES_GMAIL} ${SCOPES_CHAT}`;
    const both = await login(d, g, "gmail,chat");
    expect(both.code).toBe(0);
    expect(both.consent!.searchParams.get("scope")!.split(" ").sort()).toEqual([...new Set([...SCOPES_GMAIL.split(" "), ...SCOPES_CHAT.split(" ")])].sort());
  });

  test("install --source chat copies the Chat scripts and prints its block and a wake.files entry naming the bot's reader; it never writes opsbot.json", async () => {
    const g = google();
    const b = bot(g, { account: undefined, user_id: undefined, project: undefined, topic: undefined, subscription: undefined });
    const before = readFileSync(join(b.root, "opsbot.json"), "utf8");
    const r = await b.run("bash", [CLI, "install", "--source", "chat"]);
    expect(r.code).toBe(0);
    for (const p of ["monitor.d/32-chat-push", "heartbeat.d/16-chat-push"]) {
      const f = join(b.root, "opsbot.d", p);
      expect(readFileSync(f, "utf8")).toBe(readFileSync(join(SKILL, "templates", p), "utf8"));
      expect(statSync(f).mode & 0o111).not.toBe(0);
    }
    expect(existsSync(join(b.root, "opsbot.d/monitor.d/30-gmail-push"))).toBe(false);
    expect(r.out).toContain('"chat_push": {');
    expect(r.out).toContain('"spaces": "all"');
    expect(r.out).toContain('{ "file": "~/.cache/examplebot/chat-push.jsonl", "inputs": ["16-chat-push", "<the bot\'s chat reader>"] }');
    expect(r.out).toContain("opsbot-google login --source chat --client");
    expect(r.out).toContain("opsbot-google ensure --source chat");
    expect(readFileSync(join(b.root, "opsbot.json"), "utf8")).toBe(before);
    expect(g.requests).toEqual([]);

    const all = await b.run("bash", [CLI, "install", "--source", "all", "--dry-run"]);
    expect(all.out).toContain("would write  opsbot.d/monitor.d/35-meet-transcripts");
    expect(all.out).toContain("opsbot-google login --source gmail,meet,chat");
  });

  test("status --source chat: a row per space, every row ok against the stand-in, and it only reads; a missing user_id says how to find it; a wake entry with no reader differs", async () => {
    const g = google();
    const b = bot(g);
    await b.run("bash", [CLI, "install", "--source", "chat"]);
    mkdirSync(join(b.dir, ".cache/examplebot"), { recursive: true, mode: 0o700 });
    writeFileSync(b.state, healthyState({ "spaces/room-1": { type: "SPACE", subscription: okSub("subscriptions/a") }, "spaces/dm-1": { type: "DIRECT_MESSAGE", subscription: okSub("subscriptions/b") } }), { mode: 0o600 });
    writeFileSync(join(b.dir, "unit-active"), "");
    const token = readFileSync(b.tokenFile, "utf8");
    const state = readFileSync(b.state, "utf8");
    const r = await b.run("bash", [CLI, "status", "--source", "chat"]);
    const pieces = r.out.trim().split("\n").filter((l) => /^(ok|missing|differs) /.test(l)).map((l) => l.split(/\s{2,}/)[1]);
    expect(pieces).toEqual(["streams.chat_push", "chat token", "chat subscription", "chat spaces", "chat space spaces/room-1", "chat space spaces/dm-1", "chat last pull", "chat problems", "chat wake.files", "monitor.d/32-chat-push", "heartbeat.d/16-chat-push", "chat listener"]);
    expect(r.out.trim().split("\n").pop()).toBe(`status: all ${pieces.length} ok`);
    expect(r.code).toBe(0);
    expect(readFileSync(b.tokenFile, "utf8")).toBe(token);
    expect(readFileSync(b.state, "utf8")).toBe(state);
    expect(g.requests.map((q) => q.path).filter((p) => p !== "/token")).toEqual([`/v1/${SUB}:pull`]);

    const c = bot(g, { user_id: "" }, { wake: [{ file: "~/.cache/examplebot/chat-push.jsonl", inputs: ["16-chat-push"] }] });
    const s = await c.run("bash", [CLI, "status", "--source", "chat"]);
    expect(s.code).toBe(1);
    expect(s.out).toMatch(/^missing +streams\.chat_push +required: user_id/m);
    expect(s.out).toContain("sender.name of any message the account posted");
    expect(s.out).toMatch(/^differs +chat wake\.files +.*with 16-chat-push alone/m);
    expect(s.out).toMatch(/^missing +chat spaces/m);
  });
});

// ------------------------------------------------------------------ new spaces, refused spaces, reactions

describe("the Chat source: a first DM, a refused space, and reactions", () => {
  const tokenWith = (scope: string) => ({ client_id: "client-1.apps.example", client_secret: "cs-secret", refresh_token: "rt-secret-1", access_token: "", expires_at: 0, scope });

  test("settings: the new keys, their defaults, and the scopes a sign-in asks for", async () => {
    const m = await import(LIB);
    const s = m.chatSettings({ name: "examplebot", streams: { chat_push: { ...SETTINGS, new_space_events: undefined } } });
    expect(s.newSpaceEvents).toBe(true);
    expect(s.pollMs).toBe(20000);
    expect(s.maxPolled).toBe(5);
    expect(s.retryRefusedMs).toBe(60 * 60000);
    expect(s.reactions).toBe(false);
    expect(s.ackTimeoutMs).toBe(30 * 60000);
    const cfg = (o: Record<string, unknown>) => ({ name: "examplebot", streams: { chat_push: { ...SETTINGS, new_space_events: undefined, ...o } } });
    expect(m.scopesFor("chat", cfg({}))).toEqual([...SCOPES_CHAT.split(" "), MEMBERSHIPS]);
    expect(m.scopesFor("chat", cfg({ new_space_events: false }))).toEqual(SCOPES_CHAT.split(" "));
    expect(m.scopesFor("chat", cfg({ spaces: ["room-1"] }))).toEqual(SCOPES_CHAT.split(" ")); // named spaces: no new-space subscription
    expect(m.scopesFor("chat", cfg({ receipt_emoji: "👀", ack_emoji: "⚙️" }))).toEqual([...SCOPES_CHAT.split(" "), MEMBERSHIPS, REACTIONS]);
    const bad = m.chatSettings(cfg({ receipt_emoji: "eyes", ack_emoji: ":gear:", max_polled: -1, poll_seconds: 0, new_space_events: "yes" }));
    expect(bad.bad.join("\n")).toContain('receipt_emoji "eyes" is not a Unicode emoji');
    expect(bad.bad.join("\n")).toContain('ack_emoji ":gear:" is not a Unicode emoji');
    expect(bad.bad.join("\n")).toContain("max_polled");
    expect(bad.bad.join("\n")).toContain("poll_seconds 0");
    expect(bad.bad.join("\n")).toContain("new_space_events");
  });

  test("a first DM: the membership event subscribes the new space at once and wakes the bot; one about another member does not", async () => {
    const g = google();
    g.refreshScope = `${SCOPES_CHAT} ${MEMBERSHIPS}`;
    const b = bot(g, { new_space_events: true }, { token: tokenWith(`${SCOPES_CHAT} ${MEMBERSHIPS}`) });
    const e = await b.run("bash", [CLI, "ensure", "--source", "chat"]);
    expect(e.code).toBe(0);
    expect(e.out).toContain("chat: new spaces (//cloudidentity.googleapis.com/users/100000000000000000001): subscription created: subscriptions/made-3 ACTIVE");
    const l = b.listen();
    expect(await until(() => !!b.readState()?.members?.name)).toBe(true);
    const made = g.requests.find((r) => r.method === "POST" && r.path === "/v1/subscriptions" && r.body.targetResource.startsWith("//cloudidentity"))!;
    expect(made.body).toEqual({ targetResource: "//cloudidentity.googleapis.com/users/100000000000000000001", eventTypes: [MEMBERSHIP_CREATED], notificationEndpoint: { pubsubTopic: TOPIC }, payloadOptions: { includeResource: false } });
    // a person opens a DM: Google sends the membership event after the first message
    g.spaces.push({ name: "spaces/dm-new", spaceType: "DIRECT_MESSAGE" });
    g.joined("spaces/dm-new", BOT);
    g.joined("spaces/dm-new", PERSON); // about another member: not ours
    expect(await until(() => b.wakeLines().length === 1 && g.queue.length === 0)).toBe(true);
    expect(await until(() => b.backstops().length === 1)).toBe(true);
    await l.stop();
    expect(b.wakeLines()).toEqual([{ key: "gchat:new-space:spaces/dm-new", type: "space", reason: "new-space", account: ACCOUNT, space: "spaces/dm-new", recorded_at: expect.any(String) }]);
    expect(creates(g).map((r) => r.body.targetResource)).toContain("//chat.googleapis.com/spaces/dm-new");
    expect(b.readState().spaces["spaces/dm-new"]).toMatchObject({ type: "DIRECT_MESSAGE", subscription: { state: "ACTIVE" } });
    expect(b.backstops()[0]).toContain("--key gchat:new-space:spaces/dm-new");
    expect(l.out()).toContain("a membership event about another member, not recorded");
    expect(l.out()).not.toContain(PERSON);
    const h = await b.health();
    expect(h.code).toBe(0);
  });

  test("new_space_events without the memberships scope fails loudly at once, names the sign-in, and the listener still listens", async () => {
    const g = google();
    const b = bot(g, { new_space_events: true, problem_after_minutes: 60 });
    const l = b.listen();
    expect(await until(() => b.wakeLines().some((x) => x.type === "problem"))).toBe(true);
    expect(await ready(b, l)).toBe(true);
    message(g, "spaces/dm-1/messages/m1", PERSON);
    g.post("spaces/dm-1/messages/m1");
    expect(await until(() => b.wakeLines().some((x) => x.type === "message"))).toBe(true);
    await l.stop();
    expect(b.wakeLines().filter((x) => x.type === "problem").map((x) => x.kind)).toEqual(["members"]);
    expect(b.readState().problems.members.detail).toContain("lacks chat.memberships.readonly");
    expect(b.readState().problems.members.detail).toContain("opsbot-google login --source chat");
    const h = await b.health();
    expect(h.code).toBe(1);
    expect(h.err).toContain("the new-space subscription could not be made");
    const st = await b.run("bash", [CLI, "status", "--source", "chat"]);
    expect(st.out).toMatch(/^differs +chat new spaces +new_space_events is on, but the token lacks chat\.memberships\.readonly/m);
  });

  test("a space whose subscription Google refuses (403) is polled: ensure exits 0, a message there wakes as dm-polled, status says polled, and a retry upgrades it to push", async () => {
    const g = google();
    g.deny.add("//chat.googleapis.com/spaces/dm-1");
    const b = bot(g, { poll_seconds: 0.2, retry_refused_minutes: 60 });
    const r = await b.run("bash", [CLI, "ensure", "--source", "chat"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("chat: spaces/dm-1 (DIRECT_MESSAGE): Google refused its subscription (HTTP 403 PERMISSION_DENIED (TARGET_RESOURCE_ACCESS_DENIED)); the listener polls it every 0.2 s");
    expect(r.out + r.err).not.toContain("Permission denied on target"); // Google's message is never repeated, only its codes
    expect(b.readState().spaces["spaces/dm-1"]).toMatchObject({ type: "DIRECT_MESSAGE", polled: { reason: "HTTP 403 PERMISSION_DENIED (TARGET_RESOURCE_ACCESS_DENIED)" } });

    const l = b.listen();
    expect(await ready(b, l)).toBe(true);
    expect(await until(() => !!b.readState()?.spaces?.["spaces/dm-1"]?.polled?.last_poll)).toBe(true);
    message(g, "spaces/dm-1/messages/p1", PERSON);
    message(g, "spaces/dm-1/messages/p2", BOT); // the bot's own: no wake
    expect(await until(() => b.wakeLines().length === 1)).toBe(true);
    await sleep(600); // more polls: the cursor keeps the same message from waking twice
    expect(b.wakeLines()).toEqual([{ key: "gchat:spaces/dm-1/messages/p1", type: "message", reason: "dm-polled", account: ACCOUNT, space: "spaces/dm-1", message: "spaces/dm-1/messages/p1", recorded_at: expect.any(String) }]);
    expect(b.backstops()[0]).toContain("--key gchat:spaces/dm-1/messages/p1");
    const polls = g.requests.filter((q) => q.method === "GET" && q.path.startsWith("/v1/spaces/dm-1/messages?"));
    expect(polls.length).toBeGreaterThan(1);
    const q = new URL(`http://x${polls[0]!.path}`).searchParams;
    expect(q.get("fields")).toBe("messages(name,createTime,sender(name,type)),nextPageToken"); // never the text
    expect(q.get("filter")).toMatch(/^createTime > "\d{4}-/);
    // no error is logged for a space that stays refused
    expect(l.out()).not.toMatch(/^.*! .*dm-1/m);
    await l.stop();
    for (const f of [b.wake, b.state]) expect(readFileSync(f, "utf8")).not.toContain(MARK);

    const st = b.readState();
    st.last_pull = new Date().toISOString();
    writeFileSync(b.state, JSON.stringify(st), { mode: 0o600 });
    expect((await b.health()).code).toBe(0);
    const s = await b.run("bash", [CLI, "status", "--source", "chat"]);
    expect(s.out).toMatch(/^ok +chat space spaces\/dm-1 +DIRECT_MESSAGE: polled every 0\.2 s, since Google refused its subscription \(HTTP 403 PERMISSION_DENIED \(TARGET_RESOURCE_ACCESS_DENIED\)\)/m);

    // the retry: once Google allows it, the space is pushed and no longer polled
    g.deny.clear();
    const c = bot(g, { poll_seconds: 0.2, retry_refused_minutes: 0.002 });
    writeFileSync(c.tokenFile, readFileSync(b.tokenFile, "utf8"), { mode: 0o600 });
    mkdirSync(join(c.dir, ".cache/examplebot"), { recursive: true, mode: 0o700 });
    writeFileSync(c.state, JSON.stringify({ ...st, listed_at: new Date(0).toISOString() }), { mode: 0o600 });
    const lc = c.listen();
    expect(await until(() => !!c.readState()?.spaces?.["spaces/dm-1"]?.subscription && !c.readState().spaces["spaces/dm-1"].polled)).toBe(true);
    await lc.stop();
  });

  test("polled spaces are capped: past max_polled a refused space is an error, ensure exits 1 and the health input fails", async () => {
    const g = google();
    g.deny.add("//chat.googleapis.com/spaces/dm-1");
    g.deny.add("//chat.googleapis.com/spaces/room-1");
    const b = bot(g, { max_polled: 1 });
    const r = await b.run("bash", [CLI, "ensure", "--source", "chat"]);
    expect(r.code).toBe(1);
    expect(r.out).toContain("spaces/room-1 (SPACE): Google refused its subscription");
    expect(r.err).toContain("error: chat: spaces/dm-1 (DIRECT_MESSAGE): Google refused its subscription (HTTP 403 PERMISSION_DENIED (TARGET_RESOURCE_ACCESS_DENIED)), and it is past max_polled (1): neither pushed nor polled");
    const st = b.readState();
    st.last_pull = new Date().toISOString();
    st.spaces["spaces/room-1"].polled.last_poll = new Date().toISOString();
    writeFileSync(b.state, JSON.stringify(st), { mode: 0o600 });
    const h = await b.health();
    expect(h.code).toBe(1);
    expect(h.err).toContain("1 of 2 Chat space subscription(s) not healthy");
    expect(h.err).toContain("past max_polled (1)");
  });

  test("reactions: the receipt lands on arrival; the ack lands once, after the check that ran the reader saw the key; never on a message not for the bot", async () => {
    const g = google();
    g.refreshScope = `${SCOPES_CHAT} ${REACTIONS}`;
    const b = bot(g, { receipt_emoji: "👀", ack_emoji: "⚙️" }, { token: tokenWith(`${SCOPES_CHAT} ${REACTIONS}`) });
    const l = b.listen();
    expect(await ready(b, l)).toBe(true);
    message(g, "spaces/dm-1/messages/r1", PERSON);
    message(g, "spaces/room-1/messages/r2", PERSON); // not for the bot
    g.post("spaces/dm-1/messages/r1");
    g.post("spaces/room-1/messages/r2");
    expect(await until(() => g.reactions.length === 1)).toBe(true);
    expect(g.reactions[0]).toEqual({ message: "spaces/dm-1/messages/r1", body: { emoji: { unicode: "👀" } } });
    expect(b.readState().acks["gchat:spaces/dm-1/messages/r1"]).toMatchObject({ message: "spaces/dm-1/messages/r1" });

    // the check: 16-chat-push hands the key over as a quiet item; nothing under a peek
    const peek = await b.health({ OPSBOT_PEEK: "1" });
    expect(peek.out).toBe("");
    const h = await b.health({ OPSBOT_SINCE: new Date(Date.now() - 600000).toISOString() });
    expect(h.out.trim().split("\n").map((x) => JSON.parse(x))).toEqual([{ key: "gchat:spaces/dm-1/messages/r1", at: expect.any(String), report: false }]);
    await sleep(400);
    expect(g.reactions).toHaveLength(1); // not seen yet: no ack
    writeFileSync(join(b.dir, "seen"), "gchat:spaces/dm-1/messages/r1\n"); // the check ended: the core says seen
    expect(await until(() => g.reactions.length === 2)).toBe(true);
    await sleep(500);
    await l.stop();
    expect(g.reactions[1]).toEqual({ message: "spaces/dm-1/messages/r1", body: { emoji: { unicode: "⚙️" } } });
    expect(g.reactions).toHaveLength(2); // once
    expect(b.readState().acks).toEqual({});
    expect(l.out()).toContain("read: gchat:spaces/dm-1/messages/r1");
    expect(l.out()).not.toContain(MARK);

    // an entry naming no reader: no quiet items, and the input says why
    const c = bot(g, { receipt_emoji: "👀", ack_emoji: "⚙️" }, { token: tokenWith(`${SCOPES_CHAT} ${REACTIONS}`), wake: [{ file: "~/.cache/examplebot/chat-push.jsonl", inputs: ["16-chat-push"] }] });
    mkdirSync(join(c.dir, ".cache/examplebot"), { recursive: true, mode: 0o700 });
    writeFileSync(c.wake, readFileSync(b.wake, "utf8"), { mode: 0o600 });
    const hc = await c.health();
    expect(hc.out).toBe("");
    expect(hc.err).toContain("wake.files names no chat reader beside 16-chat-push");
  });

  test("a failed reaction never holds the wake: logged without text, raised after three in a row; without the scope it is raised at once and nothing is called; status says so; login asks for it", async () => {
    const g = google();
    g.refreshScope = `${SCOPES_CHAT} ${REACTIONS}`;
    g.reactStatus = 500;
    const b = bot(g, { receipt_emoji: "👀", problem_after_minutes: 60 }, { token: tokenWith(`${SCOPES_CHAT} ${REACTIONS}`) });
    const l = b.listen();
    expect(await ready(b, l)).toBe(true);
    for (const n of [1, 2, 3]) { message(g, `spaces/dm-1/messages/f${n}`, PERSON); g.post(`spaces/dm-1/messages/f${n}`); }
    expect(await until(() => b.wakeLines().some((x) => x.type === "problem"))).toBe(true);
    await l.stop();
    expect(b.wakeLines().filter((x) => x.type === "message")).toHaveLength(3);
    expect(b.wakeLines().filter((x) => x.type === "problem").map((x) => x.kind)).toEqual(["reaction"]);
    expect(b.backstops().length).toBeGreaterThan(0);
    expect(l.out()).toContain("receipt reaction on spaces/dm-1/messages/f1 failed: HTTP 500 INTERNAL");
    expect(l.out()).not.toContain(MARK);

    const h = google();
    const c = bot(h, { receipt_emoji: "👀" });
    const m = c.listen();
    expect(await until(() => c.wakeLines().some((x) => x.type === "problem"))).toBe(true);
    expect(await ready(c, m)).toBe(true);
    message(h, "spaces/dm-1/messages/n1", PERSON);
    h.post("spaces/dm-1/messages/n1");
    expect(await until(() => c.wakeLines().some((x) => x.type === "message"))).toBe(true);
    await sleep(200);
    await m.stop();
    expect(h.reactions).toEqual([]);
    expect(c.readState().problems.reaction.detail).toContain("lacks chat.messages.reactions.create");
    const s = await c.run("bash", [CLI, "status", "--source", "chat"]);
    expect(s.out).toMatch(/^differs +chat reactions +receipt 👀, ack off configured, but the token lacks chat\.messages\.reactions\.create: no reaction lands\n +fix: \S*opsbot-google\/scripts\/opsbot-google login --source chat --client <client\.json>$/m);
    expect(s.out).toMatch(/^differs +chat problem +reaction since .*\n +fix: \S*opsbot-google\/scripts\/opsbot-google login --source chat/m);
  });

  test("react_to: the default \"all\", \"addressed\", a bad value refused; which lines react", async () => {
    const m = await import(LIB);
    const cfg = (o: Record<string, unknown>) => ({ name: "examplebot", streams: { chat_push: { ...SETTINGS, ...o } } });
    expect(m.chatSettings(cfg({})).reactTo).toBe("all");
    expect(m.chatSettings(cfg({ react_to: "addressed" })).reactTo).toBe("addressed");
    expect(m.chatSettings(cfg({ react_to: "mentions" })).bad.join("\n")).toContain('react_to "mentions" is neither "all" nor "addressed"');
    const line = (reason: string, message: string | null = "spaces/room-1/messages/x1") => ({ key: `gchat:${message}`, type: "message", reason, ...(message ? { message } : {}) });
    const all = m.chatSettings(cfg({}));
    const addressed = m.chatSettings(cfg({ react_to: "addressed" }));
    for (const r of ["dm", "mention", "space", "dm-polled", "mention-polled", "space-polled", "unchecked"]) expect(m.chatReacts(line(r), all)).toBe(true);
    for (const r of ["dm", "mention", "dm-polled", "mention-polled"]) expect(m.chatReacts(line(r), addressed)).toBe(true);
    for (const r of ["space", "space-polled", "unchecked"]) expect(m.chatReacts(line(r), addressed)).toBe(false);
    const newSpace = { key: "gchat:new-space:spaces/dm-9", type: "space", reason: "new-space", space: "spaces/dm-9" };
    expect(m.chatReacts(newSpace, all)).toBe(false);
    expect(m.chatReacts(line("unchecked", null), all)).toBe(false); // an event that named no message: nothing to react to
  });

  test("reactions follow hearing: a space wake gets the receipt and the ack by default; the account's own message gets none; a new-space line is never an ack item", async () => {
    const g = google();
    g.refreshScope = `${SCOPES_CHAT} ${REACTIONS}`;
    const b = bot(g, { receipt_emoji: "👀", ack_emoji: "⚙️", wake_on_every_message: ["room-1"] }, { token: tokenWith(`${SCOPES_CHAT} ${REACTIONS}`) });
    const l = b.listen();
    expect(await ready(b, l)).toBe(true);
    message(g, "spaces/room-1/messages/s1", PERSON); // untagged, in a space the bot hears whole
    message(g, "spaces/room-1/messages/s2", BOT); // the account's own: never woken, never reacted to
    g.post("spaces/room-1/messages/s1");
    g.post("spaces/room-1/messages/s2");
    expect(await until(() => g.reactions.length === 1)).toBe(true);
    expect(b.wakeLines().filter((x) => x.type === "message").map((x) => [x.reason, x.message])).toEqual([["space", "spaces/room-1/messages/s1"]]);
    expect(g.reactions[0]).toEqual({ message: "spaces/room-1/messages/s1", body: { emoji: { unicode: "👀" } } });
    // a new-space line beside it in the wake file: no message, so no ack item
    appendFileSync(b.wake, JSON.stringify({ key: "gchat:new-space:spaces/dm-9", type: "space", reason: "new-space", account: ACCOUNT, space: "spaces/dm-9", recorded_at: new Date().toISOString() }) + "\n");
    const h = await b.health({ OPSBOT_SINCE: new Date(Date.now() - 600000).toISOString() });
    expect(h.out.trim().split("\n").map((x) => JSON.parse(x))).toEqual([{ key: "gchat:spaces/room-1/messages/s1", at: expect.any(String), report: false }]);
    writeFileSync(join(b.dir, "seen"), "gchat:spaces/room-1/messages/s1\n");
    expect(await until(() => g.reactions.length === 2)).toBe(true);
    await sleep(300);
    await l.stop();
    expect(g.reactions.map((r) => [r.message, r.body.emoji.unicode])).toEqual([["spaces/room-1/messages/s1", "👀"], ["spaces/room-1/messages/s1", "⚙️"]]);
    expect(l.out()).toContain("on every message that wakes it");
    expect(l.out()).not.toContain(MARK);
  });

  test("react_to \"addressed\": a space wake still wakes but gets neither reaction, and is no ack item; a DM still gets both", async () => {
    const g = google();
    g.refreshScope = `${SCOPES_CHAT} ${REACTIONS}`;
    const b = bot(g, { receipt_emoji: "👀", ack_emoji: "⚙️", wake_on_every_message: true, react_to: "addressed" }, { token: tokenWith(`${SCOPES_CHAT} ${REACTIONS}`) });
    const l = b.listen();
    expect(await ready(b, l)).toBe(true);
    message(g, "spaces/room-1/messages/a1", PERSON);
    g.post("spaces/room-1/messages/a1");
    expect(await until(() => b.wakeLines().some((x) => x.type === "message"))).toBe(true);
    expect(await until(() => b.backstops().length === 1)).toBe(true);
    message(g, "spaces/dm-1/messages/a2", PERSON);
    g.post("spaces/dm-1/messages/a2");
    expect(await until(() => g.reactions.length === 1)).toBe(true);
    const h = await b.health({ OPSBOT_SINCE: new Date(Date.now() - 600000).toISOString() });
    expect(h.out.trim().split("\n").map((x) => JSON.parse(x).key)).toEqual(["gchat:spaces/dm-1/messages/a2"]);
    writeFileSync(join(b.dir, "seen"), "gchat:spaces/room-1/messages/a1\ngchat:spaces/dm-1/messages/a2\n");
    expect(await until(() => g.reactions.length === 2)).toBe(true);
    await sleep(400);
    await l.stop();
    expect(b.wakeLines().filter((x) => x.type === "message").map((x) => x.reason)).toEqual(["space", "dm"]);
    expect(g.reactions.map((r) => r.message)).toEqual(["spaces/dm-1/messages/a2", "spaces/dm-1/messages/a2"]);
    expect(b.readState().acks).toEqual({});
  });

  test("a burst: every message wakes at once and its reactions queue at Chat's per-space pace, none dropped; a 429 is waited out", async () => {
    const g = google();
    g.refreshScope = `${SCOPES_CHAT} ${REACTIONS}`;
    g.react429 = 1;
    const b = bot(g, { receipt_emoji: "👀", wake_on_every_message: true }, { token: tokenWith(`${SCOPES_CHAT} ${REACTIONS}`) });
    b.env.OPSBOT_GOOGLE_RATE_WAIT_MS = "100";
    const l = b.listen();
    expect(await ready(b, l)).toBe(true);
    const names = [1, 2, 3, 4, 5, 6, 7].map((n) => `spaces/room-1/messages/b${n}`);
    for (const n of names) { message(g, n, PERSON); g.post(n); }
    expect(await until(() => b.wakeLines().filter((x) => x.type === "message").length === 7)).toBe(true);
    expect(await until(() => g.reactions.length === 7)).toBe(true);
    await l.stop();
    expect([...g.reactions.map((r) => r.message)].sort()).toEqual([...names].sort());
    const gaps = g.reactedAt.slice(1).map((t, i) => t - g.reactedAt[i]!);
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(180); // at most 5 a second in one space
    expect(l.out()).toContain("rate-limited (HTTP 429), waiting");
    expect(b.wakeLines().some((x) => x.type === "problem")).toBe(false);
  });

  test("login --source chat asks for the memberships scope by default and the reaction scope only when reactions are set; with both off the grant stays read-only", async () => {
    const g = google();
    const client = (b: Bot) => { const f = join(b.dir, "client.json"); writeFileSync(f, JSON.stringify({ installed: { client_id: "client-1.apps.example", client_secret: "cs-secret" } })); return f; };
    const scopeAsked = async (chat: Record<string, unknown>) => {
      const b = bot(g, chat, { token: null });
      const child = spawn("bash", [CLI, "login", "--source", "chat", "--client", client(b), "--paste"], { cwd: b.root, env: b.env });
      let out = "";
      child.stdout.on("data", (d) => (out += d));
      kids.push({ kill: () => child.kill("SIGKILL") });
      await until(() => /https?:\/\/\S+\/auth\?\S+/.test(out));
      child.kill("SIGKILL");
      return new URL(/(https?:\/\/\S+\/auth\?\S+)/.exec(out)![1]!).searchParams.get("scope")!.split(" ").sort();
    };
    expect(await scopeAsked({ new_space_events: undefined })).toEqual([...SCOPES_CHAT.split(" "), MEMBERSHIPS].sort());
    expect(await scopeAsked({ new_space_events: undefined, receipt_emoji: "👀" })).toEqual([...SCOPES_CHAT.split(" "), MEMBERSHIPS, REACTIONS].sort());
    expect(await scopeAsked({})).toEqual(SCOPES_CHAT.split(" ").sort());
  });
});
