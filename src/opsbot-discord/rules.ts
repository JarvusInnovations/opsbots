/**
 * What the listener keeps, as pure functions over Gateway dispatches and the three state files'
 * text. No file, no network. The rules are opsbot-slack's in Discord's names
 * (specs/skills/opsbot-discord.md#the-listener-monitord10-discord-listener).
 */
import type { DiscordSettings, Peer } from "./config.js";

export const DISCORD_EPOCH = 1420070400000n;
/** How long a tag or an own root is remembered, by its snowflake's time. */
export const TAG_DAYS = 90;
/** How long the watch file keeps a line, by recorded_at. */
export const WATCH_KEEP_DAYS = 14;
/** The message types that are someone writing: DEFAULT and REPLY. */
export const MESSAGE_TYPES = new Set([0, 19]);
/** Thread channel types: announcement, public and private threads. */
export const THREAD_TYPES = new Set([10, 11, 12]);
export const DM_TYPE = 1;

/** A snowflake's time, ISO 8601. */
export function snowflakeIso(id: string): string {
  try { return new Date(Number((BigInt(id) >> 22n) + DISCORD_EPOCH)).toISOString(); } catch { return new Date(0).toISOString(); }
}
export const snowflakeMs = (id: string): number => Date.parse(snowflakeIso(id));

export type Who = "self" | "peer" | "person" | "operator" | "bot";

export interface Item {
  key: string;
  at: string;
  event: "message" | "reaction";
  kind: "dm" | "group" | "watch";
  conv: string;
  guild?: string;
  thread?: string;
  parent?: string;
  from: string;
  from_name?: string;
  from_display?: string;
  text: string;
  id: string;
  reply_to?: string;
  reaction?: string;
  files?: Array<{ id: string; name: string; mimetype?: string; size?: number; url?: string }>;
  from_peer?: string;
  from_bot?: string;
  from_operator?: false;
  from_trusted?: true;
  trusted_by?: string;
  heard_as?: string;
  tagged_late?: true;
  empty_content?: true;
}

export type Decision =
  | { act: "root"; root: { conv: string; thread: string } }
  | { act: "skip" }
  | { act: "drop"; line: string | null }
  | { act: "record"; item: Item; tag?: { conv: string; thread: string; id: string; by: string } }
  | { act: "watch"; item: Item };

/** Who wrote a message, by its author. */
export function sender(author: { id?: string; bot?: boolean } | undefined, webhookId: unknown, s: Pick<DiscordSettings, "botUserId" | "operators" | "peers">): Who {
  const id = author && typeof author.id === "string" ? author.id : "";
  if (s.botUserId && id === s.botUserId) return "self";
  if (id && s.peers.some((p) => p.userId === id)) return "peer";
  if ((author && author.bot === true) || webhookId) return "bot";
  return s.operators.includes(id) ? "operator" : "person";
}

/** The peer whose user id this is, or null. */
export const peerOf = (id: string, peers: Peer[]): Peer | null => peers.find((p) => p.userId === id) ?? null;

/** Where a channel sits: a thread (with its parent), a DM, or a plain guild channel. */
export interface Place { thread: boolean; parent: string | null; dm: boolean }

/** The attachments column: `[{id, name, mimetype?, size?, url?}]`, or undefined. */
export function filesOf(d: any): Item["files"] {
  if (!d || !Array.isArray(d.attachments) || d.attachments.length === 0) return undefined;
  const out: NonNullable<Item["files"]> = [];
  for (const a of d.attachments) {
    if (!a || typeof a.id !== "string") continue;
    out.push({ id: a.id, name: typeof a.filename === "string" ? a.filename : a.id, ...(typeof a.content_type === "string" ? { mimetype: a.content_type } : {}), ...(typeof a.size === "number" ? { size: a.size } : {}), ...(typeof a.url === "string" ? { url: a.url } : {}) });
  }
  return out.length ? out : undefined;
}

/** Whether a message mentions the bot, from Discord's own `mentions` list. */
export const mentionsBot = (d: any, botUserId: string): boolean =>
  Boolean(botUserId) && Array.isArray(d?.mentions) && d.mentions.some((u: any) => u && u.id === botUserId);

/** The base of a recorded message line. */
function messageItem(d: any, place: Place, kind: Item["kind"]): Item {
  const conv = String(d.channel_id);
  const files = filesOf(d);
  const author = d.author || {};
  const text = typeof d.content === "string" ? d.content : "";
  return {
    key: `discord:${conv}:${d.id}:msg`,
    at: typeof d.timestamp === "string" ? d.timestamp : snowflakeIso(String(d.id)),
    event: "message",
    kind,
    conv,
    ...(d.guild_id ? { guild: String(d.guild_id) } : {}),
    ...(place.thread ? { thread: conv } : {}),
    ...(place.thread && place.parent ? { parent: place.parent } : {}),
    from: String(author.id || d.webhook_id || ""),
    ...(typeof author.username === "string" ? { from_name: author.username } : {}),
    ...(typeof author.global_name === "string" && author.global_name ? { from_display: author.global_name } : {}),
    text,
    id: String(d.id),
    ...(d.message_reference && typeof d.message_reference.message_id === "string" ? { reply_to: d.message_reference.message_id } : {}),
    ...(files ? { files } : {}),
    // Without the Message Content intent a guild message's words arrive empty: say so on the item.
    ...(!text && !files && !d.embeds?.length && !d.sticker_items?.length ? { empty_content: true as const } : {}),
  };
}

export interface MessageContext {
  s: Pick<DiscordSettings, "botUserId" | "operators" | "peers" | "guildIds" | "watch">;
  place: Place;
  /** What a thread is to the bot: tagged, own, peer, or null. */
  threadState: (thread: string) => "tagged" | "own" | "peer" | null;
}

/**
 * The decision for one MESSAGE_CREATE. In a DM: a person is kept (listen_to decides later); a bot
 * or a peer is dropped. In a guild in guild_ids: a person's mention of the bot is kept whoever
 * the person is and tags its thread (in a thread, that thread; at the top of a channel, the
 * thread that would start from it, which has the message's id); every message in a tagged or
 * own thread is kept from anyone; a person's reply to the bot's own top-level post is heard as
 * its own thread; a peer outside such threads follows the peer rules; anything else is dropped,
 * or a watch line in a watched channel. The bot's own top-level post is a thread root.
 */
export function decideMessage(d: any, ctx: MessageContext): Decision {
  const { s, place } = ctx;
  if (!d || typeof d !== "object" || typeof d.id !== "string" || typeof d.channel_id !== "string") return { act: "skip" };
  const who = sender(d.author, d.webhook_id, s);
  const conv = d.channel_id as string;
  if (who === "self") {
    if (d.guild_id && !place.thread && !place.dm && MESSAGE_TYPES.has(Number(d.type ?? 0))) return { act: "root", root: { conv, thread: d.id } };
    return { act: "skip" };
  }
  if (!MESSAGE_TYPES.has(Number(d.type ?? 0))) return { act: "drop", line: null };
  const author = d.author || {};
  const fromId = String(author.id || d.webhook_id || "-");
  if (!d.guild_id) {
    if (who === "peer") return { act: "drop", line: `dropped peer ${conv} ${peerOf(fromId, s.peers)!.name} dm` };
    if (who === "bot") return { act: "drop", line: `dropped bot ${conv} ${fromId}` };
    return { act: "record", item: { ...messageItem(d, place, "dm"), heard_as: "dm" } };
  }
  if (!s.guildIds.includes(String(d.guild_id))) return { act: "drop", line: `dropped guild ${d.guild_id} ${conv}` };

  const thread = place.thread ? conv : null;
  const channel = place.thread ? place.parent : conv;
  const state = thread ? ctx.threadState(thread) : null;
  const person = who === "person" || who === "operator";
  const peer = who === "peer" ? peerOf(fromId, s.peers) : null;
  const mentioned = mentionsBot(d, s.botUserId);
  const replyToBot = Boolean(d.referenced_message && d.referenced_message.author && d.referenced_message.author.id === s.botUserId);
  const mark = (item: Item): Item => ({
    ...item,
    ...(peer ? { from_peer: peer.name } : {}),
    ...(who === "bot" ? { from_bot: fromId } : {}),
  });

  let heardAs: string | null = null;
  let tagged_late = false;
  if (person && mentioned) {
    heardAs = "mention";
    tagged_late = Boolean(thread) && state !== "tagged" && state !== "own";
  } else if (state === "tagged" || state === "own") heardAs = `${state} thread`;
  else if (person && replyToBot && !thread) heardAs = "own thread";
  else if (peer) {
    const inChannels = channel ? peer.channels.includes(channel) : false;
    const inThread = Boolean(thread) && state !== null;
    const why = !inChannels ? "not its channel" : !mentioned && !inThread && !replyToBot ? "no mention or thread" : null;
    if (why) {
      if (channel && s.watch.includes(channel)) return { act: "watch", item: mark({ ...messageItem(d, place, "watch") }) };
      return { act: "drop", line: `dropped peer ${conv} ${peer.name} ${why}` };
    }
    heardAs = "peer";
  } else if (person && state === "peer") heardAs = "peer thread";

  if (!heardAs) {
    if (channel && s.watch.includes(channel)) return { act: "watch", item: mark(messageItem(d, place, "watch")) };
    return { act: "drop", line: who === "bot" ? `dropped bot ${conv} ${fromId}` : null };
  }
  const item = mark({ ...messageItem(d, place, "group"), heard_as: heardAs, ...(tagged_late ? { tagged_late: true as const } : {}) });
  if (heardAs === "mention") return { act: "record", item, tag: { conv: channel || conv, thread: thread || d.id, id: d.id, by: fromId } };
  return { act: "record", item };
}

/**
 * The decision for one MESSAGE_REACTION_ADD: a person's reaction on the bot's own message is kept
 * (listen_to decides later); any other reaction is not an item.
 */
export function decideReaction(d: any, s: Pick<DiscordSettings, "botUserId" | "operators" | "peers" | "guildIds">): Decision {
  if (!d || typeof d !== "object" || !s.botUserId || d.message_author_id !== s.botUserId) return { act: "skip" };
  const user = String(d.user_id || "");
  if (!user || user === s.botUserId) return { act: "skip" };
  const conv = String(d.channel_id || "");
  if (d.guild_id && !s.guildIds.includes(String(d.guild_id))) return { act: "drop", line: `dropped guild ${d.guild_id} ${conv}` };
  const peer = peerOf(user, s.peers);
  if (peer) return { act: "drop", line: `dropped peer ${conv} ${peer.name} reaction` };
  if (d.member && d.member.user && d.member.user.bot === true) return { act: "drop", line: `dropped bot ${conv} ${user} reaction` };
  const e = d.emoji || {};
  const emoji = e.id ? `${e.name || "emoji"}:${e.id}` : String(e.name || "");
  if (!emoji || !d.message_id) return { act: "skip" };
  return {
    act: "record",
    item: {
      key: `discord:${conv}:${d.message_id}:${emoji}:${user}`,
      at: new Date().toISOString(),
      event: "reaction",
      kind: d.guild_id ? "group" : "dm",
      conv,
      ...(d.guild_id ? { guild: String(d.guild_id) } : {}),
      from: user,
      ...(d.member?.user?.username ? { from_name: String(d.member.user.username) } : {}),
      text: `:${e.name || emoji}:`,
      id: String(d.message_id),
      reaction: emoji,
      heard_as: "reaction",
    },
  };
}

/**
 * listen_to on a kept item. A DM or a reaction from someone listen_to does not hear is dropped
 * (null). Anything the channel rule kept is never dropped: a person who is not an operator is
 * marked from_operator: false (and from_trusted, trusted_by "list" when trusted lists them).
 */
export function applyListen(item: Item, s: Pick<DiscordSettings, "listenTo" | "operators" | "trusted">): Item | null {
  const operator = s.operators.includes(item.from);
  const byChannel = item.event === "message" && item.kind === "group";
  if (item.from_peer || item.from_bot) return item;
  if (operator || s.listenTo === "anyone") return item;
  const trusted = s.listenTo === "trusted" && s.trusted.includes(item.from);
  if (trusted) return { ...item, from_operator: false, from_trusted: true, trusted_by: "list" };
  if (byChannel) return { ...item, from_operator: false };
  return null;
}

export const droppedNonOperator = (item: Item): string =>
  ["dropped non-operator", item.conv, item.from || "-", item.event === "reaction" ? "reaction" : item.kind === "dm" ? "dm" : "message"].join(" ");

/** The journal line for a recorded item: ids, who, and why; never the text. */
export function recordedLine(item: Item): string {
  return ["recorded", item.event, item.kind, item.conv, item.from || "-",
    ...(item.from_peer ? [`peer ${item.from_peer}`] : []),
    ...(item.from_bot ? [`bot ${item.from_bot}`] : []),
    ...(item.from_operator === false ? ["not an operator"] : []),
    ...(item.empty_content ? ["no content (is the Message Content intent on?)"] : []),
    `(${item.kind === "watch" ? "watch" : item.heard_as})`].join(" ");
}

const lines = (text: string) => text.split("\n").filter((l) => l.trim());
const parse = (l: string): any => { try { return JSON.parse(l); } catch { return null; } };

/** Whether the tags file holds this thread. */
export function threadTagged(tags: string, thread: string): boolean {
  for (const l of lines(tags)) { if (!l.includes(thread)) continue; const r = parse(l); if (r && r.thread === thread) return true; }
  return false;
}

/** Whether the own-threads file holds this thread. */
export function rootIsMine(roots: string, thread: string): boolean {
  for (const l of lines(roots)) { if (!l.includes(thread)) continue; const r = parse(l); if (r && r.thread === thread) return true; }
  return false;
}

/** "tagged" when the events file holds a person's mention in (or starting) this thread, "peer" when it holds a peer's item in it. */
export function eventsThread(events: string, thread: string): "tagged" | "peer" | null {
  let peer = false;
  for (const l of lines(events)) {
    if (!l.includes(thread)) continue;
    const r = parse(l);
    if (!r || typeof r.key !== "string") continue;
    const inIt = r.thread === thread || (r.heard_as === "mention" && !r.thread && r.id === thread);
    if (!inIt) continue;
    if (r.from_peer) { peer = true; continue; }
    if (r.heard_as === "mention" && !r.from_bot) return "tagged";
  }
  return peer ? "peer" : null;
}

/** What a thread is to the bot, from the three files' text. */
export function threadStateOf(files: { events: string; roots: string; tags: string }, thread: string): "tagged" | "own" | "peer" | null {
  const fromEvents = eventsThread(files.events, thread);
  if (threadTagged(files.tags, thread) || fromEvents === "tagged") return "tagged";
  if (rootIsMine(files.roots, thread)) return "own";
  return fromEvents;
}

/** A tags or roots file without lines whose thread is older than `days`; unparseable lines go too. */
export function pruneByThread(text: string, nowMs: number, days = TAG_DAYS): string {
  const cutoff = nowMs - days * 86400000;
  return lines(text).filter((l) => { const r = parse(l); return r && typeof r.thread === "string" && snowflakeMs(r.thread) >= cutoff; }).map((l) => `${l}\n`).join("");
}

/** The watch file without lines recorded more than `days` ago. */
export function pruneWatch(text: string, nowMs: number, days = WATCH_KEEP_DAYS): string {
  const cutoff = nowMs - days * 86400000;
  return lines(text).filter((l) => { const r = parse(l); return r && Date.parse(r.recorded_at || r.at) >= cutoff; }).map((l) => `${l}\n`).join("");
}

/** Whether the events file already holds this key. */
export function keyRecorded(events: string, key: string): boolean {
  for (const l of lines(events)) { if (!l.includes(key)) continue; const r = parse(l); if (r && r.key === key) return true; }
  return false;
}

/** The line a watch wake appends to the events file: no key, so the reader skips it. */
export function watchWakeLine(n: number, convs: Iterable<string>, nowMs: number) {
  const at = new Date(nowMs).toISOString();
  return { watch_wake: n, convs: [...convs], note: `${n} new message${n === 1 ? "" : "s"} in watched channels; the check reads them from the watch file`, at, recorded_at: at };
}

/** One journal line for any dispatch: its type and ids, never content. */
export function describe(t: string, d: any): string {
  if (!d || typeof d !== "object") return `event ${t}`;
  const parts = [`event ${t}`];
  if (d.guild_id) parts.push(`guild ${d.guild_id}`);
  if (d.channel_id) parts.push(`channel ${d.channel_id}`);
  if (t.startsWith("THREAD_") && d.id) parts.push(`thread ${d.id}`);
  if (d.author && d.author.id) parts.push(`from ${d.author.id}${d.author.bot ? " (bot)" : ""}`);
  if (d.user_id) parts.push(`user ${d.user_id}`);
  if (d.id && t === "MESSAGE_CREATE") parts.push(`id ${d.id}`);
  return parts.join(" ");
}
