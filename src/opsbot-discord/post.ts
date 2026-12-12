/**
 * The one path a bot posts to Discord through (`opsbot-discord post`), and `classify`.
 * In order: refuse bad usage; refuse a draft whose mentions would notify nobody or are not
 * allowed; classify the destination; run the loop guard when a bot is involved; screen the draft
 * when the settings name a policy for its class; check the token is the bot's; convert the
 * Markdown, split it, post it; append one record to posts/discord; print one JSON object.
 * Exit codes: 0 posted · 1 Discord refused · 2 usage or setting · 3 blocked · 4 screen failed ·
 * 5 identity · 6 loop guard · 7 mentions (specs/skills/opsbot-discord.md#posting-opsbot-discord-post).
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { accessSync, constants, existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, isAbsolute, join, relative, resolve } from "node:path";
import { cacheMs, channelInfo, isThreadType, loadCache, loadCtx, logPost, postLines, readToken, saveCache, tokenHash, UsageError, type Ctx } from "./common.js";
import { expandHome, SNOWFLAKE } from "./config.js";
import { allowedMentions, mentionsOf, splitMessage, toDiscord } from "./markdown.js";
import { DiscordError, rest, type Rest } from "./rest.js";
import { DM_TYPE } from "./rules.js";
import { DISCORD_CMD, CORE_CMD } from "./paths.js";

export const EXIT = { ok: 0, discord: 1, usage: 2, blocked: 3, screenFailed: 4, identity: 5, peerGuard: 6, mentions: 7 } as const;
export const MAX_FILES = 10;
export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
const GUARD_READ = 50;

export class Done extends Error {
  constructor(readonly out: Record<string, unknown>, readonly code: number) { super("done"); }
}
const emit = (out: Record<string, unknown>, code: number): never => { throw new Done(out, code); };

// ------------------------------------------------------------------ the class

export interface Classified { class: "operator-dm" | "internal" | "external" | "unknown"; why: string; cached: boolean; guild: string | null; type: number | null; parent: string | null }

export async function classify(ctx: Ctx, api: Rest, conv: string): Promise<Classified> {
  const { s } = ctx;
  let info;
  try { info = await channelInfo(api, s.cacheFile, conv); } catch (e) {
    return { class: "unknown", why: `could not read the channel: ${e instanceof Error ? e.message : e}`, cached: false, guild: null, type: null, parent: null };
  }
  const base = { cached: info.cached, guild: info.guild_id, type: info.type, parent: info.parent_id };
  if (info.type === DM_TYPE) {
    if (info.recipient && s.operators.includes(info.recipient)) return { class: "operator-dm", why: `a DM with the operator ${info.recipient}`, ...base };
    return { class: "external", why: `a DM with ${info.recipient ?? "someone"} who is not an operator`, ...base };
  }
  const judged = isThreadType(info.type) && info.parent_id ? info.parent_id : conv;
  if (s.internalChannels.includes(judged)) return { class: "internal", why: `${judged === conv ? "a channel" : `a thread under ${judged}, a channel`} in internal_channels`, ...base };
  return { class: "external", why: `${judged === conv ? "a channel" : `a thread under ${judged}, a channel`} not in internal_channels: a Discord server may be open to anyone with an invite`, ...base };
}

// ------------------------------------------------------------------ the identity

async function identity(ctx: Ctx, api: Rest, token: string): Promise<string | null> {
  const { s } = ctx;
  const c = loadCache(s.cacheFile);
  const h = tokenHash(token);
  if (c.identity && c.identity.token === h && c.identity.user === s.botUserId && Date.now() - Date.parse(c.identity.at) < cacheMs(s)) return null;
  let me: any;
  try { me = await api.call("GET", "/users/@me"); } catch (e) { return `GET /users/@me failed: ${e instanceof Error ? e.message : e}`; }
  if (!me || me.bot !== true) return `the token is not a bot user's (${me && me.id ? me.id : "unknown"}); a bot never posts from a person's account`;
  if (!s.botUserId || me.id !== s.botUserId) return `the token is bot user ${me.id}, not streams.discord.bot_user_id ${s.botUserId || "(unset)"}`;
  const c2 = loadCache(s.cacheFile);
  c2.identity = { token: h, user: me.id, at: new Date().toISOString() };
  saveCache(s.cacheFile, c2);
  return null;
}

// ------------------------------------------------------------------ the loop guard

/** s: the bot, sa: the bot asking an operator, p:<name>: a peer, h: a person, o: another bot. */
function senderKind(m: any, ctx: Ctx): string {
  const { s } = ctx;
  const id = m && m.author ? String(m.author.id) : "";
  if (id === s.botUserId) return mentionsOperator(String(m.content || ""), ctx) ? "sa" : "s";
  const peer = s.peers.find((p) => p.userId === id);
  if (peer) return `p:${peer.name}`;
  if ((m.author && m.author.bot) || m.webhook_id) return "o";
  return "h";
}
const mentionsOperator = (text: string, ctx: Ctx) => ctx.s.operators.some((o) => text.includes(`<@${o}>`) || text.includes(`<@!${o}>`));

function botsHeard(ctx: Ctx, conv: string): boolean {
  for (const f of [ctx.s.eventsFile, ctx.s.watchFile]) {
    let text = "";
    try { text = readFileSync(f, "utf8"); } catch { continue; }
    for (const line of text.split("\n")) {
      if (!line.includes(conv) || !/"from_(peer|bot)"/.test(line)) continue;
      try { const ev = JSON.parse(line); if (ev && (ev.conv === conv || ev.thread === conv) && (ev.from_peer || ev.from_bot)) return true; } catch { /* skip */ }
    }
  }
  return false;
}

type Guard = null | { peer: string; kind: string; exempt?: string } | { refuse: Record<string, unknown> };

async function loopGuard(ctx: Ctx, api: Rest, target: string, channel: string, conv: string, text: string, isReply: boolean): Promise<Guard> {
  const { s } = ctx;
  const mentioned = s.peers.filter((p) => text.includes(`<@${p.userId}>`) || text.includes(`<@!${p.userId}>`)).map((p) => p.name);
  const guarded = s.peers.some((p) => p.channels.includes(channel) || p.channels.includes(target)) || mentioned.length > 0 || botsHeard(ctx, target);
  if (!guarded) return null;
  let senders: string[] = [];
  const read = async (id: string) => {
    const msgs = await api.call<any[]>("GET", `/channels/${id}/messages`, { query: { limit: String(GUARD_READ) } });
    return (Array.isArray(msgs) ? msgs : []).slice().reverse().map((m) => senderKind(m, ctx));
  };
  try {
    try { senders = await read(target); } catch (e) {
      // the thread a reply would start does not exist yet: the conversation so far is the channel's
      if (e instanceof DiscordError && e.status === 404 && target !== conv) senders = await read(conv);
      else throw e;
    }
  } catch (e) {
    return { refuse: { peer_guard: "unreadable", error: `could not read the channel to count turns between bots: ${e instanceof Error ? e.message : e}; nothing posted`, next: "try again shortly, or ask the operator" } };
  }
  const involved = [...new Set([...senders.filter((k) => k.startsWith("p:")).map((k) => k.slice(2)), ...mentioned, ...(senders.includes("o") ? ["app"] : [])])];
  if (!involved.length) return null;
  const peer = involved.join(",");
  const asks = mentionsOperator(text, ctx);
  let run = 0, botInRun = false, askedInRun = false;
  for (let i = senders.length - 1; i >= 0; i--) {
    const k = senders[i]!;
    if (k === "h") break;
    run++;
    if (k.startsWith("p:") || k === "o") botInRun = true;
    if (k === "sa") askedInRun = true;
  }
  if (botInRun && run >= s.peerTurns && !(asks && !askedInRun)) {
    return { refuse: { peer_guard: "turns", peer, error: `${run} turns between bots with no person; ask the operator`, next: askedInRun ? "you already asked the operator here; wait for a person to answer" : "post once here with a mention of an operator (<@id>), or wait for a person to answer" } };
  }
  if (!mentioned.length && isReply) {
    for (let i = senders.length - 1; i >= 0; i--) {
      const k = senders[i]!;
      if (k === "s" || k === "sa") continue;
      if (k === "h") return { peer, kind: asks ? "sa" : "s", exempt: "answers_person" };
      break;
    }
  }
  const lines = postLines(ctx.root, Date.now() - 3600000);
  if (lines === null) return { refuse: { peer_guard: "hourly", peer, error: `the post log on the log branch cannot be read, so the posts to bots in ${channel} in the last hour cannot be counted; ask the operator`, next: `run ${CORE_CMD} log read posts/discord to see why, or ask the operator` } };
  const n = lines.filter((l) => (l.channel === channel || l.conv === channel) && l.posted === true && l.peer && !l.peer_exempt && Date.parse(l.at) > Date.now() - 3600000).length;
  if (n >= s.peerPostsPerHour) return { refuse: { peer_guard: "hourly", peer, error: `${n} posts to bots in ${channel} in the last hour; ask the operator`, next: "wait, or ask the operator" } };
  return { peer, kind: asks ? "sa" : "s" };
}

// ------------------------------------------------------------------ the screen

function inRepo(root: string, p: unknown): string | null {
  if (typeof p !== "string" || !p) return null;
  const abs = resolve(root, p);
  const rel = relative(root, abs);
  return isAbsolute(p) || rel.startsWith("..") || isAbsolute(rel) ? null : abs;
}

export function screenFor(ctx: Ctx, cls: string): { command: string; policy: string } | null {
  const sc = ctx.s.screen;
  if (!sc || cls === "operator-dm") return null;
  const lists = sc.policy && typeof sc.policy === "object" ? sc.policy : {};
  const list = cls === "internal" ? lists.internal : lists.external;
  if (!Array.isArray(list) || list.length === 0) return null;
  const command = inRepo(ctx.root, sc.command);
  if (!command) throw new Error(`streams.discord.screen.command must be a path inside the repo: ${sc.command ?? "(unset)"}`);
  try { accessSync(command, constants.X_OK); if (!statSync(command).isFile()) throw new Error(); } catch { throw new Error(`streams.discord.screen.command is not an executable file: ${sc.command}`); }
  const texts = list.map((p: unknown) => {
    const abs = inRepo(ctx.root, p);
    if (!abs) throw new Error(`a screen policy path must be inside the repo: ${p}`);
    try { return readFileSync(abs, "utf8").trim(); } catch { throw new Error(`screen policy file missing: ${p}`); }
  });
  return { command, policy: texts.join("\n\n") };
}

function runScreen(ctx: Ctx, command: string, request: unknown): { verdict?: "pass" | "block"; passage?: string; reason?: string; error?: string } {
  const sc = ctx.s.screen || {};
  const timeoutMs = (typeof sc.timeout_seconds === "number" && sc.timeout_seconds > 0 ? sc.timeout_seconds : 30) * 1000;
  const keyFile = typeof sc.key_file === "string" && sc.key_file ? expandHome(sc.key_file) : null;
  const env = keyFile ? { ...process.env, ANTHROPIC_API_KEY_FILE: keyFile } : process.env;
  const r = spawnSync(command, [], { cwd: ctx.root, env, input: JSON.stringify(request), encoding: "utf8", timeout: timeoutMs, killSignal: "SIGKILL", maxBuffer: 1 << 20 });
  if (r.error) return { error: (r.error as any).code === "ETIMEDOUT" ? `timed out after ${timeoutMs / 1000} s` : r.error.message.split("\n")[0] };
  if (r.status !== 0) return { error: `exit ${r.status ?? r.signal}: ${String(r.stderr || "").trim().split("\n")[0] || "no message"}` };
  let v: any;
  try { v = JSON.parse(String(r.stdout).trim()); } catch { return { error: "the output was not JSON" }; }
  if (!v || typeof v !== "object" || Array.isArray(v)) return { error: "the output was not a JSON object" };
  if (v.verdict === "pass") return { verdict: "pass" };
  if (v.verdict === "block") return { verdict: "block", passage: String(v.passage ?? ""), reason: String(v.reason ?? "") };
  return { error: `unknown verdict: ${JSON.stringify(v.verdict ?? null)}` };
}

function gitPath(root: string, name: string): string {
  const r = spawnSync("git", ["rev-parse", "--git-path", name], { cwd: root, encoding: "utf8" });
  return resolve(root, r.status === 0 ? r.stdout.trim() : join(".git", name));
}

/** Every executable in opsbot.d/escalate.d/, the message on stdin, as the core runs them. */
export function tellOperator(ctx: Ctx, message: string): Array<{ script: string; ok: boolean }> {
  const dir = join(ctx.root, "opsbot.d", "escalate.d");
  let names: string[] = [];
  try { names = readdirSync(dir).filter((n) => !n.startsWith(".")).sort(); } catch { names = []; }
  const results: Array<{ script: string; ok: boolean }> = [];
  for (const n of names) {
    const p = join(dir, n);
    try { if (!statSync(p).isFile()) continue; accessSync(p, constants.X_OK); } catch { continue; }
    const r = spawnSync(p, [], {
      cwd: ctx.root, input: `${message}\n`, encoding: "utf8", timeout: 300000,
      env: { ...process.env, OPSBOT_ROOT: ctx.root, OPSBOT_CONFIG: ctx.configPath, OPSBOT_NAME: String(ctx.cfg.name || ""), OPSBOT_MARK: String(ctx.cfg.mark || ""), OPSBOT_HOOK: "escalate" },
    });
    results.push({ script: n, ok: r.status === 0 });
  }
  return results;
}

function screenOutage(ctx: Ctx, cls: string, error: string): string {
  const marker = gitPath(ctx.root, "opsbot-discord-screen");
  if (existsSync(marker)) return "the operator was already told about this outage";
  const mark = ctx.cfg.mark ? `${ctx.cfg.mark} ` : "";
  const results = tellOperator(ctx, `${mark}${ctx.cfg.name || "The bot"} could not screen a Discord reply to a ${cls} channel, so it was not posted: ${error}.\nReplies that need the screen wait until it answers again. This is said once until it does.`);
  if (results.some((r) => r.ok)) {
    try { writeFileSync(marker, `${new Date().toISOString()}\n`); } catch { /* told, may tell again */ }
    return "the operator was told";
  }
  return results.length ? "could not tell the operator: every escalation script failed" : "could not tell the operator: no script in opsbot.d/escalate.d/";
}

// ------------------------------------------------------------------ sending

/** Post the chunks in order into `target`; files go with the first, the reply reference too. */
export async function send(api: Rest, target: string, chunks: string[], opts: { files?: string[]; replyTo?: string; allowed: Record<string, unknown> }): Promise<{ ids: string[]; error?: string }> {
  const ids: string[] = [];
  const parts = chunks.length ? chunks : [""];
  for (let i = 0; i < parts.length; i++) {
    const payload: Record<string, unknown> = { content: parts[i], allowed_mentions: opts.allowed };
    if (i === 0 && opts.replyTo) payload.message_reference = { message_id: opts.replyTo, fail_if_not_exists: false };
    try {
      let m: any;
      if (i === 0 && opts.files && opts.files.length) {
        const form = new FormData();
        payload.attachments = opts.files.map((f, n) => ({ id: n, filename: basename(f) }));
        form.append("payload_json", JSON.stringify(payload));
        opts.files.forEach((f, n) => form.append(`files[${n}]`, new Blob([readFileSync(f)]), basename(f)));
        m = await api.call("POST", `/channels/${target}/messages`, { form });
      } else {
        m = await api.call("POST", `/channels/${target}/messages`, { json: payload });
      }
      if (m && typeof m.id === "string") ids.push(m.id);
    } catch (e) {
      return { ids, error: e instanceof Error ? e.message : String(e) };
    }
  }
  return { ids };
}

/** A thread name from the message it starts from: its first words, at most 100 characters. */
export function threadName(text: string): string {
  const t = text.replace(/<[@#][!&]?\d+>/g, "").replace(/[`*_~>#|]/g, "").replace(/\s+/g, " ").trim();
  if (!t) return "Thread";
  return t.length <= 100 ? t : `${t.slice(0, 99).replace(/\s+\S*$/, "")}…`;
}

// ------------------------------------------------------------------ the commands

function parsePost(args: string[]) {
  let reply: string | undefined, dry = false;
  const files: string[] = [];
  const pos: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "--reply") { reply = args[++i]; if (reply === undefined) throw new UsageError("--reply needs a message id"); }
    else if (a === "--file") { const f = args[++i]; if (f === undefined) throw new UsageError("--file needs a path"); files.push(f); }
    else if (a === "--dry-run") dry = true;
    else if (a.startsWith("--") && a !== "--") throw new UsageError(`unknown flag for post: ${a}`);
    else pos.push(a);
  }
  return { reply, dry, files, pos };
}

export async function post(args: string[], env: NodeJS.ProcessEnv = process.env): Promise<{ out: Record<string, unknown>; code: number }> {
  try { return await postInner(args, env); } catch (e) {
    if (e instanceof Done) return { out: e.out, code: e.code };
    if (e instanceof UsageError) return { out: { posted: false, error: e.message, help: `${DISCORD_CMD} post <channel> [--reply <message id>] [--file <path>]... [--dry-run] [<markdown> | -]` }, code: EXIT.usage };
    throw e;
  }
}

async function postInner(args: string[], env: NodeJS.ProcessEnv): Promise<{ out: Record<string, unknown>; code: number }> {
  const { reply, dry, files, pos } = parsePost(args);
  const [conv, given, extra] = pos;
  if (!conv || !SNOWFLAKE.test(conv)) throw new UsageError(`not a channel id: ${conv ?? "(none)"}`);
  if (reply !== undefined && !SNOWFLAKE.test(reply)) throw new UsageError(`not a message id: ${reply}`);
  if (extra !== undefined) throw new UsageError("one text only; quote it, or pass - and send it on stdin");
  if (files.length > MAX_FILES) throw new UsageError(`at most ${MAX_FILES} files in one post`);
  const ctx = loadCtx(env);
  let total = 0;
  const abs = files.map((f) => resolve(ctx.root, f));
  for (const f of abs) {
    let st;
    try { st = statSync(f); } catch { throw new UsageError(`no such file: ${f}`); }
    if (!st.isFile()) throw new UsageError(`not a regular file: ${f}`);
    total += st.size;
  }
  if (total > MAX_UPLOAD_BYTES) throw new UsageError(`the files are ${total} bytes together, over Discord's 25 MiB for one message`);
  const draft = given === "-" || (given === undefined && !files.length) ? readFileSync(0, "utf8") : (given ?? "");
  if (!draft.trim() && !files.length) throw new UsageError("empty text; nothing posted");

  const ment = mentionsOf(draft, { everyone: ctx.s.allowEveryone, roles: ctx.s.allowRoles });
  if (ment.problems.length) {
    emit({ posted: false, conv, ...(dry ? { dry_run: true } : {}), mentions: ment.problems, error: "the draft has a mention that would notify nobody or is not allowed; nothing was posted", help: "write a person as <@id>; @everyone, @here and roles need streams.discord.allow_mentions" }, EXIT.mentions);
  }

  let token: string;
  try { token = readToken(ctx.s.tokenFile); } catch (e) { throw new UsageError(e instanceof Error ? e.message : String(e)); }
  const api = rest(token, { log: (l) => process.stderr.write(`${l}\n`), env });
  const c = await classify(ctx, api, conv);
  if (c.guild && !ctx.s.guildIds.includes(c.guild)) {
    emit({ posted: false, conv, class: c.class, why: c.why, error: `the channel is in server ${c.guild}, which is not in streams.discord.guild_ids; nothing posted` }, EXIT.usage);
  }
  const base: Record<string, unknown> = { at: new Date().toISOString(), conv, ...(reply ? { reply_to: reply } : {}), class: c.class, why: c.why, draft_sha256: createHash("sha256").update(draft).digest("hex"), ...(files.length ? { files: files.length } : {}), ...(dry ? { dry_run: true } : {}) };

  // Where it lands: a reply in a guild channel goes in that message's thread.
  const guildChannel = c.type !== null && c.type !== DM_TYPE && !isThreadType(c.type);
  const threadReply = Boolean(reply) && guildChannel;
  const target = threadReply ? reply! : conv;
  const channel = c.type !== null && isThreadType(c.type) && c.parent ? c.parent : conv;
  base.channel = channel;

  const guard = await loopGuard(ctx, api, target, channel, conv, draft, Boolean(reply));
  if (guard && "refuse" in guard) {
    logPost(ctx.root, { ...base, screen: "skipped", ...(guard.refuse.peer ? { peer: guard.refuse.peer } : {}), peer_guard: guard.refuse.peer_guard, error: guard.refuse.error, posted: false });
    emit({ posted: false, conv, class: c.class, why: c.why, screen: "skipped", ...guard.refuse }, EXIT.peerGuard);
  }
  const g = guard as { peer: string; kind: string; exempt?: string } | null;
  if (g) { base.peer = g.peer; if (g.exempt) base.peer_exempt = g.exempt; }

  let screen;
  try { screen = screenFor(ctx, c.class); } catch (e) {
    const m = e instanceof Error ? e.message : String(e);
    logPost(ctx.root, { ...base, screen: "error", error: m, posted: false });
    emit({ posted: false, conv, class: c.class, why: c.why, screen: "error", error: m }, EXIT.usage);
  }
  const text = toDiscord(draft);
  let verdict = "skipped";
  if (screen) {
    const v = runScreen(ctx, screen.command, { draft: text, destination_class: c.class, policy: screen.policy });
    if (v.error) {
      const told = screenOutage(ctx, c.class, v.error);
      logPost(ctx.root, { ...base, screen: "error", error: v.error, posted: false });
      emit({ posted: false, conv, class: c.class, why: c.why, screen: "error", error: v.error, operator: told }, EXIT.screenFailed);
    }
    rmSync(gitPath(ctx.root, "opsbot-discord-screen"), { force: true });
    if (v.verdict === "block") {
      logPost(ctx.root, { ...base, screen: "block", reason: v.reason, posted: false });
      emit({ posted: false, conv, class: c.class, why: c.why, screen: "block", passage: v.passage, reason: v.reason, next: "rewrite it without the passage, or take it to the operator" }, EXIT.blocked);
    }
    verdict = "pass";
  }
  const chunks = splitMessage(text);
  if (dry) {
    logPost(ctx.root, { ...base, screen: verdict, posted: false });
    emit({ posted: false, dry_run: true, would_post: true, conv, class: c.class, why: c.why, screen: verdict, messages: chunks.length, ...(threadReply ? { thread: target } : {}) }, EXIT.ok);
  }
  const refusal = await identity(ctx, api, token);
  if (refusal) {
    logPost(ctx.root, { ...base, screen: verdict, error: refusal, posted: false });
    emit({ posted: false, conv, class: c.class, why: c.why, screen: verdict, error: refusal }, EXIT.identity);
  }

  let started = false;
  if (threadReply) {
    // The thread started from a message has that message's id: post there, or start it.
    let exists = false;
    try { const t = await channelInfo(api, ctx.s.cacheFile, target); exists = isThreadType(t.type); } catch { exists = false; }
    if (!exists) {
      try {
        let name = "Thread";
        try { const m = await api.call<any>("GET", `/channels/${conv}/messages/${reply}`); name = threadName(String(m && m.content || "")); } catch { /* the name is cosmetic */ }
        await api.call("POST", `/channels/${conv}/messages/${reply}/threads`, { json: { name, auto_archive_duration: 10080 } });
        started = true;
      } catch (e) {
        const m = `could not start the thread on message ${reply}: ${e instanceof Error ? e.message : e}`;
        logPost(ctx.root, { ...base, screen: verdict, error: m, posted: false });
        emit({ posted: false, conv, class: c.class, why: c.why, screen: verdict, error: m }, EXIT.discord);
      }
    }
  }
  const sent = await send(api, target, chunks, { files: abs, ...(reply && !threadReply ? { replyTo: reply } : {}), allowed: allowedMentions(ment) });
  const record = { ...base, target, screen: verdict, ...(started ? { thread_started: true } : {}), ...(sent.ids.length ? { ids: sent.ids } : {}) };
  if (sent.error) {
    logPost(ctx.root, { ...record, error: sent.error, posted: sent.ids.length > 0 });
    emit({ posted: sent.ids.length > 0, conv, target, class: c.class, why: c.why, screen: verdict, ids: sent.ids, sent: `${sent.ids.length} of ${chunks.length || 1} messages`, error: sent.error }, EXIT.discord);
  }
  logPost(ctx.root, { ...record, posted: true });
  return { out: { posted: true, conv, target, ids: sent.ids, messages: sent.ids.length, class: c.class, why: c.why, screen: verdict, ...(started ? { thread_started: true } : {}), ...(g ? { peer: g.peer } : {}), ...(g && g.exempt ? { peer_exempt: g.exempt } : {}) }, code: EXIT.ok };
}

export async function classifyCommand(args: string[], env: NodeJS.ProcessEnv = process.env): Promise<{ out: Record<string, unknown>; code: number }> {
  if (args.length !== 1 || !SNOWFLAKE.test(args[0]!)) return { out: { error: "classify takes one channel id" }, code: EXIT.usage };
  const ctx = loadCtx(env);
  let token: string;
  try { token = readToken(ctx.s.tokenFile); } catch (e) { return { out: { error: e instanceof Error ? e.message : String(e) }, code: EXIT.usage }; }
  const c = await classify(ctx, rest(token, { env }), args[0]!);
  return { out: { conv: args[0], class: c.class, why: c.why, cached: c.cached }, code: EXIT.ok };
}
