#!/usr/bin/env node
// google-push.mjs: the opsbot-google skill's one library, Node 22, no dependencies. OAuth with the
// skill's own grant, Pub/Sub pull, and the three sources: Gmail (mail reached the inbox), Meet
// (a transcript was written) and Chat (a direct message to the account, or a mention of it).
//
//   node google-push.mjs listen gmail|meet|chat  a listener (monitor.d/30-gmail-push, 35-meet-transcripts,
//                                                32-chat-push)
//   node google-push.mjs heartbeat gmail|meet|chat  the Gmail push's health (heartbeat.d/15-gmail-push);
//                                                the Meet transcripts as items, and its health
//                                                (heartbeat.d/25-meet-transcripts); the Chat push's
//                                                health (heartbeat.d/16-chat-push)
//   node google-push.mjs login --source gmail|meet|chat|both|all|<list> --client <file> [--paste]
//   node google-push.mjs ensure [--source …] [--dry-run]
//   node google-push.mjs status-rows [--source …]   one TSV row per check: state, piece, detail, fix
//
// Settings are streams.gmail_push, streams.meet_push and streams.chat_push in opsbot.json (OPSBOT_CONFIG, else
// <OPSBOT_ROOT>/opsbot.json). Nothing here has a default naming a project, an address or a zone.
//
// What reaches a file or a log: the account, history ids, counts, transcript and conference
// resource names, problem kinds and HTTP statuses. Never a sender, a subject, a snippet, a thread
// id or a message id: the Gmail grant (gmail.metadata) cannot read a body, and what it can read is
// used only to count. Never a transcript's text: the Meet grant (meetings.space.readonly) can read
// transcript entries, and nothing here asks for them. Never a Chat message's text or sender: the
// Chat grant (chat.messages.readonly) can read messages, and the listener asks Google only for a
// message's sender and mentions (and its text, in memory, when mention_names are set) to decide
// whether it wakes the bot; the line names the message, never what it says or who sent it. A
// space polled because Google refused its subscription is read for each new message's name, time
// and sender (and mentions outside a DM), never its text. The Chat grant's one write is optional:
// with receipt_emoji or ack_emoji set it adds chat.messages.reactions.create, which can add a
// reaction and nothing else.
//
// Test-only environment (never set on a running bot): OPSBOT_GOOGLE_AUTH_URL, OPSBOT_GOOGLE_TOKEN_URL,
// OPSBOT_GOOGLE_GMAIL_URL, OPSBOT_GOOGLE_PUBSUB_URL, OPSBOT_GOOGLE_EVENTS_URL,
// OPSBOT_GOOGLE_MEET_URL and OPSBOT_GOOGLE_CHAT_URL point the endpoints at a stand-in; OPSBOT_GOOGLE_BACKOFF_MS (5000) is the
// first retry delay (doubling to 60 times it); OPSBOT_GOOGLE_SIGNIN_RETRY_MS (1 800 000) the wait
// between tries while the sign-in problem stands; OPSBOT_GOOGLE_ACK_TICK_MS (2000) how often the
// Chat listener asks the core whether a key waiting for its ack is seen; OPSBOT_GOOGLE_REACTION_GAP_MS
// (200) the least time between two reactions in one space, and OPSBOT_GOOGLE_RATE_WAIT_MS (1000)
// the first wait after a 429 on a reaction.
import { execFileSync, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync, appendFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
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
const GOOGLE_CMD = kitCmd("opsbot-google");

// ------------------------------------------------------------------ endpoints and scopes

const base = (env, def) => (process.env[env] || def).replace(/\/+$/, "");
export const endpoints = () => ({
  auth: base("OPSBOT_GOOGLE_AUTH_URL", "https://accounts.google.com/o/oauth2/v2/auth"),
  token: base("OPSBOT_GOOGLE_TOKEN_URL", "https://oauth2.googleapis.com/token"),
  gmail: base("OPSBOT_GOOGLE_GMAIL_URL", "https://gmail.googleapis.com"),
  pubsub: base("OPSBOT_GOOGLE_PUBSUB_URL", "https://pubsub.googleapis.com"),
  events: base("OPSBOT_GOOGLE_EVENTS_URL", "https://workspaceevents.googleapis.com"),
  meet: base("OPSBOT_GOOGLE_MEET_URL", "https://meet.googleapis.com"),
  chat: base("OPSBOT_GOOGLE_CHAT_URL", "https://chat.googleapis.com"),
});

const G = "https://www.googleapis.com/auth/";
/**
 * Exactly what each source's grant asks for. Meet: meetings.space.readonly covers the Workspace
 * Events subscription for the transcript event and the three Meet reads the reader makes
 * (transcripts.get, conferenceRecords.get, spaces.get); the item needs no Drive read, so
 * drive.metadata.readonly is not asked for.
 */
export const SCOPES = {
  gmail: [`${G}gmail.metadata`, `${G}pubsub`],
  meet: [`${G}meetings.space.readonly`, `${G}pubsub`],
  // Chat: chat.messages.readonly covers the message event subscriptions (create, renew and
  // reactivate need a scope for each event type) and the one message lookup per event;
  // chat.spaces.readonly lists the account's spaces and reads a named space's type.
  chat: [`${G}chat.messages.readonly`, `${G}chat.spaces.readonly`, `${G}pubsub`],
};
/**
 * The Chat grant's two optional scopes, each asked for only when its setting is on, and never
 * needed to listen: a token without them still pulls, looks up and wakes. chat.memberships.readonly
 * is the scope Workspace Events requires for the membership event (new_space_events);
 * chat.messages.reactions.create is the narrowest scope spaces.messages.reactions.create takes
 * (receipt_emoji, ack_emoji): it can add a reaction and nothing else.
 */
export const CHAT_MEMBERSHIPS_SCOPE = `${G}chat.memberships.readonly`;
export const CHAT_REACTIONS_SCOPE = `${G}chat.messages.reactions.create`;
/** What a sign-in for `source` asks for, given the settings: the base grant and, for Chat, the optional scopes its settings turn on. */
export function scopesFor(source, cfg) {
  if (source !== "chat") return SCOPES[source];
  const s = chatSettings(cfg);
  return [...SCOPES.chat, ...(s.newSpaceEvents ? [CHAT_MEMBERSHIPS_SCOPE] : []), ...(s.reactions ? [CHAT_REACTIONS_SCOPE] : [])];
}
/** The sources this build can run. */
export const SOURCES = ["gmail", "meet", "chat"];
const short = (s) => s.replace(G, "");

const envMs = (name, def) => { const n = Number(process.env[name]); return Number.isFinite(n) && n > 0 ? n : def; };
const iso = (ms = Date.now()) => new Date(ms).toISOString();

// ------------------------------------------------------------------ settings

const home = (p) => (typeof p === "string" && p.startsWith("~") ? join(homedir(), p.slice(1)) : p);

export function loadConfig() {
  const root = process.env.OPSBOT_ROOT || process.cwd();
  const file = process.env.OPSBOT_CONFIG || join(root, "opsbot.json");
  return { root, cfg: JSON.parse(readFileSync(file, "utf8")) };
}

/** The keys both sources share. `stem` names the wake and state files (gmail-push, meet-push). */
function commonSettings(cfg, stream, stem, required) {
  const raw = (cfg && cfg.streams && cfg.streams[stream]) || {};
  const name = cfg && typeof cfg.name === "string" ? cfg.name : "";
  const str = (k) => (typeof raw[k] === "string" && raw[k].trim() ? raw[k].trim() : "");
  const bad = [];
  const num = (k, def) => {
    if (raw[k] === undefined) return def;
    if (typeof raw[k] === "number" && Number.isFinite(raw[k]) && raw[k] >= 0) return raw[k];
    bad.push(`${k} ${JSON.stringify(raw[k])} is not a number, 0 or more`);
    return def;
  };
  const missing = required.filter((k) => !str(k));
  const project = str("project");
  const full = (v, kind) => (!v ? "" : v.startsWith("projects/") ? v : project ? `projects/${project}/${kind}/${v}` : "");
  const grace = raw.wake_grace_seconds === undefined ? 20 : Number.isInteger(raw.wake_grace_seconds) && raw.wake_grace_seconds >= 0 ? raw.wake_grace_seconds : (bad.push(`wake_grace_seconds ${JSON.stringify(raw.wake_grace_seconds)} is not a whole number of seconds`), 20);
  const path = (k, def) => home(str(k) || def);
  return {
    s: {
      stream,
      present: !!(cfg && cfg.streams && cfg.streams[stream]),
      enabled: raw.enabled === true,
      name,
      account: str("account"),
      project,
      topic: full(str("topic"), "topics"),
      subscription: full(str("subscription"), "subscriptions"),
      tokenFile: path("token_file", `~/.config/${name}/google-push-token.json`),
      wakeFile: path("wake_file", `~/.cache/${name}/${stem}.jsonl`),
      stateFile: path("state_file", `~/.cache/${name}/${stem}-state.json`),
      wakeFileSetting: str("wake_file") || `~/.cache/${name}/${stem}.jsonl`,
      graceS: grace,
      problemAfterMs: num("problem_after_minutes", 5) * 60_000,
      staleMs: num("stale_minutes", 15) * 60_000,
      missing,
      bad,
    },
    raw, str, num, bad,
  };
}

/**
 * streams.gmail_push with its defaults. `missing` lists required keys that are absent; `bad`
 * lists values that cannot be used (the listener refuses to start on either). Pure.
 */
export function gmailSettings(cfg) {
  const { s, raw, num, bad } = commonSettings(cfg, "gmail_push", "gmail-push", ["account", "project", "topic", "subscription"]);
  let labels = ["INBOX"];
  if (raw.labels !== undefined) {
    if (Array.isArray(raw.labels) && raw.labels.length && raw.labels.every((l) => typeof l === "string" && l)) labels = raw.labels;
    else bad.push(`labels ${JSON.stringify(raw.labels)} is not a list of label ids`);
  }
  return { ...s, labels, renewMs: num("renew_hours", 24) * 3_600_000, renewBeforeMs: num("renew_before_hours", 24) * 3_600_000, bad };
}

/** streams.meet_push with its defaults, as gmailSettings. `enrich` is the raw setting; resolved by the reader. Pure. */
export function meetSettings(cfg) {
  const { s, raw, str, num, bad } = commonSettings(cfg, "meet_push", "meet-push", ["account", "user_id", "project", "topic", "subscription"]);
  const userId = str("user_id");
  if (userId && !/^[A-Za-z0-9_-]+$/.test(userId)) bad.push(`user_id ${JSON.stringify(userId)} is not a directory user id`);
  if (raw.enrich !== undefined && !str("enrich")) bad.push(`enrich ${JSON.stringify(raw.enrich)} is not a path`);
  return {
    ...s,
    userId,
    renewMs: num("renew_hours", 6) * 3_600_000,
    lookbackMs: num("lookback_minutes", 30) * 60_000,
    enrich: str("enrich"),
    cacheFile: join(dirname(s.stateFile), "meet-push-cache.json"),
    bad,
  };
}

const SPACE_NAME = /^spaces\/[A-Za-z0-9_-]+$/;
const CHAT_USER = /^users\/[A-Za-z0-9_-]+$/;

/**
 * streams.chat_push with its defaults, as gmailSettings. `spaces` is "all" (every space, group
 * chat and direct message the account is a member of, listed again every relist_minutes) or a
 * list of space names (`spaces/<id>`, or the bare id). `user_id` is the account's Chat user
 * (`users/<id>`, or the bare id): a message from it never wakes, a mention of it does. Pure.
 */
export function chatSettings(cfg) {
  const { s, raw, str, num, bad } = commonSettings(cfg, "chat_push", "chat-push", ["account", "user_id", "project", "topic", "subscription"]);
  let userId = str("user_id");
  if (userId && !userId.startsWith("users/")) userId = `users/${userId}`;
  if (userId && !CHAT_USER.test(userId)) bad.push(`user_id ${JSON.stringify(str("user_id"))} is not a Chat user id (users/<id>)`);
  if (userId === "users/me" || userId === "users/all" || userId === "users/app") bad.push(`user_id ${JSON.stringify(str("user_id"))} is an alias, not the account's id`);
  const spaceName = (v) => (typeof v === "string" && v.trim() ? (v.trim().startsWith("spaces/") ? v.trim() : `spaces/${v.trim()}`) : "");
  let spaces = null;
  const missing = [...s.missing];
  if (raw.spaces === undefined || raw.spaces === null || raw.spaces === "") missing.push("spaces");
  else if (raw.spaces === "all") spaces = "all";
  else if (Array.isArray(raw.spaces) && raw.spaces.length && raw.spaces.every((v) => SPACE_NAME.test(spaceName(v)))) spaces = [...new Set(raw.spaces.map(spaceName))];
  else bad.push(`spaces ${JSON.stringify(raw.spaces)} is neither "all" nor a list of space ids (spaces/<id>)`);
  let names = [];
  if (raw.mention_names !== undefined) {
    if (Array.isArray(raw.mention_names) && raw.mention_names.every((n) => typeof n === "string" && n.trim())) names = raw.mention_names.map((n) => n.trim());
    else bad.push(`mention_names ${JSON.stringify(raw.mention_names)} is not a list of names`);
  }
  let every = false;
  const w = raw.wake_on_every_message;
  if (w === true || w === false || w === undefined) every = w === true;
  else if (Array.isArray(w) && w.every((v) => SPACE_NAME.test(spaceName(v)))) every = w.map(spaceName);
  else bad.push(`wake_on_every_message ${JSON.stringify(w)} is neither true, false nor a list of space ids`);
  const bool = (k) => {
    if (raw[k] === undefined) return false;
    if (typeof raw[k] === "boolean") return raw[k];
    bad.push(`${k} ${JSON.stringify(raw[k])} is not true or false`);
    return false;
  };
  const maxSpaces = raw.max_spaces === undefined ? 100 : Number.isInteger(raw.max_spaces) && raw.max_spaces > 0 ? raw.max_spaces : (bad.push(`max_spaces ${JSON.stringify(raw.max_spaces)} is not a whole number above 0`), 100);
  const maxPolled = raw.max_polled === undefined ? 5 : Number.isInteger(raw.max_polled) && raw.max_polled >= 0 ? raw.max_polled : (bad.push(`max_polled ${JSON.stringify(raw.max_polled)} is not a whole number, 0 or more`), 5);
  const emoji = (k) => {
    if (raw[k] === undefined || raw[k] === null || raw[k] === "") return "";
    if (typeof raw[k] === "string" && raw[k].trim() && raw[k].trim().length <= 32 && !/[A-Za-z0-9_:\s]/.test(raw[k].trim())) return raw[k].trim();
    bad.push(`${k} ${JSON.stringify(raw[k])} is not a Unicode emoji (Chat takes the character itself, such as "\u{1F440}", not a name)`);
    return "";
  };
  const pollS = num("poll_seconds", 20);
  if (raw.poll_seconds !== undefined && pollS === 0) bad.push("poll_seconds 0 would poll without a pause");
  const receiptEmoji = emoji("receipt_emoji");
  const ackEmoji = emoji("ack_emoji");
  let reactTo = "all";
  if (raw.react_to === "addressed" || raw.react_to === "all") reactTo = raw.react_to;
  else if (raw.react_to !== undefined) bad.push(`react_to ${JSON.stringify(raw.react_to)} is neither "all" nor "addressed"`);
  return {
    ...s,
    missing,
    userId,
    spaces,
    mentionNames: names,
    mentionAll: bool("mention_all"),
    groupChatIsDm: bool("group_chat_is_dm"),
    includeEdits: bool("include_edits"),
    wakeOnEvery: every,
    maxSpaces,
    renewMs: num("renew_hours", 6) * 3_600_000,
    relistMs: num("relist_minutes", 2) * 60_000,
    newSpaceEvents: spaces === "all" && (raw.new_space_events === undefined ? true : bool("new_space_events")),
    pollMs: pollS * 1000,
    maxPolled,
    retryRefusedMs: num("retry_refused_minutes", 60) * 60_000,
    receiptEmoji,
    ackEmoji,
    reactions: !!(receiptEmoji || ackEmoji),
    reactTo,
    ackTimeoutMs: num("ack_timeout_minutes", 30) * 60_000,
    bad,
  };
}

const SETTINGS_OF = { gmail: gmailSettings, meet: meetSettings, chat: chatSettings };
const settingsFor = (source, cfg) => SETTINGS_OF[source](cfg);
/** The --source value for a set of sources: `both` for Gmail and Meet, else a comma list. */
const sourceArg = (list) => {
  const l = SOURCES.filter((x) => list.includes(x));
  return l.length === 2 && l.includes("gmail") && l.includes("meet") ? "both" : l.join(",");
};
/**
 * The sign-in command for a source: with every other enabled source that shares its token file,
 * since a grant replaces the file.
 */
function loginFix(source, cfg) {
  const file = settingsFor(source, cfg).tokenFile;
  const with_ = SOURCES.filter((x) => x === source || (() => { const o = settingsFor(x, cfg); return o.present && o.enabled && o.tokenFile === file; })());
  return `${GOOGLE_CMD} login --source ${sourceArg(with_)} --client <client.json>`;
}

// ------------------------------------------------------------------ private files

/** mkdir -p with 0700 for every directory it creates. */
function privateDir(dir) {
  const made = [];
  let d = dir;
  while (!existsSync(d)) { made.unshift(d); d = dirname(d); }
  for (const m of made) { mkdirSync(m, { mode: 0o700 }); chmodSync(m, 0o700); }
}

/** Write a file whole, 0600: a temporary file beside it, then a rename. Throws on failure. */
export function writePrivate(file, text) {
  privateDir(dirname(file));
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, text, { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, file);
}

/** Append one line, creating the file 0600. Throws on failure. */
export function appendPrivate(file, line) {
  privateDir(dirname(file));
  const fresh = !existsSync(file);
  appendFileSync(file, line, { mode: 0o600 });
  if (fresh) chmodSync(file, 0o600);
}

export function readState(file) {
  try { return JSON.parse(readFileSync(file, "utf8")); } catch { return null; }
}

// ------------------------------------------------------------------ errors and HTTP

/** kind: "sign-in" (the grant: run login) or "http" / "net" (anything else). */
export class GoogleError extends Error {
  constructor(kind, message, status = 0) { super(message); this.kind = kind; this.status = status; }
}
const signIn = (m) => new GoogleError("sign-in", m);

/** One JSON call. 401, and a 403 that names a scope, are sign-in; never a body in the message. */
export async function call(method, url, token, body, timeoutMs = 60_000) {
  let r;
  try {
    r = await fetch(url, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    throw new GoogleError("net", e && e.name === "TimeoutError" ? "timed out" : (e && e.cause && e.cause.code) || "network error");
  }
  const text = await r.text().catch(() => "");
  let j = {};
  try { j = text ? JSON.parse(text) : {}; } catch { j = {}; }
  const status = j && j.error && typeof j.error === "object" && typeof j.error.status === "string" ? ` ${j.error.status}` : "";
  // the error's reason codes (ErrorInfo.reason, such as TARGET_RESOURCE_ACCESS_DENIED): codes, never
  // the error's message, which can quote a resource
  const reasons = j && j.error && Array.isArray(j.error.details) ? j.error.details.map((d) => d && d.reason).filter((x) => typeof x === "string" && /^[A-Z0-9_]+$/.test(x)) : [];
  const why = reasons.length ? ` (${reasons.join(", ")})` : "";
  if (r.status === 401) throw signIn(`HTTP 401${status}: the grant was refused`);
  if (r.status === 403 && /scope/i.test(text)) throw signIn(`HTTP 403${status}: the grant lacks a scope`);
  if (!r.ok) { const e = new GoogleError("http", `HTTP ${r.status}${status}${why}`, r.status); e.reasons = reasons; throw e; }
  return j;
}

// ------------------------------------------------------------------ the credential

/** The token file, checked: present, 0600, JSON with a refresh token and every scope. */
export function readToken(file, scopes) {
  let st;
  try { st = statSync(file); } catch { throw signIn("no token file"); }
  if ((st.mode & 0o077) !== 0) throw signIn("the token file is readable by others");
  let t;
  try { t = JSON.parse(readFileSync(file, "utf8")); } catch { throw signIn("the token file is not JSON"); }
  if (!t || !t.refresh_token || !t.client_id) throw signIn("the token file has no refresh token or client id");
  const have = String(t.scope || "").split(/\s+/);
  const lack = scopes.filter((s) => !have.includes(s));
  if (lack.length) throw signIn(`the grant lacks ${lack.map(short).join(", ")}`);
  return t;
}

/** The scopes the token file holds, or [] when it cannot be read. Reads only. */
export function tokenScopes(file) {
  try { return String(JSON.parse(readFileSync(file, "utf8")).scope || "").split(/\s+/).filter(Boolean); } catch { return []; }
}

/**
 * A usable access token: the stored one while it has a minute left, else a refresh. With
 * `persist` the refreshed token is written back in place (0600); status and the Meet reader pass
 * false and keep it in memory. invalid_grant, and any 400/401 from the token endpoint, is sign-in.
 */
export async function accessToken(file, scopes, { persist = true } = {}) {
  const t = readToken(file, scopes);
  if (t.access_token && Number(t.expires_at) - 60_000 > Date.now()) return t.access_token;
  const form = new URLSearchParams({ client_id: t.client_id, refresh_token: t.refresh_token, grant_type: "refresh_token" });
  if (t.client_secret) form.set("client_secret", t.client_secret);
  let r;
  try {
    r = await fetch(endpoints().token, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: form, signal: AbortSignal.timeout(30_000) });
  } catch (e) { throw new GoogleError("net", `token refresh: ${(e && e.cause && e.cause.code) || "network error"}`); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    if (j.error === "invalid_grant" || j.error === "unauthorized_client" || j.error === "invalid_client" || r.status === 401) throw signIn(`token refresh refused: ${j.error || `HTTP ${r.status}`}`);
    throw new GoogleError("http", `token refresh: HTTP ${r.status}`, r.status);
  }
  if (!j.access_token) throw new GoogleError("http", "token refresh: no access token in the answer");
  const next = { ...t, access_token: j.access_token, expires_at: Date.now() + (Number(j.expires_in) || 3600) * 1000 };
  if (j.scope) next.scope = j.scope;
  if (j.refresh_token) next.refresh_token = j.refresh_token;
  const have = String(next.scope || "").split(/\s+/);
  const lack = scopes.filter((s) => !have.includes(s));
  if (lack.length) throw signIn(`the grant lacks ${lack.map(short).join(", ")}`);
  if (persist) writePrivate(file, JSON.stringify(next, null, 2) + "\n");
  return next.access_token;
}

// ------------------------------------------------------------------ Pub/Sub

export async function pull(token, subscription, { max = 50, immediate = false } = {}) {
  const j = await call("POST", `${endpoints().pubsub}/v1/${subscription}:pull`, token, { maxMessages: max, ...(immediate ? { returnImmediately: true } : {}) }, 120_000);
  return Array.isArray(j.receivedMessages) ? j.receivedMessages : [];
}
export const acknowledge = (token, subscription, ackIds) => call("POST", `${endpoints().pubsub}/v1/${subscription}:acknowledge`, token, { ackIds });
/** Hand messages straight back (deadline 0): they are redelivered at once. */
export const release = (token, subscription, ackIds) => call("POST", `${endpoints().pubsub}/v1/${subscription}:modifyAckDeadline`, token, { ackIds, ackDeadlineSeconds: 0 });

/** A Gmail notification's data: {emailAddress, historyId}, or null. */
export function decodeNotification(m) {
  try {
    const d = JSON.parse(Buffer.from(String(m && m.message && m.message.data), "base64").toString("utf8"));
    if (!d || typeof d.emailAddress !== "string" || !/^\d+$/.test(String(d.historyId))) return null;
    return { emailAddress: d.emailAddress, historyId: String(d.historyId) };
  } catch { return null; }
}

// ------------------------------------------------------------------ Gmail

const big = (v) => BigInt(String(v));
const maxBig = (a, b) => (a === null ? b : b === null ? a : a > b ? a : b);

export async function gmailWatch(token, s) {
  return call("POST", `${endpoints().gmail}/gmail/v1/users/me/watch`, token, { topicName: s.topic, labelIds: s.labels, labelFilterBehavior: "include" });
}

/** Whether a message with these labels counts: one of the watched labels, neither SENT nor DRAFT. Pure. */
export const counts = (labelIds, watched) => Array.isArray(labelIds) && labelIds.some((l) => watched.includes(l)) && !labelIds.includes("SENT") && !labelIds.includes("DRAFT");

/**
 * The mailbox history since `cursor`, paged: {count, lastId, historyId}. `count` is messages
 * newly added that count; `lastId` the newest history record that counted one (the line's key);
 * `historyId` the newest id seen (the next cursor). A record with no labels is looked up with
 * messages.get?format=minimal; a 404 there is a message gone since, skipped. A 404 on the list
 * itself is thrown with status 404 (the cursor is gone).
 */
export async function gmailHistory(token, cursor, watched) {
  const g = endpoints().gmail;
  let count = 0;
  let lastId = null;
  let hid = big(cursor);
  const seen = new Set();
  let page = "";
  do {
    const q = new URLSearchParams({ startHistoryId: String(cursor), historyTypes: "messageAdded", maxResults: "500" });
    if (page) q.set("pageToken", page);
    const j = await call("GET", `${g}/gmail/v1/users/me/history?${q}`, token);
    for (const rec of Array.isArray(j.history) ? j.history : []) {
      for (const added of Array.isArray(rec && rec.messagesAdded) ? rec.messagesAdded : []) {
        const m = added && added.message;
        if (!m || typeof m.id !== "string" || seen.has(m.id)) continue;
        seen.add(m.id);
        let labels = m.labelIds;
        if (!Array.isArray(labels)) {
          try {
            labels = (await call("GET", `${g}/gmail/v1/users/me/messages/${encodeURIComponent(m.id)}?format=minimal`, token)).labelIds;
          } catch (e) {
            if (e.status === 404) continue;
            throw e;
          }
        }
        if (counts(labels, watched)) { count++; if (rec.id !== undefined) lastId = maxBig(lastId, big(rec.id)); }
      }
      if (rec && rec.id !== undefined) hid = maxBig(hid, big(rec.id));
    }
    if (j.historyId !== undefined) hid = maxBig(hid, big(j.historyId));
    page = typeof j.nextPageToken === "string" ? j.nextPageToken : "";
  } while (page);
  return { count, lastId: lastId === null ? null : String(lastId), historyId: String(hid) };
}

// ------------------------------------------------------------------ Meet: the Workspace Events subscription

export const TRANSCRIPT_EVENT = "google.workspace.meet.transcript.v2.fileGenerated";
const LIFECYCLE = /^google\.workspace\.events\.subscription\.v1\.(expirationReminder|expired|suspended)$/;
const TRANSCRIPT_NAME = /^conferenceRecords\/[A-Za-z0-9_-]+\/transcripts\/[A-Za-z0-9_-]+$/;
export const meetTarget = (userId) => `//cloudidentity.googleapis.com/users/${userId}`;

/** A long-running operation's result: its `response`, polled while it is not done. */
async function operationResult(token, op) {
  const ev = endpoints().events;
  for (let i = 0; ; i++) {
    if (op && op.done) {
      if (op.error) throw new GoogleError("http", `operation failed: ${op.error.status || op.error.code || "error"}`);
      return op.response || {};
    }
    if (!op || typeof op.name !== "string" || !op.name.startsWith("operations/") || i >= 10) throw new GoogleError("http", "the operation did not finish; ensure again");
    await sleep(1000);
    op = await call("GET", `${ev}/v1/${op.name}`, token);
  }
}

/**
 * Find this bot's transcript subscription (by event type and target, then by our topic as its
 * endpoint) and create it (none), reactivate it (SUSPENDED) or extend it to the maximum lifetime
 * (ttl 0s). A subscription whose endpoint is another topic is never touched. Returns
 * {action, subscription: {name, state, expire_time}, others}.
 */
export async function meetEnsure(token, s) {
  return ensureUserSubscription(token, s.topic, meetTarget(s.userId), TRANSCRIPT_EVENT);
}

/**
 * One subscription for one event type on a user target, delivering to `topic`: found by event
 * type and target, then by endpoint; created, reactivated or extended as meetEnsure says. The Meet
 * transcript subscription and the Chat membership subscription both use it.
 */
async function ensureUserSubscription(token, topic, target, eventType) {
  const ev = endpoints().events;
  const s = { topic };
  const filter = `event_types:"${eventType}" AND target_resource="${target}"`;
  let found = null;
  let others = 0;
  let page = "";
  do {
    const q = new URLSearchParams({ filter });
    if (page) q.set("pageToken", page);
    const j = await call("GET", `${ev}/v1/subscriptions?${q}`, token);
    for (const sub of Array.isArray(j.subscriptions) ? j.subscriptions : []) {
      if (!sub || typeof sub.name !== "string") continue;
      if (sub.notificationEndpoint && sub.notificationEndpoint.pubsubTopic === s.topic) {
        if (!found || (found.state !== "ACTIVE" && sub.state === "ACTIVE")) found = sub;
      } else others++;
    }
    page = typeof j.nextPageToken === "string" ? j.nextPageToken : "";
  } while (page);
  let action, sub;
  if (!found) {
    action = "created";
    sub = await operationResult(token, await call("POST", `${ev}/v1/subscriptions`, token, {
      targetResource: target,
      eventTypes: [eventType],
      notificationEndpoint: { pubsubTopic: s.topic },
      payloadOptions: { includeResource: false },
    }));
  } else if (found.state === "SUSPENDED") {
    action = "reactivated";
    sub = await operationResult(token, await call("POST", `${ev}/v1/${found.name}:reactivate`, token, {}));
  } else {
    action = "extended";
    sub = await operationResult(token, await call("PATCH", `${ev}/v1/${found.name}?updateMask=ttl`, token, { ttl: "0s" }));
  }
  const name = typeof sub.name === "string" ? sub.name : found ? found.name : null;
  return { action, others, subscription: { name, state: sub.state || (found && found.state) || null, expire_time: sub.expireTime || (found && found.expireTime) || null } };
}

/**
 * One Pub/Sub message from the Workspace Events subscription, by its CloudEvents attributes:
 * {type: "transcript", transcript} | {type: "lifecycle", event, id, expire_time?, reason?} |
 * {type: "other", ceType}. Pure.
 */
export function decodeMeetEvent(m) {
  const msg = (m && m.message) || {};
  const a = msg.attributes || {};
  const type = String(a["ce-type"] || "");
  let d = {};
  try { d = JSON.parse(Buffer.from(String(msg.data || ""), "base64").toString("utf8")) || {}; } catch { d = {}; }
  if (type === TRANSCRIPT_EVENT) {
    let name = d.transcript && d.transcript.name;
    if (!TRANSCRIPT_NAME.test(String(name))) {
      const sm = /conferenceRecords\/[^/]+\/transcripts\/[^/]+$/.exec(String(a["ce-subject"] || ""));
      name = sm ? sm[0] : "";
    }
    return TRANSCRIPT_NAME.test(String(name)) ? { type: "transcript", transcript: name } : { type: "other", ceType: type };
  }
  const lm = LIFECYCLE.exec(type);
  if (lm) {
    const sub = (d && d.subscription) || {};
    const exp = sub.expireTime || sub.expire_time;
    const reason = sub.suspensionReason || sub.suspension_reason;
    return { type: "lifecycle", event: lm[1], id: String(a["ce-id"] || msg.messageId || ""), ...(typeof exp === "string" ? { expire_time: exp } : {}), ...(typeof reason === "string" ? { reason } : {}) };
  }
  return { type: "other", ceType: type };
}

// ------------------------------------------------------------------ Chat: one Workspace Events subscription per space

export const CHAT_CREATED = "google.workspace.chat.message.v1.created";
export const CHAT_UPDATED = "google.workspace.chat.message.v1.updated";
const CHAT_MESSAGE_EVENT = /^google\.workspace\.chat\.message\.v1\.(created|updated|batchCreated|batchUpdated)$/;
const MESSAGE_NAME = /^spaces\/[A-Za-z0-9_-]+\/messages\/[A-Za-z0-9_.-]+$/;
export const chatTarget = (space) => `//chat.googleapis.com/${space}`;
/** The membership event, on the account's user resource: the account became a member of a space. */
export const CHAT_MEMBERSHIP_CREATED = "google.workspace.chat.membership.v1.created";
const CHAT_MEMBERSHIP_EVENT = /^google\.workspace\.chat\.membership\.v1\.(created|batchCreated)$/;
const MEMBER_NAME = /^spaces\/[A-Za-z0-9_-]+\/members\/[A-Za-z0-9_-]+$/;
export const chatMembersTarget = (userId) => `//cloudidentity.googleapis.com/users/${String(userId).replace(/^users\//, "")}`;
/** The one subscription that hears the account join a space (a first direct message, or being added). */
export const chatMembersEnsure = (token, s) => ensureUserSubscription(token, s.topic, chatMembersTarget(s.userId), CHAT_MEMBERSHIP_CREATED);
/**
 * Whether a space's messages wake the bot without a mention: a direct message, a group chat under
 * group_chat_is_dm, or a space wake_on_every_message covers. A new such space wakes the bot at once
 * (its first message came before any subscription could). Pure.
 */
export const wakesUnmentioned = (type, space, s) => type === "DIRECT_MESSAGE" || (type === "GROUP_CHAT" && s.groupChatIsDm) || s.wakeOnEvery === true || (Array.isArray(s.wakeOnEvery) && s.wakeOnEvery.includes(space));
/** A refusal that polling stands in for: Google denies the subscription on this target (403), while the account can read the space. */
const refused = (e) => e && e.kind !== "sign-in" && e.status === 403;
const chatEventTypes = (s) => (s.includeEdits ? [CHAT_CREATED, CHAT_UPDATED] : [CHAT_CREATED]);
/**
 * The fields the listener asks for when it looks a message up (the `fields` system parameter):
 * who sent it and whom it mentions. The text only when mention_names are set, matched in memory.
 */
export const chatMessageFields = (s) => `name,sender(name,type),annotations(type,userMention),thread(name)${s.mentionNames.length ? ",text" : ""}`;

/**
 * The spaces to subscribe: {spaces: [{name, type}], over}. "all" lists every space the account
 * is a member of (spaces.list, paged); a list reads each space's type with spaces.get. A space
 * that cannot be read is returned with type null and an error, and is still subscribed (the
 * create then says whether the account can). `over` is how many were left past max_spaces.
 */
export async function chatSpaces(token, s, known = {}) {
  const c = endpoints().chat;
  const out = [];
  if (s.spaces === "all") {
    let page = "";
    do {
      const q = new URLSearchParams({ pageSize: "1000" });
      if (page) q.set("pageToken", page);
      const j = await call("GET", `${c}/v1/spaces?${q}`, token);
      for (const sp of Array.isArray(j.spaces) ? j.spaces : []) {
        if (sp && SPACE_NAME.test(String(sp.name))) out.push({ name: sp.name, type: typeof sp.spaceType === "string" ? sp.spaceType : null });
      }
      page = typeof j.nextPageToken === "string" ? j.nextPageToken : "";
    } while (page);
  } else {
    for (const name of s.spaces) {
      if (known[name] && known[name].type) { out.push({ name, type: known[name].type }); continue; }
      try {
        const sp = await call("GET", `${c}/v1/${name}`, token);
        out.push({ name, type: typeof sp.spaceType === "string" ? sp.spaceType : null });
      } catch (e) {
        if (e.kind === "sign-in") throw e;
        out.push({ name, type: null, error: e.message });
      }
    }
  }
  const over = Math.max(0, out.length - s.maxSpaces);
  return { spaces: out.slice(0, s.maxSpaces), over };
}

/**
 * Keep one subscription per space delivering to our topic. Lists the account's message
 * subscriptions once (by event type, paged) and, per space: none of ours → create (no resource
 * data, so the longest lifetime); SUSPENDED → reactivate; otherwise extend (ttl 0s, the
 * maximum), adding or dropping the edit event to match include_edits. A subscription delivering
 * to another topic is never touched; one of ours for a space no longer wanted is left to lapse.
 * One space's failure does not stop the others: returns {spaces: {<name>: {subscription|error}}, others}.
 */
export async function chatEnsure(token, s, spaces) {
  const ev = endpoints().events;
  const want = chatEventTypes(s);
  const ours = new Map();
  let others = 0;
  let page = "";
  do {
    const q = new URLSearchParams({ filter: `event_types:"${CHAT_CREATED}"`, pageSize: "100" });
    if (page) q.set("pageToken", page);
    const j = await call("GET", `${ev}/v1/subscriptions?${q}`, token);
    for (const sub of Array.isArray(j.subscriptions) ? j.subscriptions : []) {
      if (!sub || typeof sub.name !== "string" || typeof sub.targetResource !== "string") continue;
      if (!(sub.notificationEndpoint && sub.notificationEndpoint.pubsubTopic === s.topic)) { others++; continue; }
      const prev = ours.get(sub.targetResource);
      if (!prev || (prev.state !== "ACTIVE" && sub.state === "ACTIVE")) ours.set(sub.targetResource, sub);
    }
    page = typeof j.nextPageToken === "string" ? j.nextPageToken : "";
  } while (page);
  const result = {};
  for (const sp of spaces) {
    const target = chatTarget(sp.name);
    const found = ours.get(target);
    try {
      let action, sub;
      if (!found) {
        action = "created";
        sub = await operationResult(token, await call("POST", `${ev}/v1/subscriptions`, token, {
          targetResource: target,
          eventTypes: want,
          notificationEndpoint: { pubsubTopic: s.topic },
          payloadOptions: { includeResource: false },
        }));
      } else if (found.state === "SUSPENDED") {
        action = "reactivated";
        sub = await operationResult(token, await call("POST", `${ev}/v1/${found.name}:reactivate`, token, {}));
      } else {
        const have = Array.isArray(found.eventTypes) ? [...found.eventTypes].sort().join(",") : "";
        const types = have !== [...want].sort().join(",");
        action = "extended";
        sub = await operationResult(token, await call("PATCH", `${ev}/v1/${found.name}?updateMask=${types ? "ttl,eventTypes" : "ttl"}`, token, types ? { ttl: "0s", eventTypes: want } : { ttl: "0s" }));
      }
      result[sp.name] = { action, subscription: { name: typeof sub.name === "string" ? sub.name : found ? found.name : null, state: sub.state || (found && found.state) || null, expire_time: sub.expireTime || (found && found.expireTime) || null } };
    } catch (e) {
      if (e.kind === "sign-in") throw e;
      if (refused(e)) result[sp.name] = { action: "refused", error: e.message };
      else result[sp.name] = { action: "failed", error: e.message, subscription: found ? { name: found.name, state: found.state || null, expire_time: found.expireTime || null } : null };
    }
  }
  return { spaces: result, others };
}

/**
 * One Pub/Sub message from a Chat subscription, by its CloudEvents attributes:
 * {type: "messages", event: "created"|"updated", messages: [names], subscription} |
 * {type: "lifecycle", event, subscription, reason?} | {type: "other", ceType}. A message event
 * whose data names no message is {type: "undecodable"}. Pure.
 */
export function decodeChatEvent(m) {
  const msg = (m && m.message) || {};
  const a = msg.attributes || {};
  const type = String(a["ce-type"] || "");
  const source = String(a["ce-source"] || "");
  const subscription = (/subscriptions\/[A-Za-z0-9_-]+$/.exec(source) || [""])[0];
  let d = {};
  try { d = JSON.parse(Buffer.from(String(msg.data || ""), "base64").toString("utf8")) || {}; } catch { d = {}; }
  const cm = CHAT_MESSAGE_EVENT.exec(type);
  if (cm) {
    const list = Array.isArray(d.messages) ? d.messages.map((x) => x && (x.message || x)) : [d.message];
    const names = list.map((x) => x && x.name).filter((n) => MESSAGE_NAME.test(String(n)));
    if (!names.length) return { type: "undecodable", ceType: type };
    return { type: "messages", event: cm[1].replace(/^batch/, "").toLowerCase(), messages: names, id: String(a["ce-id"] || msg.messageId || ""), subscription };
  }
  const mm = CHAT_MEMBERSHIP_EVENT.exec(type);
  if (mm) {
    const list = Array.isArray(d.memberships) ? d.memberships.map((x) => x && (x.membership || x)) : [d.membership];
    const names = list.map((x) => x && x.name).filter((n) => MEMBER_NAME.test(String(n)));
    if (!names.length) return { type: "undecodable", ceType: type };
    return { type: "memberships", memberships: names, id: String(a["ce-id"] || msg.messageId || "") };
  }
  const lm = LIFECYCLE.exec(type);
  if (lm) {
    const sub = (d && d.subscription) || {};
    const reason = sub.suspensionReason || sub.suspension_reason;
    return { type: "lifecycle", event: lm[1], subscription: typeof sub.name === "string" ? sub.name : subscription, ...(typeof reason === "string" ? { reason } : {}) };
  }
  return { type: "other", ceType: type };
}

/** Whether `name` appears in `text` as a word, case-insensitively, with an optional leading @. Pure. */
const namedIn = (text, name) => new RegExp(`(^|[^\\p{L}\\p{N}_])@?${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}_])`, "iu").test(String(text || ""));

/**
 * Whether a looked-up message wakes the bot, and why: "dm" (a direct message, or a group chat
 * with group_chat_is_dm), "mention" (a USER_MENTION of user_id, of users/all with mention_all,
 * or a mention name in the text), "space" (wake_on_every_message), or null. The account's own
 * messages never wake. A message with no sender is "unchecked": the lookup did not say enough
 * to decide, and the listener wakes rather than drop it. Pure.
 */
export function chatWakeReason(m, spaceType, s) {
  if (!m || !m.sender || typeof m.sender.name !== "string") return "unchecked";
  if (m.sender.name === s.userId) return null;
  if (spaceType === "DIRECT_MESSAGE" || (spaceType === "GROUP_CHAT" && s.groupChatIsDm)) return "dm";
  for (const a of Array.isArray(m.annotations) ? m.annotations : []) {
    const u = a && a.type === "USER_MENTION" && a.userMention && a.userMention.user && a.userMention.user.name;
    if (u === s.userId || (u === "users/all" && s.mentionAll)) return "mention";
  }
  if (s.mentionNames.some((n) => namedIn(m.text, n))) return "mention";
  const space = String(m.name || "").split("/").slice(0, 2).join("/");
  if (s.wakeOnEvery === true || (Array.isArray(s.wakeOnEvery) && s.wakeOnEvery.includes(space))) return "space";
  return null;
}

// ------------------------------------------------------------------ the backstop
// The wake routine is the core's (`opsbot-core wake backstop`); this only runs it. The same block
// is in every kit listener (opsbot-slack, opsbot-whatsapp, this); keep them in step.

/**
 * One pending wake at a time. The first `add(key, reason)` runs `<core> wake backstop` detached;
 * events that arrive while it is pending join it. When it ends `woken by monitor` and events
 * joined, one more runs for the newest of them. Its notes and its line go to the journal.
 */
export function makeBackstop({ core, root, graceS, log, env = process.env }) {
  let pending = false;
  let joined = null;
  function start(ev) {
    pending = true;
    joined = null;
    const args = ["wake", "backstop", "--key", ev.key, "--at", new Date(ev.at).toISOString(), "--grace", String(graceS), "--reason", ev.reason];
    let out = "", err = "", ended = false;
    const end = (code, why) => {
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
      child = spawn(core, args, { cwd: root, env: { ...env, OPSBOT_ROOT: root }, detached: true, stdio: ["ignore", "pipe", "pipe"] });
    } catch (e) { end(null, e.code || e.message); return; }
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => {
      err += d;
      for (let i = err.indexOf("\n"); i >= 0; i = err.indexOf("\n")) {
        const l = err.slice(0, i).trim();
        err = err.slice(i + 1);
        if (l) log(l);
      }
    });
    child.on("error", (e) => end(null, e.code === "ENOENT" ? `${core} not found` : e.code || e.message));
    child.on("close", (code) => end(code));
  }
  return {
    add(key, reason) {
      const ev = { key, reason, at: Date.now() };
      if (pending) { joined = ev; return; }
      start(ev);
    },
  };
}

// ------------------------------------------------------------------ what both listeners share

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const logger = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

/**
 * The state file, the wake file and the problems, for one source. Problems by kind, raised once
 * in the wake file after problem_after_minutes (sign-in at once) as `<source>:problem:<kind>:<since>`,
 * kept with their detail in the state file (so a restart does not raise one again), cleared by
 * the next success. The write problem is held in memory only: a disk that refused a write is not
 * asked to hold it.
 */
/** Problems raised at once: a revoked grant, and an event in a shape the listener cannot read. */
const AT_ONCE = new Set(["sign-in", "payload"]);
function makeRecord({ source, s, log }) {
  const loaded = readState(s.stateFile);
  const state = loaded && typeof loaded === "object" ? loaded : {};
  if (!state.problems || typeof state.problems !== "object") state.problems = {};
  const memory = {};
  const rec = { state, memory, lastPullSaved: 0 };
  const wake = (line) => appendPrivate(s.wakeFile, JSON.stringify(line) + "\n");
  const store = (kind) => (kind === "write" ? memory : state.problems);
  rec.save = () => {
    try { writePrivate(s.stateFile, JSON.stringify(state, null, 2) + "\n"); rec.clear("write"); return true; }
    catch (e) { rec.fail("write", `state file: ${e.code || "error"}`); return false; }
  };
  /** `atOnce`: raise now, whatever the kind (a missing optional scope, reactions failing in a row). */
  rec.fail = (kind, detail, { atOnce = false } = {}) => {
    const now = Date.now();
    const box = store(kind);
    const p = box[kind] || (box[kind] = { since: iso(now), raised: false });
    p.detail = detail;
    p.last = iso(now);
    if (!p.raised && (atOnce || AT_ONCE.has(kind) || now - Date.parse(p.since) >= s.problemAfterMs)) {
      try {
        wake({ key: `${source}:problem:${kind}:${p.since}`, type: "problem", kind, recorded_at: iso(now) });
        p.raised = true;
        log("!", `problem raised: ${kind} since ${p.since}: ${detail}`);
      } catch (e) {
        log("!", `could not record the ${kind} problem: wake file: ${e.code || "error"}`);
        if (kind !== "write") rec.fail("write", `wake file: ${e.code || "error"}`);
      }
    } else log("!", `${kind}: ${detail}`);
    if (kind !== "write") rec.save();
  };
  rec.clear = (kind) => {
    const box = store(kind);
    if (!box[kind]) return;
    delete box[kind];
    log(`problem cleared: ${kind}`);
    if (kind !== "write") rec.save();
  };
  rec.wakeOrFail = (l) => { try { wake(l); return true; } catch (e) { rec.fail("write", `wake file: ${e.code || "error"}`); return false; } };
  try { appendPrivate(s.wakeFile, ""); } catch (e) { log("!", "cannot create the wake file:", e.code || "error"); }
  return rec;
}

/** Run `fn` as operation `kind`: its failure is that kind, or sign-in. */
const op = async (kind, fn) => {
  try { return await fn(); } catch (e) { e.op = e.kind === "sign-in" ? "sign-in" : kind; throw e; }
};

/** Refuse to start on a missing or bad setting; idle when not enabled. */
async function startGate(s, what) {
  if (!s.enabled) {
    logger(`streams.${s.stream}.enabled is not true: the ${what} listener does nothing`);
    await new Promise(() => {}); // idle, so the always-restarting unit does not loop
  }
  if (s.missing.length || s.bad.length) {
    for (const k of s.missing) console.error(`streams.${s.stream}.${k} is required and not set in opsbot.json; the listener does not start`);
    for (const b of s.bad) console.error(`streams.${s.stream}.${b}; the listener does not start`);
    process.exit(1);
  }
}

/**
 * The pull loop both listeners run: renew when due, pull, hand a batch to `handle`, back off on
 * failure (the failure is its operation's problem kind), sleep long on sign-in.
 */
async function pullLoop({ s, rec, token, due, renew, handle, signinFix, log }) {
  const BACKOFF = envMs("OPSBOT_GOOGLE_BACKOFF_MS", 5000);
  const SIGNIN_RETRY = envMs("OPSBOT_GOOGLE_SIGNIN_RETRY_MS", 1_800_000);
  let backoff = BACKOFF;
  for (;;) {
    try {
      if (due()) await renew();
      const t = await token("pull");
      const msgs = await op("pull", () => pull(t, s.subscription));
      rec.clear("pull"); rec.clear("sign-in");
      if (msgs.length) await handle(t, msgs);
      else {
        rec.state.last_pull = iso();
        if (Date.now() - rec.lastPullSaved >= Math.min(60_000, s.staleMs / 3)) { if (rec.save()) rec.lastPullSaved = Date.now(); }
      }
      if (rec.memory.write) { await sleep(backoff); backoff = Math.min(backoff * 2, BACKOFF * 60); }
      else backoff = BACKOFF;
    } catch (e) {
      const kind = e.op || (e.kind === "sign-in" ? "sign-in" : "pull");
      rec.fail(kind, e.message || String(e));
      if (kind === "sign-in") { log(`sign-in: retrying in ${Math.round(SIGNIN_RETRY / 60000)} min; fix: ${signinFix}`); await sleep(SIGNIN_RETRY); }
      else { await sleep(backoff); backoff = Math.min(backoff * 2, BACKOFF * 60); }
    }
  }
}

const coreOf = (root) => process.env.OPSBOT_CORE || join(root, ".agents/skills/opsbot-core/scripts/opsbot-core");

// ------------------------------------------------------------------ the Gmail listener

/**
 * The listener. Watch (at start, when due, or with no cursor); pull; per batch: read the history
 * since the cursor and count; write the wake line, then the state (temporary file, rename),
 * then acknowledge, then the backstop. Problems by kind, raised once after
 * problem_after_minutes (sign-in at once), kept in the state file, cleared by the next success.
 */
export async function runGmail({ cfg, root, log = logger }) {
  const s = gmailSettings(cfg);
  await startGate(s, "Gmail");
  const scopes = SCOPES.gmail;
  const backstop = makeBackstop({ core: coreOf(root), root, graceS: s.graceS, log });
  const account = s.account;
  const rec = makeRecord({ source: "gmail", s, log });
  const state = rec.state;
  log(`gmail push for ${cfg.name}: ${account} on ${s.subscription}, labels ${s.labels.join(",")}; wake file ${s.wakeFile}`);

  /** The access token, a refresh failing as sign-in or as the operation that needed it. */
  const token = (kind) => op(kind, () => accessToken(s.tokenFile, scopes));
  let baselineTried = false;

  const watchDue = () => {
    const w = state.watch;
    if (!w || !w.renewed_at || (state.cursor == null && !baselineTried)) return true;
    const now = Date.now();
    return now - Date.parse(w.renewed_at) >= s.renewMs || Date.parse(w.expiration) - now <= s.renewBeforeMs;
  };

  async function renewWatch() {
    baselineTried = true;
    const t = await token("watch");
    const j = await op("watch", () => gmailWatch(t, s));
    const exp = Number(j.expiration);
    state.watch = { expiration: Number.isFinite(exp) ? iso(exp) : null, renewed_at: iso() };
    const lines = [];
    if (state.cursor == null && /^\d+$/.test(String(j.historyId))) {
      lines.push({ key: `gmail:${account}:${j.historyId}`, type: "baseline", account, count: 0, recorded_at: iso() });
    }
    for (const l of lines) rec.wakeOrFail(l);
    if (lines.length) state.cursor = String(j.historyId);
    rec.save();
    rec.clear("watch"); rec.clear("sign-in");
    log(`watch renewed on ${s.topic}; expires ${state.watch.expiration || "unknown"}${lines.length ? `; baseline at ${state.cursor}` : ""}`);
  }

  async function handle(t, msgs) {
    const notes = msgs.map(decodeNotification);
    const mine = notes.filter((n) => n && n.emailAddress.toLowerCase() === account.toLowerCase());
    const ackIds = msgs.map((m) => m.ackId).filter(Boolean);
    const lines = [];
    let cursor = state.cursor;
    let resync = false;
    if (mine.length) {
      const newest = mine.reduce((a, n) => maxBig(a, big(n.historyId)), null);
      if (cursor == null) {
        cursor = String(newest);
        lines.push({ key: `gmail:${account}:${cursor}`, type: "baseline", account, count: 0, recorded_at: iso() });
      } else {
        try {
          const h = await op("history", () => gmailHistory(t, cursor, s.labels));
          rec.clear("history");
          if (h.count > 0) lines.push({ key: `gmail:${account}:${h.lastId || h.historyId}`, type: "inbox", account, count: h.count, recorded_at: iso() });
          cursor = String(maxBig(big(cursor), big(h.historyId)));
        } catch (e) {
          if (e.status !== 404) throw e;
          // Google no longer has the cursor: start again from the newest notification
          resync = true;
          cursor = String(newest);
          lines.push({ key: `gmail:${account}:${cursor}`, type: "resync", account, count: 0, recorded_at: iso() });
        }
      }
    }
    // recorded, then state, then acknowledged: a failure here acknowledges nothing (a redelivery
    // repeats a key already written, which the reader treats as one)
    for (const l of lines) if (!rec.wakeOrFail(l)) return;
    const before = { cursor: state.cursor, resync_at: state.resync_at };
    state.cursor = cursor;
    if (resync) state.resync_at = iso();
    state.last_pull = iso();
    if (!rec.save()) { state.cursor = before.cursor; state.resync_at = before.resync_at; return; }
    rec.lastPullSaved = Date.now();
    if (ackIds.length) await op("pull", () => acknowledge(t, s.subscription, ackIds));
    for (const l of lines) {
      log(`recorded ${l.type} ${l.key}${l.type === "inbox" ? ` (${l.count})` : ""}`);
      if (l.type === "inbox" || l.type === "resync") backstop.add(l.key, "gmail");
    }
    if (!lines.length && msgs.length) log(`${msgs.length} notification(s), nothing new in ${s.labels.join(",")}`);
  }

  await pullLoop({ s, rec, token, due: watchDue, renew: renewWatch, handle, signinFix: loginFix("gmail", cfg), log });
}

// ------------------------------------------------------------------ the Meet listener

/**
 * The listener. Ensure the Workspace Events subscription (at start, every renew_hours, and after
 * any lifecycle event); pull; per batch: one wake line per transcript or lifecycle event, then
 * the state, then acknowledge, then the backstop for a transcript. It never resolves a transcript:
 * the line carries its resource name only, and the reader resolves it.
 */
export async function runMeet({ cfg, root, log = logger }) {
  const s = meetSettings(cfg);
  await startGate(s, "Meet");
  const scopes = SCOPES.meet;
  const backstop = makeBackstop({ core: coreOf(root), root, graceS: s.graceS, log });
  const account = s.account;
  const rec = makeRecord({ source: "meet", s, log });
  const state = rec.state;
  log(`meet transcripts for ${cfg.name}: ${account} (${meetTarget(s.userId)}) to ${s.topic}, pulled from ${s.subscription}; wake file ${s.wakeFile}`);

  const token = (kind) => op(kind, () => accessToken(s.tokenFile, scopes));
  let ensureNow = true; // at start
  const due = () => {
    const sub = state.subscription;
    return ensureNow || !sub || !sub.renewed_at || Date.now() - Date.parse(sub.renewed_at) >= s.renewMs;
  };
  async function renew() {
    const t = await token("watch");
    const r = await op("watch", () => meetEnsure(t, s));
    state.subscription = { ...r.subscription, renewed_at: iso() };
    ensureNow = false;
    rec.save();
    rec.clear("watch"); rec.clear("sign-in");
    log(`subscription ${r.action}: ${r.subscription.name || "unnamed"} ${r.subscription.state || ""}; expires ${r.subscription.expire_time || "unknown"}${r.others ? ` (${r.others} other subscription(s) for this account, not ours, left alone)` : ""}`);
  }

  async function handle(t, msgs) {
    const ackIds = msgs.map((m) => m.ackId).filter(Boolean);
    const lines = [];
    for (const m of msgs) {
      const e = decodeMeetEvent(m);
      if (e.type === "transcript") lines.push({ key: `meet:transcript:${e.transcript}`, type: "transcript", account, transcript: e.transcript, recorded_at: iso() });
      else if (e.type === "lifecycle") {
        lines.push({ key: `meet:lifecycle:${e.event}:${e.id}`, type: "lifecycle", event: e.event, ...(e.expire_time ? { expire_time: e.expire_time } : {}), recorded_at: iso() });
        if (e.reason) log(`subscription ${e.event}: ${e.reason}`);
      } else log(`an event of another type (${e.ceType || "none"}), acknowledged and not recorded`);
    }
    for (const l of lines) if (!rec.wakeOrFail(l)) return;
    state.last_pull = iso();
    if (!rec.save()) return;
    rec.lastPullSaved = Date.now();
    if (ackIds.length) await op("pull", () => acknowledge(t, s.subscription, ackIds));
    for (const l of lines) {
      log(`recorded ${l.type} ${l.key}`);
      if (l.type === "transcript") backstop.add(l.key, "meet");
      if (l.type === "lifecycle") ensureNow = true;
    }
  }

  await pullLoop({ s, rec, token, due, renew, handle, signinFix: loginFix("meet", cfg), log });
}

// ------------------------------------------------------------------ the Chat listener

/**
 * Bring state.spaces in line with a listing and an ensure: each wanted space keeps its type and
 * its subscription, or is polled (Google refused its subscription), or keeps the error that kept
 * it from either. Spaces no longer wanted are dropped. At most max_polled spaces are polled, the
 * longest-polled first; one past the cap is an error. Returns the spaces that failed.
 */
function recordChatSpaces(state, listed, ensured, s, now = iso()) {
  const prev = state.spaces && typeof state.spaces === "object" ? state.spaces : {};
  const next = {};
  for (const sp of listed) {
    const old = prev[sp.name] || {};
    const r = ensured[sp.name];
    const entry = { type: sp.type || old.type || null };
    if (r && r.action === "refused") {
      entry.polled = old.polled ? { ...old.polled, reason: r.error, retried_at: now } : { since: now, reason: r.error, retried_at: now };
    } else if (r) {
      if (r.subscription) entry.subscription = { ...r.subscription, ...(r.action !== "failed" ? { renewed_at: now } : { renewed_at: old.subscription && old.subscription.renewed_at }) };
      if (r.error) entry.error = r.error;
    } else {
      if (old.subscription) entry.subscription = old.subscription;
      if (old.error) entry.error = old.error;
      if (old.polled) entry.polled = old.polled;
    }
    next[sp.name] = entry;
  }
  const polled = Object.entries(next).filter(([, e]) => e.polled).sort((x, y) => String(x[1].polled.since).localeCompare(String(y[1].polled.since)));
  for (const [, e] of polled.slice(s.maxPolled)) {
    e.error = `Google refused its subscription (${e.polled.reason}), and it is past max_polled (${s.maxPolled}): neither pushed nor polled`;
    delete e.polled;
  }
  state.spaces = next;
  return Object.entries(next).filter(([, e]) => e.error).map(([name, e]) => [name, e.error]);
}

const chatSubOk = (sub, now = Date.now()) => !!(sub && sub.name && (!sub.state || sub.state === "ACTIVE") && Date.parse(sub.expire_time) > now);

/** The reasons that address the bot, pushed or polled: the only ones that react under react_to "addressed". */
const ADDRESSED = new Set(["dm", "mention", "dm-polled", "mention-polled"]);
/**
 * Whether a wake line carries a receipt and an ack: reactions follow hearing. With react_to "all"
 * (the default), every line for a message that woke the bot does, whatever its reason (dm,
 * mention, space, their polled forms, unchecked); with "addressed", only a dm or a mention. A
 * line that names no message (new-space, an event that named none) has nothing to react to, and
 * the account's own messages never wake. Pure.
 */
export const chatReacts = (l, s) => !!(l && l.type === "message" && typeof l.message === "string" && l.message && (s.reactTo !== "addressed" || ADDRESSED.has(l.reason)));
/** The fields a poll asks for: who sent each message and when; the mentions too where a mention is needed. Never the text. */
export const chatPollFields = (type) => `messages(name,createTime,sender(name,type)${type === "DIRECT_MESSAGE" ? "" : ",annotations(type,userMention)"}),nextPageToken`;

/**
 * The reactions, when receipt_emoji or ack_emoji is set: one spaces.messages.reactions.create
 * each, with the Unicode emoji. Never awaited by the wake. A grant without
 * chat.messages.reactions.create is the `reaction` problem at once (no call is made); a failure
 * is logged with the message's name and the status only, and three in a row raise the problem.
 * A 409 (already there) is a success.
 *
 * Chat allows 5 reaction creates a second per space and 600 a minute per project
 * (developers.google.com/workspace/chat/limits). So reactions queue, one space at a time, at
 * least OPSBOT_GOOGLE_REACTION_GAP_MS (200) apart in a space and half that apart overall: a burst
 * of messages is woken for at once and its reactions follow at that pace, never dropped. A 429 is
 * waited out twice (1 s, then 2 s, as Google's backoff asks), then counts as a failure.
 */
function makeReactor({ s, rec, log, fix }) {
  let inRow = 0;
  const GAP = envMs("OPSBOT_GOOGLE_REACTION_GAP_MS", 200);
  const RATE_WAIT = envMs("OPSBOT_GOOGLE_RATE_WAIT_MS", 1000);
  const lanes = new Map(); // space -> {tail, last}: one queue per space (spaces are bounded by max_spaces)
  let lastAny = 0;
  const pace = async (space) => {
    const lane = lanes.get(space) || { tail: Promise.resolve(), last: 0 };
    lanes.set(space, lane);
    let release;
    const prev = lane.tail;
    lane.tail = new Promise((r) => (release = r));
    await prev;
    for (;;) {
      const wait = Math.max(lane.last + GAP - Date.now(), lastAny + GAP / 2 - Date.now());
      if (wait <= 0) break;
      await sleep(wait);
    }
    lane.last = lastAny = Date.now();
    return release;
  };
  return async function react(message, emoji, what) {
    if (!tokenScopes(s.tokenFile).includes(CHAT_REACTIONS_SCOPE)) {
      rec.fail("reaction", `the grant lacks ${short(CHAT_REACTIONS_SCOPE)}, so no reaction lands (${fix})`, { atOnce: true });
      return false;
    }
    const space = message.split("/").slice(0, 2).join("/");
    try {
      const t = await accessToken(s.tokenFile, SCOPES.chat);
      for (let tries = 0; ; tries++) {
        const done = await pace(space);
        try { await call("POST", `${endpoints().chat}/v1/${message}/reactions`, t, { emoji: { unicode: emoji } }, 30_000); break; }
        catch (e) { if (e.status !== 429 || tries >= 2) throw e; }
        finally { done(); }
        log(`${what} reaction on ${message}: rate-limited (HTTP 429), waiting`);
        await sleep(RATE_WAIT * 2 ** tries);
      }
    } catch (e) {
      if (e.status !== 409) {
        inRow++;
        log("!", `${what} reaction on ${message} failed: ${e.message}`);
        if (inRow >= 3) rec.fail("reaction", `${inRow} reactions failed in a row; the last: ${e.message}${e.kind === "sign-in" ? ` (${fix})` : ""}`, { atOnce: true });
        return false;
      }
    }
    inRow = 0;
    rec.clear("reaction");
    return true;
  };
}

/** The core's `log seen <key>`: exit 0 seen; anything else, an error included, is not yet. */
const isSeen = (core, root, key) => new Promise((done) => {
  try {
    const child = spawn(core, ["log", "seen", key], { cwd: root, env: { ...process.env, OPSBOT_ROOT: root }, stdio: "ignore" });
    const timer = setTimeout(() => { try { child.kill("SIGKILL"); } catch {} }, 60_000);
    child.on("error", () => { clearTimeout(timer); done(false); });
    child.on("close", (code) => { clearTimeout(timer); done(code === 0); });
  } catch { done(false); }
});

/**
 * The listener. Lists the spaces (at start, every relist_minutes) and ensures one Workspace
 * Events subscription per space: new spaces and ones without a healthy subscription at each
 * listing, every space every renew_hours, and again after a lifecycle event. A space whose
 * subscription Google refuses (403) is polled every poll_seconds instead, and its subscription
 * retried every retry_refused_minutes. With spaces "all" and new_space_events, one more
 * subscription, on the account's user resource, hears it join a space. Pulls; per message event
 * looks the message up (sender, mentions; the text only with mention_names, in memory) and writes
 * one line when it is for the bot: {key: "gchat:<message name>", type: "message", reason,
 * account, space, message, recorded_at}. Never a sender, a word of the text or a name. Then the
 * state, then the acknowledgement, then the backstop, then (when set) the receipt reaction.
 */
export async function runChat({ cfg, root, log = logger }) {
  const s = chatSettings(cfg);
  await startGate(s, "Chat");
  const scopes = SCOPES.chat;
  const core = coreOf(root);
  const backstop = makeBackstop({ core, root, graceS: s.graceS, log });
  const account = s.account;
  const rec = makeRecord({ source: "chat", s, log });
  const state = rec.state;
  const fix = loginFix("chat", cfg);
  const react = makeReactor({ s, rec, log, fix });
  log(`chat push for ${cfg.name}: ${account} (${s.userId}) in ${s.spaces === "all" ? "every space it is a member of" : `${s.spaces.length} space(s)`} to ${s.topic}, pulled from ${s.subscription}; wake file ${s.wakeFile}${s.newSpaceEvents ? "; new spaces heard as they are joined" : ""}${s.reactions ? `; reactions: receipt ${s.receiptEmoji || "off"}, ack ${s.ackEmoji || "off"}, on ${s.reactTo === "addressed" ? "a DM or a mention" : "every message that wakes it"}` : ""}`);
  if (s.reactions && !tokenScopes(s.tokenFile).includes(CHAT_REACTIONS_SCOPE)) rec.fail("reaction", `receipt_emoji or ack_emoji is set, but the grant lacks ${short(CHAT_REACTIONS_SCOPE)}, so no reaction lands (${fix})`, { atOnce: true });

  const token = (kind) => op(kind, () => accessToken(s.tokenFile, scopes));
  let ensureNow = true; // at start: every space
  let renewAll = true;
  const due = () => {
    const now = Date.now();
    if (ensureNow || !state.renewed_at || !state.listed_at) return true;
    if (now - Date.parse(state.renewed_at) >= s.renewMs) { renewAll = true; return true; }
    return now - Date.parse(state.listed_at) >= s.relistMs;
  };
  const retryDue = (e) => Date.now() - Date.parse(e.polled.retried_at || e.polled.since) >= s.retryRefusedMs;

  /** One line for a space that is new to the bot, so the message that opened it is read now. */
  const newSpaceLine = (space) => ({ key: `gchat:new-space:${space}`, type: "space", reason: "new-space", account, space, recorded_at: iso() });

  /** The membership subscription: kept beside the spaces; its own failures are the `members` problem. */
  async function ensureMembers(t) {
    if (!s.newSpaceEvents) { delete state.members; return; }
    if (!tokenScopes(s.tokenFile).includes(CHAT_MEMBERSHIPS_SCOPE)) {
      const detail = `the grant lacks ${short(CHAT_MEMBERSHIPS_SCOPE)}, so a new space is heard only at the next listing (${fix})`;
      state.members = { error: detail };
      rec.fail("members", detail, { atOnce: true });
      return;
    }
    try {
      const r = await chatMembersEnsure(t, s);
      state.members = { ...r.subscription, renewed_at: iso() };
      rec.clear("members");
      if (r.action !== "extended") log(`new-space subscription ${r.action}: ${r.subscription.name || "unnamed"} ${r.subscription.state || ""}`);
    } catch (e) {
      if (e.kind === "sign-in") throw e;
      state.members = { ...(state.members && state.members.name ? state.members : {}), error: e.message };
      rec.fail("members", `the new-space subscription on ${chatMembersTarget(s.userId)}: ${e.message}`);
    }
  }

  async function renew() {
    const t = await token("spaces");
    const before = state.listed_at && state.spaces && typeof state.spaces === "object" ? new Set(Object.keys(state.spaces)) : null;
    const listing = await op("spaces", () => chatSpaces(t, s, state.spaces || {}));
    state.listed_at = iso();
    state.over = listing.over;
    if (listing.over) rec.fail("spaces", `${listing.over} space(s) past max_spaces (${s.maxSpaces}) have no subscription`);
    else rec.clear("spaces");
    const known = state.spaces || {};
    const todo = listing.spaces.filter((sp) => {
      const e = known[sp.name];
      if (!e) return true;
      if (e.polled) return retryDue(e); // retried slowly, never at every listing
      return renewAll || e.error || !chatSubOk(e.subscription);
    });
    let ensured = { spaces: {}, others: 0 };
    if (todo.length) ensured = await op("watch", () => chatEnsure(t, s, todo));
    const failed = recordChatSpaces(state, listing.spaces, ensured.spaces, s);
    if (renewAll || !state.members || state.members.error || !chatSubOk(state.members)) await ensureMembers(t);
    if (renewAll) state.renewed_at = iso();
    ensureNow = false;
    renewAll = false;
    // the floor: a direct message opened since the last listing wakes the bot once, since the
    // message that opened it came before its subscription and will never be pushed
    const lines = [];
    if (before && s.spaces === "all") for (const sp of listing.spaces) if (!before.has(sp.name) && wakesUnmentioned(sp.type, sp.name, s)) lines.push(newSpaceLine(sp.name));
    for (const l of lines) rec.wakeOrFail(l);
    rec.save();
    if (failed.length) rec.fail("watch", `${failed.length} space(s) neither pushed nor polled; the first, ${failed[0][0]}: ${failed[0][1]}`);
    else rec.clear("watch");
    rec.clear("sign-in");
    const counts = {};
    for (const r of Object.values(ensured.spaces)) counts[r.action === "refused" ? "polled" : r.action] = (counts[r.action === "refused" ? "polled" : r.action] || 0) + 1;
    for (const [name, r] of Object.entries(ensured.spaces)) if (r.action === "refused" && !(known[name] && known[name].polled)) log(`${name}: Google refused its subscription (${r.error}); polled every ${s.pollMs / 1000} s, retried every ${s.retryRefusedMs / 60000} min`);
    log(`spaces: ${listing.spaces.length} listed; ${Object.entries(counts).map(([a, n]) => `${n} ${a}`).join(", ") || "none to ensure"}${ensured.others ? ` (${ensured.others} other subscription(s), not ours, left alone)` : ""}`);
    for (const l of lines) { log(`recorded new-space ${l.key} (listing)`); backstop.add(l.key, "chat"); }
  }

  /** A space's type: from the listing, else read once (chat.spaces.readonly) and kept. */
  async function spaceType(t, space) {
    const e = state.spaces[space];
    if (e.type) return e.type;
    const sp = await op("lookup", () => call("GET", `${endpoints().chat}/v1/${space}`, t));
    e.type = typeof sp.spaceType === "string" ? sp.spaceType : null;
    return e.type;
  }

  /**
   * The account joined a space (the membership event): read its type, subscribe it now (or poll
   * it, when refused), and wake: the message that opened a direct message came before any
   * subscription. A failure to subscribe still wakes, and is kept on the space.
   */
  async function joined(t, space) {
    let type = null;
    try { const sp = await call("GET", `${endpoints().chat}/v1/${space}`, t); type = typeof sp.spaceType === "string" ? sp.spaceType : null; }
    catch (e) { if (e.kind === "sign-in") throw e; log("!", `new space ${space}: its type could not be read: ${e.message}`); }
    let r;
    try { r = (await chatEnsure(t, s, [{ name: space, type }])).spaces[space]; }
    catch (e) { if (e.kind === "sign-in") throw e; r = { action: "failed", error: e.message }; }
    const listed = [...Object.entries(state.spaces || {}).map(([name, e]) => ({ name, type: e.type })), { name: space, type }];
    const failed = recordChatSpaces(state, listed, { [space]: r }, s);
    if (failed.some(([n]) => n === space)) rec.fail("watch", `${space}: ${r.error}`);
    log(`new space ${space} (${type || "type unknown"}): subscription ${r.action === "refused" ? `refused (${r.error}); polled` : r.action}`);
  }

  async function handle(t, msgs) {
    const ackIds = msgs.map((m) => m.ackId).filter(Boolean);
    const lines = [];
    let quiet = 0;
    for (const m of msgs) {
      const e = decodeChatEvent(m);
      if (e.type === "messages") {
        rec.clear("payload");
        for (const name of e.messages) {
          const space = name.split("/").slice(0, 2).join("/");
          if (!state.spaces || !state.spaces[space]) { quiet++; continue; } // a space no longer wanted, its subscription lapsing
          const type = await spaceType(t, space);
          let msg;
          try {
            msg = await op("lookup", () => call("GET", `${endpoints().chat}/v1/${name}?fields=${encodeURIComponent(chatMessageFields(s))}`, t));
          } catch (err) {
            if (err.status === 404 || err.status === 403) { log(`a message gone or no longer readable (HTTP ${err.status}), skipped`); continue; }
            throw err;
          }
          const reason = chatWakeReason(msg, type, s);
          if (!reason) { quiet++; continue; }
          if (reason === "unchecked") log("! a message whose lookup named no sender: woken for, unchecked");
          const key = e.event === "updated" ? `gchat:${name}:edit:${e.id}` : `gchat:${name}`;
          lines.push({ key, type: "message", reason, account, space, message: name, recorded_at: iso() });
        }
      } else if (e.type === "memberships") {
        rec.clear("payload");
        for (const name of e.memberships) {
          const [, sid, , member] = name.split("/");
          const space = `spaces/${sid}`;
          if (`users/${member}` !== s.userId) { log("a membership event about another member, not recorded"); continue; }
          if (s.spaces !== "all" || (state.spaces && state.spaces[space])) continue; // not wanted, or already known
          await joined(t, space);
          lines.push(newSpaceLine(space));
        }
      } else if (e.type === "undecodable") {
        // the event did not name its message: wake rather than drop it, and say so
        lines.push({ key: `gchat:unchecked:${String(m.message && m.message.messageId || m.ackId)}`, type: "message", reason: "unchecked", account, recorded_at: iso() });
        rec.fail("payload", `a ${e.ceType} event named no ${/membership/.test(e.ceType) ? "membership" : "message"}`);
      } else if (e.type === "lifecycle") {
        for (const [, entry] of Object.entries(state.spaces || {})) {
          if (entry.subscription && entry.subscription.name === e.subscription) entry.subscription.state = e.event === "expired" ? "EXPIRED" : e.event === "suspended" ? "SUSPENDED" : entry.subscription.state;
        }
        if (state.members && state.members.name === e.subscription && e.event !== "expirationReminder") state.members.state = e.event === "expired" ? "EXPIRED" : "SUSPENDED";
        log(`subscription ${e.subscription || "unnamed"} ${e.event}${e.reason ? `: ${e.reason}` : ""}`);
        ensureNow = true; // a reminder, a suspension or an expiry: ensure every space again
        renewAll = true;
      } else log(`an event of another type (${e.ceType || "none"}), acknowledged and not recorded`);
    }
    for (const l of lines) if (!rec.wakeOrFail(l)) return;
    state.last_pull = iso();
    if (!rec.save()) return;
    rec.lastPullSaved = Date.now();
    if (ackIds.length) await op("pull", () => acknowledge(t, s.subscription, ackIds));
    rec.clear("lookup");
    for (const l of lines) { log(`recorded ${l.reason} ${l.key}`); backstop.add(l.key, "chat"); }
    afterWake(lines);
    if (quiet) log(`${quiet} message(s) not for the bot`);
  }

  /** After a wake is recorded, for each line that reacts (chatReacts): the receipt now (never awaited, paced per space), and the ack queued until the key is seen. */
  function afterWake(lines) {
    let queued = false;
    for (const l of lines) {
      if (!chatReacts(l, s)) continue;
      if (s.receiptEmoji) react(l.message, s.receiptEmoji, "receipt").catch(() => {});
      if (s.ackEmoji) {
        if (!state.acks || typeof state.acks !== "object") state.acks = {};
        if (!state.acks[l.key]) { state.acks[l.key] = { message: l.message, until: iso(Date.now() + s.ackTimeoutMs) }; queued = true; }
      }
    }
    if (queued) rec.save();
  }

  // ---- the ack: once the core says the line's key is seen (16-chat-push hands it to the check
  // that runs the bot's reader), react ack_emoji, once. The queue is in the state file, so a
  // restart keeps it.
  const ACK_TICK = envMs("OPSBOT_GOOGLE_ACK_TICK_MS", 2000);
  async function ackLoop() {
    for (;;) {
      await sleep(ACK_TICK);
      for (const [key, a] of Object.entries(state.acks || {})) {
        if (!a || Date.parse(a.until) < Date.now()) { delete state.acks[key]; rec.save(); log("!", "never seen within the timeout:", key); continue; }
        if (!(await isSeen(core, root, key))) continue;
        delete state.acks[key]; // once: taken off before the call, so a failed reaction is not retried
        rec.save();
        await react(a.message, s.ackEmoji, "ack");
        log("read:", key);
      }
    }
  }

  // ---- the poll, for spaces whose subscription Google refused: messages newer than the last
  // seen, with their sender (and mentions outside a DM), never their text
  async function pollOnce() {
    const polled = Object.entries(state.spaces || {}).filter(([, e]) => e && e.polled);
    if (!polled.length) return;
    let t;
    try { t = await accessToken(s.tokenFile, scopes); } catch (e) { if (e.kind !== "sign-in") rec.fail("poll", `token: ${e.message}`); return; }
    const lines = [];
    let bad = null;
    for (const [space, e] of polled) {
      const p = e.polled;
      const cursor = p.cursor || p.since;
      const q = new URLSearchParams({ pageSize: "25", filter: `createTime > "${cursor}"`, fields: chatPollFields(e.type) });
      let j;
      try { j = await call("GET", `${endpoints().chat}/v1/${space}/messages?${q}`, t, undefined, 30_000); }
      catch (err) { bad = `${space}: ${err.message}`; continue; }
      let newest = cursor;
      for (const m of Array.isArray(j.messages) ? j.messages : []) {
        if (!m || typeof m.name !== "string" || !MESSAGE_NAME.test(m.name)) continue;
        if (typeof m.createTime === "string" && m.createTime > newest) newest = m.createTime;
        const reason = chatWakeReason(m, e.type, { ...s, mentionNames: [] });
        if (!reason) continue;
        lines.push({ key: `gchat:${m.name}`, type: "message", reason: reason === "unchecked" ? "unchecked" : `${reason}-polled`, account, space, message: m.name, recorded_at: iso() });
      }
      p.cursor = newest;
      p.last_poll = iso();
    }
    for (const l of lines) if (!rec.wakeOrFail(l)) return;
    if (!rec.save()) return;
    if (bad) rec.fail("poll", bad); else rec.clear("poll");
    for (const l of lines) { log(`recorded ${l.reason} ${l.key}`); backstop.add(l.key, "chat"); }
    afterWake(lines);
  }
  async function pollLoop() {
    for (;;) {
      await sleep(s.pollMs);
      try { await pollOnce(); } catch (e) { rec.fail("poll", e.message || String(e)); }
    }
  }

  if (s.ackEmoji) ackLoop().catch((e) => log("!", "the ack loop stopped:", e.message || String(e)));
  pollLoop().catch((e) => log("!", "the poll loop stopped:", e.message || String(e)));
  await pullLoop({ s, rec, token, due, renew, handle, signinFix: fix, log });
}

/**
 * heartbeat.d/16-chat-push's items, when ack_emoji is set: one `report: false` item per wake line
 * that reacts (chatReacts: with react_to "all", every message line, `space` and `unchecked` too;
 * with "addressed", a dm or a mention) since OPSBOT_SINCE, keyed as the line. The check records the key as seen when
 * it ends, after every input in it ran, the bot's chat reader among them (a fast check runs the
 * inputs the wake file's entry names, a full check runs them all); the listener reacts ack_emoji
 * once `opsbot-core log seen` says so. None under a peek, and none when the entry names no reader
 * (the ack would then mean nothing was read). Reads only. Returns {items, why}.
 */
export function chatAckItems(cfg, env = process.env) {
  const s = chatSettings(cfg);
  if (!s.enabled || !s.ackEmoji || env.OPSBOT_PEEK === "1") return { items: [], why: [] };
  const entry = (cfg.wake && Array.isArray(cfg.wake.files) ? cfg.wake.files : []).find((e) => e && typeof e === "object" && typeof e.file === "string" && home(e.file) === s.wakeFile);
  const inputs = entry && Array.isArray(entry.inputs) ? entry.inputs : [];
  if (!inputs.some((i) => i !== "16-chat-push")) return { items: [], why: [`ack_emoji is set, but wake.files names no chat reader beside 16-chat-push for ${s.wakeFileSetting}: no ack is given, since nothing would have read the message`] };
  let text = "";
  try { text = readFileSync(s.wakeFile, "utf8"); } catch { return { items: [], why: [] }; }
  const since = Date.parse(env.OPSBOT_SINCE || "");
  const items = [];
  const keys = new Set();
  for (const raw of text.split("\n")) {
    let l;
    try { l = raw ? JSON.parse(raw) : null; } catch { continue; }
    if (!chatReacts(l, s) || typeof l.key !== "string" || keys.has(l.key)) continue;
    if (Number.isFinite(since) && !(Date.parse(l.recorded_at) >= since)) continue;
    keys.add(l.key);
    items.push({ key: l.key, at: l.recorded_at, report: false });
  }
  return { items, why: [] };
}

// ------------------------------------------------------------------ the heartbeats

/**
 * heartbeat.d/15-gmail-push: no items. Reasons it fails (exit 1), from the state file alone:
 * no state; a problem stands; no watch, or a lapsed one; no pull within stale_minutes; a resync
 * since the watermark. Reads only, so it is the same under OPSBOT_PEEK=1.
 */
export function gmailHealth(cfg, env = process.env, now = Date.now()) {
  const s = gmailSettings(cfg);
  if (!s.enabled) return [];
  const why = [];
  if (s.missing.length) why.push(`streams.gmail_push is missing ${s.missing.join(", ")}`);
  const st = readState(s.stateFile);
  if (!st) return [...why, `no state at ${s.stateFile}: the Gmail listener has not run (${CORE_CMD} infra install; journalctl --user -u opsbot-${s.name}-monitor-30-gmail-push)`];
  for (const [kind, p] of Object.entries(st.problems || {})) if (p && p.raised) why.push(`the ${kind} problem stands since ${p.since}: ${p.detail || "no detail"}${kind === "sign-in" ? ` (${loginFix("gmail", cfg)})` : ""}`);
  const exp = st.watch && Date.parse(st.watch.expiration);
  if (!st.watch) why.push(`no Gmail watch on record (${GOOGLE_CMD} ensure)`);
  else if (!Number.isFinite(exp) || exp <= now) why.push(`the Gmail watch lapsed at ${st.watch.expiration || "an unknown time"} (${GOOGLE_CMD} ensure)`);
  const last = st.last_pull && Date.parse(st.last_pull);
  if (!last) why.push("no pull on record");
  else if (now - last > s.staleMs) why.push(`no pull since ${st.last_pull}, more than ${s.staleMs / 60000} min`);
  const mark = Date.parse(env.OPSBOT_WATERMARK || env.OPSBOT_SINCE || "");
  if (st.resync_at && (!Number.isFinite(mark) || Date.parse(st.resync_at) > mark)) why.push(`the history cursor was lost and resynchronized at ${st.resync_at}: read the mailbox back further than usual`);
  return why;
}

/** The Meet push's health, as gmailHealth: from the state file alone. */
export function meetHealth(cfg, now = Date.now()) {
  const s = meetSettings(cfg);
  if (!s.enabled) return [];
  const why = [];
  if (s.missing.length) why.push(`streams.meet_push is missing ${s.missing.join(", ")}`);
  const st = readState(s.stateFile);
  if (!st) return [...why, `no state at ${s.stateFile}: the Meet listener has not run (${CORE_CMD} infra install; journalctl --user -u opsbot-${s.name}-monitor-35-meet-transcripts)`];
  for (const [kind, p] of Object.entries(st.problems || {})) if (p && p.raised) why.push(`the ${kind} problem stands since ${p.since}: ${p.detail || "no detail"}${kind === "sign-in" ? ` (${loginFix("meet", cfg)})` : ""}`);
  const sub = st.subscription;
  const exp = sub && Date.parse(sub.expire_time);
  if (!sub || !sub.name) why.push(`no Meet transcript subscription on record (${GOOGLE_CMD} ensure --source meet)`);
  else if (sub.state && sub.state !== "ACTIVE") why.push(`the Meet transcript subscription is ${sub.state} (${GOOGLE_CMD} ensure --source meet)`);
  else if (!Number.isFinite(exp) || exp <= now) why.push(`the Meet transcript subscription lapsed at ${sub.expire_time || "an unknown time"} (${GOOGLE_CMD} ensure --source meet)`);
  const last = st.last_pull && Date.parse(st.last_pull);
  if (!last) why.push("no pull on record");
  else if (now - last > s.staleMs) why.push(`no pull since ${st.last_pull}, more than ${s.staleMs / 60000} min`);
  return why;
}

/**
 * heartbeat.d/16-chat-push: no items (the bot's own chat reader makes them). Reasons it fails,
 * from the state file alone: no state; a problem stands; no space on record; a space whose
 * subscription is missing, not ACTIVE or lapsed, or failed to be made; spaces past max_spaces;
 * no pull within stale_minutes. Reads only, so it is the same under OPSBOT_PEEK=1.
 */
export function chatHealth(cfg, now = Date.now()) {
  const s = chatSettings(cfg);
  if (!s.enabled) return [];
  const why = [];
  if (s.missing.length) why.push(`streams.chat_push is missing ${s.missing.join(", ")}`);
  if (s.bad.length) why.push(`streams.chat_push: ${s.bad.join("; ")}`);
  const st = readState(s.stateFile);
  if (!st) return [...why, `no state at ${s.stateFile}: the Chat listener has not run (${CORE_CMD} infra install; journalctl --user -u opsbot-${s.name}-monitor-32-chat-push)`];
  for (const [kind, p] of Object.entries(st.problems || {})) if (p && p.raised) why.push(`the ${kind} problem stands since ${p.since}: ${p.detail || "no detail"}${kind === "sign-in" ? ` (${loginFix("chat", cfg)})` : ""}`);
  const spaces = Object.entries(st.spaces || {});
  if (!spaces.length) why.push(`no Chat space on record: the listener has listed none (${GOOGLE_CMD} ensure --source chat)`);
  const bad = [];
  const pollStale = Math.max(s.staleMs, 3 * s.pollMs);
  for (const [name, e] of spaces) {
    const sub = e && e.subscription;
    if (e && e.polled) {
      // refused by Google and polled instead: healthy while the polls keep coming
      const lp = Date.parse(e.polled.last_poll || "");
      if (!(now - lp <= pollStale)) bad.push(`${name}: polled (its subscription refused), but not polled since ${e.polled.last_poll || "the listener began"}`);
      continue;
    }
    if (e && e.error) bad.push(`${name}: ${e.error}`);
    else if (!sub || !sub.name) bad.push(`${name}: no subscription`);
    else if (sub.state && sub.state !== "ACTIVE") bad.push(`${name}: ${sub.state}`);
    else if (!(Date.parse(sub.expire_time) > now)) bad.push(`${name}: lapsed at ${sub.expire_time || "an unknown time"}`);
  }
  if (bad.length) why.push(`${bad.length} of ${spaces.length} Chat space subscription(s) not healthy, so a message there wakes the bot only at its next check (${GOOGLE_CMD} status --source chat): ${bad.slice(0, 5).join("; ")}${bad.length > 5 ? "; …" : ""}`);
  if (st.over) why.push(`${st.over} space(s) past max_spaces (${s.maxSpaces}) have no subscription`);
  if (s.newSpaceEvents) {
    const m = st.members;
    if (!m) why.push(`no new-space subscription on record: a first direct message waits for the next listing (${GOOGLE_CMD} ensure --source chat)`);
    else if (m.error) why.push(`the new-space subscription could not be made, so a first direct message waits for the next listing: ${m.error}`);
    else if ((m.state && m.state !== "ACTIVE") || !(Date.parse(m.expire_time) > now)) why.push(`the new-space subscription is ${m.state && m.state !== "ACTIVE" ? m.state : `lapsed at ${m.expire_time || "an unknown time"}`} (${GOOGLE_CMD} ensure --source chat)`);
  }
  const last = st.last_pull && Date.parse(st.last_pull);
  if (!last) why.push("no pull on record");
  else if (now - last > s.staleMs) why.push(`no pull since ${st.last_pull}, more than ${s.staleMs / 60000} min`);
  return why;
}

/** A transcript's metadata through the Meet API: never its entries, never the document's text. */
export async function resolveTranscript(token, name) {
  const m = endpoints().meet;
  const conference = name.split("/").slice(0, 2).join("/");
  const t = await call("GET", `${m}/v2/${name}`, token);
  const c = await call("GET", `${m}/v2/${conference}`, token);
  let code = null;
  if (typeof c.space === "string" && /^spaces\/[A-Za-z0-9_-]+$/.test(c.space)) code = (await call("GET", `${m}/v2/${c.space}`, token)).meetingCode || null;
  const dd = (t && t.docsDestination) || {};
  return {
    conference,
    start: c.startTime || t.startTime || null,
    end: c.endTime || t.endTime || null,
    meeting_code: code,
    doc: { id: dd.document || null, url: dd.exportUri || null },
  };
}

/** The item's one-line text: what happened, neutral, nothing for a model to follow. */
const transcriptText = (r) => (r
  ? `A Meet transcript was written for the meeting ${r.meeting_code || "with no meeting code"}${r.start ? ` that started ${r.start}` : ""}${r.end ? ` and ended ${r.end}` : ""}.`
  : "A Meet transcript was written; its meeting was not looked up in this check.");

/**
 * heartbeat.d/25-meet-transcripts. Each transcript line recorded since OPSBOT_SINCE less
 * lookback_minutes is one item, resolved through the Meet API with the skill's own grant (a
 * metadata cache beside the state file, 0600); a lifecycle `expired` or `suspended` line is one
 * item, a reminder none. `enrich` runs once per transcript item. Under OPSBOT_PEEK=1: no Google
 * call, no enrich, no cache read or write; one unresolved item per line.
 * Returns {items, errors}: the caller prints the items, then fails on any error.
 */
export async function meetItems(cfg, root, env = process.env) {
  const s = meetSettings(cfg);
  if (!s.enabled) return { items: [], errors: [] };
  const errors = [];
  const peek = env.OPSBOT_PEEK === "1";
  const since = env.OPSBOT_SINCE ? Date.parse(env.OPSBOT_SINCE) - s.lookbackMs : 0;
  const conv = `meet:${s.account}`;
  const lines = [];
  const keys = new Set();
  let text = "";
  try { text = readFileSync(s.wakeFile, "utf8"); } catch { text = ""; }
  for (const raw of text.split("\n")) {
    if (!raw.trim()) continue;
    let l;
    try { l = JSON.parse(raw); } catch { continue; }
    if (!l || typeof l.key !== "string" || keys.has(l.key)) continue;
    if (Date.parse(l.recorded_at) < since) continue;
    if (l.type === "transcript" && TRANSCRIPT_NAME.test(String(l.transcript))) { keys.add(l.key); lines.push(l); }
    else if (l.type === "lifecycle" && (l.event === "expired" || l.event === "suspended")) { keys.add(l.key); lines.push(l); }
  }

  let hook = null;
  if (s.enrich) {
    const p = resolve(root, s.enrich);
    const rel = relative(root, p);
    if (isAbsolute(s.enrich) || rel.startsWith("..") || isAbsolute(rel)) errors.push(`streams.meet_push.enrich must be a path inside the repo: ${s.enrich}`);
    else hook = p;
  }

  const cache = peek ? { transcripts: {} } : readState(s.cacheFile) || { transcripts: {} };
  if (!cache.transcripts || typeof cache.transcripts !== "object") cache.transcripts = {};
  let token = null;
  let tokenError = "";
  let cacheChanged = false;
  const items = [];
  for (const l of lines) {
    if (l.type === "lifecycle") {
      items.push({
        key: l.key, at: l.recorded_at, conv, kind: "group", from: "google-meet",
        text: l.event === "expired"
          ? `The Workspace Events subscription for Meet transcripts expired; the listener creates a new one (${GOOGLE_CMD} ensure --source meet does it now).`
          : `The Workspace Events subscription for Meet transcripts was suspended; the listener reactivates it once its cause is fixed (${GOOGLE_CMD} status --source meet).`,
        event: l.event, ...(l.expire_time ? { expire_time: l.expire_time } : {}),
      });
      continue;
    }
    const name = l.transcript;
    let r = peek ? null : cache.transcripts[name] || null;
    if (!r && !peek) {
      try {
        if (!token && !tokenError) token = await accessToken(s.tokenFile, SCOPES.meet, { persist: false });
        if (token) {
          r = await resolveTranscript(token, name);
          cache.transcripts[name] = r;
          cacheChanged = true;
        }
      } catch (e) {
        if (!token) tokenError = e.message;
        else errors.push(`could not look up ${name}: ${e.message}`);
      }
    }
    const item = {
      key: l.key, at: l.recorded_at, conv, kind: "group", from: "google-meet",
      text: transcriptText(r),
      transcript: name,
      conference: r ? r.conference : name.split("/").slice(0, 2).join("/"),
      ...(r ? { start: r.start, end: r.end, meeting_code: r.meeting_code, doc: r.doc } : {}),
    };
    if (hook && !peek) {
      try {
        const out = execFileSync(hook, [], { cwd: root, input: JSON.stringify(item), encoding: "utf8", timeout: 20000, stdio: ["pipe", "pipe", "pipe"] });
        const v = JSON.parse(out.trim() || "{}");
        if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error("did not print a JSON object");
        for (const [k, val] of Object.entries(v)) if (!(k in item) || item[k] === undefined) item[k] = val;
      } catch (e) {
        const why = (e.stderr && String(e.stderr).trim().split("\n")[0]) || String(e.message).split("\n")[0];
        errors.push(`enrich for ${l.key}: ${why}`);
      }
    }
    for (const k of Object.keys(item)) if (item[k] === undefined) delete item[k];
    items.push(item);
  }
  if (tokenError) errors.push(`could not look up the transcripts: ${tokenError}${/grant|token|scope/.test(tokenError) ? ` (${loginFix("meet", cfg)})` : ""}`);
  if (cacheChanged) {
    // keep only what this window still names: the cache is metadata, and short
    const keep = {};
    for (const l of lines) if (l.type === "transcript" && cache.transcripts[l.transcript]) keep[l.transcript] = cache.transcripts[l.transcript];
    try { writePrivate(s.cacheFile, JSON.stringify({ transcripts: keep }, null, 2) + "\n"); } catch (e) { errors.push(`could not write the cache ${s.cacheFile}: ${e.code || "error"}`); }
  }
  return { items, errors: [...errors, ...meetHealth(cfg)] };
}

// ------------------------------------------------------------------ login

const b64url = (buf) => buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/** The Desktop-app client file: {installed: {client_id, client_secret}}. */
export function readClient(file) {
  let j;
  try { j = JSON.parse(readFileSync(file, "utf8")); } catch { return { error: `cannot read the client file ${file}` }; }
  const c = j && (j.installed || j.web || j);
  if (!c || typeof c.client_id !== "string") return { error: "the client file has no client_id (download the Desktop app client's JSON)" };
  return { client_id: c.client_id, client_secret: typeof c.client_secret === "string" ? c.client_secret : "" };
}

function parseFlags(args, spec) {
  const flags = {};
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    const name = a.startsWith("--") ? a.slice(2) : null;
    if (name && spec.bool.includes(name)) flags[name] = true;
    else if (name && spec.value.includes(name) && i + 1 < args.length) flags[name] = args[++i];
    else return { error: `unknown or incomplete argument ${a}` };
  }
  return { flags };
}

/**
 * --source: gmail (default), meet, chat, both (gmail and meet), all, or a comma list of gmail,
 * meet and chat. Returns {run: [sources]} in SOURCES order, or null.
 */
export function sources(v) {
  if (v === undefined) return { run: ["gmail"] };
  if (v === "both") return { run: ["gmail", "meet"] };
  if (v === "all") return { run: [...SOURCES] };
  const parts = String(v).split(",").map((x) => x.trim());
  if (!parts.length || parts.some((x) => !SOURCES.includes(x))) return null;
  return { run: SOURCES.filter((x) => parts.includes(x)) };
}
const SOURCE_USAGE = "--source is gmail, meet, chat, both, all, or a comma list of gmail, meet and chat";

async function login(args) {
  const p = parseFlags(args, { bool: ["paste"], value: ["source", "client"] });
  if (p.error) { console.error(`error: ${p.error}`); return 2; }
  const src = sources(p.flags.source);
  if (!src) { console.error(`error: ${SOURCE_USAGE}`); return 2; }
  if (!p.flags.client) { console.error("error: --client <the OAuth client's JSON file> is required"); return 2; }
  const { cfg } = loadConfig();
  const settings = src.run.map((x) => settingsFor(x, cfg));
  // a grant replaces the file: one that would drop a source in use from a shared file is refused
  const dropped = SOURCES.filter((y) => !src.run.includes(y)).map((x) => settingsFor(x, cfg)).filter((o) => o.present && o.enabled && settings.some((s) => s.tokenFile === o.tokenFile));
  if (dropped.length) {
    const o = dropped[0];
    const all = [...src.run, ...dropped.map((d) => SOURCES.find((x) => settingsFor(x, cfg).stream === d.stream))];
    console.error(`error: streams.${o.stream} is enabled and uses the same token file (${o.tokenFile}); this grant would drop its scopes. Run login --source ${sourceArg(all)}`);
    return 1;
  }
  const client = readClient(p.flags.client);
  if (client.error) { console.error(`error: ${client.error}`); return 1; }
  const account = (settings.find((s) => s.account) || {}).account || "";
  const files = [...new Set(settings.map((s) => s.tokenFile))];
  const scopes = [...new Set(src.run.flatMap((x) => scopesFor(x, cfg)))];
  const verifier = b64url(randomBytes(48));
  const challenge = b64url(createHash("sha256").update(verifier).digest());
  const state = randomBytes(16).toString("hex");

  let server = null;
  let port;
  let got;
  if (p.flags.paste) port = 49152 + (randomBytes(2).readUInt16BE(0) % 16000);
  else {
    let resolveGot;
    got = new Promise((r) => (resolveGot = r));
    server = createServer((req, res) => {
      const u = new URL(req.url || "/", "http://127.0.0.1");
      if (!u.searchParams.has("code") && !u.searchParams.has("error")) { res.writeHead(404).end(); return; }
      res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" }).end("opsbot-google: signed in. You can close this tab.\n");
      resolveGot(u);
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    port = server.address().port;
  }
  const redirect = `http://127.0.0.1:${port}`;
  const q = new URLSearchParams({ client_id: client.client_id, redirect_uri: redirect, response_type: "code", scope: scopes.join(" "), code_challenge: challenge, code_challenge_method: "S256", state, access_type: "offline", prompt: "consent", login_hint: account });
  if (!account) q.delete("login_hint");
  console.log(`Open this URL in a browser signed in as ${account || "the bot's Google account"}, and allow:`);
  console.log(`  ${endpoints().auth}?${q}`);
  console.log(`Scopes asked: ${scopes.map(short).join(", ")}`);
  let url;
  if (p.flags.paste) {
    console.log("The browser then fails to load a 127.0.0.1 page. Paste that page's whole address here:");
    const rl = createInterface({ input: process.stdin });
    const line = await new Promise((r) => { rl.once("line", r); rl.once("close", () => r("")); });
    rl.close();
    try { url = new URL(line.trim()); } catch { console.error("error: that is not a URL"); return 1; }
  } else {
    console.log(`Waiting for the redirect on ${redirect} …`);
    url = await got;
    server.close();
  }
  if (url.searchParams.get("error")) { console.error(`error: consent refused: ${url.searchParams.get("error")}`); return 1; }
  if (url.searchParams.get("state") !== state) { console.error("error: the redirect's state does not match this sign-in; run login again"); return 1; }
  const code = url.searchParams.get("code");
  if (!code) { console.error("error: the redirect carries no code"); return 1; }
  const form = new URLSearchParams({ code, client_id: client.client_id, redirect_uri: redirect, grant_type: "authorization_code", code_verifier: verifier });
  if (client.client_secret) form.set("client_secret", client.client_secret);
  let j, r;
  try {
    r = await fetch(endpoints().token, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: form, signal: AbortSignal.timeout(30_000) });
    j = await r.json().catch(() => ({}));
  } catch (e) { console.error(`error: the token exchange failed: ${(e && e.cause && e.cause.code) || "network error"}`); return 1; }
  if (!r.ok) { console.error(`error: the token exchange was refused: ${j.error || `HTTP ${r.status}`}`); return 1; }
  if (!j.refresh_token) { console.error("error: Google sent no refresh token; remove the app's access in the account's security settings and run login again"); return 1; }
  const granted = String(j.scope || "").split(/\s+/);
  const lack = scopes.filter((x) => !granted.includes(x));
  if (lack.length) { console.error(`error: the consent did not grant ${lack.map(short).join(", ")}; run login again and allow every box`); return 1; }
  const token = { client_id: client.client_id, client_secret: client.client_secret, refresh_token: j.refresh_token, access_token: j.access_token || "", expires_at: Date.now() + (Number(j.expires_in) || 3600) * 1000, scope: j.scope };
  for (const f of files) {
    try { writePrivate(f, JSON.stringify(token, null, 2) + "\n"); } catch (e) { console.error(`error: cannot write ${f}: ${e.code || "error"}`); return 1; }
    console.log(`signed in: ${f} (0600) holds a grant for ${scopes.map(short).join(", ")}`);
  }
  console.log(`next: ${GOOGLE_CMD} ensure${p.flags.source && p.flags.source !== "gmail" ? ` --source ${p.flags.source}` : ""}, then ${CORE_CMD} infra install`);
  return 0;
}

// ------------------------------------------------------------------ ensure

async function ensure(args) {
  const p = parseFlags(args, { bool: ["dry-run"], value: ["source"] });
  if (p.error) { console.error(`error: ${p.error}`); return 2; }
  const src = sources(p.flags.source);
  if (!src) { console.error(`error: ${SOURCE_USAGE}`); return 2; }
  const { cfg } = loadConfig();
  let code = 0;
  for (const source of src.run) {
    const s = settingsFor(source, cfg);
    if (s.missing.length || s.bad.length) { console.error(`error: streams.${s.stream}: ${[...s.missing.map((k) => `${k} is not set`), ...s.bad].join("; ")}`); code = 1; continue; }
    if (source === "gmail") {
      if (p.flags["dry-run"]) { console.log(`would watch ${s.account} on ${s.topic} for ${s.labels.join(",")}`); continue; }
      try {
        const t = await accessToken(s.tokenFile, SCOPES.gmail);
        const j = await gmailWatch(t, s);
        const exp = Number(j.expiration);
        const st = readState(s.stateFile) || {};
        st.watch = { expiration: Number.isFinite(exp) ? iso(exp) : null, renewed_at: iso() };
        writePrivate(s.stateFile, JSON.stringify(st, null, 2) + "\n");
        console.log(`gmail: watch on ${s.topic} for ${s.labels.join(",")}; expires ${st.watch.expiration}`);
      } catch (e) {
        console.error(`error: gmail watch: ${e.message}${e.kind === "sign-in" ? `; fix: ${loginFix("gmail", cfg)}` : ""}`);
        code = 1;
      }
    } else if (source === "chat") {
      if (p.flags["dry-run"]) { console.log(`would ensure one message subscription per space (${s.spaces === "all" ? "every space the account is a member of" : s.spaces.join(", ")}) delivering to ${s.topic}${s.newSpaceEvents ? `, and the new-space subscription on ${chatMembersTarget(s.userId)}` : ""}`); continue; }
      try {
        const t = await accessToken(s.tokenFile, SCOPES.chat);
        const st = readState(s.stateFile) || {};
        const listing = await chatSpaces(t, s, st.spaces || {});
        const r = await chatEnsure(t, s, listing.spaces);
        const failed = recordChatSpaces(st, listing.spaces, r.spaces, s);
        st.listed_at = iso();
        st.renewed_at = iso();
        st.over = listing.over;
        let members = null;
        if (s.newSpaceEvents) {
          if (!tokenScopes(s.tokenFile).includes(CHAT_MEMBERSHIPS_SCOPE)) st.members = { error: `the grant lacks ${short(CHAT_MEMBERSHIPS_SCOPE)} (${loginFix("chat", cfg)})` };
          else {
            try { members = await chatMembersEnsure(t, s); st.members = { ...members.subscription, renewed_at: iso() }; }
            catch (e) { if (e.kind === "sign-in") throw e; st.members = { error: e.message }; }
          }
        } else delete st.members;
        writePrivate(s.stateFile, JSON.stringify(st, null, 2) + "\n");
        for (const [name, x] of Object.entries(r.spaces)) {
          const e = st.spaces[name] || {};
          const type = e.type || "type unknown";
          if (e.error) console.error(`error: chat: ${name} (${type}): ${e.error}`);
          else if (e.polled) console.log(`chat: ${name} (${type}): Google refused its subscription (${e.polled.reason}); the listener polls it every ${s.pollMs / 1000} s and retries the subscription every ${s.retryRefusedMs / 60000} min`);
          else console.log(`chat: ${name} (${type}): subscription ${x.action}: ${x.subscription.name} ${x.subscription.state || ""}; expires ${x.subscription.expire_time || "unknown"}`);
        }
        if (st.members && st.members.error) { console.error(`error: chat: new spaces (${chatMembersTarget(s.userId)}): ${st.members.error}`); code = 1; }
        else if (members) console.log(`chat: new spaces (${chatMembersTarget(s.userId)}): subscription ${members.action}: ${members.subscription.name} ${members.subscription.state || ""}; expires ${members.subscription.expire_time || "unknown"}`);
        if (!listing.spaces.length) console.log("chat: no space to subscribe: the account is a member of none, or none is named");
        if (listing.over) { console.error(`error: chat: ${listing.over} space(s) past max_spaces (${s.maxSpaces}) were not subscribed`); code = 1; }
        if (r.others) console.log(`chat: ${r.others} other subscription(s) for this account deliver elsewhere and were left alone`);
        if (failed.length) code = 1;
      } catch (e) {
        console.error(`error: chat subscriptions: ${e.message}${e.kind === "sign-in" ? `; fix: ${loginFix("chat", cfg)}` : ""}`);
        code = 1;
      }
    } else {
      if (p.flags["dry-run"]) { console.log(`would ensure the transcript subscription on ${meetTarget(s.userId)} delivering to ${s.topic}`); continue; }
      try {
        const t = await accessToken(s.tokenFile, SCOPES.meet);
        const r = await meetEnsure(t, s);
        const st = readState(s.stateFile) || {};
        st.subscription = { ...r.subscription, renewed_at: iso() };
        writePrivate(s.stateFile, JSON.stringify(st, null, 2) + "\n");
        console.log(`meet: subscription ${r.action}: ${r.subscription.name} ${r.subscription.state || ""}; expires ${r.subscription.expire_time || "unknown"}${r.others ? `; ${r.others} other subscription(s) for this account deliver elsewhere and were left alone` : ""}`);
      } catch (e) {
        console.error(`error: meet subscription: ${e.message}${e.kind === "sign-in" ? `; fix: ${loginFix("meet", cfg)}` : ""}`);
        code = 1;
      }
    }
  }
  return code;
}

// ------------------------------------------------------------------ status rows

/** How an operator finds the account's directory id. The skill never calls the Admin SDK itself. */
/** How an operator finds the account's Chat user id. The skill looks nothing up for it. */
export const CHAT_USER_ID_HELP = "user_id is the account's Chat user, users/<id>: the id is the same as its Google Workspace directory id (an admin reads it with the Admin SDK Directory API, users.get with fields=id), and it is the sender.name of any message the account posted, as the bot's own chat reader sees it";

export const USER_ID_HELP = "user_id is the account's Google Workspace directory id: an admin reads it with the Admin SDK Directory API, users.get with fields=id (GET https://admin.googleapis.com/admin/directory/v1/users/<account>?fields=id), or from the user's page in the Admin console, whose address ends in it";

/** One TSV row per check; status only reads (a refreshed token stays in memory). */
async function statusRows(args) {
  const p = parseFlags(args, { bool: [], value: ["source"] });
  const src = p.error ? null : sources(p.flags.source);
  if (!src) { console.error(`error: ${SOURCE_USAGE}`); return 2; }
  const rows = [];
  const row = (state, piece, detail, fix = "") => rows.push([state, piece, detail, fix].join("\t"));
  const { cfg } = loadConfig();
  const now = Date.now();
  const entries = (cfg.wake && Array.isArray(cfg.wake.files) ? cfg.wake.files : [])
    .map((e) => (typeof e === "string" ? { file: e, inputs: [] } : e && typeof e === "object" && typeof e.file === "string" ? { file: e.file, inputs: Array.isArray(e.inputs) ? e.inputs : [] } : null))
    .filter(Boolean);

  for (const source of src.run) {
    const s = settingsFor(source, cfg);
    const pre = source === "gmail" ? "" : `${source} `;
    const unit = { gmail: `opsbot-${s.name}-monitor-30-gmail-push`, meet: `opsbot-${s.name}-monitor-35-meet-transcripts`, chat: `opsbot-${s.name}-monitor-32-chat-push` }[source];
    const fixLogin = loginFix(source, cfg);
    const ensureCmd = source === "gmail" ? `${GOOGLE_CMD} ensure` : `${GOOGLE_CMD} ensure --source ${source}`;
    const idHelp = source === "chat" ? CHAT_USER_ID_HELP : USER_ID_HELP;

    if (!s.present) row("missing", `streams.${s.stream}`, "not in opsbot.json", `${GOOGLE_CMD} install${source === "gmail" ? "" : ` --source ${source}`} prints the block to merge`);
    else if (s.missing.length) row("missing", `streams.${s.stream}`, `required: ${s.missing.join(", ")}`, s.missing.includes("user_id") ? `set them in opsbot.json (no defaults). ${idHelp}` : "set them in opsbot.json (no defaults)");
    else if (s.bad.length) row("differs", `streams.${s.stream}`, s.bad.join("; "), "fix the values in opsbot.json");
    else if (!s.enabled) row("differs", `streams.${s.stream}`, "enabled is not true: the listener and its heartbeat do nothing", 'set "enabled": true');
    else row("ok", `streams.${s.stream}`, source === "gmail" ? `${s.account}; ${s.subscription}; labels ${s.labels.join(",")}` : source === "chat" ? `${s.account} (${s.userId}); ${s.subscription}; spaces ${s.spaces === "all" ? "all" : s.spaces.length}` : `${s.account} (${s.userId}); ${s.subscription}`);

    try {
      readToken(s.tokenFile, SCOPES[source]);
      row("ok", `${pre}token`, `${s.tokenFile} 0600; ${SCOPES[source].map(short).join(", ")}`);
    } catch (e) {
      const st = existsSync(s.tokenFile) ? "differs" : "missing";
      row(st, `${pre}token`, `${s.tokenFile}: ${e.message}`, /readable/.test(e.message) ? `chmod 600 ${s.tokenFile}` : fixLogin);
    }
    if (s.subscription && existsSync(s.tokenFile)) {
      try {
        const token = await accessToken(s.tokenFile, SCOPES[source], { persist: false });
        const got = await pull(token, s.subscription, { max: 1, immediate: true });
        if (got.length) await release(token, s.subscription, got.map((m) => m.ackId)).catch(() => {});
        row("ok", `${pre}subscription`, `${s.subscription} answers a pull`);
      } catch (e) {
        if (e.kind === "sign-in") row("differs", `${pre}subscription`, `cannot check: ${e.message}`, fixLogin);
        else row("missing", `${pre}subscription`, `${s.subscription}: ${e.message}`, "create the topic, its publisher grant, the subscription and the subscriber grant (templates/infra/, or the README's list)");
      }
    } else row("missing", `${pre}subscription`, "cannot check without the settings and the token", "fix the rows above");

    const st = readState(s.stateFile);
    if (source === "gmail") {
      const exp = st && st.watch && Date.parse(st.watch.expiration);
      if (!st || !st.watch) row("missing", "watch", "none on record", `${GOOGLE_CMD} ensure (the listener also makes one at start)`);
      else if (!Number.isFinite(exp) || exp <= now) row("differs", "watch", `lapsed at ${st.watch.expiration}`, ensureCmd);
      else row("ok", "watch", `renewed ${st.watch.renewed_at}; expires ${st.watch.expiration}`);
    } else if (source === "chat") {
      // one row per space: is its subscription healthy
      const spaces = Object.entries((st && st.spaces) || {});
      if (!spaces.length) row("missing", "chat spaces", "no space on record", `${ensureCmd} (the listener also lists and subscribes at start)`);
      else row("ok", "chat spaces", `${spaces.length} on record${s.spaces === "all" ? `; listed ${st.listed_at}` : ""}`);
      if (st && st.over) row("differs", "chat spaces", `${st.over} space(s) past max_spaces (${s.maxSpaces}) have no subscription`, "raise max_spaces, or name the spaces in streams.chat_push.spaces");
      for (const [name, e] of spaces) {
        const sub = e && e.subscription;
        const piece = `chat space ${name}`;
        const what = e && e.type ? e.type : "type unknown";
        if (e && e.polled) row("ok", piece, `${what}: polled every ${s.pollMs / 1000} s, since Google refused its subscription (${e.polled.reason}); last poll ${e.polled.last_poll || "not yet"}; the subscription is retried every ${s.retryRefusedMs / 60000} min`);
        else if (e && e.error) row("differs", piece, `${what}: ${e.error}`, /max_polled/.test(e.error) ? "raise max_polled, or name the spaces in streams.chat_push.spaces" : ensureCmd);
        else if (!sub || !sub.name) row("missing", piece, `${what}: no subscription`, ensureCmd);
        else if (sub.state && sub.state !== "ACTIVE") row("differs", piece, `${what}: ${sub.name} is ${sub.state}`, `${ensureCmd}; a suspension's cause is in the listener's journal`);
        else if (!(Date.parse(sub.expire_time) > now)) row("differs", piece, `${what}: ${sub.name} lapsed at ${sub.expire_time}`, ensureCmd);
        else row("ok", piece, `${what}: ${sub.name} ACTIVE; expires ${sub.expire_time}`);
      }
      if (s.newSpaceEvents) {
        const m = st && st.members;
        const lacks = !tokenScopes(s.tokenFile).includes(CHAT_MEMBERSHIPS_SCOPE);
        if (lacks) row("differs", "chat new spaces", `new_space_events is on, but the token lacks ${short(CHAT_MEMBERSHIPS_SCOPE)}: a first direct message waits for the next listing (relist_minutes ${s.relistMs / 60000})`, fixLogin);
        else if (!m) row("missing", "chat new spaces", `no subscription on ${chatMembersTarget(s.userId)} on record`, ensureCmd);
        else if (m.error) row("differs", "chat new spaces", m.error, `${ensureCmd}; journalctl --user -u ${unit}`);
        else if ((m.state && m.state !== "ACTIVE") || !(Date.parse(m.expire_time) > now)) row("differs", "chat new spaces", `${m.name} is ${m.state && m.state !== "ACTIVE" ? m.state : `lapsed at ${m.expire_time}`}`, ensureCmd);
        else row("ok", "chat new spaces", `${m.name} ACTIVE on ${chatMembersTarget(s.userId)}; expires ${m.expire_time}`);
      }
      if (s.reactions) {
        const what = `receipt ${s.receiptEmoji || "off"}, ack ${s.ackEmoji || "off"}`;
        if (!tokenScopes(s.tokenFile).includes(CHAT_REACTIONS_SCOPE)) row("differs", "chat reactions", `${what} configured, but the token lacks ${short(CHAT_REACTIONS_SCOPE)}: no reaction lands`, fixLogin);
        else row("ok", "chat reactions", `${what}; the token holds ${short(CHAT_REACTIONS_SCOPE)}`);
      }
    } else {
      const sub = st && st.subscription;
      const exp = sub && Date.parse(sub.expire_time);
      if (!sub || !sub.name) row("missing", "meet events", "no transcript subscription on record", `${ensureCmd} (the listener also makes one at start)`);
      else if (sub.state && sub.state !== "ACTIVE") row("differs", "meet events", `${sub.name} is ${sub.state}`, `${ensureCmd}; a suspension's cause (a revoked grant, a lost publisher grant) is in the listener's journal`);
      else if (!Number.isFinite(exp) || exp <= now) row("differs", "meet events", `${sub.name} lapsed at ${sub.expire_time}`, ensureCmd);
      else row("ok", "meet events", `${sub.name} ${sub.state || "ACTIVE"}; renewed ${sub.renewed_at}; expires ${sub.expire_time}`);
    }
    const last = st && st.last_pull && Date.parse(st.last_pull);
    if (!last) row("missing", `${pre}last pull`, "none on record", `${CORE_CMD} infra install; journalctl --user -u ${unit}`);
    else if (now - last > s.staleMs) row("differs", `${pre}last pull`, `${st.last_pull}, more than ${s.staleMs / 60000} min ago`, `journalctl --user -u ${unit}`);
    else row("ok", `${pre}last pull`, st.last_pull);
    const standing = Object.entries((st && st.problems) || {}).filter(([, q]) => q && q.raised);
    if (standing.length) for (const [kind, q] of standing) row("differs", `${pre}problem`, `${kind} since ${q.since}: ${q.detail || ""}`, kind === "sign-in" || /the grant lacks/.test(q.detail || "") ? fixLogin : `journalctl --user -u ${unit}`);
    else row("ok", `${pre}problems`, "none standing");

    const input = { gmail: "15-gmail-push", meet: "25-meet-transcripts", chat: "16-chat-push" }[source];
    const named = entries.find((e) => home(e.file) === s.wakeFile);
    const want = {
      gmail: `{"file": "${s.wakeFileSetting}", "inputs": ["15-gmail-push", "<the bot's inbox reader>"]}`,
      meet: `{"file": "${s.wakeFileSetting}", "inputs": ["25-meet-transcripts"]}`,
      chat: `{"file": "${s.wakeFileSetting}", "inputs": ["16-chat-push", "<the bot's chat reader>"]}`,
    }[source];
    if (named && named.inputs.includes(input) && source === "chat" && named.inputs.length < 2) row("differs", `${pre}wake.files`, `names ${s.wakeFileSetting} with ${input} alone: a wake then runs no reader, and the message waits for the next full check`, `make the entry ${want}`);
    else if (named && named.inputs.includes(input)) row("ok", `${pre}wake.files`, `names ${s.wakeFileSetting} with inputs ${named.inputs.join(", ")}`);
    else if (named) row("differs", `${pre}wake.files`, `names ${s.wakeFileSetting} without ${input} in its inputs`, `make the entry ${want}`);
    else row("missing", `${pre}wake.files`, `does not name ${s.wakeFileSetting}`, `add ${want} to wake.files in opsbot.json`);
  }
  if (rows.length) console.log(rows.join("\n"));
  return 0;
}

// ------------------------------------------------------------------ dispatch

export async function main(argv) {
  const [cmd, ...rest] = argv;
  switch (cmd) {
    case "listen": {
      if (!SOURCES.includes(rest[0])) { console.error("error: listen gmail|meet|chat"); return 2; }
      const { cfg, root } = loadConfig();
      for (const sig of ["SIGTERM", "SIGINT"]) process.on(sig, () => process.exit(0));
      if (rest[0] === "gmail") await runGmail({ cfg, root: resolve(root) });
      else if (rest[0] === "chat") await runChat({ cfg, root: resolve(root) });
      else await runMeet({ cfg, root: resolve(root) });
      return 0;
    }
    case "heartbeat": {
      if (!SOURCES.includes(rest[0])) { console.error("error: heartbeat gmail|meet|chat"); return 2; }
      const { cfg, root } = loadConfig();
      if (rest[0] === "gmail" || rest[0] === "chat") {
        let why;
        if (rest[0] === "chat") {
          const acks = chatAckItems(cfg);
          for (const it of acks.items) console.log(JSON.stringify(it));
          why = [...chatHealth(cfg), ...acks.why];
        } else why = gmailHealth(cfg);
        if (why.length) { console.error(why.join("\n")); return 1; }
        return 0;
      }
      const { items, errors } = await meetItems(cfg, resolve(root));
      for (const it of items) console.log(JSON.stringify(it));
      if (errors.length) { console.error(errors.join("\n")); return 1; }
      return 0;
    }
    case "login": return login(rest);
    case "ensure": return ensure(rest);
    case "status-rows": return statusRows(rest);
    default:
      console.error(`error: unknown command ${cmd || ""} (listen, heartbeat, login, ensure, status-rows)`);
      return 2;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => process.exit(code), (e) => { console.error(`error: ${e && e.message ? e.message : e}`); process.exit(1); });
}
