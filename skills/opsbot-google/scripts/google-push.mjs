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
// whether it wakes the bot; the line names the message, never what it says or who sent it.
//
// Test-only environment (never set on a running bot): OPSBOT_GOOGLE_AUTH_URL, OPSBOT_GOOGLE_TOKEN_URL,
// OPSBOT_GOOGLE_GMAIL_URL, OPSBOT_GOOGLE_PUBSUB_URL, OPSBOT_GOOGLE_EVENTS_URL,
// OPSBOT_GOOGLE_MEET_URL and OPSBOT_GOOGLE_CHAT_URL point the endpoints at a stand-in; OPSBOT_GOOGLE_BACKOFF_MS (5000) is the
// first retry delay (doubling to 60 times it); OPSBOT_GOOGLE_SIGNIN_RETRY_MS (1 800 000) the wait
// between tries while the sign-in problem stands.
import { execFileSync, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync, appendFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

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
    relistMs: num("relist_minutes", 10) * 60_000,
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
  return `opsbot-google login --source ${sourceArg(with_)} --client <client.json>`;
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
  if (r.status === 401) throw signIn(`HTTP 401${status}: the grant was refused`);
  if (r.status === 403 && /scope/i.test(text)) throw signIn(`HTTP 403${status}: the grant lacks a scope`);
  if (!r.ok) throw new GoogleError("http", `HTTP ${r.status}${status}`, r.status);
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
  const ev = endpoints().events;
  const target = meetTarget(s.userId);
  const filter = `event_types:"${TRANSCRIPT_EVENT}" AND target_resource="${target}"`;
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
      eventTypes: [TRANSCRIPT_EVENT],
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
      result[sp.name] = { action: "failed", error: e.message, subscription: found ? { name: found.name, state: found.state || null, expire_time: found.expireTime || null } : null };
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
  rec.fail = (kind, detail) => {
    const now = Date.now();
    const box = store(kind);
    const p = box[kind] || (box[kind] = { since: iso(now), raised: false });
    p.detail = detail;
    p.last = iso(now);
    if (!p.raised && (AT_ONCE.has(kind) || now - Date.parse(p.since) >= s.problemAfterMs)) {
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
 * its subscription (or the error that kept it from one). Spaces no longer wanted are dropped.
 * Returns the spaces that failed.
 */
function recordChatSpaces(state, listed, ensured, now = iso()) {
  const prev = state.spaces && typeof state.spaces === "object" ? state.spaces : {};
  const next = {};
  const failed = [];
  for (const sp of listed) {
    const old = prev[sp.name] || {};
    const r = ensured[sp.name];
    const entry = { type: sp.type || old.type || null };
    if (r) {
      if (r.subscription) entry.subscription = { ...r.subscription, ...(r.action !== "failed" ? { renewed_at: now } : { renewed_at: old.subscription && old.subscription.renewed_at }) };
      if (r.error) { entry.error = r.error; failed.push([sp.name, r.error]); }
    } else if (old.subscription) entry.subscription = old.subscription;
    if (!r && old.error) entry.error = old.error;
    next[sp.name] = entry;
  }
  state.spaces = next;
  return failed;
}

const chatSubOk = (sub, now = Date.now()) => !!(sub && sub.name && (!sub.state || sub.state === "ACTIVE") && Date.parse(sub.expire_time) > now);

/**
 * The listener. Lists the spaces (at start, every relist_minutes) and ensures one Workspace
 * Events subscription per space: new spaces and ones without a healthy subscription at each
 * listing, every space every renew_hours, and again after a lifecycle event. Pulls; per message
 * event looks the message up (sender, mentions; the text only with mention_names, in memory)
 * and writes one line when it is for the bot: {key: "gchat:<message name>", type: "message",
 * reason, account, space, message, recorded_at}. Never a sender, a word of the text or a name.
 * Then the state, then the acknowledgement, then the backstop.
 */
export async function runChat({ cfg, root, log = logger }) {
  const s = chatSettings(cfg);
  await startGate(s, "Chat");
  const scopes = SCOPES.chat;
  const backstop = makeBackstop({ core: coreOf(root), root, graceS: s.graceS, log });
  const account = s.account;
  const rec = makeRecord({ source: "chat", s, log });
  const state = rec.state;
  log(`chat push for ${cfg.name}: ${account} (${s.userId}) in ${s.spaces === "all" ? "every space it is a member of" : `${s.spaces.length} space(s)`} to ${s.topic}, pulled from ${s.subscription}; wake file ${s.wakeFile}`);

  const token = (kind) => op(kind, () => accessToken(s.tokenFile, scopes));
  let ensureNow = true; // at start: every space
  let renewAll = true;
  const due = () => {
    const now = Date.now();
    if (ensureNow || !state.renewed_at || !state.listed_at) return true;
    if (now - Date.parse(state.renewed_at) >= s.renewMs) { renewAll = true; return true; }
    return now - Date.parse(state.listed_at) >= s.relistMs;
  };
  async function renew() {
    const t = await token("spaces");
    const listing = await op("spaces", () => chatSpaces(t, s, state.spaces || {}));
    state.listed_at = iso();
    state.over = listing.over;
    if (listing.over) rec.fail("spaces", `${listing.over} space(s) past max_spaces (${s.maxSpaces}) have no subscription`);
    else rec.clear("spaces");
    const known = state.spaces || {};
    const todo = renewAll ? listing.spaces : listing.spaces.filter((sp) => !known[sp.name] || known[sp.name].error || !chatSubOk(known[sp.name].subscription));
    let ensured = { spaces: {}, others: 0 };
    if (todo.length) ensured = await op("watch", () => chatEnsure(t, s, todo));
    const failed = recordChatSpaces(state, listing.spaces, ensured.spaces);
    if (renewAll) state.renewed_at = iso();
    ensureNow = false;
    renewAll = false;
    rec.save();
    if (failed.length) rec.fail("watch", `${failed.length} space(s) without a subscription; the first, ${failed[0][0]}: ${failed[0][1]}`);
    else rec.clear("watch");
    rec.clear("sign-in");
    const counts = {};
    for (const r of Object.values(ensured.spaces)) counts[r.action] = (counts[r.action] || 0) + 1;
    log(`spaces: ${listing.spaces.length} listed; ${Object.entries(counts).map(([a, n]) => `${n} ${a}`).join(", ") || "none to ensure"}${ensured.others ? ` (${ensured.others} other subscription(s), not ours, left alone)` : ""}`);
  }

  /** A space's type: from the listing, else read once (chat.spaces.readonly) and kept. */
  async function spaceType(t, space) {
    const e = state.spaces[space];
    if (e.type) return e.type;
    const sp = await op("lookup", () => call("GET", `${endpoints().chat}/v1/${space}`, t));
    e.type = typeof sp.spaceType === "string" ? sp.spaceType : null;
    return e.type;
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
      } else if (e.type === "undecodable") {
        // the event did not name its message: wake rather than drop it, and say so
        lines.push({ key: `gchat:unchecked:${String(m.message && m.message.messageId || m.ackId)}`, type: "message", reason: "unchecked", account, recorded_at: iso() });
        rec.fail("payload", `a ${e.ceType} event named no message`);
      } else if (e.type === "lifecycle") {
        for (const [, entry] of Object.entries(state.spaces || {})) {
          if (entry.subscription && entry.subscription.name === e.subscription) entry.subscription.state = e.event === "expired" ? "EXPIRED" : e.event === "suspended" ? "SUSPENDED" : entry.subscription.state;
        }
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
    if (quiet) log(`${quiet} message(s) not for the bot`);
  }

  await pullLoop({ s, rec, token, due, renew, handle, signinFix: loginFix("chat", cfg), log });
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
  if (!st) return [...why, `no state at ${s.stateFile}: the Gmail listener has not run (opsbot-core infra install; journalctl --user -u opsbot-${s.name}-monitor-30-gmail-push)`];
  for (const [kind, p] of Object.entries(st.problems || {})) if (p && p.raised) why.push(`the ${kind} problem stands since ${p.since}: ${p.detail || "no detail"}${kind === "sign-in" ? ` (${loginFix("gmail", cfg)})` : ""}`);
  const exp = st.watch && Date.parse(st.watch.expiration);
  if (!st.watch) why.push("no Gmail watch on record (opsbot-google ensure)");
  else if (!Number.isFinite(exp) || exp <= now) why.push(`the Gmail watch lapsed at ${st.watch.expiration || "an unknown time"} (opsbot-google ensure)`);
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
  if (!st) return [...why, `no state at ${s.stateFile}: the Meet listener has not run (opsbot-core infra install; journalctl --user -u opsbot-${s.name}-monitor-35-meet-transcripts)`];
  for (const [kind, p] of Object.entries(st.problems || {})) if (p && p.raised) why.push(`the ${kind} problem stands since ${p.since}: ${p.detail || "no detail"}${kind === "sign-in" ? ` (${loginFix("meet", cfg)})` : ""}`);
  const sub = st.subscription;
  const exp = sub && Date.parse(sub.expire_time);
  if (!sub || !sub.name) why.push("no Meet transcript subscription on record (opsbot-google ensure --source meet)");
  else if (sub.state && sub.state !== "ACTIVE") why.push(`the Meet transcript subscription is ${sub.state} (opsbot-google ensure --source meet)`);
  else if (!Number.isFinite(exp) || exp <= now) why.push(`the Meet transcript subscription lapsed at ${sub.expire_time || "an unknown time"} (opsbot-google ensure --source meet)`);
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
  if (!st) return [...why, `no state at ${s.stateFile}: the Chat listener has not run (opsbot-core infra install; journalctl --user -u opsbot-${s.name}-monitor-32-chat-push)`];
  for (const [kind, p] of Object.entries(st.problems || {})) if (p && p.raised) why.push(`the ${kind} problem stands since ${p.since}: ${p.detail || "no detail"}${kind === "sign-in" ? ` (${loginFix("chat", cfg)})` : ""}`);
  const spaces = Object.entries(st.spaces || {});
  if (!spaces.length) why.push("no Chat space on record: the listener has listed none (opsbot-google ensure --source chat)");
  const bad = [];
  for (const [name, e] of spaces) {
    const sub = e && e.subscription;
    if (e && e.error) bad.push(`${name}: ${e.error}`);
    else if (!sub || !sub.name) bad.push(`${name}: no subscription`);
    else if (sub.state && sub.state !== "ACTIVE") bad.push(`${name}: ${sub.state}`);
    else if (!(Date.parse(sub.expire_time) > now)) bad.push(`${name}: lapsed at ${sub.expire_time || "an unknown time"}`);
  }
  if (bad.length) why.push(`${bad.length} of ${spaces.length} Chat space subscription(s) not healthy, so a message there wakes the bot only at its next check (opsbot-google status --source chat): ${bad.slice(0, 5).join("; ")}${bad.length > 5 ? "; …" : ""}`);
  if (st.over) why.push(`${st.over} space(s) past max_spaces (${s.maxSpaces}) have no subscription`);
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
          ? "The Workspace Events subscription for Meet transcripts expired; the listener creates a new one (opsbot-google ensure --source meet does it now)."
          : "The Workspace Events subscription for Meet transcripts was suspended; the listener reactivates it once its cause is fixed (opsbot-google status --source meet).",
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
  const scopes = [...new Set(src.run.flatMap((x) => SCOPES[x]))];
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
  console.log(`next: opsbot-google ensure${p.flags.source && p.flags.source !== "gmail" ? ` --source ${p.flags.source}` : ""}, then opsbot-core infra install`);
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
      if (p.flags["dry-run"]) { console.log(`would ensure one message subscription per space (${s.spaces === "all" ? "every space the account is a member of" : s.spaces.join(", ")}) delivering to ${s.topic}`); continue; }
      try {
        const t = await accessToken(s.tokenFile, SCOPES.chat);
        const st = readState(s.stateFile) || {};
        const listing = await chatSpaces(t, s, st.spaces || {});
        const r = await chatEnsure(t, s, listing.spaces);
        const failed = recordChatSpaces(st, listing.spaces, r.spaces);
        st.listed_at = iso();
        st.renewed_at = iso();
        st.over = listing.over;
        writePrivate(s.stateFile, JSON.stringify(st, null, 2) + "\n");
        for (const [name, x] of Object.entries(r.spaces)) {
          const type = (st.spaces[name] && st.spaces[name].type) || "type unknown";
          if (x.error) console.error(`error: chat: ${name} (${type}): ${x.error}`);
          else console.log(`chat: ${name} (${type}): subscription ${x.action}: ${x.subscription.name} ${x.subscription.state || ""}; expires ${x.subscription.expire_time || "unknown"}`);
        }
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
    const ensureCmd = source === "gmail" ? "opsbot-google ensure" : `opsbot-google ensure --source ${source}`;
    const idHelp = source === "chat" ? CHAT_USER_ID_HELP : USER_ID_HELP;

    if (!s.present) row("missing", `streams.${s.stream}`, "not in opsbot.json", `opsbot-google install${source === "gmail" ? "" : ` --source ${source}`} prints the block to merge`);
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
      if (!st || !st.watch) row("missing", "watch", "none on record", "opsbot-google ensure (the listener also makes one at start)");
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
        if (e && e.error) row("differs", piece, `${what}: ${e.error}`, `${ensureCmd}; if Google refuses this space for the account (a direct message it does not allow), the bot hears it only at its checks`);
        else if (!sub || !sub.name) row("missing", piece, `${what}: no subscription`, ensureCmd);
        else if (sub.state && sub.state !== "ACTIVE") row("differs", piece, `${what}: ${sub.name} is ${sub.state}`, `${ensureCmd}; a suspension's cause is in the listener's journal`);
        else if (!(Date.parse(sub.expire_time) > now)) row("differs", piece, `${what}: ${sub.name} lapsed at ${sub.expire_time}`, ensureCmd);
        else row("ok", piece, `${what}: ${sub.name} ACTIVE; expires ${sub.expire_time}`);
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
    if (!last) row("missing", `${pre}last pull`, "none on record", `opsbot-core infra install; journalctl --user -u ${unit}`);
    else if (now - last > s.staleMs) row("differs", `${pre}last pull`, `${st.last_pull}, more than ${s.staleMs / 60000} min ago`, `journalctl --user -u ${unit}`);
    else row("ok", `${pre}last pull`, st.last_pull);
    const standing = Object.entries((st && st.problems) || {}).filter(([, q]) => q && q.raised);
    if (standing.length) for (const [kind, q] of standing) row("differs", `${pre}problem`, `${kind} since ${q.since}: ${q.detail || ""}`, kind === "sign-in" ? fixLogin : `journalctl --user -u ${unit}`);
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
        const why = rest[0] === "gmail" ? gmailHealth(cfg) : chatHealth(cfg);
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
