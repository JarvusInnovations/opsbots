/**
 * A Discord Gateway client with no SDK: Node 22's WebSocket, JSON encoding, API v10.
 *
 * Hello starts the heartbeat (the first after interval × a random fraction, then every interval,
 * each carrying the last sequence number; a heartbeat sent while the last is unacknowledged means
 * a zombie connection, closed and resumed). It identifies, keeps `session_id`,
 * `resume_gateway_url` and the sequence from READY, and resumes after a Reconnect, an Invalid
 * Session that may be resumed, or a close Discord marks reconnectable. An Invalid Session that
 * may not be resumed, and a close that invalidates the session, identify afresh after one to five
 * seconds. Unexpected closes back off from 5 s, doubling, to 300 s. A close Discord marks not
 * reconnectable parks the client (see `park`). Opcodes and close codes:
 * https://docs.discord.com/developers/topics/opcodes-and-status-codes
 *
 * OPSBOT_DISCORD_BACKOFF_MS (5000) and OPSBOT_DISCORD_PARK_MS (3600000) shorten the waits for the
 * kit's tests only.
 */
import { statSync } from "node:fs";

export const INTENTS = {
  GUILDS: 1 << 0,
  GUILD_MESSAGES: 1 << 9,
  GUILD_MESSAGE_REACTIONS: 1 << 10,
  DIRECT_MESSAGES: 1 << 12,
  DIRECT_MESSAGE_REACTIONS: 1 << 13,
  MESSAGE_CONTENT: 1 << 15,
} as const;
/** Every intent the listener asks for: 46593. */
export const LISTENER_INTENTS = Object.values(INTENTS).reduce((a, b) => a | b, 0);

export const OP = { DISPATCH: 0, HEARTBEAT: 1, IDENTIFY: 2, RESUME: 6, RECONNECT: 7, INVALID_SESSION: 9, HELLO: 10, HEARTBEAT_ACK: 11 } as const;

/** Close codes after which reconnecting does not help, with what each means and the fix. */
export const FATAL_CLOSES: Record<number, string> = {
  4004: "authentication failed: the token in token_file is not a valid bot token; reset it in the Developer Portal (Bot, Reset Token) and write the new one to the file",
  4010: "invalid shard",
  4011: "sharding required: the bot is in too many servers for one connection",
  4012: "invalid API version",
  4013: "invalid intents",
  4014: "disallowed intents: switch on the Message Content intent in the Developer Portal (Bot, Privileged Gateway Intents), then restart the listener",
};
/** Reconnectable closes after which the session cannot be resumed: identify again. */
const FRESH_CLOSES = new Set([4007, 4009]);

export interface GatewayOptions {
  /** Read at every identify and resume, so a new token in the file is used after a park. */
  token: () => string;
  tokenFile?: string;
  intents?: number;
  /** The gateway URL, from GET /gateway/bot. */
  gatewayUrl: () => Promise<string>;
  onDispatch: (t: string, d: any) => void;
  /** READY: return a reason to park instead (a user that is not the bot). */
  onReady?: (d: any) => string | null;
  log: (...a: unknown[]) => void;
  /** Called on each change: connected (READY or RESUMED), or parked with the reason. */
  onState?: (state: "connected" | "parked", reason?: string) => void;
  env?: NodeJS.ProcessEnv;
}

export interface Gateway {
  start(): void;
  stop(): void;
  readonly state: { parked: string | null; sessionId: string | null; seq: number | null; identifies: number; resumes: number };
}

export function gateway(o: GatewayOptions): Gateway {
  const env = o.env ?? process.env;
  const backoffBase = Number(env.OPSBOT_DISCORD_BACKOFF_MS) > 0 ? Number(env.OPSBOT_DISCORD_BACKOFF_MS) : 5000;
  const backoffMax = backoffBase * 60;
  const parkMs = Number(env.OPSBOT_DISCORD_PARK_MS) > 0 ? Number(env.OPSBOT_DISCORD_PARK_MS) : 3600000;
  const intents = o.intents ?? LISTENER_INTENTS;
  const state = { parked: null as string | null, sessionId: null as string | null, seq: null as number | null, identifies: 0, resumes: 0 };
  let resumeUrl: string | null = null;
  let cachedUrl: string | null = null;
  let backoff = backoffBase;
  let ws: WebSocket | null = null;
  let beat: ReturnType<typeof setTimeout> | null = null;
  let acked = true;
  let stopped = false;
  /** How the current socket should be followed when it closes: set before we close it ourselves. */
  let next: { resume: boolean; delay: number } | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const stopBeat = () => { if (beat) clearTimeout(beat); beat = null; };
  const send = (sock: WebSocket, p: unknown) => { try { sock.send(JSON.stringify(p)); } catch (e) { o.log("!", "gateway send:", e instanceof Error ? e.message : String(e)); } };
  const heartbeat = (sock: WebSocket) => send(sock, { op: OP.HEARTBEAT, d: state.seq });
  const withQuery = (u: string) => `${u.replace(/\/+$/, "")}/?v=10&encoding=json`;

  function schedule(resume: boolean, delay: number) {
    if (stopped || state.parked) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => { timer = null; void connect(resume); }, delay);
  }

  /** Close the current socket ourselves and follow it with a resume or a fresh identify. */
  function cycle(sock: WebSocket, resume: boolean, delay: number, why: string) {
    o.log(why);
    next = { resume, delay };
    stopBeat();
    try { sock.close(4000, "reconnect"); } catch { /* already closing */ }
  }

  function park(reason: string) {
    state.parked = reason;
    stopBeat();
    o.onState?.("parked", reason);
    o.log("!", `parked: ${reason}. No more identifies until the token file changes or ${Math.round(parkMs / 60000)} minutes pass.`);
    let mtime = 0;
    try { mtime = o.tokenFile ? statSync(o.tokenFile).mtimeMs : 0; } catch { mtime = 0; }
    const since = Date.now();
    const poll = Math.max(50, Math.min(60000, backoffBase * 12, parkMs));
    const look = () => {
      if (stopped) return;
      let now = mtime;
      try { now = o.tokenFile ? statSync(o.tokenFile).mtimeMs : 0; } catch { now = 0; }
      if (now !== mtime || Date.now() - since >= parkMs) {
        o.log(now !== mtime ? "token file changed; trying again" : "parked long enough; trying again");
        state.parked = null;
        state.sessionId = null;
        resumeUrl = null;
        backoff = backoffBase;
        void connect(false);
        return;
      }
      timer = setTimeout(look, poll);
    };
    timer = setTimeout(look, poll);
  }

  async function connect(resume: boolean) {
    if (stopped || state.parked) return;
    const canResume = resume && state.sessionId && resumeUrl;
    let url: string;
    try {
      if (canResume) url = resumeUrl!;
      else {
        if (!cachedUrl) cachedUrl = await o.gatewayUrl();
        url = cachedUrl;
      }
    } catch (e) {
      o.log("!", "gateway url:", e instanceof Error ? e.message : String(e), `retry in ${Math.round(backoff / 1000)}s`);
      schedule(false, backoff);
      backoff = Math.min(backoff * 2, backoffMax);
      return;
    }
    let sock: WebSocket;
    try {
      sock = new WebSocket(withQuery(url));
    } catch (e) {
      o.log("!", "gateway connect:", e instanceof Error ? e.message : String(e));
      schedule(Boolean(canResume), backoff);
      backoff = Math.min(backoff * 2, backoffMax);
      return;
    }
    ws = sock;
    next = null;
    acked = true;
    sock.onmessage = (m: MessageEvent) => {
      if (ws !== sock) return;
      let p: any;
      try { p = JSON.parse(String(m.data)); } catch { return; }
      if (typeof p.s === "number") state.seq = p.s;
      switch (p.op) {
        case OP.HELLO: {
          const interval = Number(p.d && p.d.heartbeat_interval) || 41250;
          const tick = () => {
            if (ws !== sock) return;
            if (!acked) { cycle(sock, true, 0, "no heartbeat ack since the last beat: a zombie connection; resuming"); return; }
            acked = false;
            heartbeat(sock);
            beat = setTimeout(tick, interval);
          };
          stopBeat();
          beat = setTimeout(tick, Math.floor(interval * Math.random()));
          if (canResume) {
            state.resumes++;
            send(sock, { op: OP.RESUME, d: { token: o.token(), session_id: state.sessionId, seq: state.seq } });
          } else {
            state.identifies++;
            state.seq = null;
            send(sock, { op: OP.IDENTIFY, d: { token: o.token(), intents, properties: { os: process.platform, browser: "opsbots", device: "opsbots" } } });
          }
          return;
        }
        case OP.HEARTBEAT_ACK: acked = true; return;
        case OP.HEARTBEAT: heartbeat(sock); return;
        case OP.RECONNECT: cycle(sock, true, 0, "the gateway asked to reconnect; resuming"); return;
        case OP.INVALID_SESSION: {
          if (p.d === true) { cycle(sock, true, 0, "invalid session, resumable; resuming"); return; }
          state.sessionId = null;
          resumeUrl = null;
          cycle(sock, false, Math.floor((backoffBase / 5) * (1 + Math.random() * 4)), "invalid session; identifying again");
          return;
        }
        case OP.DISPATCH: {
          if (p.t === "READY") {
            const refuse = o.onReady ? o.onReady(p.d) : null;
            if (refuse) {
              next = null;
              stopBeat();
              park(refuse);
              try { sock.close(1000, "parked"); } catch { /* closing */ }
              return;
            }
            state.sessionId = p.d && typeof p.d.session_id === "string" ? p.d.session_id : null;
            resumeUrl = p.d && typeof p.d.resume_gateway_url === "string" ? p.d.resume_gateway_url : null;
            backoff = backoffBase;
            o.onState?.("connected");
            o.log("ready", `session ${state.sessionId ? "open" : "without id"}`);
          } else if (p.t === "RESUMED") {
            backoff = backoffBase;
            o.onState?.("connected");
            o.log("resumed");
          }
          try { o.onDispatch(String(p.t), p.d); } catch (e) { o.log("!", "dispatch:", e instanceof Error ? e.message : String(e)); }
          return;
        }
        default:
          o.log("gateway op", p.op);
      }
    };
    sock.onerror = () => { /* the close that follows says what happened */ };
    sock.onclose = (ev: CloseEvent) => {
      if (ws !== sock) return;
      ws = null;
      stopBeat();
      if (stopped || state.parked) return;
      const code = ev.code;
      if (next) {
        const n = next;
        next = null;
        schedule(n.resume, n.delay);
        return;
      }
      if (FATAL_CLOSES[code]) { park(`gateway closed ${code}, ${FATAL_CLOSES[code]}`); return; }
      const fresh = FRESH_CLOSES.has(code) || code === 1000 || code === 1001;
      if (fresh) { state.sessionId = null; resumeUrl = null; }
      o.log(`gateway closed ${code || "with no code"}; ${fresh ? "identifying again" : "resuming"} in ${Math.round(backoff / 1000)}s`);
      schedule(!fresh, backoff);
      backoff = Math.min(backoff * 2, backoffMax);
    };
  }

  return {
    state,
    start() { stopped = false; void connect(false); },
    stop() {
      stopped = true;
      stopBeat();
      if (timer) clearTimeout(timer);
      if (ws) { try { ws.close(1000, "stopped"); } catch { /* closing */ } }
    },
  };
}
