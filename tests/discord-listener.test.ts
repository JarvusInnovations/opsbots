/**
 * opsbot-discord's listener against a stand-in Discord (tests/discord-helpers.ts): the Gateway
 * session (heartbeat, identify, resume, reconnect, invalid session, the park on a fatal close),
 * what it keeps (DMs, mentions, tagged and own threads, peers, other bots, watched channels), the
 * receipt and read reactions, and the wake backstop through the fake core. No test touches Discord.
 */
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  ANN, BOT, botDir, CHAN, DM_ANN, DM_OP, fakeDiscord, GUILD, msg, OP, OTHERBOT, OTHERGUILD, PEER, PEERCHAN, sf, sleep,
  startListener, TOKEN, until, WATCHED, type BotDir, type Fake, type Listener,
} from "./discord-helpers";

setDefaultTimeout(60000);

let fakes: Fake[] = [], bots: BotDir[] = [], kids: Listener[] = [];
afterEach(() => {
  for (const k of kids) k.stop();
  for (const f of fakes) f.stop();
  for (const b of bots) b.cleanup();
  kids = []; fakes = []; bots = [];
});

const lines = (f: string): any[] => (existsSync(f) ? readFileSync(f, "utf8").split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l)) : []);
const reactions = (fake: Fake) => fake.requests.filter((r) => r.method === "PUT" && r.path.includes("/reactions/")).map((r) => {
  const m = r.path.match(/^\/channels\/(\d+)\/messages\/(\d+)\/reactions\/([^/]+)\/@me$/)!;
  return { conv: m[1], id: m[2], emoji: decodeURIComponent(m[3]!) };
});

function setup(discord: Record<string, unknown> = {}) {
  const fake = fakeDiscord();
  fakes.push(fake);
  const b = botDir(fake, discord);
  bots.push(b);
  const l = startListener(b);
  kids.push(l);
  return { fake, b, l };
}
const ready = (fake: Fake) => until(() => fake.identifies.length > 0 && fake.open() > 0 && fake.seq > 0);

describe("the gateway session", () => {
  test("identifies with the listener's intents, heartbeats with the last sequence, and refuses no token", async () => {
    const fake = fakeDiscord();
    fakes.push(fake);
    fake.hb = 200;
    const b = botDir(fake);
    bots.push(b);
    const l = startListener(b);
    kids.push(l);
    expect(await ready(fake)).toBe(true);
    const id = fake.identifies[0];
    expect(id.token).toBe(TOKEN);
    expect(id.intents).toBe(1 + 512 + 1024 + 4096 + 8192 + 32768);
    expect(id.properties).toEqual({ os: expect.any(String), browser: "opsbots", device: "opsbots" });
    fake.dispatch("GUILD_CREATE", { id: GUILD, threads: [] });
    expect(await until(() => fake.heartbeats.length >= 2)).toBe(true);
    expect(fake.heartbeats.at(-1)).toBe(fake.seq);
    // the gateway URL came from GET /gateway/bot, with the bot token and Discord's user agent
    const gw = fake.requests.find((r) => r.path === "/gateway/bot")!;
    expect(gw.auth).toBe(`Bot ${TOKEN}`);
    expect(gw.ua).toMatch(/^DiscordBot \(https:\/\/github\.com\/JarvusInnovations\/opsbots, /);
    expect(l.journal()).not.toContain(TOKEN);
  });

  test("resumes after a reconnect request and a resumable close; identifies again after an invalid session", async () => {
    const { fake, b, l } = setup();
    expect(await ready(fake)).toBe(true);
    fake.dispatch("GUILD_CREATE", { id: GUILD, threads: [] });
    await sleep(100);
    const seqBefore = fake.seq;
    fake.op({ op: 7, d: null });
    expect(await until(() => fake.resumes.length === 1)).toBe(true);
    expect(fake.resumes[0]).toEqual({ token: TOKEN, session_id: "session-1", seq: seqBefore });
    expect(fake.connects.at(-1)).toBe("/resume");
    // a close Discord marks reconnectable: resumed again, no new identify
    await until(() => fake.open() > 0);
    fake.close(4000);
    expect(await until(() => fake.resumes.length === 2)).toBe(true);
    expect(fake.identifies).toHaveLength(1);
    // invalid session, not resumable: a fresh identify on the gateway URL
    await until(() => fake.open() > 0);
    fake.op({ op: 9, d: false });
    expect(await until(() => fake.identifies.length === 2)).toBe(true);
    expect(fake.connects.at(-1)).toBe("/gw");
    // events still arrive after all that
    await until(() => fake.open() > 0 && fake.seq > 0);
    fake.dispatch("MESSAGE_CREATE", msg({ channel: DM_OP, author: OP, guild: null, content: "still there?" }));
    expect(await until(() => lines(b.events).length === 1)).toBe(true);
    expect(l.journal()).toContain("the gateway asked to reconnect; resuming");
    expect(l.journal()).toContain("invalid session; identifying again");
  });

  test("a heartbeat with no ack since the last one is a zombie connection: closed and resumed", async () => {
    const fake = fakeDiscord();
    fakes.push(fake);
    fake.hb = 150;
    fake.noAck = true;
    const b = botDir(fake);
    bots.push(b);
    const l = startListener(b);
    kids.push(l);
    expect(await ready(fake)).toBe(true);
    expect(await until(() => fake.resumes.length >= 1)).toBe(true);
    expect(l.journal()).toContain("zombie connection");
  });

  test("a disallowed intent (4014) parks the listener: no more identifies until the token file changes", async () => {
    const fake = fakeDiscord();
    fakes.push(fake);
    fake.identifyClose = 4014;
    const b = botDir(fake);
    bots.push(b);
    const l = startListener(b);
    kids.push(l);
    expect(await until(() => l.journal().includes("parked"))).toBe(true);
    await sleep(800);
    expect(fake.identifies).toHaveLength(1);
    expect(l.journal()).toContain("Message Content intent");
    const state = JSON.parse(readFileSync(join(b.home, ".cache/examplebot/discord-listener.json"), "utf8"));
    expect(state.state).toBe("parked");
    expect(state.reason).toContain("4014");
    // a new token in the file: tried again
    fake.identifyClose = null;
    writeFileSync(b.settings.streams.discord.token_file, `${TOKEN}\n`, { mode: 0o600 });
    expect(await until(() => fake.identifies.length === 2, 15000)).toBe(true);
    expect(await until(() => JSON.parse(readFileSync(join(b.home, ".cache/examplebot/discord-listener.json"), "utf8")).state === "connected")).toBe(true);
  });

  test("a READY whose user is not a bot parks: a bot never runs on a person's account", async () => {
    const fake = fakeDiscord();
    fakes.push(fake);
    fake.readyUser = { id: ANN, username: "ann" };
    const b = botDir(fake);
    bots.push(b);
    const l = startListener(b);
    kids.push(l);
    expect(await until(() => l.journal().includes("parked"))).toBe(true);
    expect(l.journal()).toContain("self-bots are against Discord's terms");
    await sleep(500);
    expect(fake.identifies).toHaveLength(1);
  });

  test("refuses to start on a token file others can read, without printing it", async () => {
    const fake = fakeDiscord();
    fakes.push(fake);
    const b = botDir(fake);
    bots.push(b);
    const { chmodSync } = await import("node:fs");
    chmodSync(b.settings.streams.discord.token_file, 0o644);
    const l = startListener(b);
    kids.push(l);
    const code = await new Promise<number | null>((r) => l.child.on("exit", (c) => r(c)));
    expect(code).toBe(1);
    expect(l.journal()).toContain("readable by others; chmod 600 it");
    expect(l.journal()).not.toContain(TOKEN);
    expect(fake.requests).toHaveLength(0);
  });
});

describe("what the listener keeps", () => {
  test("DMs, mentions, tagged and own threads, other bots, other servers, under listen_to operators", async () => {
    const { fake, b, l } = setup({ listen_to: "operators" });
    expect(await ready(fake)).toBe(true);
    const ev = () => lines(b.events).filter((e) => e.key);

    // 1. the operator's DM: kept, 👀 on it
    const dm = msg({ channel: DM_OP, author: OP, guild: null, content: "hello GOAHEAD" });
    fake.dispatch("MESSAGE_CREATE", dm);
    expect(await until(() => ev().length === 1)).toBe(true);
    expect(ev()[0]).toMatchObject({ key: `discord:${DM_OP}:${dm.id}:msg`, kind: "dm", conv: DM_OP, from: OP, text: "hello GOAHEAD", heard_as: "dm", from_name: "operator", from_display: "The Operator" });
    expect(await until(() => reactions(fake).some((r) => r.id === dm.id && r.emoji === "👀"))).toBe(true);

    // 2. another person's DM under listen_to operators: dropped, no reaction
    const dm2 = msg({ channel: DM_ANN, author: ANN, guild: null, content: "hi" });
    fake.dispatch("MESSAGE_CREATE", dm2);
    expect(await until(() => l.journal().includes(`dropped non-operator ${DM_ANN} ${ANN} dm`))).toBe(true);

    // 3. a person's mention at the top of a channel: kept whoever they are, marked, and tags the thread to come
    const mention = msg({ channel: CHAN, author: ANN, content: `<@${BOT}> can you look?`, mentions: [BOT], channel_type: 0 });
    fake.dispatch("MESSAGE_CREATE", mention);
    expect(await until(() => ev().some((e) => e.id === mention.id))).toBe(true);
    expect(ev().find((e) => e.id === mention.id)).toMatchObject({ heard_as: "mention", from_operator: false, kind: "group", conv: CHAN, guild: GUILD });
    const tags = lines(join(b.home, ".cache/examplebot/discord-tagged-threads.jsonl"));
    expect(tags).toEqual([expect.objectContaining({ conv: CHAN, thread: mention.id, id: mention.id, by: ANN })]);

    // 4. the thread started from that message (its id is the message's): everyone in it is heard
    fake.dispatch("THREAD_CREATE", { id: mention.id, parent_id: CHAN, guild_id: GUILD, type: 11, owner_id: ANN });
    const fromBot = msg({ channel: mention.id, author: OTHERBOT, content: "a bot's reply", channel_type: 11 });
    fake.dispatch("MESSAGE_CREATE", fromBot);
    expect(await until(() => ev().some((e) => e.id === fromBot.id))).toBe(true);
    expect(ev().find((e) => e.id === fromBot.id)).toMatchObject({ heard_as: "tagged thread", from_bot: OTHERBOT, thread: mention.id, parent: CHAN });
    expect(await until(() => reactions(fake).some((r) => r.id === fromBot.id && r.emoji === "🤖"))).toBe(true);
    const fromOp = msg({ channel: mention.id, author: OP, content: "follow-up, no mention", channel_type: 11 });
    fake.dispatch("MESSAGE_CREATE", fromOp);
    expect(await until(() => ev().some((e) => e.id === fromOp.id))).toBe(true);
    expect(ev().find((e) => e.id === fromOp.id)!.from_operator).toBeUndefined();

    // 5. channel chatter nobody tagged the bot in: dropped, no reaction
    const chatter = msg({ channel: CHAN, author: ANN, content: "lunch?", channel_type: 0 });
    fake.dispatch("MESSAGE_CREATE", chatter);
    // 6. another bot outside a tagged thread: dropped with a journal line
    const bot2 = msg({ channel: CHAN, author: OTHERBOT, content: `<@${BOT}> hey`, mentions: [BOT], channel_type: 0 });
    fake.dispatch("MESSAGE_CREATE", bot2);
    // 7. another server: dropped
    const foreign = msg({ channel: "300000000000000099", guild: OTHERGUILD, author: OP, content: `<@${BOT}>`, mentions: [BOT], channel_type: 0 });
    fake.dispatch("MESSAGE_CREATE", foreign);
    expect(await until(() => l.journal().includes(`dropped guild ${OTHERGUILD}`) && l.journal().includes(`dropped bot ${CHAN} ${OTHERBOT}`))).toBe(true);
    expect(ev().some((e) => [chatter.id, bot2.id, foreign.id].includes(e.id))).toBe(false);
    expect(reactions(fake).some((r) => [chatter.id, bot2.id, foreign.id].includes(r.id!))).toBe(false);

    // 8. the bot's own top-level post is a thread root; a person's message in its thread is heard
    const own = msg({ channel: CHAN, author: BOT, content: "a status post", channel_type: 0 });
    fake.dispatch("MESSAGE_CREATE", own);
    expect(await until(() => lines(join(b.home, ".cache/examplebot/discord-own-threads.jsonl")).some((r) => r.thread === own.id))).toBe(true);
    const inOwn = msg({ channel: own.id, author: ANN, content: "a reply in the bot's thread", channel_type: 11 });
    fake.channels[own.id] = { id: own.id, type: 11, guild_id: GUILD, parent_id: CHAN };
    fake.dispatch("MESSAGE_CREATE", inOwn);
    expect(await until(() => ev().some((e) => e.id === inOwn.id))).toBe(true);
    expect(ev().find((e) => e.id === inOwn.id)).toMatchObject({ heard_as: "own thread", parent: CHAN, from_operator: false });
    // the parent was asked of Discord once, for a thread the listener had not seen created
    expect(fake.requests.filter((r) => r.path === `/channels/${own.id}`)).toHaveLength(1);

    // 9. a person's reply to the bot's top-level post: heard as its own thread
    const replyToBot = msg({ channel: CHAN, author: OP, content: "answering your post", channel_type: 0, reply_to: { id: own.id, author: BOT } });
    fake.dispatch("MESSAGE_CREATE", replyToBot);
    expect(await until(() => ev().some((e) => e.id === replyToBot.id))).toBe(true);
    expect(ev().find((e) => e.id === replyToBot.id)).toMatchObject({ heard_as: "own thread", reply_to: own.id });

    // 10. a reaction by the operator on the bot's message
    fake.dispatch("MESSAGE_REACTION_ADD", { user_id: OP, channel_id: CHAN, message_id: own.id, guild_id: GUILD, message_author_id: BOT, emoji: { id: null, name: "👍" }, burst: false, type: 0 });
    expect(await until(() => ev().some((e) => e.event === "reaction"))).toBe(true);
    expect(ev().find((e) => e.event === "reaction")).toMatchObject({ key: `discord:${CHAN}:${own.id}:👍:${OP}`, from: OP, reaction: "👍", heard_as: "reaction" });
    // the bot's own reactions are never items
    fake.dispatch("MESSAGE_REACTION_ADD", { user_id: BOT, channel_id: CHAN, message_id: own.id, guild_id: GUILD, message_author_id: BOT, emoji: { id: null, name: "👀" } });

    // 11. read: ⚙️ only once the key is seen
    await sleep(300);
    expect(reactions(fake).some((r) => r.id === dm.id && r.emoji === "⚙️")).toBe(false);
    writeFileSync(join(b.log, "seen.jsonl"), `${JSON.stringify({ key: `discord:${DM_OP}:${dm.id}:msg` })}\n`);
    expect(await until(() => reactions(fake).some((r) => r.id === dm.id && r.emoji === "⚙️"))).toBe(true);

    // 12. the wake backstop ran through the core, and nothing carries the token
    const calls = lines(join(b.log, "calls.jsonl")).map((c) => c.argv);
    expect(calls.some((a) => a[0] === "wake" && a[1] === "backstop" && a.includes(`discord:${DM_OP}:${dm.id}:msg`))).toBe(true);
    expect(readFileSync(b.events, "utf8")).not.toContain(TOKEN);
    expect(l.journal()).not.toContain(TOKEN);
    // the journal names every dispatch and why each kept one was kept, never the text
    expect(l.journal()).toContain(`recorded message dm ${DM_OP} ${OP} (dm)`);
    expect(l.journal()).toContain(`recorded message group ${mention.id} ${OTHERBOT} bot ${OTHERBOT} (tagged thread)`);
    expect(l.journal()).not.toContain("can you look?");
  });

  test("a mention inside a thread the bot was not in tags it part-way; the next message there is heard", async () => {
    const { fake, b } = setup();
    expect(await ready(fake)).toBe(true);
    const thread = sf();
    fake.dispatch("THREAD_CREATE", { id: thread, parent_id: CHAN, guild_id: GUILD, type: 11, owner_id: ANN });
    const before = msg({ channel: thread, author: ANN, content: "before", channel_type: 11 });
    fake.dispatch("MESSAGE_CREATE", before);
    const tag = msg({ channel: thread, author: ANN, content: `<@${BOT}> now you`, mentions: [BOT], channel_type: 11 });
    fake.dispatch("MESSAGE_CREATE", tag);
    const after = msg({ channel: thread, author: ANN, content: "after", channel_type: 11 });
    fake.dispatch("MESSAGE_CREATE", after);
    expect(await until(() => lines(b.events).filter((e) => e.key).length === 2)).toBe(true);
    const [t, a] = lines(b.events);
    expect(t).toMatchObject({ id: tag.id, heard_as: "mention", tagged_late: true, thread });
    expect(a).toMatchObject({ id: after.id, heard_as: "tagged thread" });
    expect(lines(b.events).some((e) => e.id === before.id)).toBe(false);
  });

  test("peers: heard in their channels on a mention, dropped elsewhere; watched channels go to the watch file", async () => {
    const { fake, b, l } = setup({ peers: [{ name: "deskbot", user_id: PEER, channels: [PEERCHAN] }], watch: [WATCHED], watch_wake_seconds: 0 });
    expect(await ready(fake)).toBe(true);
    const ok = msg({ channel: PEERCHAN, author: PEER, content: `<@${BOT}> handing this over`, mentions: [BOT], channel_type: 0 });
    fake.dispatch("MESSAGE_CREATE", ok);
    const elsewhere = msg({ channel: CHAN, author: PEER, content: `<@${BOT}> psst`, mentions: [BOT], channel_type: 0 });
    fake.dispatch("MESSAGE_CREATE", elsewhere);
    const peerDm = msg({ channel: DM_ANN, author: PEER, guild: null, content: "dm" });
    fake.dispatch("MESSAGE_CREATE", peerDm);
    expect(await until(() => lines(b.events).some((e) => e.id === ok.id))).toBe(true);
    expect(lines(b.events).find((e) => e.id === ok.id)).toMatchObject({ heard_as: "peer", from_peer: "deskbot" });
    expect(await until(() => reactions(fake).some((r) => r.id === ok.id && r.emoji === "🤖"))).toBe(true);
    expect(await until(() => l.journal().includes(`dropped peer ${CHAN} deskbot not its channel`) && l.journal().includes(`dropped peer ${DM_ANN} deskbot dm`))).toBe(true);

    // watched: every message, no reaction, one wake line on the events file
    const w1 = msg({ channel: WATCHED, author: ANN, content: "the vendor moved the date", channel_type: 0 });
    fake.dispatch("MESSAGE_CREATE", w1);
    const wf = join(b.home, ".cache/examplebot/discord-watch.jsonl");
    expect(await until(() => lines(wf).some((e) => e.id === w1.id))).toBe(true);
    expect(lines(wf).find((e) => e.id === w1.id)).toMatchObject({ kind: "watch", conv: WATCHED, from: ANN, text: "the vendor moved the date" });
    expect(await until(() => lines(b.events).some((e) => e.watch_wake === 1))).toBe(true);
    await sleep(200);
    expect(reactions(fake).some((r) => r.id === w1.id)).toBe(false);
    // a thread under a watched channel is watched too
    const wt = sf();
    fake.dispatch("THREAD_CREATE", { id: wt, parent_id: WATCHED, guild_id: GUILD, type: 11 });
    const w2 = msg({ channel: wt, author: OTHERBOT, content: "deploy finished", channel_type: 11 });
    fake.dispatch("MESSAGE_CREATE", w2);
    expect(await until(() => lines(wf).some((e) => e.id === w2.id))).toBe(true);
    expect(lines(wf).find((e) => e.id === w2.id)).toMatchObject({ kind: "watch", thread: wt, parent: WATCHED, from_bot: OTHERBOT });
  });
});
