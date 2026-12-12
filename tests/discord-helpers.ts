/**
 * A stand-in Discord for the opsbot-discord tests: one Bun server that is both the HTTP API
 * (under /api/v10) and the Gateway (a WebSocket at /gw, and /resume for resume_gateway_url). The
 * bundle is pointed at it with the test-only OPSBOT_DISCORD_API_URL. Nothing reaches Discord;
 * every id is invented.
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { ServerWebSocket } from "bun";

export const SKILL = resolve(import.meta.dir, "..", "skills", "opsbot-discord");
export const BUNDLE = join(SKILL, "scripts/opsbot-discord.mjs");
export const SHIM = join(SKILL, "scripts/opsbot-discord");
export const FAKE_CORE = resolve(import.meta.dir, "..", "skills", "opsbot-core", "testing", "bin", "opsbot-core");
export const NODE = spawnSync("node", ["-p", "process.execPath"], { encoding: "utf8" }).stdout.trim();

// Obviously invented ids (snowflakes, so the validator takes them).
export const BOT = "100000000000000001";
export const OP = "100000000000000002";
export const ANN = "100000000000000003";
export const PEER = "100000000000000004";
export const OTHERBOT = "100000000000000005";
export const GUILD = "200000000000000001";
export const OTHERGUILD = "200000000000000002";
export const CHAN = "300000000000000001";
export const WATCHED = "300000000000000002";
export const PEERCHAN = "300000000000000003";
export const INTERNAL = "300000000000000004";
export const FOREIGN = "300000000000000005";
export const DM_OP = "400000000000000001";
export const DM_ANN = "400000000000000002";
/** Shaped like a bot token, so `status` takes it; it must never show up in any output. */
export const TOKEN = "TOKENSECRETxxxxxxxxxxxxxxxx.Gabcde.zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz";

let counter = 0n;
/** A fresh snowflake for now. */
export const sf = (): string => String(((BigInt(Date.now()) - 1420070400000n) << 22n) + counter++);

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export async function until(ok: () => boolean, ms = 10000): Promise<boolean> {
  for (const t = Date.now(); !ok() && Date.now() - t < ms; ) await sleep(25);
  return ok();
}

export const users: Record<string, { id: string; username: string; global_name?: string; bot?: boolean }> = {
  [BOT]: { id: BOT, username: "examplebot", bot: true },
  [OP]: { id: OP, username: "operator", global_name: "The Operator" },
  [ANN]: { id: ANN, username: "ann" },
  [PEER]: { id: PEER, username: "peerbot", bot: true },
  [OTHERBOT]: { id: OTHERBOT, username: "otherbot", bot: true },
};

/** A MESSAGE_CREATE payload. */
export function msg(o: { channel: string; author: string; content?: string; guild?: string | null; mentions?: string[]; type?: number; channel_type?: number; id?: string; reply_to?: { id: string; author: string }; attachments?: unknown[] }) {
  return {
    id: o.id ?? sf(),
    channel_id: o.channel,
    ...(o.guild === null ? {} : { guild_id: o.guild ?? GUILD }),
    author: users[o.author] ?? { id: o.author, username: `user${o.author.slice(-2)}` },
    content: o.content ?? "",
    timestamp: new Date().toISOString(),
    mentions: (o.mentions ?? []).map((id) => users[id] ?? { id }),
    mention_roles: [],
    attachments: o.attachments ?? [],
    type: o.type ?? (o.reply_to ? 19 : 0),
    ...(o.channel_type !== undefined ? { channel_type: o.channel_type } : {}),
    ...(o.reply_to ? { message_reference: { message_id: o.reply_to.id, channel_id: o.channel }, referenced_message: { id: o.reply_to.id, author: users[o.reply_to.author] } } : {}),
  };
}

export interface Req { method: string; path: string; query: Record<string, string>; body: any; auth: string; ua: string; files?: string[] }

export interface Fake {
  url: string;
  api: string;
  requests: Req[];
  me: Record<string, unknown>;
  app: { flags: number };
  guilds: Array<{ id: string }>;
  channels: Record<string, Record<string, unknown>>;
  /** GET /channels/<id>/messages: newest first, as Discord returns them. */
  history: Record<string, any[]>;
  /** Answer this many POST /messages with 429 before the rest. */
  rateLimit: number;
  retryAfter: number;
  /** A channel id whose POST /messages fails with 403. */
  refuse: Set<string>;
  // the gateway
  hb: number;
  noAck: boolean;
  /** Close the socket with this code instead of READY. */
  identifyClose: number | null;
  readyUser: Record<string, unknown> | null;
  identifies: any[];
  resumes: any[];
  heartbeats: Array<number | null>;
  connects: string[];
  seq: number;
  dispatch(t: string, d: unknown): void;
  op(p: unknown): void;
  close(code: number): void;
  open(): number;
  stop(): void;
}

export function fakeDiscord(): Fake {
  const sockets: Array<ServerWebSocket<{ path: string }>> = [];
  const f: Fake = {
    url: "", api: "", requests: [],
    me: { ...users[BOT]! },
    app: { flags: 1 << 19 },
    guilds: [{ id: GUILD }],
    channels: {
      [CHAN]: { id: CHAN, type: 0, guild_id: GUILD, name: "general" },
      [WATCHED]: { id: WATCHED, type: 0, guild_id: GUILD, name: "project" },
      [PEERCHAN]: { id: PEERCHAN, type: 0, guild_id: GUILD, name: "bots" },
      [INTERNAL]: { id: INTERNAL, type: 0, guild_id: GUILD, name: "staff" },
      [FOREIGN]: { id: FOREIGN, type: 0, guild_id: OTHERGUILD, name: "elsewhere" },
      [DM_OP]: { id: DM_OP, type: 1, recipients: [users[OP]] },
      [DM_ANN]: { id: DM_ANN, type: 1, recipients: [users[ANN]] },
    },
    history: {},
    rateLimit: 0, retryAfter: 0.05, refuse: new Set(),
    hb: 30000, noAck: false, identifyClose: null, readyUser: null,
    identifies: [], resumes: [], heartbeats: [], connects: [], seq: 0,
    dispatch(t, d) { const ws = live(); if (ws) ws.send(JSON.stringify({ op: 0, t, s: ++f.seq, d })); },
    op(p) { const ws = live(); if (ws) ws.send(JSON.stringify(p)); },
    close(code) { const ws = live(); if (ws) ws.close(code, "test"); },
    open: () => sockets.filter((s) => s.readyState === 1).length,
    stop() { for (const s of sockets) { try { s.close(1000); } catch {} } server.stop(true); },
  };
  const live = () => [...sockets].reverse().find((s) => s.readyState === 1);
  const json = (v: unknown, status = 200) => new Response(v === undefined ? null : JSON.stringify(v), { status, headers: { "content-type": "application/json" } });
  const notFound = () => json({ message: "Unknown Channel", code: 10003 }, 404);

  async function route(req: Request, u: URL): Promise<Response> {
    const path = u.pathname.replace(/^\/api\/v10/, "");
    const r: Req = { method: req.method, path, query: Object.fromEntries(u.searchParams), body: null, auth: req.headers.get("authorization") || "", ua: req.headers.get("user-agent") || "" };
    if ((req.headers.get("content-type") || "").startsWith("multipart/form-data")) {
      const form = await req.formData();
      r.body = JSON.parse(String(form.get("payload_json")));
      r.files = [...form.keys()].filter((k) => k.startsWith("files["));
    } else if (req.method !== "GET") {
      const t = await req.text();
      r.body = t ? JSON.parse(t) : null;
    }
    f.requests.push(r);
    let m: RegExpMatchArray | null;
    if (req.method === "GET" && path === "/gateway/bot") return json({ url: `${f.url.replace("http", "ws")}/gw`, shards: 1, session_start_limit: { total: 1000, remaining: 999, reset_after: 1, max_concurrency: 1 } });
    if (req.method === "GET" && path === "/users/@me") return json(f.me);
    if (req.method === "GET" && path === "/applications/@me") return json({ id: "500000000000000001", flags: f.app.flags });
    if (req.method === "GET" && path === "/users/@me/guilds") return json(f.guilds);
    if (req.method === "POST" && path === "/users/@me/channels") {
      const to = r.body.recipient_id;
      const id = to === OP ? DM_OP : DM_ANN;
      return json(f.channels[id]);
    }
    if ((m = path.match(/^\/channels\/(\d+)$/)) && req.method === "GET") return f.channels[m[1]!] ? json(f.channels[m[1]!]) : notFound();
    if ((m = path.match(/^\/channels\/(\d+)\/messages$/))) {
      const c = m[1]!;
      if (req.method === "GET") return f.channels[c] ? json((f.history[c] ?? []).slice(0, Number(r.query.limit || 50))) : notFound();
      if (f.rateLimit > 0) { f.rateLimit--; return json({ message: "You are being rate limited.", retry_after: f.retryAfter, global: false }, 429); }
      if (f.refuse.has(c)) return json({ message: "Missing Permissions", code: 50013 }, 403);
      if (!f.channels[c]) return notFound();
      const created = { id: sf(), channel_id: c, author: f.me, content: r.body.content, timestamp: new Date().toISOString() };
      (f.history[c] ??= []).unshift(created);
      return json(created);
    }
    if ((m = path.match(/^\/channels\/(\d+)\/messages\/(\d+)$/)) && req.method === "GET") {
      const found = (f.history[m[1]!] ?? []).find((x) => x.id === m![2]);
      return found ? json(found) : json({ message: "Unknown Message", code: 10008 }, 404);
    }
    if ((m = path.match(/^\/channels\/(\d+)\/messages\/(\d+)\/threads$/)) && req.method === "POST") {
      const parent = f.channels[m[1]!];
      if (!parent) return notFound();
      f.channels[m[2]!] = { id: m[2]!, type: 11, guild_id: parent.guild_id, parent_id: m[1]!, name: r.body.name };
      return json(f.channels[m[2]!], 201);
    }
    if ((m = path.match(/^\/channels\/(\d+)\/messages\/(\d+)\/reactions\/([^/]+)\/@me$/)) && req.method === "PUT") return new Response(null, { status: 204 });
    return json({ message: `the fake does not know ${req.method} ${path}` }, 404);
  }

  const server = Bun.serve<{ path: string }>({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req, srv) {
      const u = new URL(req.url);
      if (u.pathname === "/gw/" || u.pathname === "/gw" || u.pathname === "/resume/" || u.pathname === "/resume") {
        if (srv.upgrade(req, { data: { path: u.pathname.replace(/\/$/, "") } })) return undefined;
        return new Response("upgrade failed", { status: 400 });
      }
      return route(req, u);
    },
    websocket: {
      open(ws) {
        sockets.push(ws);
        f.connects.push(ws.data.path);
        ws.send(JSON.stringify({ op: 10, d: { heartbeat_interval: f.hb } }));
      },
      message(ws, raw) {
        const p = JSON.parse(String(raw));
        if (p.op === 1) { f.heartbeats.push(p.d); if (!f.noAck) ws.send(JSON.stringify({ op: 11 })); return; }
        if (p.op === 2) {
          f.identifies.push(p.d);
          if (f.identifyClose) { ws.close(f.identifyClose, "test"); return; }
          f.seq = 0;
          ws.send(JSON.stringify({ op: 0, t: "READY", s: ++f.seq, d: { v: 10, user: f.readyUser ?? f.me, guilds: [{ id: GUILD, unavailable: true }], session_id: `session-${f.identifies.length}`, resume_gateway_url: `${f.url.replace("http", "ws")}/resume`, application: { id: "500000000000000001" } } }));
          return;
        }
        if (p.op === 6) {
          f.resumes.push(p.d);
          ws.send(JSON.stringify({ op: 0, t: "RESUMED", s: ++f.seq, d: {} }));
        }
      },
    },
  });
  f.url = `http://127.0.0.1:${server.port}`;
  f.api = `${f.url}/api/v10`;
  return f;
}

export interface BotDir { home: string; root: string; log: string; events: string; env: Record<string, string>; settings: Record<string, any>; write(settings?: Record<string, any>): void; cleanup(): void }

/** A bot's checkout: opsbot.json with streams.discord, the token file, the fake core's log dir. */
export function botDir(fake: Fake | null, discord: Record<string, unknown> = {}): BotDir {
  const home = mkdtempSync(join(tmpdir(), "opsbot-discord-"));
  const root = join(home, "bot");
  mkdirSync(root);
  spawnSync("git", ["init", "-q", "-b", "main"], { cwd: root });
  const cfgDir = join(home, ".config", "examplebot");
  mkdirSync(cfgDir, { recursive: true });
  const tokenFile = join(cfgDir, "discord-bot-token");
  writeFileSync(tokenFile, `${TOKEN}\n`, { mode: 0o600 });
  chmodSync(tokenFile, 0o600);
  const log = join(home, "fake-log");
  const events = join(home, ".cache", "examplebot", "discord-events.jsonl");
  const settings: Record<string, any> = {
    name: "examplebot",
    mark: "[bot]",
    streams: { discord: { bot_user_id: BOT, operator_user_id: OP, guild_ids: [GUILD], token_file: tokenFile, events_file: events, ...discord } },
    wake: { files: [{ file: events, inputs: ["20-discord-events"] }] },
  };
  const env: Record<string, string> = {
    // the real node first: HOME is a temp dir, where a version manager's shim would not run
    PATH: `${dirname(NODE)}:${process.env.PATH || "/usr/bin:/bin"}`,
    HOME: home,
    TMPDIR: process.env.TMPDIR || tmpdir(),
    OPSBOT_ROOT: root,
    OPSBOT_CORE: FAKE_CORE,
    OPSBOT_FAKE_LOG: log,
    OPSBOT_DISCORD: BUNDLE,
    OPSBOT_DISCORD_TICK_MS: "50",
    OPSBOT_DISCORD_BACKOFF_MS: "100",
    ...(fake ? { OPSBOT_DISCORD_API_URL: fake.api } : {}),
  };
  const b: BotDir = {
    home, root, log, events, env, settings,
    write(s = b.settings) { writeFileSync(join(root, "opsbot.json"), JSON.stringify(s, null, 2)); },
    cleanup() { rmSync(home, { recursive: true, force: true }); },
  };
  b.write();
  return b;
}

export function run(b: BotDir, args: string[], opts: { input?: string; env?: Record<string, string> } = {}) {
  const r = spawnSync(NODE, [BUNDLE, ...args], { cwd: b.root, env: { ...b.env, ...(opts.env ?? {}) }, input: opts.input ?? "", encoding: "utf8", timeout: 60000 });
  return { code: r.status ?? -1, out: r.stdout, err: r.stderr };
}

/** Run asynchronously, so the fake server in this process can answer. */
export async function runAsync(b: BotDir, args: string[], opts: { input?: string; env?: Record<string, string>; cmd?: string[] } = {}) {
  const p = Bun.spawn(opts.cmd ?? [NODE, BUNDLE, ...args], { cwd: b.root, env: { ...b.env, ...(opts.env ?? {}) }, stdin: opts.input !== undefined ? new TextEncoder().encode(opts.input) : "ignore", stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  return { code, out, err };
}

export interface Listener { journal: () => string; child: ChildProcess; stop(): void }

export function startListener(b: BotDir, env: Record<string, string> = {}): Listener {
  let journal = "";
  const child = spawn(NODE, [BUNDLE, "listen"], { cwd: b.root, env: { ...b.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
  child.stdout!.on("data", (d) => (journal += d));
  child.stderr!.on("data", (d) => (journal += d));
  return { journal: () => journal, child, stop: () => { try { child.kill("SIGKILL"); } catch {} } };
}
