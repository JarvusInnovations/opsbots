/**
 * `streams.discord` in opsbot.json: the values, their defaults, and every problem with them.
 * Pure. The one validator: the opsbot-discord bundle reads it at start and in `status`, and the
 * opsbot-core bundle imports it so `settings validate` refuses a bad block
 * (specs/skills/opsbot-discord.md#settings-streamsdiscord-in-opsbotjson).
 */
import { homedir } from "node:os";
import { dirname, join } from "node:path";

/** A Discord id: a snowflake, 17 to 20 digits. */
export const SNOWFLAKE = /^\d{17,20}$/;

export const LISTEN_MODES = ["operators", "trusted", "anyone"] as const;
export type ListenTo = (typeof LISTEN_MODES)[number];

/** The Slack names the settings may use for an emoji, so a bot's settings carry over. */
export const EMOJI_NAMES: Record<string, string> = {
  eyes: "👀",
  gear: "⚙️",
  robot_face: "🤖",
  white_check_mark: "✅",
  warning: "⚠️",
  hourglass: "⌛",
};

export interface Peer {
  name: string;
  userId: string;
  channels: string[];
}

export interface ScreenSettings {
  command?: unknown;
  policy?: { internal?: unknown; external?: unknown };
  timeout_seconds?: unknown;
  cache_seconds?: unknown;
  key_file?: unknown;
}

export interface DiscordSettings {
  name: string;
  botUserId: string;
  operatorUserId: string;
  operators: string[];
  guildIds: string[];
  tokenFile: string;
  eventsFile: string;
  watchFile: string;
  taggedFile: string;
  ownThreadsFile: string;
  cacheFile: string;
  listenTo: ListenTo;
  trusted: string[];
  watch: string[];
  watchWakeSeconds: number;
  peers: Peer[];
  peerTurns: number;
  peerPostsPerHour: number;
  receiptEmoji: string;
  ackEmoji: string;
  peerReceiptEmoji: string;
  ackTimeoutMs: number;
  wakeGraceSeconds: number;
  lookbackMinutes: number;
  internalChannels: string[];
  allowEveryone: boolean;
  allowRoles: string[];
  screen: ScreenSettings | null;
}

export const KEYS = [
  "//", "bot_user_id", "operator_user_id", "operators", "guild_ids", "token_file", "events_file",
  "listen_to", "trusted", "watch", "watch_wake_seconds", "peers", "peer_turns",
  "peer_posts_per_hour", "receipt_emoji", "ack_emoji", "peer_receipt_emoji", "ack_timeout_minutes",
  "wake_grace_seconds", "lookback_minutes", "internal_channels", "allow_mentions", "screen",
] as const;

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);

/** `~/x` to an absolute path. */
export function expandHome(p: string, home = homedir()): string {
  return p === "~" ? home : p.startsWith("~/") ? join(home, p.slice(2)) : p;
}

/** An emoji setting to what Discord takes: a Unicode emoji, `name:id`, or a known Slack name. */
export function emojiOf(v: unknown, fallback: string): string {
  if (typeof v !== "string" || !v.trim()) return EMOJI_NAMES[fallback] ?? fallback;
  const s = v.trim().replace(/^:|:$/g, "");
  return EMOJI_NAMES[s] ?? s;
}

/** Whether an emoji setting can be used: a known name, `name:id`, or no ASCII word at all. */
export function emojiProblem(v: unknown): string | null {
  if (v === undefined) return null;
  if (typeof v !== "string" || !v.trim()) return "must be a non-empty string";
  const s = v.trim().replace(/^:|:$/g, "");
  if (EMOJI_NAMES[s]) return null;
  if (/^[\w~-]{2,32}:\d{17,20}$/.test(s)) return null;
  if (/^[\x20-\x7e]+$/.test(s)) return `${JSON.stringify(v)} is not an emoji: use the emoji itself, a custom one as name:id, or one of ${Object.keys(EMOJI_NAMES).join(", ")}`;
  return null;
}

const idList = (raw: unknown, what: string, label: string, problems: string[], { nonEmpty = false } = {}): string[] => {
  if (raw === undefined) {
    if (nonEmpty) problems.push(`${label} is required: a list of ${what} ids`);
    return [];
  }
  if (!Array.isArray(raw)) {
    problems.push(`${label} must be a list of ${what} ids`);
    return [];
  }
  const out: string[] = [];
  for (const v of raw) {
    if (typeof v !== "string" || !SNOWFLAKE.test(v)) problems.push(`${label}: not a ${what} id (a snowflake, 17 to 20 digits, as a string): ${JSON.stringify(v)}`);
    else if (out.includes(v)) problems.push(`${label}: listed twice: ${v}`);
    else out.push(v);
  }
  if (nonEmpty && raw.length === 0) problems.push(`${label} must list at least one ${what} id`);
  return out;
};

const wholeNumber = (raw: unknown, label: string, min: number, problems: string[]): void => {
  if (raw === undefined) return;
  if (typeof raw !== "number" || !Number.isInteger(raw) || raw < min) problems.push(`${label} must be a whole number ${min} or more (got ${JSON.stringify(raw)})`);
};

const pathString = (raw: unknown, label: string, problems: string[]): void => {
  if (raw === undefined) return;
  if (typeof raw !== "string" || !raw.trim()) problems.push(`${label} must be a path`);
};

/**
 * Every problem with a `streams.discord` block, each one line starting with the key. An empty
 * list is a usable block. `label` prefixes the keys (`streams.discord.` in the core).
 */
export function discordProblems(raw: unknown, label = "streams.discord."): string[] {
  const problems: string[] = [];
  if (!isObj(raw)) return [`${label.replace(/\.$/, "")} must be an object`];
  for (const k of Object.keys(raw)) if (!(KEYS as readonly string[]).includes(k)) problems.push(`${label}${k} is not a setting opsbot-discord knows`);

  const one = (k: string, required: boolean): string => {
    const v = raw[k];
    if (v === undefined) {
      if (required) problems.push(`${label}${k} is required: a user id (a snowflake, as a string)`);
      return "";
    }
    if (typeof v !== "string" || !SNOWFLAKE.test(v)) {
      problems.push(`${label}${k} must be a user id (a snowflake, 17 to 20 digits, as a string): ${JSON.stringify(v)}`);
      return "";
    }
    return v;
  };
  const bot = one("bot_user_id", true);
  const operator = one("operator_user_id", true);
  if (bot && operator && bot === operator) problems.push(`${label}operator_user_id is the bot itself`);
  const operators = idList(raw.operators, "user", `${label}operators`, problems);
  if (bot && operators.includes(bot)) problems.push(`${label}operators lists the bot itself`);
  idList(raw.guild_ids, "guild", `${label}guild_ids`, problems, { nonEmpty: true });
  pathString(raw.token_file, `${label}token_file`, problems);
  pathString(raw.events_file, `${label}events_file`, problems);

  if (raw.listen_to !== undefined && !(LISTEN_MODES as readonly unknown[]).includes(raw.listen_to)) {
    problems.push(`${label}listen_to must be "operators", "trusted" or "anyone" (got ${JSON.stringify(raw.listen_to)})`);
  }
  const trusted = idList(raw.trusted, "user", `${label}trusted`, problems);
  if (Array.isArray(raw.trusted) && raw.trusted.length === 0) problems.push(`${label}trusted is an empty list`);
  for (const t of trusted) {
    if (t === bot) problems.push(`${label}trusted lists the bot itself`);
    if (t === operator || operators.includes(t)) problems.push(`${label}trusted lists an operator, ${t}; an operator is heard as one already`);
  }

  idList(raw.watch, "channel", `${label}watch`, problems);
  if (Array.isArray(raw.watch) && raw.watch.length === 0) problems.push(`${label}watch is an empty list`);
  wholeNumber(raw.watch_wake_seconds, `${label}watch_wake_seconds`, 0, problems);
  idList(raw.internal_channels, "channel", `${label}internal_channels`, problems);

  if (raw.peers !== undefined) {
    if (!Array.isArray(raw.peers)) problems.push(`${label}peers must be a list`);
    else {
      const names = new Set<string>();
      raw.peers.forEach((p, i) => {
        const name = isObj(p) && typeof p.name === "string" && p.name.trim() ? p.name : `peer ${i + 1}`;
        const bad = (m: string) => problems.push(`${label}peers: ${name}: ${m}`);
        if (!isObj(p)) return bad("not an object");
        for (const k of Object.keys(p)) if (!["name", "user_id", "channels", "//"].includes(k)) bad(`${k} is not a peer setting (name, user_id, channels)`);
        if (typeof p.name !== "string" || !p.name.trim()) return bad("name must be a non-empty string");
        if (names.has(p.name)) return bad("name is used twice");
        names.add(p.name);
        if (typeof p.user_id !== "string" || !SNOWFLAKE.test(p.user_id)) return bad("user_id must be the peer bot's user id (a snowflake, as a string)");
        if (p.user_id === bot) return bad("user_id is this bot's own");
        if (p.user_id === operator || operators.includes(p.user_id)) return bad("user_id is an operator; a peer is never an operator");
        if (!Array.isArray(p.channels) || p.channels.length === 0) return bad("channels must list at least one channel id");
        const sub: string[] = [];
        idList(p.channels, "channel", "channels", sub);
        for (const s of sub) bad(s);
      });
    }
  }
  wholeNumber(raw.peer_turns, `${label}peer_turns`, 1, problems);
  wholeNumber(raw.peer_posts_per_hour, `${label}peer_posts_per_hour`, 1, problems);
  wholeNumber(raw.ack_timeout_minutes, `${label}ack_timeout_minutes`, 1, problems);
  wholeNumber(raw.wake_grace_seconds, `${label}wake_grace_seconds`, 0, problems);
  wholeNumber(raw.lookback_minutes, `${label}lookback_minutes`, 0, problems);
  for (const k of ["receipt_emoji", "ack_emoji", "peer_receipt_emoji"]) {
    const p = emojiProblem(raw[k]);
    if (p) problems.push(`${label}${k} ${p}`);
  }

  if (raw.allow_mentions !== undefined) {
    const a = raw.allow_mentions;
    if (!isObj(a)) problems.push(`${label}allow_mentions must be an object: {"everyone": true} and/or {"roles": [ids]}`);
    else {
      for (const k of Object.keys(a)) if (!["everyone", "roles", "//"].includes(k)) problems.push(`${label}allow_mentions.${k} is not a setting (everyone, roles)`);
      if (a.everyone !== undefined && typeof a.everyone !== "boolean") problems.push(`${label}allow_mentions.everyone must be true or false`);
      idList(a.roles, "role", `${label}allow_mentions.roles`, problems);
    }
  }

  if (raw.screen !== undefined) {
    const s = raw.screen;
    if (!isObj(s)) problems.push(`${label}screen must be an object`);
    else {
      for (const k of Object.keys(s)) if (!["command", "policy", "timeout_seconds", "cache_seconds", "key_file", "//"].includes(k)) problems.push(`${label}screen.${k} is not a screen setting`);
      if (typeof s.command !== "string" || !s.command.trim()) problems.push(`${label}screen.command must be a path inside the repo`);
      if (s.policy !== undefined) {
        if (!isObj(s.policy)) problems.push(`${label}screen.policy must be an object with internal and/or external lists`);
        else for (const k of Object.keys(s.policy)) {
          const v = (s.policy as Json)[k];
          if (k === "//") continue;
          if (k !== "internal" && k !== "external") problems.push(`${label}screen.policy.${k} is not a class (internal, external)`);
          else if (!Array.isArray(v) || v.some((x) => typeof x !== "string" || !x)) problems.push(`${label}screen.policy.${k} must be a list of repo paths`);
        }
      }
      wholeNumber(s.timeout_seconds, `${label}screen.timeout_seconds`, 1, problems);
      wholeNumber(s.cache_seconds, `${label}screen.cache_seconds`, 0, problems);
      pathString(s.key_file, `${label}screen.key_file`, problems);
    }
  }
  return problems;
}

const num = (v: unknown, d: number): number => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : d);
const ids = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && SNOWFLAKE.test(x)) : []);

/** Every value, with its default. Values that fail validation fall back to the default. */
export function discordSettings(cfg: Json, home = homedir()): DiscordSettings {
  const name = typeof cfg.name === "string" ? cfg.name : "bot";
  const streams = isObj(cfg.streams) ? cfg.streams : {};
  const s: Json = isObj(streams.discord) ? streams.discord : {};
  const str = (v: unknown) => (typeof v === "string" && v.trim() ? v : "");
  const eventsFile = expandHome(str(s.events_file) || `~/.cache/${name}/discord-events.jsonl`, home);
  const dir = dirname(eventsFile);
  const botUserId = typeof s.bot_user_id === "string" && SNOWFLAKE.test(s.bot_user_id) ? s.bot_user_id : "";
  const operatorUserId = typeof s.operator_user_id === "string" && SNOWFLAKE.test(s.operator_user_id) ? s.operator_user_id : "";
  const operators = ids(s.operators).filter((u) => u !== botUserId);
  const allOps = [...new Set([operatorUserId, ...operators].filter(Boolean))];
  const peers: Peer[] = [];
  if (Array.isArray(s.peers)) {
    const seen = new Set<string>();
    for (const p of s.peers) {
      if (!isObj(p) || typeof p.name !== "string" || !p.name.trim() || seen.has(p.name)) continue;
      if (typeof p.user_id !== "string" || !SNOWFLAKE.test(p.user_id) || p.user_id === botUserId || allOps.includes(p.user_id)) continue;
      const channels = ids(p.channels);
      if (!channels.length) continue;
      seen.add(p.name);
      peers.push({ name: p.name, userId: p.user_id, channels });
    }
  }
  const allow = isObj(s.allow_mentions) ? s.allow_mentions : {};
  const listen = (LISTEN_MODES as readonly unknown[]).includes(s.listen_to) ? (s.listen_to as ListenTo) : "anyone";
  return {
    name,
    botUserId,
    operatorUserId,
    operators: allOps,
    guildIds: ids(s.guild_ids),
    tokenFile: expandHome(str(s.token_file) || `~/.config/${name}/discord-bot-token`, home),
    eventsFile,
    watchFile: join(dir, "discord-watch.jsonl"),
    taggedFile: join(dir, "discord-tagged-threads.jsonl"),
    ownThreadsFile: join(dir, "discord-own-threads.jsonl"),
    cacheFile: join(dir, "discord-channels.json"),
    listenTo: listen,
    trusted: ids(s.trusted).filter((u) => u !== botUserId && !allOps.includes(u)),
    watch: ids(s.watch),
    watchWakeSeconds: Number.isInteger(s.watch_wake_seconds) && (s.watch_wake_seconds as number) >= 0 ? (s.watch_wake_seconds as number) : 60,
    peers,
    peerTurns: Number.isInteger(s.peer_turns) && (s.peer_turns as number) > 0 ? (s.peer_turns as number) : 6,
    peerPostsPerHour: Number.isInteger(s.peer_posts_per_hour) && (s.peer_posts_per_hour as number) > 0 ? (s.peer_posts_per_hour as number) : 20,
    receiptEmoji: emojiProblem(s.receipt_emoji) ? EMOJI_NAMES.eyes! : emojiOf(s.receipt_emoji, "eyes"),
    ackEmoji: emojiProblem(s.ack_emoji) ? EMOJI_NAMES.gear! : emojiOf(s.ack_emoji, "gear"),
    peerReceiptEmoji: emojiProblem(s.peer_receipt_emoji) ? EMOJI_NAMES.robot_face! : emojiOf(s.peer_receipt_emoji, "robot_face"),
    ackTimeoutMs: (Number.isInteger(s.ack_timeout_minutes) && (s.ack_timeout_minutes as number) > 0 ? (s.ack_timeout_minutes as number) : 30) * 60000,
    wakeGraceSeconds: Number.isInteger(s.wake_grace_seconds) && (s.wake_grace_seconds as number) >= 0 ? (s.wake_grace_seconds as number) : 20,
    lookbackMinutes: num(s.lookback_minutes, 30),
    internalChannels: ids(s.internal_channels),
    allowEveryone: allow.everyone === true,
    allowRoles: ids(allow.roles),
    screen: isObj(s.screen) ? (s.screen as ScreenSettings) : null,
  };
}
