/**
 * What every opsbot-discord command shares: the repo root and opsbot.json, the bot token (read
 * from its mode-600 file, never printed), the core's `log` commands, and the channel cache.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { discordSettings, type DiscordSettings } from "./config.js";
import { THREAD_TYPES } from "./rules.js";
import type { Rest } from "./rest.js";

export class UsageError extends Error {}

export interface Ctx {
  root: string;
  configPath: string;
  cfg: Record<string, any>;
  s: DiscordSettings;
}

/** The bot's repo and its opsbot.json. OPSBOT_CONFIG wins for the file, as the core's units set it. */
export function loadCtx(env: NodeJS.ProcessEnv = process.env): Ctx {
  const root = resolve(env.OPSBOT_ROOT || gitTop() || process.cwd());
  const configPath = env.OPSBOT_CONFIG || join(root, "opsbot.json");
  if (!existsSync(configPath)) throw new UsageError(`no opsbot.json at ${root}; run this from the bot's repo checkout`);
  let cfg: Record<string, any>;
  try { cfg = JSON.parse(readFileSync(configPath, "utf8")); } catch (e) { throw new UsageError(`${configPath} is not JSON: ${e instanceof Error ? e.message : e}`); }
  return { root, configPath, cfg, s: discordSettings(cfg) };
}

function gitTop(): string {
  const r = spawnSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim() : "";
}

/** The token from its file: missing, readable by others, or empty is an error that never shows it. */
export function readToken(file: string): string {
  if (!existsSync(file)) throw new Error(`no bot token at ${file}; see the opsbot-discord README`);
  if ((statSync(file).mode & 0o077) !== 0) throw new Error(`${file} is readable by others; chmod 600 it`);
  const t = readFileSync(file, "utf8").trim();
  if (!t) throw new Error(`${file} is empty`);
  return t;
}

/** The first 16 hex characters of the token's SHA-256: what a cache may hold. */
export const tokenHash = (t: string) => createHash("sha256").update(t).digest("hex").slice(0, 16);

/** Whether a string has the shape of a bot token (three dot-separated base64url parts), without saying what it is. */
export const tokenShaped = (t: string) => /^[\w-]{20,}\.[\w-]{4,}\.[\w-]{20,}$/.test(t);

// ------------------------------------------------------------------ the core

export function corePath(root: string, env: NodeJS.ProcessEnv = process.env): string {
  return env.OPSBOT_CORE || join(root, ".agents/skills/opsbot-core/scripts/opsbot-core");
}

export function core(root: string, args: string[], input = "", env: NodeJS.ProcessEnv = process.env): { ok: boolean; out: string; why: string } {
  const r = spawnSync(corePath(root, env), args, { cwd: root, encoding: "utf8", input, timeout: 120000, maxBuffer: 16 << 20, env: { ...env, OPSBOT_ROOT: root } });
  const why = r.error ? r.error.message.split("\n")[0]! : ((r.stdout || "").match(/^error: (.*)$/m)?.[1] || (r.stderr || "").trim().split("\n")[0] || `exit ${r.status}`);
  return { ok: !r.error && r.status === 0, out: r.stdout || "", why };
}

/** The post log's records since `sinceMs`; null when the log branch cannot be read. */
export function postLines(root: string, sinceMs: number): Array<Record<string, any>> | null {
  const dir = mkdtempSync(join(tmpdir(), "opsbot-discord-posts-"));
  try {
    const f = join(dir, "rows.json");
    const r = core(root, ["log", "read", "posts/discord", "--since", new Date(sinceMs).toISOString(), "--json-out", f]);
    if (!r.ok) { process.stderr.write(`warning: cannot read the post log on the log branch: ${r.why}\n`); return null; }
    const v = JSON.parse(readFileSync(f, "utf8"));
    return Array.isArray(v) ? v : null;
  } catch (e) {
    process.stderr.write(`warning: cannot read the post log on the log branch: ${e instanceof Error ? e.message.split("\n")[0] : e}\n`);
    return null;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** One record of the decision log; a failure is a warning, never a lost report. */
export function logPost(root: string, record: Record<string, unknown>): void {
  const r = core(root, ["log", "append", "posts/discord"], JSON.stringify(record));
  if (!r.ok) process.stderr.write(`warning: could not write the post log on the log branch: ${r.why}\n`);
}

// ------------------------------------------------------------------ the channel cache

export interface ChannelInfo { type: number; guild_id: string | null; parent_id: string | null; recipient: string | null; name?: string; at: string }
interface CacheFile { channels: Record<string, ChannelInfo>; identity?: { token: string; user: string; at: string } }

export function loadCache(file: string): CacheFile {
  try {
    const v = JSON.parse(readFileSync(file, "utf8"));
    return { channels: v && typeof v.channels === "object" && v.channels ? v.channels : {}, ...(v && v.identity ? { identity: v.identity } : {}) };
  } catch { return { channels: {} }; }
}

export function saveCache(file: string, c: CacheFile): void {
  try {
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(c), { mode: 0o600 });
    renameSync(tmp, file);
  } catch { /* a cache that cannot be written is only slower */ }
}

export const CHANNEL_CACHE_MS = 300000;

/** GET /channels/<id>, cached for five minutes; a failure is never cached. */
export async function channelInfo(api: Rest, cacheFile: string, id: string, { fresh = false } = {}): Promise<ChannelInfo & { cached: boolean }> {
  const c = loadCache(cacheFile);
  const hit = c.channels[id];
  if (!fresh && hit && Date.now() - Date.parse(hit.at) < CHANNEL_CACHE_MS) return { ...hit, cached: true };
  const ch = await api.call<any>("GET", `/channels/${id}`);
  const info: ChannelInfo = {
    type: Number(ch.type),
    guild_id: ch.guild_id ? String(ch.guild_id) : null,
    parent_id: ch.parent_id ? String(ch.parent_id) : null,
    recipient: Array.isArray(ch.recipients) && ch.recipients[0] && ch.recipients[0].id ? String(ch.recipients[0].id) : null,
    ...(typeof ch.name === "string" ? { name: ch.name } : {}),
    at: new Date().toISOString(),
  };
  const c2 = loadCache(cacheFile);
  c2.channels[id] = info;
  saveCache(cacheFile, c2);
  return { ...info, cached: false };
}

export const isThreadType = (t: number) => THREAD_TYPES.has(t);

/** The settings' `screen.cache_seconds`, in ms. */
export const cacheMs = (s: DiscordSettings) => (typeof s.screen?.cache_seconds === "number" ? s.screen.cache_seconds * 1000 : CHANNEL_CACHE_MS);
