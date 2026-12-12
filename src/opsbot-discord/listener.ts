/**
 * The listener (`opsbot-discord listen`, run by monitor.d/10-discord-listener as a user service).
 * It holds a Gateway session on the bot token and, the moment a DM, a mention, a message in a
 * thread it was tagged into or started, or a reaction on its own message arrives:
 *   1. records it as one JSON line in the events file (in wake.files: the session's own monitor
 *      wakes on it; the reader turns lines into items at the next check);
 *   2. reacts receipt_emoji (peer_receipt_emoji on a bot's message), so the sender sees it was heard;
 *   3. runs `$OPSBOT_CORE wake backstop` for it, detached, one at a time: the session's monitor
 *      gets wake_grace_seconds, and the nudge runs only when it did not start a cycle;
 *   4. reacts ack_emoji only when `$OPSBOT_CORE log seen <key>` says the check reported the key.
 * Watched channels go to the watch file, with no reaction, waking at most once per
 * watch_wake_seconds. It logs one line per dispatch, kept or not; never the text, never the token.
 * OPSBOT_DISCORD_TICK_MS (1000) is the seen poll's half and, when set, the backstop's tick.
 */
import { spawn } from "node:child_process";
import { appendFileSync, closeSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { discordProblems } from "./config.js";
import { channelInfo, core, corePath, loadCtx, readToken, type Ctx } from "./common.js";
import { gateway, LISTENER_INTENTS } from "./gateway.js";
import { rest } from "./rest.js";
import {
  applyListen, decideMessage, decideReaction, describe, droppedNonOperator, keyRecorded, pruneByThread, pruneWatch,
  recordedLine, threadStateOf, threadTagged, THREAD_TYPES, watchWakeLine, type Item, type Place,
} from "./rules.js";

const log = (...a: unknown[]) => console.log(new Date().toISOString().slice(11, 19), ...a);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * One pending wake at a time (the same routine as the kit's other listeners): the first event
 * runs `<core> wake backstop --key … --at … --grace … --reason …` detached; events that arrive
 * while it is pending join it; when it ends `woken by monitor` and events joined, one more runs
 * for the newest of them.
 */
export function makeBackstop({ core: corePathStr, root, graceS, tickMs, env = process.env }: { core: string; root: string; graceS: number; tickMs: number; env?: NodeJS.ProcessEnv }) {
  let pending = false;
  let joined: { key: string; reason: string; at: number } | null = null;
  function start(ev: { key: string; reason: string; at: number }) {
    pending = true;
    joined = null;
    const args = ["wake", "backstop", "--key", ev.key, "--at", new Date(ev.at).toISOString(), "--grace", String(graceS), "--reason", ev.reason];
    const childEnv = { ...env, OPSBOT_ROOT: root, ...(tickMs ? { OPSBOT_WAKE_TICK_MS: String(tickMs) } : {}) };
    let out = "", err = "", ended = false;
    const end = (code: number | null, why?: string) => {
      if (ended) return;
      ended = true;
      const m = /^backstop: "?(.*?)"?$/m.exec(out);
      const said = m ? m[1] : "";
      if (said === "gave up") log("!", "wake gave up for", ev.key);
      else if (said) log(said);
      else log("!", "wake backstop:", why || out.trim().split("\n")[0] || `exit ${code}`);
      pending = false;
      const next = joined;
      joined = null;
      if (next && said === "woken by monitor") start(next);
    };
    let child;
    try {
      child = spawn(corePathStr, args, { cwd: root, env: childEnv, detached: true, stdio: ["ignore", "pipe", "pipe"] });
    } catch (e: any) { end(null, e.code || e.message); return; }
    child.stdout!.on("data", (d) => (out += d));
    child.stderr!.on("data", (d) => {
      err += d;
      for (let i = err.indexOf("\n"); i >= 0; i = err.indexOf("\n")) {
        const l = err.slice(0, i).trim();
        err = err.slice(i + 1);
        if (l) log(l);
      }
    });
    child.on("error", (e: any) => end(null, e.code === "ENOENT" ? `${corePathStr} not found` : e.code || e.message));
    child.on("close", (code) => end(code));
  }
  return {
    add(key: string, reason: string) {
      const ev = { key, reason, at: Date.now() };
      if (pending) { joined = ev; return; }
      start(ev);
    },
  };
}

/** The listener's last state, beside the events file: what `status` shows. */
export const stateFile = (eventsFile: string) => join(dirname(eventsFile), "discord-listener.json");

export async function listen(env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const ctx: Ctx = loadCtx(env);
  const { s, root } = ctx;
  let token: string;
  try { token = readToken(s.tokenFile); } catch (e) { console.error(e instanceof Error ? e.message : e); process.exit(1); }
  const raw = ctx.cfg.streams && ctx.cfg.streams.discord;
  for (const p of discordProblems(raw)) log("!", p);
  if (!s.botUserId) log("!", "streams.discord.bot_user_id is not set: the bot's own messages cannot be told apart");
  const tick = Number(env.OPSBOT_DISCORD_TICK_MS) > 0 ? Number(env.OPSBOT_DISCORD_TICK_MS) : 1000;
  mkdirSync(dirname(s.eventsFile), { recursive: true });
  // Created on start, so the reader can tell "no events yet" from "the listener never ran".
  closeSync(openSync(s.eventsFile, "a"));
  if (s.watch.length) closeSync(openSync(s.watchFile, "a"));

  const api = rest(token, { log: (l) => log("!", l), env });
  const read = (f: string) => { try { return readFileSync(f, "utf8"); } catch { return ""; } };
  const files = () => ({ events: read(s.eventsFile), roots: read(s.ownThreadsFile), tags: read(s.taggedFile) });

  function appendPruned(file: string, line: unknown, what: string) {
    appendFileSync(file, `${JSON.stringify({ ...(line as object), recorded_at: new Date().toISOString() })}\n`);
    const all = read(file);
    const kept = pruneByThread(all, Date.now());
    if (kept === all) return;
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, kept);
    renameSync(tmp, file);
    log(what, "pruned to", kept.split("\n").length - 1);
  }
  const rememberRoot = (root_: { conv: string; thread: string }) => {
    if (threadStateOf(files(), root_.thread) === "own") return;
    try { appendPruned(s.ownThreadsFile, root_, "own thread roots"); log("own thread root", root_.conv, root_.thread); } catch (e: any) { log("!", "own threads file:", e.message); }
  };

  // Threads' parents, learned from THREAD_CREATE, THREAD_LIST_SYNC and GUILD_CREATE, else asked.
  const parents = new Map<string, string>();
  const learnThread = (t: any) => { if (t && typeof t.id === "string" && typeof t.parent_id === "string" && THREAD_TYPES.has(Number(t.type))) parents.set(t.id, t.parent_id); };
  async function placeOf(d: any): Promise<Place> {
    if (!d.guild_id) return { thread: false, parent: null, dm: true };
    const conv = String(d.channel_id);
    if (parents.has(conv)) return { thread: true, parent: parents.get(conv)!, dm: false };
    if (typeof d.channel_type === "number" && !THREAD_TYPES.has(d.channel_type)) return { thread: false, parent: null, dm: false };
    try {
      const info = await channelInfo(api, s.cacheFile, conv);
      if (THREAD_TYPES.has(info.type) && info.parent_id) { parents.set(conv, info.parent_id); return { thread: true, parent: info.parent_id, dm: false }; }
      return { thread: false, parent: null, dm: false };
    } catch (e: any) {
      log("!", "channel", conv, "could not be read:", e.message, "- heard as a channel");
      return { thread: false, parent: null, dm: false };
    }
  }

  const react = async (conv: string, id: string, emoji: string) => {
    try { await api.call("PUT", `/channels/${conv}/messages/${id}/reactions/${encodeURIComponent(emoji)}/@me`); } catch (e: any) { log("!", "react", conv, id, e.message); }
  };
  const isSeen = (key: string) => core(root, ["log", "seen", key], "", env).ok;
  async function ackWhenSeen(item: Item) {
    const until = Date.now() + s.ackTimeoutMs;
    while (Date.now() < until) {
      if (isSeen(item.key)) { await react(item.conv, item.id, s.ackEmoji); log("read:", item.key); return; }
      await sleep(2 * tick);
    }
    log("!", "never seen within the timeout:", item.key);
  }

  const waker = makeBackstop({ core: corePath(root, env), root, graceS: s.wakeGraceSeconds, tickMs: env.OPSBOT_DISCORD_TICK_MS ? tick : 0, env });

  // The watch file and its wake: the first watched message wakes at once; the rest share one wake.
  let prunedAt = 0;
  function pruneWatchFile() {
    prunedAt = Date.now();
    const all = read(s.watchFile);
    const kept = pruneWatch(all, Date.now());
    if (kept === all) return;
    writeFileSync(`${s.watchFile}.tmp`, kept);
    renameSync(`${s.watchFile}.tmp`, s.watchFile);
    log("watch file pruned to", kept.split("\n").length - 1, "lines");
  }
  if (s.watch.length) { try { pruneWatchFile(); } catch (e: any) { log("!", "watch file:", e.message); } }
  const watchWakeMs = s.watchWakeSeconds * 1000;
  let lastWatchWake = -Infinity;
  let watchTimer: ReturnType<typeof setTimeout> | null = null;
  let pendingWatch = { n: 0, key: "", convs: new Set<string>() };
  function fireWatchWake() {
    watchTimer = null;
    const p = pendingWatch;
    pendingWatch = { n: 0, key: "", convs: new Set() };
    if (!p.n) return;
    lastWatchWake = Date.now();
    try { appendFileSync(s.eventsFile, `${JSON.stringify(watchWakeLine(p.n, p.convs, lastWatchWake))}\n`); } catch (e: any) { log("!", "events file:", e.message); }
    log("watch wake:", p.n, "in", [...p.convs].join(", "));
    waker.add(p.key, `discord watch: ${p.n} new in ${[...p.convs].join(", ")}`);
  }
  function recordWatch(item: Item) {
    if (keyRecorded(read(s.watchFile), item.key)) return;
    appendFileSync(s.watchFile, `${JSON.stringify({ ...item, recorded_at: new Date().toISOString() })}\n`);
    log(recordedLine(item));
    if (Date.now() - prunedAt > 3600000) { try { pruneWatchFile(); } catch (e: any) { log("!", "watch file:", e.message); } }
    pendingWatch.n++;
    pendingWatch.key = item.key;
    pendingWatch.convs.add(item.thread ? (item.parent || item.conv) : item.conv);
    if (watchTimer) return;
    const due = lastWatchWake + watchWakeMs - Date.now();
    if (due <= 0) fireWatchWake();
    else watchTimer = setTimeout(fireWatchWake, due);
  }

  async function record(item: Item, tag?: { conv: string; thread: string; id: string; by: string }) {
    if (keyRecorded(read(s.eventsFile), item.key)) { log("already recorded", item.key); return; }
    // A person's mention tags its thread, whatever listen_to does with the message next.
    if (tag && !threadTagged(read(s.taggedFile), tag.thread)) {
      try { appendPruned(s.taggedFile, tag, "tagged threads"); log("tagged thread", tag.conv, tag.thread, tag.by, ...(item.tagged_late ? ["part-way"] : [])); } catch (e: any) { log("!", "tagged threads file:", e.message); }
    }
    const heard = applyListen(item, s);
    if (!heard) { log(droppedNonOperator(item)); return; }
    appendFileSync(s.eventsFile, `${JSON.stringify({ ...heard, recorded_at: new Date().toISOString() })}\n`);
    log(recordedLine(heard));
    if (heard.event === "message") {
      await react(heard.conv, heard.id, heard.from_peer || heard.from_bot ? s.peerReceiptEmoji : s.receiptEmoji);
      ackWhenSeen(heard).catch((e) => log("!", "ack:", e.message));
    }
    waker.add(heard.key, `discord ${heard.event} from ${heard.from} in ${heard.conv}`);
  }

  async function handle(t: string, d: any) {
    log(describe(t, d));
    if (t === "GUILD_CREATE") { for (const th of Array.isArray(d?.threads) ? d.threads : []) learnThread(th); return; }
    if (t === "THREAD_LIST_SYNC") { for (const th of Array.isArray(d?.threads) ? d.threads : []) learnThread(th); return; }
    if (t === "THREAD_CREATE" || t === "THREAD_UPDATE") {
      learnThread(d);
      if (t === "THREAD_CREATE" && d && d.owner_id === s.botUserId && typeof d.parent_id === "string") rememberRoot({ conv: d.parent_id, thread: d.id });
      return;
    }
    if (t === "MESSAGE_REACTION_ADD") {
      const dec = decideReaction(d, s);
      if (dec.act === "drop" && dec.line) log(dec.line);
      if (dec.act === "record") await record(dec.item);
      return;
    }
    if (t !== "MESSAGE_CREATE") return;
    const place = await placeOf(d);
    const dec = decideMessage(d, { s, place, threadState: (th) => threadStateOf(files(), th) });
    if (dec.act === "root") rememberRoot(dec.root);
    else if (dec.act === "drop") { if (dec.line) log(dec.line); }
    else if (dec.act === "watch") { try { recordWatch(dec.item); } catch (e: any) { log("!", "watch file:", e.message); } }
    else if (dec.act === "record") await record(dec.item, dec.tag);
  }

  // Dispatches are handled one at a time, in order: a tag must be on disk before the next message.
  let chain = Promise.resolve();
  const gw = gateway({
    token: () => { try { token = readToken(s.tokenFile); } catch (e: any) { log("!", e.message); } return token; },
    tokenFile: s.tokenFile,
    intents: LISTENER_INTENTS,
    log,
    env,
    onState: (state, reason) => {
      try { writeFileSync(stateFile(s.eventsFile), `${JSON.stringify({ state, ...(reason ? { reason } : {}), at: new Date().toISOString() })}\n`); } catch (e: any) { log("!", "state file:", e.message); }
    },
    gatewayUrl: async () => {
      const g = await api.call<any>("GET", "/gateway/bot");
      if (!g || typeof g.url !== "string") throw new Error("GET /gateway/bot gave no url");
      if (g.session_start_limit && typeof g.session_start_limit.remaining === "number") log("session starts left today:", g.session_start_limit.remaining);
      return g.url;
    },
    onReady: (d) => {
      const u = d && d.user ? d.user : {};
      if (u.bot !== true) return `the token is not a bot user's (READY user ${u.id || "unknown"} is not a bot); a bot never runs on a person's account, and self-bots are against Discord's terms`;
      if (s.botUserId && u.id !== s.botUserId) return `the token is bot user ${u.id}, not streams.discord.bot_user_id ${s.botUserId}`;
      return null;
    },
    onDispatch: (t, d) => { chain = chain.then(() => handle(t, d)).catch((e) => log("!", "handle:", e instanceof Error ? e.message : e)); },
  });
  log(`listening for ${s.name}; events to ${s.eventsFile}; receipt ${s.receiptEmoji}, read ${s.ackEmoji} once seen on the log branch; intents ${LISTENER_INTENTS}`);
  gw.start();
  const stop = () => { gw.stop(); process.exit(0); };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
}
