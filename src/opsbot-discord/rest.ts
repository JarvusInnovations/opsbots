/**
 * Discord's HTTP API, with no SDK: `fetch`, the bot token, Discord's user agent, and its rate
 * limits honoured. A 429 waits `retry_after` (or `Retry-After`) and tries again, at most three
 * times and never more than 60 seconds a wait; a 5xx or a network error is tried twice more
 * after a short pause. Nothing here prints or keeps the token.
 *
 * OPSBOT_DISCORD_API_URL replaces https://discord.com/api/v10, for the kit's tests only.
 */
import { VERSION } from "./version.js";

export const API_URL = "https://discord.com/api/v10";
export const MAX_RATE_WAIT_S = 60;
export const RATE_RETRIES = 3;
export const SERVER_RETRIES = 2;
const TIMEOUT_MS = 20000;

export function apiBase(env: NodeJS.ProcessEnv = process.env): string {
  return String(env.OPSBOT_DISCORD_API_URL || API_URL).replace(/\/+$/, "");
}

export class DiscordError extends Error {
  constructor(message: string, readonly status: number, readonly code?: number) {
    super(message);
  }
}

export interface Rest {
  call<T = any>(method: string, path: string, opts?: { json?: unknown; form?: FormData; query?: Record<string, string> }): Promise<T>;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** What the body says went wrong, without anything that could echo a secret. */
function why(status: number, body: any, path: string): string {
  const msg = body && typeof body.message === "string" ? body.message : "";
  const code = body && typeof body.code === "number" ? ` (code ${body.code})` : "";
  return `${path.split("?")[0]}: HTTP ${status}${msg ? `, ${msg}` : ""}${code}`;
}

/**
 * A client for one token. `log` gets one line per rate-limit wait and retry (no token, no body).
 */
export function rest(token: string, { log = (_: string) => {}, env = process.env }: { log?: (s: string) => void; env?: NodeJS.ProcessEnv } = {}): Rest {
  const base = apiBase(env);
  const headers = {
    Authorization: `Bot ${token}`,
    "User-Agent": `DiscordBot (https://github.com/JarvusInnovations/opsbots, ${VERSION})`,
  };
  return {
    async call(method, path, opts = {}) {
      const q = opts.query && Object.keys(opts.query).length ? `?${new URLSearchParams(opts.query).toString()}` : "";
      const url = `${base}${path}${q}`;
      let rateTries = 0, serverTries = 0;
      for (;;) {
        let res: Response;
        try {
          const init: RequestInit = { method, headers: { ...headers }, signal: AbortSignal.timeout(TIMEOUT_MS) };
          if (opts.form) init.body = opts.form;
          else if (opts.json !== undefined) {
            (init.headers as Record<string, string>)["Content-Type"] = "application/json";
            init.body = JSON.stringify(opts.json);
          }
          res = await fetch(url, init);
        } catch (e) {
          const m = e instanceof Error ? (e.name === "TimeoutError" ? "timed out" : e.message) : String(e);
          if (serverTries < SERVER_RETRIES) {
            serverTries++;
            log(`${method} ${path.split("?")[0]}: ${m}; trying again`);
            await sleep(500 * serverTries);
            continue;
          }
          throw new DiscordError(`${path.split("?")[0]}: ${m}`, 0);
        }
        const text = await res.text();
        let body: any = null;
        try { body = text ? JSON.parse(text) : null; } catch { body = null; }
        if (res.status === 429) {
          const after = Number(body && body.retry_after !== undefined ? body.retry_after : res.headers.get("retry-after"));
          const wait = Number.isFinite(after) && after >= 0 ? after : 1;
          if (rateTries >= RATE_RETRIES || wait > MAX_RATE_WAIT_S) {
            throw new DiscordError(`${path.split("?")[0]}: rate limited${body && body.global ? " (global)" : ""}, retry after ${wait} s; not retried again`, 429);
          }
          rateTries++;
          log(`${method} ${path.split("?")[0]}: rate limited${body && body.global ? " (global)" : ""}; waiting ${wait} s`);
          await sleep(Math.ceil(wait * 1000));
          continue;
        }
        if (res.status >= 500 && serverTries < SERVER_RETRIES) {
          serverTries++;
          log(`${method} ${path.split("?")[0]}: HTTP ${res.status}; trying again`);
          await sleep(500 * serverTries);
          continue;
        }
        if (res.status >= 400) throw new DiscordError(why(res.status, body, path), res.status, body && typeof body.code === "number" ? body.code : undefined);
        return body;
      }
    },
  };
}
