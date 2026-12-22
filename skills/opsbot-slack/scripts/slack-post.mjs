#!/usr/bin/env node
// The one path a bot posts to Slack through, run by `opsbot-slack post` and `opsbot-slack classify`.
// Node 22, no dependencies.
//
//   post <conv> [--reply <ts>] [--file <path>]… [--snippet <path>]… [--dry-run] [<markdown> | -]
//   classify <conv>
//   screen-check                       (for `opsbot-slack status`: one row on stdout)
//   identity-check                     (for `opsbot-slack status`: the posting identity's row)
//   peers-check                        (for `opsbot-slack status`: the bot's membership in the peers' channels)
//   watch-check                        (for `opsbot-slack status`: a row per watched channel the bot is not in)
//
// post, in order: refuse bad usage; refuse a mention that would notify nobody, after turning a
// typed @name that is exactly one member of the destination into a real mention; classify the destination from Slack's own data
// (operator-dm, internal, external, unknown); when streams.slack.screen names a policy for that
// class, hand the draft to the bot's own screen command and post only on {"verdict": "pass"};
// check that the token slack-axi will post with is bot_user's (auth.test); post through
// `slack-axi draft` and `draft send` in bot mode; append one line to the decision log (a hash of
// the draft, never the draft). Prints one JSON object.
//
// Files (--file, --snippet; at most 10, in the one message the text starts): each must be inside
// the checkout (links followed, not under .git/), a regular non-empty file, all of them together
// under attach.max_bytes, and clear of the deny list (secret-looking names and contents). Each is
// copied into a private temp directory first, and the screen and slack-axi read only that copy.
// With a screen policy for the class, each text file under attach.screen_max_bytes is screened as
// its own request after the text. A file the screen did not read is refused to an external or
// unknown destination unless screen.files_external is true. The log holds each file's name hash,
// size, mime and kind; never its name or contents.
//
// Exit 0 posted (or would be, with --dry-run) · 1 Slack refused or failed · 2 bad usage or an
// unusable setting · 3 the screen blocked it · 4 the screen failed; nothing posted, the operator
// told once per outage through opsbot.d/escalate.d/ · 5 the posting identity is not bot_user ·
// 6 the loop guard refused it · 7 a mention would notify nobody (a typed @name that is not
// exactly one member of the destination, or a real mention where the renderer drops it).
//
// The loop guard: a reply's thread is read with conversations.replies (who wrote each message,
// never kept as text) when the destination is one of the peers' channels, when the draft
// @mentions a peer, or when the listener recorded a peer's or another app's message in that
// thread (a thread a person tagged the bot into hears bots from any channel). With a peer or
// another app in it, a run of peer_turns (6) messages from this bot, peers and other apps with no
// person between is refused, and so is a post past peer_posts_per_hour (20) posts to bots in that
// channel, counted from the decision log. A draft that @mentions an operator gets through once
// per run, so the bot can ask its operator in the same thread. A reply that answers a person (the
// newest message that is not the bot's own is a person's) and @mentions no peer is not a post to
// a bot: the hourly cap neither refuses nor counts it (peer_exempt).
//
// The destination class comes from `slack-axi audience <conv>` (slack-axi 1.6.0 or later), which
// reads conversations.info, conversations.members and users.info with slack-axi's own token. The
// bot token itself is read here for two things only, the posting identity's auth.test (slack-axi
// prints no live user id) and the loop guard's conversations.replies (slack-axi thread prints
// names, not ids), in slack-axi's own order; it is never printed.
// OPSBOT_SLACK_AXI names another slack-axi binary (a pinned copy, a test double).
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { accessSync, appendFileSync, chmodSync, constants, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { GROUP_WORDS, mentionHelp, mentionProblems } from "./mentions.mjs";
import { homedir as __kitHomedir } from "node:os";
import { dirname as __kitDirname, resolve as __kitResolve } from "node:path";
import { fileURLToPath as __kitFileURLToPath } from "node:url";

// The kit's commands are not on PATH: a printed hint names one by its real path, found from this
// file's own place in the skills directory, with the home directory shown as ~.
const kitCmd = (tool) => {
  const p = __kitResolve(__kitDirname(__kitFileURLToPath(import.meta.url)), "..", "..", tool, "scripts", tool);
  const h = __kitHomedir();
  return h && p.startsWith(`${h}/`) ? `~${p.slice(h.length)}` : p;
};
const CORE_CMD = kitCmd("opsbot-core");
const SLACK_CMD = kitCmd("opsbot-slack");

const EXIT = { ok: 0, slack: 1, usage: 2, blocked: 3, screenFailed: 4, identity: 5, peerGuard: 6, mentions: 7 };
const CONV_RE = /^[CDG][A-Z0-9]{2,}$/;
const TS_RE = /^\d+\.\d+$/;
const SLACK_TIMEOUT_MS = 15000;
const AUDIENCE_SINCE = "1.6.0";
const UPGRADE = "npm install -g slack-axi@latest";

const root = process.env.OPSBOT_ROOT || process.cwd();
const configPath = process.env.OPSBOT_CONFIG || join(root, "opsbot.json");

function emit(obj, code) {
  console.log(JSON.stringify(obj));
  process.exit(code);
}
function usage(msg) {
  console.error(`error: ${msg}`);
  console.error(`usage: ${SLACK_CMD} post <conv> [--reply <ts>] [--file <path>]… [--snippet <path>]… [--dry-run] [<markdown> | -]`);
  console.error(`       ${SLACK_CMD} classify <conv>`);
  process.exit(EXIT.usage);
}

let cfg;
try { cfg = JSON.parse(readFileSync(configPath, "utf8")); } catch (e) {
  console.error(`error: cannot read ${configPath}: ${e.message.split("\n")[0]}`);
  process.exit(EXIT.usage);
}
const slack = (cfg.streams && cfg.streams.slack) || {};
const home = (p) => (p && p.startsWith("~") ? join(homedir(), p.slice(1)) : p);
const eventsFile = home(slack.events_file || `~/.cache/${cfg.name}/slack-events.jsonl`);
const cacheFile = join(dirname(eventsFile), "slack-classes.json");
const teamArgs = slack.team ? ["--team", String(slack.team)] : [];
const operators = new Set(Array.isArray(slack.operators) ? slack.operators.map(String) : []);
const screenCfg = slack.screen && typeof slack.screen === "object" ? slack.screen : null;
const num = (v, d) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : d);
const cacheMs = num(screenCfg?.cache_seconds, 300) * 1000;
const maxMembers = Math.floor(num(screenCfg?.max_members, 100));
const timeoutMs = num(screenCfg?.timeout_seconds, 30) * 1000;
const posInt = (v, d) => (typeof v === "number" && Number.isInteger(v) && v > 0 ? v : typeof v === "string" && /^[1-9]\d*$/.test(v) ? Number(v) : d);
// Every peer entry with a user id or a bot id counts for the guard, even one status calls
// unusable: more guard, never less. A peer named by bot id alone posts with no user, as through
// an incoming webhook. The bot's own bot id is never a peer's. A channel list that is not a list
// guards nothing for that peer.
const ownBotId = slack.bot_id ? String(slack.bot_id) : "";
const peers = (Array.isArray(slack.peers) ? slack.peers : [])
  .filter((p) => p && typeof p === "object")
  .map((p, i) => ({
    name: typeof p.name === "string" && p.name ? p.name : `peer ${i + 1}`,
    user: typeof p.user === "string" ? p.user : "",
    botId: typeof p.bot_id === "string" && p.bot_id !== ownBotId ? p.bot_id : "",
    channels: Array.isArray(p.channels) ? p.channels.map(String) : [],
  }))
  .filter((p) => p.user || p.botId);
const peerTurns = posInt(slack.peer_turns, 6);
const peerPerHour = posInt(slack.peer_posts_per_hour, 20);
const THREAD_CACHE_MS = 20000;
const THREAD_MAX_PAGES = 10;

/** A repo path resolved inside the repo; null when it points outside. */
function inRepo(p) {
  if (typeof p !== "string" || !p || isAbsolute(p)) return null;
  const abs = resolve(root, p);
  const rel = relative(root, abs);
  return rel.startsWith("..") || isAbsolute(rel) ? null : abs;
}

// ------------------------------------------------------------------------------- the post token

/**
 * The one place the kit reads slack-axi's token: the token slack-axi will post with, in its own
 * order (SLACK_AXI_TOKEN, then the workspace `team` names, then its default, then its only one),
 * for the posting identity's auth.test. No slack-axi command prints the live token's user id.
 * Never printed.
 */
function postToken() {
  if (process.env.SLACK_AXI_TOKEN) return process.env.SLACK_AXI_TOKEN;
  const xdg = process.env.XDG_CONFIG_HOME;
  const base = process.env.SLACK_AXI_CONFIG_DIR || join(xdg && xdg.length ? xdg : join(homedir(), ".config"), "slack-axi");
  let team = slack.team ? String(slack.team) : undefined;
  if (!team) {
    try { team = JSON.parse(readFileSync(join(base, "config.json"), "utf8")).default_team; } catch { team = undefined; }
  }
  if (!team) {
    let ids = [];
    try { ids = readdirSync(join(base, "workspaces")).filter((d) => existsSync(join(base, "workspaces", d, "token.json"))); } catch { ids = []; }
    if (ids.length === 1) team = ids[0];
  }
  if (!team) throw new Error("no slack-axi workspace to read the bot token from");
  let t;
  try { t = JSON.parse(readFileSync(join(base, "workspaces", team, "token.json"), "utf8")).token; } catch { t = undefined; }
  if (!t) throw new Error(`slack-axi holds no token for ${team}`);
  return t;
}

let token;
/** Slack's auth.test with the post token: the posting identity's only Web API call. */
async function authTest() {
  if (token === undefined) token = postToken();
  let res;
  try {
    res = await fetch("https://slack.com/api/auth.test", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/x-www-form-urlencoded; charset=utf-8" },
      body: "",
      signal: AbortSignal.timeout(SLACK_TIMEOUT_MS),
    });
  } catch (e) {
    throw new Error(`auth.test: ${e.name === "TimeoutError" ? "timed out" : e.message}`);
  }
  let body;
  try { body = await res.json(); } catch { throw new Error(`auth.test: HTTP ${res.status}, not JSON`); }
  if (!body || body.ok !== true) throw new Error(`auth.test: ${(body && body.error) || `HTTP ${res.status}`}`);
  // the token's granted scopes come in a response header, as slack-axi's own doctor reads them
  const h = res.headers && typeof res.headers.get === "function" ? res.headers.get("x-oauth-scopes") : null;
  body.scopes = typeof h === "string" ? h.split(",").map((x) => x.trim()).filter(Boolean) : null;
  return body;
}

// ------------------------------------------------------------------------------- the posting identity

/**
 * Who the post token is, from auth.test: {user, name, team, cached}. A match with bot_user is
 * cached for cache_seconds under a hash of the token, so a changed token is asked again at once.
 * Throws when no token resolves or auth.test fails.
 */
async function identity() {
  if (token === undefined) token = postToken();
  const key = createHash("sha256").update(token).digest("hex").slice(0, 16);
  const cache = loadCache();
  const c = cache.identity;
  if (c && c.token === key && fresh(c) && c.user === String(slack.bot_user || "")) return { user: c.user, name: c.name, team: c.team, scopes: Array.isArray(c.scopes) ? c.scopes : null, cached: true };
  const a = await authTest();
  if (typeof a.user_id !== "string" || !a.user_id) throw new Error("auth.test gave no user_id");
  const me = { user: a.user_id, name: typeof a.user === "string" ? a.user : "", team: typeof a.team_id === "string" ? a.team_id : "", scopes: a.scopes };
  if (slack.bot_user && me.user === String(slack.bot_user)) {
    cache.identity = { token: key, ...me, at: new Date().toISOString() };
    saveCache(cache);
  }
  return { ...me, cached: false };
}

/**
 * The token's granted scopes from auth.test (cached with the identity), or null when they cannot
 * be read: then the upload itself is what finds a missing scope.
 */
async function grantedScopes() {
  try { return (await identity()).scopes ?? null; } catch { return null; }
}

/** null when the post may go out as bot_user (or bot_user is unset), else {error, identity?}. */
async function identityRefusal() {
  if (!slack.bot_user) return null;
  let me;
  try { me = await identity(); } catch (e) {
    return { error: `could not confirm the posting identity: ${e.message}; nothing posted` };
  }
  if (me.user === String(slack.bot_user)) return null;
  return {
    error: `slack-axi would post as ${me.user}${me.name ? ` (${me.name})` : ""}, not as bot_user ${slack.bot_user}; nothing posted (slack-axi auth login --token xoxb-... with the bot's token, or set streams.slack.team)`,
    identity: { user: me.user, name: me.name },
  };
}

// ------------------------------------------------------------------------------- classification

function loadCache() {
  try {
    const c = JSON.parse(readFileSync(cacheFile, "utf8"));
    return { convs: c.convs || {}, team: c.team, ...(c.identity ? { identity: c.identity } : {}), threads: c.threads && typeof c.threads === "object" ? c.threads : {} };
  } catch { return { convs: {}, team: undefined, threads: {} }; }
}
function saveCache(c) {
  const now = Date.now();
  for (const [k, v] of Object.entries(c.convs)) if (!v || now - Date.parse(v.at) >= cacheMs) delete c.convs[k];
  if (c.identity && !(now - Date.parse(c.identity.at) < cacheMs)) delete c.identity;
  for (const [k, v] of Object.entries(c.threads || {})) if (!v || !(now - Date.parse(v.at) < THREAD_CACHE_MS)) delete c.threads[k];
  if (c.threads && Object.keys(c.threads).length === 0) delete c.threads;
  try {
    mkdirSync(dirname(cacheFile), { recursive: true });
    const tmp = `${cacheFile}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(c));
    renameSync(tmp, cacheFile);
  } catch { /* a cache that cannot be written costs lookups, nothing else */ }
}
const fresh = (v) => v && Date.now() - Date.parse(v.at) < cacheMs;

/** {class, why, cached}. A failed lookup is `unknown` and is never cached. */
async function classify(conv) {
  const cache = loadCache();
  if (fresh(cache.convs[conv])) return { class: cache.convs[conv].class, why: cache.convs[conv].why, cached: true };
  let result;
  try {
    result = decide(conv, cache);
  } catch (e) {
    return { class: "unknown", why: `lookup failed: ${e.message}`, cached: false };
  }
  cache.convs[conv] = { ...result, at: new Date().toISOString() };
  saveCache(cache);
  return { ...result, cached: false };
}

/** One TOON scalar: a quoted string with backslash escapes, true, false, null, a number, or bare text. */
function toonValue(raw) {
  const v = raw.trim();
  if (v.startsWith('"')) {
    if (!v.endsWith('"') || v.length < 2) throw new Error(`unterminated string: ${v.slice(0, 40)}`);
    let out = "";
    for (let i = 1; i < v.length - 1; i++) {
      const c = v[i];
      if (c === "\\" && i + 1 < v.length - 1) {
        const n = v[++i];
        out += n === "n" ? "\n" : n === "r" ? "\r" : n === "t" ? "\t" : n;
      } else out += c;
    }
    return out;
  }
  if (v === "true") return true;
  if (v === "false") return false;
  if (v === "null") return null;
  if (/^-?\d+(\.\d+)?$/.test(v)) return Number(v);
  return v;
}

/** One row of a TOON table: comma-separated cells, a quoted cell may hold commas. */
function toonCells(line) {
  const cells = [];
  let cur = "", quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quoted && c === "\\" && i + 1 < line.length) { cur += c + line[++i]; continue; }
    if (c === '"') quoted = !quoted;
    if (c === "," && !quoted) { cells.push(toonValue(cur)); cur = ""; continue; }
    cur += c;
  }
  cells.push(toonValue(cur));
  return cells;
}

/**
 * The parts of `slack-axi audience` output the classifier reads: the workspace's team id, the
 * `conversation` and `audience` blocks as objects, and the `non_full_members` rows. Strict: a
 * block or field it needs that is missing is an error, never a default.
 */
function parseAudience(out) {
  const lines = String(out).split("\n");
  const blocks = {};
  let rows = [];
  let team;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim() || line.startsWith(" ")) continue;
    const ws = line.match(/^workspace:\s*(.*)$/);
    if (ws) { const m = String(toonValue(ws[1])).match(/\(([A-Z0-9]+)\)\s*$/); team = m ? m[1] : undefined; continue; }
    const head = line.match(/^(conversation|audience):\s*$/);
    if (head) {
      const obj = {};
      while (i + 1 < lines.length && lines[i + 1].startsWith("  ")) {
        const kv = lines[++i].trim().match(/^([A-Za-z_]+):\s?(.*)$/);
        if (!kv) throw new Error(`unreadable line in ${head[1]}: ${lines[i].trim().slice(0, 60)}`);
        obj[kv[1]] = toonValue(kv[2]);
      }
      blocks[head[1]] = obj;
      continue;
    }
    const table = line.match(/^non_full_members\[\d+\]\{([^}]*)\}:\s*$/);
    if (table) {
      const cols = table[1].split(",");
      while (i + 1 < lines.length && lines[i + 1].startsWith("  ")) {
        const cells = toonCells(lines[++i].trim());
        const r = {};
        cols.forEach((c, k) => { r[c] = cells[k] ?? ""; });
        rows.push(r);
      }
    }
  }
  const c = blocks.conversation, a = blocks.audience;
  if (!c) throw new Error("slack-axi audience printed no conversation block");
  if (!a) throw new Error("slack-axi audience printed no audience block");
  if (typeof c.kind !== "string") throw new Error("slack-axi audience gave no conversation kind");
  for (const k of ["full", "guests", "external", "other_workspace", "deactivated", "bots", "unresolved"]) {
    if (typeof a[k] !== "number") throw new Error(`slack-axi audience gave no ${k} count`);
  }
  if (typeof a.truncated !== "boolean") throw new Error("slack-axi audience gave no truncated flag");
  const checked = String(a.members_checked ?? "").match(/^(\d+) of /);
  if (!checked) throw new Error("slack-axi audience gave no members_checked");
  return { team, conversation: c, audience: { ...a, checked: Number(checked[1]) }, nonFull: rows };
}

/** Today's wording for why a member is not a full member, from audience's `why` column. */
function memberWhy(why) {
  const w = String(why || "");
  if (w === "single-channel guest") return "a single-channel guest";
  if (w === "multi-channel guest") return "a guest";
  if (w === "deactivated") return "deactivated";
  if (w.startsWith("other organization") || w === "stranger" || w.startsWith("same org, other workspace")) return "from another organization";
  return w;
}

/** Run `slack-axi audience` and turn a failure into one clear line. */
function readAudience(conv) {
  const r = axi(["audience", conv, "--max-members", String(maxMembers), ...teamArgs]);
  if (r.error) throw new Error(`slack-axi audience: ${r.error.code === "ETIMEDOUT" ? "timed out" : r.error.message.split("\n")[0]}`);
  const err = firstError(r.out);
  if (/unknown command/i.test(err)) throw new Error(`slack-axi has no audience command; it needs ${AUDIENCE_SINCE} or later (${UPGRADE})`);
  if (r.code !== 0 || err) throw new Error(err || `slack-axi audience exited ${r.code}`);
  return parseAudience(r.out);
}

/**
 * The class from slack-axi's audience report. Bots of the bot's own workspace count as full
 * members (as users.info always had them); a member of another workspace, even in the same
 * Enterprise org, is from another organization; a truncated list is over max_members.
 */
function decide(conv, cache) {
  const { team, conversation: info, audience: a, nonFull } = readAudience(conv);
  if (!team) throw new Error("slack-axi audience printed no workspace id");
  if (cache.team !== team) { cache.convs = {}; cache.team = team; }

  if (info.kind === "im") {
    const other = info.user;
    if (typeof other !== "string" || !other) throw new Error("slack-axi audience gave no user for the DM");
    if (operators.has(other) || (slack.escalate_dm && conv === String(slack.escalate_dm))) return { class: "operator-dm", why: `a DM with the operator ${other}` };
  }

  for (const flag of ["is_ext_shared", "is_org_shared", "is_pending_ext_shared", "is_shared"]) {
    if (info[flag] === true) return { class: "external", why: `${flag} is true` };
  }
  if (a.truncated) {
    return typeof info.num_members === "number" && info.num_members > maxMembers
      ? { class: "external", why: `${info.num_members} members, over max_members ${maxMembers}; not all checked` }
      : { class: "external", why: `over max_members ${maxMembers} members; not all checked` };
  }
  if (a.unresolved > 0) {
    const u = nonFull.find((r) => String(r.why || "").startsWith("unresolved"));
    throw new Error(`a member could not be read${u ? `: ${u.id} ${u.why}` : ""}`);
  }
  if (a.checked === 0) throw new Error("slack-axi audience listed no one");

  const odd = a.guests + a.external + a.other_workspace + a.deactivated;
  if (info.kind === "im") {
    const row = nonFull.find((r) => r.id === info.user && r.why !== "bot");
    if (odd > 0 && row) return { class: "external", why: `a DM with ${info.user}, ${memberWhy(row.why)}` };
    if (odd > 0) return { class: "external", why: `a DM with ${info.user}, and someone in it is not a full member` };
    return { class: "internal", why: `a DM with ${info.user}, a full member` };
  }
  if (odd > 0) {
    const row = nonFull.find((r) => r.why !== "bot");
    return { class: "external", why: row ? `${row.id} is ${memberWhy(row.why)}` : `${odd} members are not full members` };
  }
  return { class: "internal", why: `not shared; all ${a.checked} members are full members` };
}

// ------------------------------------------------------------------------------- the loop guard

const mentions = (text, user) => String(text || "").includes(`<@${user}>`);
const mentionsOperator = (text) => [...operators].some((u) => mentions(text, u));

/**
 * Who wrote one message of a thread, as the listener sorts senders: "s" the bot ("sa" when it
 * @mentions an operator), "p:<name>" a peer, "h" a person (no bot_id, or an operator through an
 * app), "o" any other app. Never the text.
 */
function senderKind(m) {
  const user = typeof m.user === "string" ? m.user : "";
  const own = () => (mentionsOperator(m.text) ? "sa" : "s");
  if (slack.bot_user && user === String(slack.bot_user)) return own();
  const peer = user ? peers.find((p) => p.user && p.user === user) : peers.find((p) => p.botId && p.botId === m.bot_id);
  if (peer) return `p:${peer.name}`;
  const app = Boolean(m.bot_id) || m.subtype === "bot_message";
  if (!app) return "h";
  if (user && m.subtype !== "bot_message" && operators.has(user)) return "h";
  if (!user && slack.bot_id && m.bot_id === String(slack.bot_id)) return own();
  return "o";
}

/** One page of conversations.replies with the post token. */
async function repliesPage(conv, ts, cursor) {
  if (token === undefined) token = postToken();
  const body = new URLSearchParams({ channel: conv, ts, limit: "200", ...(cursor ? { cursor } : {}) }).toString();
  let res;
  try {
    res = await fetch("https://slack.com/api/conversations.replies", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/x-www-form-urlencoded; charset=utf-8" },
      body,
      signal: AbortSignal.timeout(SLACK_TIMEOUT_MS),
    });
  } catch (e) {
    throw new Error(`conversations.replies: ${e.name === "TimeoutError" ? "timed out" : e.message}`);
  }
  let j;
  try { j = await res.json(); } catch { throw new Error(`conversations.replies: HTTP ${res.status}, not JSON`); }
  if (!j || j.ok !== true || !Array.isArray(j.messages)) throw new Error(`conversations.replies: ${(j && j.error) || `HTTP ${res.status}`}`);
  return j;
}

/** The thread's senders in order, oldest first, cached for a few seconds. Throws when unreadable. */
async function threadSenders(conv, ts) {
  const key = `${conv}:${ts}`;
  const cache = loadCache();
  const c = cache.threads[key];
  if (c && Date.now() - Date.parse(c.at) < THREAD_CACHE_MS && Array.isArray(c.senders)) return c.senders;
  const senders = [];
  let cursor = "";
  for (let page = 0; ; page++) {
    if (page >= THREAD_MAX_PAGES) throw new Error(`the thread has more than ${THREAD_MAX_PAGES * 200} messages`);
    const j = await repliesPage(conv, ts, cursor);
    for (const m of j.messages) senders.push(senderKind(m));
    cursor = j.response_metadata && j.response_metadata.next_cursor ? String(j.response_metadata.next_cursor) : "";
    if (!j.has_more || !cursor) break;
  }
  cache.threads[key] = { at: new Date().toISOString(), senders };
  saveCache(cache);
  return senders;
}

/** After a post into a guarded thread: the cached thread gets the bot's message, so a burst counts right. */
function rememberOwnPost(conv, ts, kind) {
  const cache = loadCache();
  const c = cache.threads[`${conv}:${ts}`];
  if (!c || !Array.isArray(c.senders)) return;
  c.senders.push(kind);
  saveCache(cache);
}

/** This bot's posts that involved a peer, in this channel, in the last hour, from the decision log;
 * null when the log branch cannot be read (the guard then refuses: more guard, never less). */
function peerPostsLastHour(conv) {
  const since = Date.now() - 3600000;
  const lines = branchPostLines(since);
  if (lines === null) return null;
  // A line with peer_exempt answered a person (see answersPerson); a line from before that field
  // existed has none and counts as it always did.
  return lines.filter((l) => l.conv === conv && l.posted === true && l.peer && !l.peer_exempt && Date.parse(l.at) > since).length;
}

/**
 * Whether a reply answers a person: reading the thread back from its newest message, skipping
 * the bot's own messages ("s", "sa"), the first message found is a person's ("h": no bot_id, or
 * an operator through an app). A top-level post never answers a person; a thread whose newest
 * such message is a peer's ("p:<name>") or another app's ("o") does not: the post may answer
 * that bot, so it counts toward the hourly cap.
 */
function answersPerson(reply, senders) {
  if (!reply) return false;
  for (let i = senders.length - 1; i >= 0; i--) {
    const k = senders[i];
    if (k === "s" || k === "sa") continue;
    return k === "h";
  }
  return false;
}

/**
 * Whether the listener recorded a peer's or another app's message in this thread: in the events
 * file (an addressed item marked from_peer or from_bot) or the watch file. Such a thread is
 * guarded wherever it is, since a thread a person tagged the bot into hears bots from any channel.
 */
function botsHeardInThread(conv, ts) {
  for (const f of [eventsFile, join(dirname(eventsFile), "slack-watch.jsonl")]) {
    let text = "";
    try { text = readFileSync(f, "utf8"); } catch { continue; }
    for (const line of text.split("\n")) {
      if (!line.includes(conv) || !line.includes(ts) || !/"from_(peer|bot)"/.test(line)) continue;
      let ev;
      try { ev = JSON.parse(line); } catch { continue; }
      if (ev && ev.conv === conv && (ev.thread_ts || ev.ts) === ts && (ev.from_peer || ev.from_bot)) return true;
    }
  }
  return false;
}

/**
 * The loop guard. null when the thread is not read (the destination is not one of the peers'
 * channels, the draft @mentions no peer, and the listener heard no peer or other app in the
 * thread) or the thread involves no bot: posted as before. Otherwise {peer, kind, exempt?} to post
 * with, or {refuse} with {peer_guard, error, next, peer?}. `peer` names the peers involved, and
 * "app" when another app wrote in the thread.
 *
 * The hourly cap is for posts to bots. A reply that answers a person (answersPerson) and whose
 * draft @mentions no peer is not one, even in a thread a bot spoke in: the cap neither refuses
 * nor counts it, and it is returned with exempt "answers_person" for the log's peer_exempt. A
 * draft that @mentions a peer is a post to that peer even when a person spoke last: counted and
 * refused at the cap. The turns rule applies to every post.
 */
async function peerGuard(conv, reply, text) {
  const mentionsPeer = peers.some((p) => p.user && mentions(text, p.user));
  const guarded = peers.some((p) => p.channels.includes(conv)) || mentionsPeer || (reply && botsHeardInThread(conv, reply));
  if (!guarded) return null;
  let senders = [];
  if (reply) {
    try { senders = await threadSenders(conv, reply); } catch (e) {
      return { refuse: { peer_guard: "unreadable", error: `could not read the thread to count turns between bots: ${e.message}; nothing posted`, next: "try again shortly, or ask the operator" } };
    }
  }
  const mentioned = peers.filter((p) => p.user && mentions(text, p.user)).map((p) => p.name);
  const involved = [...new Set([
    ...senders.filter((k) => k.startsWith("p:")).map((k) => k.slice(2)),
    ...mentioned,
    ...(senders.includes("o") ? ["app"] : []),
  ])];
  if (!involved.length) return null;
  const peer = involved.join(",");
  const asks = mentionsOperator(text);
  let run = 0, peerInRun = false, askedInRun = false;
  for (let i = senders.length - 1; i >= 0; i--) {
    const k = senders[i];
    if (k === "h") break;
    run++;
    // Another app counts as a peer does: an app the bot answers can loop with it as a peer can.
    if (k.startsWith("p:") || k === "o") peerInRun = true;
    if (k === "sa") askedInRun = true;
  }
  if (peerInRun && run >= peerTurns && !(asks && !askedInRun)) {
    return { refuse: {
      peer_guard: "turns", peer,
      error: `${run} turns between bots with no person; ask the operator`,
      next: askedInRun ? "you already asked the operator in this thread; wait for a person to answer there" : "post once in this thread with an @mention of an operator, or wait for a person to answer",
    } };
  }
  if (!mentioned.length && answersPerson(reply, senders)) return { peer, kind: asks ? "sa" : "s", exempt: "answers_person" };
  const n = peerPostsLastHour(conv);
  if (n === null) {
    return { refuse: { peer_guard: "hourly", peer, error: `the post log on the log branch cannot be read, so the posts to bots in ${conv} in the last hour cannot be counted; ask the operator`, next: `run ${CORE_CMD} log read posts/slack to see why, or ask the operator` } };
  }
  if (n >= peerPerHour) {
    return { refuse: { peer_guard: "hourly", peer, error: `${n} posts to bots in ${conv} in the last hour; ask the operator`, next: "wait, or ask the operator" } };
  }
  return { peer, kind: asks ? "sa" : "s" };
}

// ------------------------------------------------------------------------------- the screen

/** The policy text for a class, or null when the class is not screened. Throws on a bad setting. */
function screenFor(cls) {
  if (!screenCfg || cls === "operator-dm") return null;
  const lists = screenCfg.policy && typeof screenCfg.policy === "object" ? screenCfg.policy : {};
  const list = cls === "internal" ? lists.internal : lists.external;
  if (!Array.isArray(list) || list.length === 0) return null;
  const command = inRepo(screenCfg.command);
  if (!command) throw new Error(`streams.slack.screen.command must be a path inside the repo: ${screenCfg.command ?? "(unset)"}`);
  try { accessSync(command, constants.X_OK); if (!statSync(command).isFile()) throw new Error(); } catch {
    throw new Error(`streams.slack.screen.command is not an executable file: ${screenCfg.command}`);
  }
  const texts = list.map((p) => {
    const abs = inRepo(p);
    if (!abs) throw new Error(`a screen policy path must be inside the repo: ${p}`);
    try { return readFileSync(abs, "utf8").trim(); } catch { throw new Error(`screen policy file missing: ${p}`); }
  });
  return { command, policy: texts.join("\n\n") };
}

/** Run the bot's screen: {verdict, passage?, reason?} or {error}. */
function runScreen(command, request) {
  // the API key's file (screen.key_file) is named to the command, never read here or logged
  const keyFile = typeof screenCfg?.key_file === "string" && screenCfg.key_file ? home(screenCfg.key_file) : null;
  const env = keyFile ? { ...process.env, ANTHROPIC_API_KEY_FILE: keyFile } : process.env;
  const r = spawnSync(command, [], { cwd: root, env, input: JSON.stringify(request), encoding: "utf8", timeout: timeoutMs, killSignal: "SIGKILL", maxBuffer: 1 << 20 });
  if (r.error) return { error: r.error.code === "ETIMEDOUT" ? `timed out after ${timeoutMs / 1000} s` : r.error.message.split("\n")[0] };
  if (r.status !== 0) return { error: `exit ${r.status ?? r.signal}: ${String(r.stderr || "").trim().split("\n")[0] || "no message"}` };
  let v;
  try { v = JSON.parse(String(r.stdout).trim()); } catch { return { error: "the output was not JSON" }; }
  if (!v || typeof v !== "object" || Array.isArray(v)) return { error: "the output was not a JSON object" };
  if (v.verdict === "pass") return { verdict: "pass" };
  if (v.verdict === "block") return { verdict: "block", passage: String(v.passage ?? ""), reason: String(v.reason ?? "") };
  return { error: `unknown verdict: ${JSON.stringify(v.verdict ?? null)}` };
}

function gitPath(name) {
  const r = spawnSync("git", ["rev-parse", "--git-path", name], { cwd: root, encoding: "utf8" });
  const p = r.status === 0 ? r.stdout.trim() : join(".git", name);
  return resolve(root, p);
}

/** Every executable in opsbot.d/escalate.d/, the message on stdin, as the core runs them. */
function tellOperator(message) {
  const dir = join(root, "opsbot.d", "escalate.d");
  let names = [];
  try { names = readdirSync(dir).filter((n) => !n.startsWith(".")).sort(); } catch { names = []; }
  const results = [];
  for (const n of names) {
    const p = join(dir, n);
    try { if (!statSync(p).isFile()) continue; accessSync(p, constants.X_OK); } catch { continue; }
    const r = spawnSync(p, [], {
      cwd: root, input: `${message}\n`, encoding: "utf8", timeout: 300000,
      env: { ...process.env, OPSBOT_ROOT: root, OPSBOT_CONFIG: configPath, OPSBOT_NAME: String(cfg.name || ""), OPSBOT_MARK: String(cfg.mark || ""), OPSBOT_HOOK: "escalate" },
    });
    results.push({ script: n, ok: r.status === 0 });
  }
  return results;
}

/** Tell the operator once per outage; the marker holds the outage's start. */
function screenOutage(cls, error) {
  const marker = gitPath("opsbot-slack-screen");
  if (existsSync(marker)) return "the operator was already told about this outage";
  const mark = cfg.mark ? `${cfg.mark} ` : "";
  const message = `${mark}${cfg.name || "The bot"} could not screen a reply to a ${cls} conversation, so it was not posted: ${error}.\nReplies that need the screen wait until it answers again. This is said once until it does.`;
  const results = tellOperator(message);
  if (results.some((r) => r.ok)) {
    try { writeFileSync(marker, `${new Date().toISOString()}\n`); } catch { /* told, but may tell again */ }
    return "the operator was told";
  }
  return results.length ? "could not tell the operator: every escalation script failed" : "could not tell the operator: no script in opsbot.d/escalate.d/";
}
function screenAnswered() {
  const marker = gitPath("opsbot-slack-screen");
  if (existsSync(marker)) rmSync(marker, { force: true });
}

// ------------------------------------------------------------------------------- mentions

/** The rows of one TOON table in slack-axi output (`label[N]{cols}:` or `label[N of M]{cols}:`). */
function toonTable(out, label) {
  const lines = String(out).split("\n");
  const at = lines.findIndex((l) => new RegExp(`^${label}\\[\\d+(?: of \\d+)?\\]\\{[^}]*\\}:\\s*$`).test(l));
  if (at < 0) return null;
  const head = lines[at].match(/\[(\d+)(?: of (\d+))?\]\{([^}]*)\}/);
  const cols = head[3].split(",");
  const rows = [];
  for (let i = at + 1; i < lines.length && lines[i].startsWith("  "); i++) {
    const cells = toonCells(lines[i].trim());
    const r = {};
    cols.forEach((c, k) => { r[c] = cells[k] ?? ""; });
    rows.push(r);
  }
  return { rows, shown: Number(head[1]), total: Number(head[2] ?? head[1]) };
}

const MEMBERS_LIMIT = 2000;

/**
 * Resolve each typed `@name` to a member of the destination, or say why not. A name resolves
 * only when exactly one member matches it, case-insensitively: by the name slack-axi lists for
 * the member (`members`: the display name when the member has one, else the full name), or as
 * the one user slack-axi's own lookup finds for `@name` (`user`: its handle, display name or full
 * name, refused there when several match), and that user is a member. Never a guess between two.
 */
function resolveTyped(conv, typed) {
  const out = new Map();
  const names = [...new Set(typed.filter((p) => !p.group).map((p) => p.name.toLowerCase()))];
  if (!names.length) return out;
  const m = axi(["members", conv, "--limit", String(MEMBERS_LIMIT), ...teamArgs]);
  const table = m.code === 0 && !firstError(m.out) ? toonTable(m.out, "members") : null;
  if (!table) {
    const why = `the members of ${conv} could not be read (${firstError(m.out) || (m.error ? m.error.message.split("\n")[0] : `slack-axi members exited ${m.code}`)})`;
    for (const n of names) out.set(n, { why });
    return out;
  }
  if (table.total > table.shown) {
    for (const n of names) out.set(n, { why: `${conv} has more than ${MEMBERS_LIMIT} members to check` });
    return out;
  }
  const members = new Set(table.rows.map((r) => String(r.user)));
  for (const n of names) {
    const ids = new Set(table.rows.filter((r) => String(r.name).toLowerCase() === n).map((r) => String(r.user)));
    const u = axi(["user", `@${n}`, ...teamArgs]);
    const found = u.code === 0 && !firstError(u.out) ? toonTable(u.out, "users") : null;
    if (found && found.rows.length === 1 && members.has(String(found.rows[0].id))) ids.add(String(found.rows[0].id));
    if (ids.size === 1) out.set(n, { id: [...ids][0] });
    else out.set(n, { why: ids.size === 0 ? `no member of ${conv} goes by that name` : `${ids.size} members of ${conv} go by that name (${[...ids].join(", ")})` });
  }
  return out;
}

/**
 * Check the draft's mentions before anything is sent. Placement problems refuse at once (no
 * Slack call). Typed names are resolved against the destination's members; the draft comes back
 * with each resolved one replaced by its real mention and checked again, since a name resolved
 * inside a list item is still not a mention. Returns {text, resolved} or {refuse}.
 */
function checkMentions(conv, text) {
  const first = mentionProblems(text);
  const placed = first.filter((p) => p.kind === "placement");
  if (placed.length) return { refuse: placed };
  const typed = first.filter((p) => p.kind === "typed");
  if (!typed.length) return { text, resolved: [] };
  for (const p of typed) p.group = GROUP_WORDS.has(p.name.toLowerCase());
  const found = resolveTyped(conv, typed);
  const bad = typed.filter((p) => p.group || !found.get(p.name.toLowerCase())?.id).map((p) => ({ ...p, why: found.get(p.name.toLowerCase())?.why }));
  if (bad.length) return { refuse: bad };
  let out = text;
  for (const p of [...typed].sort((a, b) => b.start - a.start)) out = `${out.slice(0, p.start)}<@${found.get(p.name.toLowerCase()).id}>${out.slice(p.end)}`;
  const resolved = [...new Map(typed.map((p) => [p.mention, `${p.mention} → <@${found.get(p.name.toLowerCase()).id}>`])).values()];
  const after = mentionProblems(out).filter((p) => p.kind === "placement");
  if (after.length) return { refuse: after, resolved };
  return { text: out, resolved };
}

// ------------------------------------------------------------------------------- files

const MAX_FILES = 10;
const TROUBLE_SCOPE = 'docs/troubleshooting.md, Slack: "A post with a file fails with `missing_scope`"';
const TEXT_EXT = new Set([".md", ".markdown", ".txt", ".text", ".html", ".htm", ".csv", ".tsv", ".json", ".yaml", ".yml", ".xml", ".svg", ".log"]);
const MIME = {
  ".md": "text/markdown", ".markdown": "text/markdown", ".txt": "text/plain", ".text": "text/plain", ".log": "text/plain",
  ".html": "text/html", ".htm": "text/html", ".csv": "text/csv", ".tsv": "text/tab-separated-values",
  ".json": "application/json", ".yaml": "application/yaml", ".yml": "application/yaml", ".xml": "application/xml",
  ".svg": "image/svg+xml", ".pdf": "application/pdf", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
  ".gif": "image/gif", ".webp": "image/webp", ".zip": "application/zip", ".gz": "application/gzip",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};
// The deny list: names the kit never sends, and contents that look like a credential. The match
// itself is never printed or logged, only its kind.
const DENY_NAMES = [
  /^\.env$/, /^\.env\..+$/, /\.(pem|key|p12|pfx|jks|keystore|kdbx|token)$/, /^id_(rsa|dsa|ecdsa|ed25519)/,
  /^\.(netrc|npmrc|pypirc|pgpass)$/, /^(credentials|token)\.json$/, /[-_]token$/,
];
const DENY_DIRS = new Set([".ssh", ".gnupg", ".aws"]);
const DENY_CONTENT = [
  [/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/, "a private key"],
  [/\bxox[abprs]-[0-9A-Za-z-]{10,}/, "a Slack token"],
  [/\bxapp-\d-[0-9A-Za-z-]{10,}/, "a Slack app-level token"],
  [/\bsk-ant-[0-9A-Za-z_-]{20,}/, "an Anthropic API key"],
  [/\bgh[pousr]_[0-9A-Za-z]{36}/, "a GitHub token"],
  [/\bgithub_pat_[0-9A-Za-z_]{22,}/, "a GitHub token"],
  [/\bAKIA[0-9A-Z]{16}\b/, "an AWS access key id"],
];

/** streams.slack.attach, checked: {maxBytes, screenMaxBytes}; throws on a value it cannot use. */
function attachLimits() {
  const a = slack.attach;
  if (a !== undefined && (a === null || typeof a !== "object" || Array.isArray(a))) throw new Error("streams.slack.attach must be an object");
  const one = (k, d) => {
    const v = a?.[k];
    if (v === undefined) return d;
    if (!Number.isInteger(v) || v <= 0) throw new Error(`streams.slack.attach.${k} must be a whole number of bytes above 0`);
    return v;
  };
  return { maxBytes: one("max_bytes", 26214400), screenMaxBytes: one("screen_max_bytes", 262144) };
}

let snapDir;
/** The private directory the files are copied into (0700), removed when the process exits. */
function snapshotDir() {
  if (!snapDir) {
    snapDir = mkdtempSync(join(tmpdir(), "opsbot-slack-files-"));
    chmodSync(snapDir, 0o700);
    process.on("exit", () => rmSync(snapDir, { recursive: true, force: true }));
  }
  return snapDir;
}

/**
 * The file rules, in order, on every file before any Slack call: inside the checkout and not
 * under .git/, a regular non-empty file, the deny list by name, the size cap over all the files
 * together, then a private copy whose bytes are checked against the deny list by content and,
 * for a text file, decoded. Returns {files} or {refuse: [{name, problem}]}.
 */
function checkFiles(specs, limits) {
  let rootReal;
  try { rootReal = realpathSync(root); } catch { rootReal = resolve(root); }
  const out = [], refuse = [];
  let total = 0;
  specs.forEach(({ path, kind }, n) => {
    const name = basename(path);
    const no = (problem) => { refuse.push({ name, problem }); };
    let real;
    try { real = realpathSync(resolve(process.cwd(), path)); } catch { return no("no such file"); }
    const rel = relative(rootReal, real);
    if (!rel || rel.startsWith("..") || isAbsolute(rel)) return no("outside the bot's checkout; copy it into .scratch/<work>/ and attach that");
    const parts = rel.split(sep);
    if (parts[0] === ".git") return no("inside .git/");
    let st;
    try { st = statSync(real); } catch { return no("no such file"); }
    if (!st.isFile()) return no("not a regular file");
    if (st.size === 0) return no("an empty file");
    const realName = basename(real);
    if (parts.slice(0, -1).some((d) => DENY_DIRS.has(d.toLowerCase())) || [name, realName].some((x) => DENY_NAMES.some((re) => re.test(x.toLowerCase())))) {
      return no("a name on the kit's deny list (a key, a token, credentials or an env file); the kit never sends one");
    }
    total += st.size;
    if (total > limits.maxBytes) return no(`the files together are over attach.max_bytes (${limits.maxBytes} bytes)`);
    const dir = join(snapshotDir(), String(n));
    mkdirSync(dir, { mode: 0o700 });
    const copy = join(dir, name);
    copyFileSync(real, copy);
    const bytes = readFileSync(copy);
    const hit = DENY_CONTENT.find(([re]) => re.test(bytes.toString("latin1")));
    if (hit) return no(`holds what looks like ${hit[1]}; the kit never sends one`);
    const ext = extname(name).toLowerCase();
    let text = null;
    if (TEXT_EXT.has(ext) && !bytes.includes(0)) {
      try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { text = null; }
    }
    if (kind === "snippet" && text === null) return no("a snippet must be a text file (.md, .txt, .csv, .json and the like, in UTF-8)");
    out.push({ kind, name, path: copy, size: bytes.length, mime: MIME[ext] || "application/octet-stream", text, screen: "skipped" });
  });
  return refuse.length ? { refuse } : { files: out };
}

const sha = (s) => createHash("sha256").update(s).digest("hex");
const fileOut = (f) => ({ name: f.name, size: f.size, mime: f.mime, kind: f.kind, screen: f.screen });
const fileLog = (f) => ({ name_sha256: sha(f.name), size: f.size, mime: f.mime, kind: f.kind, screen: f.screen });

// ------------------------------------------------------------------------------- posting

function axi(args) {
  const r = spawnSync(process.env.OPSBOT_SLACK_AXI || "slack-axi", args, { encoding: "utf8", timeout: 30000 });
  return { code: r.status ?? 1, out: `${r.stdout || ""}${r.stderr || ""}`, error: r.error };
}
const firstError = (out) => (out.split("\n").find((l) => l.startsWith("error:")) || "").replace(/^error:\s*/, "").replace(/^"|"$/g, "");

/** A slack-axi failure that is the token missing files:write: the error and where the fix is. */
const SCOPE_HELP = `add files:write under Bot Token Scopes on the app's OAuth & Permissions page (or update the app from the kit's manifest), reinstall the app, and log slack-axi in again if Slack gives a new bot token; then post again (${TROUBLE_SCOPE}). Do not deliver the file another way on your own: say so and ask`;
const scopeError = (step, out) => /missing_scope|SCOPE_MISSING|files:write/.test(out)
  ? { error: `slack-axi ${step} failed: the bot token lacks the files:write scope, so it cannot attach a file; nothing was posted`, help: SCOPE_HELP, code: "SCOPE_MISSING" }
  : null;

/** Post through slack-axi in bot mode, with any files: {ts} or {error, help?}. */
function postToSlack(conv, reply, text, files = []) {
  const mode = axi(["auth", "mode", ...teamArgs]);
  if (mode.code !== 0 || !/^\s*mode: bot\s*$/m.test(mode.out)) return { error: "slack-axi is not signed in in bot mode; the bot posts in its own name only (slack-axi auth login --token xoxb-...)" };
  const attach = files.flatMap((f) => [f.kind === "snippet" ? "--snippet" : "--file", f.path]);
  const draft = axi(["draft", conv, ...(reply ? ["--reply", reply] : []), ...attach, text, ...teamArgs]);
  const id = (draft.out.match(/^draft: (d_[0-9a-f]+)/m) || [])[1];
  if (draft.code !== 0 || !id) return (files.length && scopeError("draft", draft.out)) || { error: `slack-axi draft failed: ${firstError(draft.out) || `exit ${draft.code}, no draft id`}` };
  const send = axi(["draft", "send", id]);
  if (send.code !== 0 || /^error:/m.test(send.out)) return (files.length && scopeError("draft send", send.out)) || { error: `slack-axi draft send failed: ${firstError(send.out) || `exit ${send.code}`}` };
  return { ts: ((send.out.match(/^ts: "?([0-9.]+)"?/m) || [])[1]) || null };
}

// ------------------------------------------------------------------------------- the log branch

// The decision log is the log branch's posts/slack sheet, written and read
// through the core (OPSBOT_CORE names it; default the installed skill's), never a file.
const coreBin = process.env.OPSBOT_CORE || join(root, ".agents/skills/opsbot-core/scripts/opsbot-core");

function core(args, input) {
  const r = spawnSync(coreBin, args, { cwd: root, encoding: "utf8", input: input ?? "", timeout: 120000, maxBuffer: 16 << 20, env: { ...process.env, OPSBOT_ROOT: root } });
  const why = r.error ? r.error.message.split("\n")[0] : ((r.stdout || "").match(/^error: (.*)$/m)?.[1] || (r.stderr || "").trim().split("\n")[0] || `exit ${r.status}`);
  return { ok: !r.error && r.status === 0, why };
}

/** The post log's records since `sinceMs`, from the log branch; null when it cannot be read. */
function branchPostLines(sinceMs) {
  const dir = mkdtempSync(join(tmpdir(), "opsbot-posts-"));
  try {
    const f = join(dir, "rows.json");
    const r = core(["log", "read", "posts/slack", "--since", new Date(sinceMs).toISOString(), `--json-out=${f}`]);
    if (!r.ok) { console.error(`warning: cannot read the post log on the log branch: ${r.why}`); return null; }
    const v = JSON.parse(readFileSync(f, "utf8"));
    return Array.isArray(v) ? v : null;
  } catch (e) {
    console.error(`warning: cannot read the post log on the log branch: ${e.message.split("\n")[0]}`);
    return null;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** One line of the decision log. A line that cannot be written is a warning; a post that went out
 * is still reported as posted. */
function logDecision(line) {
  const r = core(["log", "append", "posts/slack"], JSON.stringify(line));
  if (!r.ok) console.error(`warning: could not write the post log on the log branch: ${r.why}`);
}

// ------------------------------------------------------------------------------- commands

async function cmdPost(args) {
  let reply, dry = false;
  const pos = [], fileSpecs = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--reply") { reply = args[++i]; if (reply === undefined) usage("--reply needs a ts"); }
    else if (a === "--file" || a === "--snippet") { const p = args[++i]; if (p === undefined || p === "") usage(`${a} needs a path`); fileSpecs.push({ path: p, kind: a === "--file" ? "file" : "snippet" }); }
    else if (a === "--dry-run") dry = true;
    else if (a === "-h" || a === "--help") usage("help");
    else if (a.startsWith("--")) usage(`unknown flag for post: ${a}`);
    else pos.push(a);
  }
  const [conv, given, extra] = pos;
  if (!conv || !CONV_RE.test(conv)) usage(`not a conversation id: ${conv ?? "(none)"}`);
  if (reply !== undefined && !TS_RE.test(reply)) usage(`not a Slack ts: ${reply}`);
  if (extra !== undefined) usage("one text only; quote it, or pass - and send it on stdin");
  if (fileSpecs.length > MAX_FILES) usage(`at most ${MAX_FILES} files in one post`);
  const draft = given === undefined || given === "-" ? readFileSync(0, "utf8") : given;
  if (!draft.trim()) usage(fileSpecs.length ? "empty text; the message that carries a file says what it is. Nothing posted" : "empty text; nothing posted");

  // the file rules, before any Slack call: a refused file is bad usage, written to no log
  let files = [];
  if (fileSpecs.length) {
    let limits;
    try { limits = attachLimits(); } catch (e) { console.error(`error: ${e.message}`); emit({ posted: false, conv, error: e.message }, EXIT.usage); }
    const checked = checkFiles(fileSpecs, limits);
    if (checked.refuse) emit({ posted: false, conv, ...(dry ? { dry_run: true } : {}), files: checked.refuse, error: "a file was refused; nothing was posted" }, EXIT.usage);
    files = checked.files;
  }
  const withFiles = () => (files.length ? { files: files.map(fileOut) } : {});
  const logFiles = () => (files.length ? { files: files.map(fileLog) } : {});

  // a mention that would notify nobody stops the post before anything else, a dry run too
  const ment = checkMentions(conv, draft);
  if (ment.refuse) {
    emit({ posted: false, conv, ...(dry ? { dry_run: true } : {}), mentions: ment.refuse.map((p) => ({ line: p.line, mention: p.mention, ...(p.where ? { where: p.where } : {}), ...(p.kind === "typed" ? { problem: p.group ? "typed group mention" : "typed name" } : { problem: "placement" }) })), ...(ment.resolved?.length ? { resolved: ment.resolved } : {}), error: "the draft has a mention that would notify nobody; nothing was posted", help: mentionHelp(ment.refuse) }, EXIT.mentions);
  }
  const text = ment.text;
  const resolved = ment.resolved.length ? { resolved: ment.resolved } : {};

  const c = await classify(conv);
  const base = { at: new Date().toISOString(), conv, ...(reply ? { reply_to: reply } : {}), class: c.class, why: c.why, draft_sha256: sha(draft), ...(dry ? { dry_run: true } : {}) };

  const guard = await peerGuard(conv, reply, text);
  if (guard && guard.refuse) {
    const g = guard.refuse;
    logDecision({ ...base, screen: "skipped", ...(g.peer ? { peer: g.peer } : {}), peer_guard: g.peer_guard, error: g.error, ...logFiles(), posted: false });
    emit({ posted: false, conv, class: c.class, why: c.why, screen: "skipped", ...g, ...withFiles() }, EXIT.peerGuard);
  }
  if (guard) base.peer = guard.peer;
  if (guard && guard.exempt) base.peer_exempt = guard.exempt;

  let screen;
  try { screen = screenFor(c.class); } catch (e) {
    logDecision({ ...base, screen: "error", error: e.message, ...logFiles(), posted: false });
    emit({ posted: false, conv, class: c.class, why: c.why, screen: "error", error: e.message, ...withFiles() }, EXIT.usage);
  }

  // which files the screen will read; the rest are not screened. operator-dm is never screened.
  if (files.length && c.class !== "operator-dm") {
    let limits;
    try { limits = attachLimits(); } catch { limits = { screenMaxBytes: 0 }; }
    // a screened class reads each text file under the limit; any other file goes unread. With no
    // policy for the class, internal takes files as it takes text; outside, a file is unread.
    for (const f of files) {
      if (screen) f.screen = f.text !== null && f.size <= limits.screenMaxBytes ? "pending" : "not screened";
      else f.screen = c.class === "internal" ? "skipped" : "not screened";
    }
  }

  // a file the screen does not read never goes outside the team unless the operator allowed it
  const unread = files.filter((f) => f.screen === "not screened");
  if (unread.length && (c.class === "external" || c.class === "unknown") && screenCfg?.files_external !== true) {
    const reason = `${unread.length === 1 ? `a file the screen does not read (${unread[0].name})` : `${unread.length} files the screen does not read (${unread.map((f) => f.name).join(", ")})`} to an ${c.class} conversation; streams.slack.screen.files_external is not true`;
    for (const f of files) if (f.screen === "pending") f.screen = "skipped";
    logDecision({ ...base, screen: "block", reason: `${unread.length} unscreened file(s) to an ${c.class} conversation; files_external is not true`, ...logFiles(), posted: false });
    emit({ posted: false, conv, class: c.class, why: c.why, screen: "block", reason, next: "ask the operator: they can allow it (screen.files_external) or deliver the file themselves; or post the text without the file", ...withFiles() }, EXIT.blocked);
  }

  let verdict = "skipped";
  if (screen) {
    const pieces = [{ draft: text }, ...files.filter((f) => f.screen === "pending").map((f) => ({ draft: f.text, file: f }))];
    for (const piece of pieces) {
      const v = runScreen(screen.command, { draft: piece.draft, destination_class: c.class, policy: screen.policy });
      const about = piece.file ? { file: piece.file.name } : {};
      const aboutLog = piece.file ? { file: sha(piece.file.name) } : {};
      if (v.error) {
        for (const f of files) if (f.screen === "pending") f.screen = "skipped";
        const told = screenOutage(c.class, v.error);
        logDecision({ ...base, screen: "error", error: v.error, ...aboutLog, ...logFiles(), posted: false });
        emit({ posted: false, conv, class: c.class, why: c.why, screen: "error", error: v.error, ...about, operator: told, ...withFiles() }, EXIT.screenFailed);
      }
      screenAnswered();
      if (v.verdict === "block") {
        if (piece.file) piece.file.screen = "block";
        for (const f of files) if (f.screen === "pending") f.screen = "skipped";
        logDecision({ ...base, screen: "block", reason: v.reason, ...aboutLog, ...logFiles(), posted: false });
        emit({ posted: false, conv, class: c.class, why: c.why, screen: "block", ...about, passage: v.passage, reason: v.reason, next: piece.file ? "remove the passage from the file, or take it to the operator" : "rewrite it without the passage, or take it to the operator", ...withFiles() }, EXIT.blocked);
      }
      if (piece.file) piece.file.screen = "pass";
    }
    verdict = "pass";
  }

  if (dry) {
    logDecision({ ...base, screen: verdict, ...logFiles(), posted: false });
    emit({ posted: false, dry_run: true, would_post: true, conv, class: c.class, why: c.why, screen: verdict, ...resolved, ...withFiles() }, EXIT.ok);
  }
  const refusal = await identityRefusal();
  if (refusal) {
    logDecision({ ...base, screen: verdict, error: refusal.error, ...logFiles(), posted: false });
    emit({ posted: false, conv, class: c.class, why: c.why, screen: verdict, ...refusal, ...withFiles() }, EXIT.identity);
  }
  // a token without files:write is found before anything is uploaded, when its scopes can be read
  if (files.length) {
    const scopes = await grantedScopes();
    if (Array.isArray(scopes) && !scopes.includes("files:write")) {
      const error = "the bot token lacks the files:write scope, so it cannot attach a file; nothing was posted";
      logDecision({ ...base, screen: verdict, error, ...logFiles(), posted: false });
      emit({ posted: false, conv, class: c.class, why: c.why, screen: verdict, error, code: "SCOPE_MISSING", help: SCOPE_HELP, ...withFiles() }, EXIT.slack);
    }
  }
  const sent = postToSlack(conv, reply, text, files);
  if (sent.error) {
    logDecision({ ...base, screen: verdict, error: sent.error, ...logFiles(), posted: false });
    emit({ posted: false, conv, class: c.class, why: c.why, screen: verdict, error: sent.error, ...(sent.code ? { code: sent.code } : {}), ...(sent.help ? { help: sent.help } : {}), ...withFiles() }, EXIT.slack);
  }
  logDecision({ ...base, screen: verdict, ...logFiles(), posted: true, ...(sent.ts ? { ts: sent.ts } : {}) });
  if (guard && reply) rememberOwnPost(conv, reply, guard.kind);
  emit({ posted: true, conv, ...(sent.ts ? { ts: sent.ts } : {}), class: c.class, why: c.why, screen: verdict, ...resolved, ...withFiles(), ...(guard ? { peer: guard.peer } : {}), ...(guard && guard.exempt ? { peer_exempt: guard.exempt } : {}) }, EXIT.ok);
}

async function cmdClassify(args) {
  if (args.length !== 1 || !CONV_RE.test(args[0])) usage(`classify takes one conversation id`);
  const c = await classify(args[0]);
  emit({ conv: args[0], class: c.class, why: c.why, cached: c.cached }, EXIT.ok);
}

/** One status row for the screen setting: `ok <detail>` (exit 0) or `differs <detail>` (exit 1). */
function cmdScreenCheck() {
  const problems = [];
  const lists = screenCfg?.policy && typeof screenCfg.policy === "object" ? screenCfg.policy : {};
  // a screen block that only sets files_external screens nothing and needs no command
  const listed = ["internal", "external"].some((k) => Array.isArray(lists[k]) && lists[k].length);
  if (screenCfg && screenCfg.command === undefined && !listed && screenCfg.policy === undefined) {
    if (screenCfg.files_external !== undefined && typeof screenCfg.files_external !== "boolean") { console.log("differs files_external must be true or false"); process.exit(1); }
    console.log(`ok no screen command; screens nothing; files_external is ${screenCfg.files_external === true}`);
    process.exit(0);
  }
  if (screenCfg?.files_external !== undefined && typeof screenCfg.files_external !== "boolean") problems.push("files_external must be true or false");
  const command = inRepo(screenCfg?.command);
  if (!command) problems.push(`command must be a path inside the repo: ${screenCfg?.command ?? "(unset)"}`);
  else {
    try { accessSync(command, constants.X_OK); if (!statSync(command).isFile()) throw new Error(); } catch { problems.push(`command is not an executable file: ${screenCfg.command}`); }
  }
  const named = [];
  for (const cls of ["internal", "external"]) {
    const list = lists[cls];
    if (list === undefined) continue;
    if (!Array.isArray(list)) { problems.push(`policy.${cls} must be a list of paths`); continue; }
    if (list.length) named.push(cls);
    for (const p of list) {
      const abs = inRepo(p);
      if (!abs) problems.push(`policy path outside the repo: ${p}`);
      else if (!existsSync(abs)) problems.push(`policy file missing: ${p}`);
    }
  }
  if (problems.length) { console.log(`differs ${problems.join("; ")}`); process.exit(1); }
  console.log(`ok ${screenCfg.command}; screens ${named.length ? named.join(" and ") : "nothing (no policy listed)"}`);
  process.exit(0);
}

/** One status row for the posting identity: `ok`, `differs` or `missing <detail>`. */
async function cmdIdentityCheck() {
  let me;
  try { me = await identity(); } catch (e) {
    console.log(`missing no posting identity: ${e.message}`);
    process.exit(1);
  }
  const who = `${me.user}${me.name ? ` (${me.name})` : ""}`;
  if (me.user === String(slack.bot_user || "")) { console.log(`ok posts as ${who}, bot_user`); process.exit(0); }
  console.log(`differs posts as ${who}, not bot_user ${slack.bot_user || "(unset)"}`);
  process.exit(1);
}

/** One status row for files:write: `ok`, or `missing <detail>` (not granted, or not readable). */
async function cmdScopesCheck() {
  let me;
  try { me = await identity(); } catch (e) { console.log(`missing could not read the token's scopes: ${e.message}`); process.exit(1); }
  if (!Array.isArray(me.scopes)) { console.log("missing could not read the token's scopes: auth.test gave no x-oauth-scopes"); process.exit(1); }
  if (me.scopes.includes("files:write")) { console.log("ok the bot token has files:write: post --file can attach"); process.exit(0); }
  console.log("missing the bot token lacks files:write: post --file cannot attach a file");
  process.exit(1);
}

/**
 * One status row for the bot's membership in the peers' channels, from `slack-axi audience`'s
 * is_member: `ok`, `differs` (not a member somewhere) or `missing <detail>` (could not tell).
 */
function membership(chans) {
  const inside = [], outside = [], unknown = [];
  for (const ch of chans) {
    try {
      const r = axi(["audience", ch, "--max-members", "1", ...teamArgs]);
      if (r.error) throw new Error(r.error.code === "ETIMEDOUT" ? "timed out" : r.error.message.split("\n")[0]);
      const err = firstError(r.out);
      if (r.code !== 0 || err) throw new Error(err || `slack-axi audience exited ${r.code}`);
      const m = parseAudience(r.out).conversation.is_member;
      if (m === true) inside.push(ch);
      else if (m === false) outside.push(ch);
      else unknown.push(`${ch} (no is_member)`);
    } catch (e) { unknown.push(`${ch} (${e.message})`); }
  }
  return { inside, outside, unknown };
}

function cmdPeersCheck() {
  const chans = [...new Set(peers.flatMap((p) => p.channels).filter((ch) => /^[CG][A-Z0-9]{2,}$/.test(ch)))];
  const { inside, outside, unknown } = membership(chans);
  const parts = [];
  if (outside.length) parts.push(`not a member of ${outside.join(", ")}`);
  if (unknown.length) parts.push(`could not tell for ${unknown.join(", ")}`);
  if (inside.length) parts.push(`a member of ${inside.join(", ")}`);
  if (outside.length) { console.log(`differs ${parts.join("; ")}`); process.exit(1); }
  if (unknown.length) { console.log(`missing ${parts.join("; ")}`); process.exit(1); }
  console.log(`ok ${parts.join("; ") || "no channels"}`);
  process.exit(0);
}

/**
 * The rows for the bot's membership in the watched channels, from `slack-axi audience`'s
 * is_member: one `differs <ch> …` per channel it is not in (Slack delivers nothing from it), one
 * `missing <ch> …` per channel it could not tell, else one `ok` row.
 */
function cmdWatchCheck() {
  const chans = [...new Set((Array.isArray(slack.watch) ? slack.watch : []).filter((ch) => typeof ch === "string" && /^[CG][A-Z0-9]{2,}$/.test(ch)))];
  if (!chans.length) { console.log("ok no channel ids to check"); process.exit(0); }
  const { inside, outside, unknown } = membership(chans);
  for (const ch of outside) console.log(`differs ${ch} not a member: Slack delivers nothing from it, so nothing there is watched`);
  for (const u of unknown) console.log(`missing ${u.replace(/ \(/, " could not tell (")}`);
  if (outside.length || unknown.length) process.exit(1);
  console.log(`ok a member of all ${inside.length}: ${inside.join(", ")}`);
  process.exit(0);
}

const [cmd, ...rest] = process.argv.slice(2);
if (cmd === "post") await cmdPost(rest);
else if (cmd === "classify") await cmdClassify(rest);
else if (cmd === "screen-check") cmdScreenCheck();
else if (cmd === "identity-check") await cmdIdentityCheck();
else if (cmd === "scopes-check") await cmdScopesCheck();
else if (cmd === "peers-check") cmdPeersCheck();
else if (cmd === "watch-check") cmdWatchCheck();
else usage(`unknown command: ${cmd ?? "(none)"}`);
