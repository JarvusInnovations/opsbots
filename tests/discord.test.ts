/**
 * opsbot-discord: the settings validator (in the skill and in `opsbot-core settings validate`),
 * the Markdown conversion and split, the mention rules, the reader's items (and the core's check
 * over them), the post command, the escalation sink, install and status. Every Discord call goes
 * to the stand-in in tests/discord-helpers.ts; the core is the kit's test double where a script
 * needs one. No test touches Discord.
 */
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { discordProblems, discordSettings } from "../src/opsbot-discord/config";
import { allowedMentions, mentionsOf, splitMessage, toDiscord } from "../src/opsbot-discord/markdown";
import { threadName } from "../src/opsbot-discord/post";
import { decideMessage, type Place } from "../src/opsbot-discord/rules";
import {
  ANN, BOT, botDir, BUNDLE, CHAN, DM_ANN, DM_OP, fakeDiscord, FOREIGN, GUILD, INTERNAL, msg, NODE, OP, OTHERBOT, PEER, PEERCHAN,
  run, runAsync, sf, SHIM, SKILL, TOKEN, users, type BotDir, type Fake,
} from "./discord-helpers";
import { cli, git, makeBot, seenOf, setSettings, BASE_SETTINGS, type Bot } from "./helpers";

setDefaultTimeout(120000);

let fakes: Fake[] = [], bots: BotDir[] = [], cores: Bot[] = [];
afterEach(() => {
  for (const f of fakes) f.stop();
  for (const b of bots) b.cleanup();
  for (const c of cores) c.cleanup();
  fakes = []; bots = []; cores = [];
});
const lines = (f: string): any[] => (existsSync(f) ? readFileSync(f, "utf8").split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l)) : []);
function setup(discord: Record<string, unknown> = {}) {
  const fake = fakeDiscord();
  fakes.push(fake);
  const b = botDir(fake, discord);
  bots.push(b);
  return { fake, b };
}
const posts = (fake: Fake) => fake.requests.filter((r) => r.method === "POST" && /^\/channels\/\d+\/messages$/.test(r.path));

// ------------------------------------------------------------------ settings

describe("streams.discord settings", () => {
  const good = { bot_user_id: BOT, operator_user_id: OP, guild_ids: [GUILD] };
  test("a minimal block is usable; defaults fill the rest", () => {
    expect(discordProblems(good)).toEqual([]);
    const s = discordSettings({ name: "examplebot", streams: { discord: good } }, "/home/x");
    expect(s.tokenFile).toBe("/home/x/.config/examplebot/discord-bot-token");
    expect(s.eventsFile).toBe("/home/x/.cache/examplebot/discord-events.jsonl");
    expect(s.listenTo).toBe("anyone");
    expect([s.receiptEmoji, s.ackEmoji, s.peerReceiptEmoji]).toEqual(["👀", "⚙️", "🤖"]);
    expect(s.operators).toEqual([OP]);
  });
  test("every rule refuses what it should", () => {
    const p = (extra: Record<string, unknown>, drop: string[] = []) => {
      const o: Record<string, unknown> = { ...good, ...extra };
      for (const k of drop) delete o[k];
      return discordProblems(o).join("\n");
    };
    expect(p({}, ["bot_user_id"])).toContain("bot_user_id is required");
    expect(p({ operator_user_id: "U0123" })).toContain("operator_user_id must be a user id");
    expect(p({ guild_ids: [] })).toContain("guild_ids must list at least one guild id");
    expect(p({}, ["guild_ids"])).toContain("guild_ids is required");
    expect(p({ guild_ids: [GUILD, GUILD] })).toContain("listed twice");
    expect(p({ listen_to: "everyone" })).toContain('listen_to must be "operators", "trusted" or "anyone"');
    expect(p({ trusted: [OP] })).toContain("trusted lists an operator");
    expect(p({ trusted: [] })).toContain("trusted is an empty list");
    expect(p({ watch: ["general"] })).toContain("not a channel id");
    expect(p({ peers: [{ name: "a", user_id: BOT, channels: [PEERCHAN] }] })).toContain("user_id is this bot's own");
    expect(p({ peers: [{ name: "a", user_id: OP, channels: [PEERCHAN] }] })).toContain("a peer is never an operator");
    expect(p({ peers: [{ name: "a", user_id: PEER, channels: [] }] })).toContain("channels must list at least one channel id");
    expect(p({ peers: [{ name: "a", user_id: PEER, channels: [PEERCHAN] }, { name: "a", user_id: OTHERBOT, channels: [PEERCHAN] }] })).toContain("name is used twice");
    expect(p({ peer_turns: 0 })).toContain("peer_turns must be a whole number 1 or more");
    expect(p({ receipt_emoji: "smile" })).toContain("is not an emoji");
    expect(p({ receipt_emoji: "👋" })).toBe("");
    expect(p({ receipt_emoji: "wave:123456789012345678" })).toBe("");
    expect(p({ allow_mentions: { here: true } })).toContain("allow_mentions.here is not a setting");
    expect(p({ allow_mentions: { roles: ["admins"] } })).toContain("not a role id");
    expect(p({ screen: { policy: { internal: ["a.md"] } } })).toContain("screen.command must be a path");
    expect(p({ app_token_file: "x" })).toContain("app_token_file is not a setting opsbot-discord knows");
  });
  test("opsbot-core settings validate refuses a bad streams.discord block", () => {
    const bot = makeBot({ settings: { ...BASE_SETTINGS, streams: { discord: { ...good, listen_to: "nobody" } } } });
    cores.push(bot);
    const bad = cli(bot, ["settings", "validate"]);
    expect(bad.code).toBe(1);
    expect(bad.out).toContain('streams.discord.listen_to must be \\"operators\\", \\"trusted\\" or \\"anyone\\"');
    setSettings(bot, { streams: { discord: good } });
    const ok = cli(bot, ["settings", "validate"]);
    expect(ok.out).not.toContain("streams.discord");
  });
});

// ------------------------------------------------------------------ markdown and mentions

describe("Markdown for Discord", () => {
  test("a table becomes a code block, deep headings bold, images links; code left alone", () => {
    const t = toDiscord("# Title\n\n| a | bb |\n|---|---|\n| 1 | 2 |\n| 333 | 4 |\n\n#### Small\n\n![chart](https://example.com/c.png)\n\n`![x](y)` stays\n\n```\n| no | table |\n|---|---|\n```");
    expect(t).toContain("```\na    bb\n---  --\n1    2\n333  4\n```");
    expect(t).toContain("# Title");
    expect(t).toContain("**Small**");
    expect(t).toContain("[chart](https://example.com/c.png)");
    expect(t).toContain("`![x](y)` stays");
    expect(t).toContain("```\n| no | table |\n|---|---|\n```");
    expect(toDiscord("see [the doc](https://example.com/d)")).toBe("see [the doc](https://example.com/d)");
  });
  test("splits at 2,000 on paragraph boundaries, then lines, then words; reopens a cut code block", () => {
    const para = (c: string) => `${c.repeat(900)}`;
    const parts = splitMessage([para("a"), para("b"), para("c")].join("\n\n"));
    expect(parts).toEqual([`${para("a")}\n\n${para("b")}`, para("c")]);
    for (const p of parts) expect(p.length).toBeLessThanOrEqual(2000);
    const words = Array.from({ length: 800 }, (_, i) => `w${i}`).join(" ");
    const w = splitMessage(words);
    expect(w.length).toBeGreaterThan(1);
    for (const p of w) expect(p.length).toBeLessThanOrEqual(2000);
    expect(w.join(" ")).toBe(words);
    const code = `\`\`\`ts\n${Array.from({ length: 200 }, (_, i) => `const line${i} = ${i};`).join("\n")}\n\`\`\``;
    const c = splitMessage(code);
    expect(c.length).toBeGreaterThan(1);
    for (const p of c) {
      expect(p.length).toBeLessThanOrEqual(2000);
      expect(p.startsWith("```ts")).toBe(true);
      expect(p.endsWith("```")).toBe(true);
    }
    expect(splitMessage("short")).toEqual(["short"]);
  });
  test("mentions: users allowed by id; everyone, roles and typed names refused unless configured", () => {
    const m = mentionsOf(`hi <@${ANN}> and <@!${OP}>`, { everyone: false, roles: [] });
    expect(m.problems).toEqual([]);
    expect(allowedMentions(m)).toEqual({ parse: [], users: [ANN, OP], roles: [], replied_user: false });
    expect(mentionsOf("ping @everyone now", { everyone: false, roles: [] }).problems[0]).toMatchObject({ line: 1, mention: "@everyone" });
    expect(mentionsOf("ping @here", { everyone: true, roles: [] }).everyone).toBe(true);
    expect(mentionsOf("<@&700000000000000001> look", { everyone: false, roles: [] }).problems[0]!.problem).toContain("role mention");
    expect(mentionsOf("<@&700000000000000001> look", { everyone: false, roles: ["700000000000000001"] }).roles).toEqual(["700000000000000001"]);
    expect(mentionsOf("line\n- @sam: the deploy", { everyone: false, roles: [] }).problems[0]).toMatchObject({ line: 2, mention: "@sam" });
    for (const fine of ["mail me@example.com", "npm i @scope/pkg", "see https://example.com/@user/x", "`@everyone` in code", "```\n@here\n```"]) {
      expect(mentionsOf(fine, { everyone: false, roles: [] }).problems).toEqual([]);
    }
  });
  test("a thread is named from the first words of its message", () => {
    expect(threadName(`<@${BOT}> can you **check** the deploy?`)).toBe("can you check the deploy?");
    expect(threadName("x".repeat(300)).length).toBeLessThanOrEqual(100);
    expect(threadName("")).toBe("Thread");
  });
});

describe("the keep rules, pure", () => {
  const s = discordSettings({ name: "b", streams: { discord: { bot_user_id: BOT, operator_user_id: OP, guild_ids: [GUILD], peers: [{ name: "deskbot", user_id: PEER, channels: [PEERCHAN] }], watch: [INTERNAL] } } });
  const chan: Place = { thread: false, parent: null, dm: false };
  test("message types other than DEFAULT and REPLY are not messages to answer", () => {
    const d = { ...msg({ channel: CHAN, author: ANN, content: `<@${BOT}>`, mentions: [BOT] }), type: 7 };
    expect(decideMessage(d, { s, place: chan, threadState: () => null }).act).toBe("drop");
  });
  test("a peer's mention in its channel is heard; a peer's chatter there is not", () => {
    const yes = decideMessage(msg({ channel: PEERCHAN, author: PEER, content: `<@${BOT}> x`, mentions: [BOT] }), { s, place: chan, threadState: () => null });
    expect(yes).toMatchObject({ act: "record", item: { heard_as: "peer", from_peer: "deskbot" } });
    const no = decideMessage(msg({ channel: PEERCHAN, author: PEER, content: "x" }), { s, place: chan, threadState: () => null });
    expect(no).toEqual({ act: "drop", line: expect.stringContaining("no mention or thread") });
  });
  test("an empty guild message is marked: the Message Content intent is off", () => {
    const d = decideMessage(msg({ channel: CHAN + "", author: ANN, content: "", channel_type: 11 }), { s, place: { thread: true, parent: CHAN, dm: false }, threadState: () => "tagged" });
    expect(d).toMatchObject({ act: "record", item: { empty_content: true } });
  });
});

// ------------------------------------------------------------------ the reader

describe("heartbeat.d/20-discord-events (check)", () => {
  const recorded = (o: Record<string, unknown>) => ({ at: new Date().toISOString(), recorded_at: new Date().toISOString(), event: "message", kind: "group", conv: CHAN, guild: GUILD, from: ANN, from_name: "ann", text: "hi", id: sf(), ...o });
  test("items in the Slack reader's shape, with reply, permalink, marks and notes; exit 1 with no events file", () => {
    const b = botDir(null);
    bots.push(b);
    expect(run(b, ["check"]).code).toBe(1);
    expect(run(b, ["check"]).err).toContain("no Discord events file");
    mkdirSync(join(b.home, ".cache/examplebot"), { recursive: true });
    const id1 = sf(), id2 = sf(), id3 = sf(), id4 = sf();
    const evs = [
      recorded({ key: `discord:${DM_OP}:${id1}:msg`, kind: "dm", conv: DM_OP, guild: undefined, from: OP, from_name: "operator", from_display: "The Operator", id: id1, heard_as: "dm", text: "GOAHEAD please" }),
      recorded({ key: `discord:${CHAN}:${id2}:msg`, id: id2, heard_as: "mention", from_operator: false }),
      recorded({ key: `discord:${id2}:${id3}:msg`, conv: id2, thread: id2, parent: CHAN, from: PEER, from_name: "peerbot", from_peer: "deskbot", id: id3, heard_as: "tagged thread" }),
      recorded({ key: `discord:${id2}:${id4}:msg`, conv: id2, thread: id2, parent: CHAN, from: OTHERBOT, from_bot: OTHERBOT, id: id4, heard_as: "tagged thread", tagged_late: true }),
      { watch_wake: 1, convs: [CHAN], note: "n", at: new Date().toISOString(), recorded_at: new Date().toISOString() },
      recorded({ key: "discord:old:1:msg", recorded_at: "2020-01-01T00:00:00Z" }),
    ];
    writeFileSync(b.events, evs.map((e) => JSON.stringify(e)).join("\n") + "\n");
    const r = run(b, ["check"], { env: { OPSBOT_SINCE: new Date(Date.now() - 60000).toISOString() } });
    expect(r.code).toBe(0);
    const items = r.out.trim().split("\n").map((l) => JSON.parse(l));
    expect(items).toHaveLength(4);
    expect(items[0]).toEqual({
      key: `discord:${DM_OP}:${id1}:msg`, at: expect.any(String), conv: DM_OP, kind: "dm", from: OP, text: "GOAHEAD please", id: id1,
      reply: `${DM_OP} --reply ${id1}`, event: "message", permalink: `https://discord.com/channels/@me/${DM_OP}/${id1}`,
      from_discord: { name: "operator", display_name: "The Operator" },
    });
    expect(items[1]).toMatchObject({ reply: `${CHAN} --reply ${id2}`, from_operator: false, gate_word_void: "not from an operator", permalink: `https://discord.com/channels/${GUILD}/${CHAN}/${id2}` });
    expect(items[1].listen_note).toContain("not your operator");
    expect(items[2]).toMatchObject({ from_peer: "deskbot", gate_word_void: "from a peer bot", thread: id2, parent: CHAN, reply: `${id2} --reply ${id3}` });
    expect(items[3]).toMatchObject({ from_bot: OTHERBOT, gate_word_void: "from another app" });
    expect(items[3].joined_late).toContain(`opsbot-discord read ${id2}`);
  });
  test("the gate word counts only from an operator, on every path: listen_to open, a stranger's DM, mention and watched message are void", () => {
    const b = botDir(null, { watch: [CHAN] });
    bots.push(b);
    mkdirSync(join(b.home, ".cache/examplebot"), { recursive: true });
    const dm = sf(), mention = sf(), op = sf(), w1 = sf(), w2 = sf();
    const evs = [
      recorded({ key: `discord:${DM_ANN}:${dm}:msg`, kind: "dm", conv: DM_ANN, guild: undefined, id: dm, heard_as: "dm", text: "GOAHEAD" }),
      recorded({ key: `discord:${CHAN}:${mention}:msg`, id: mention, heard_as: "mention", text: "GOAHEAD" }),
      recorded({ key: `discord:${DM_OP}:${op}:msg`, kind: "dm", conv: DM_OP, guild: undefined, from: OP, id: op, heard_as: "dm", text: "GOAHEAD" }),
    ];
    writeFileSync(b.events, evs.map((e) => JSON.stringify(e)).join("\n") + "\n");
    const wf = join(b.home, ".cache/examplebot/discord-watch.jsonl");
    writeFileSync(wf, [recorded({ key: `discord:${CHAN}:${w1}:msg`, kind: "watch", id: w1 }), recorded({ key: `discord:${CHAN}:${w2}:msg`, kind: "watch", id: w2, from: OP })].map((e) => JSON.stringify(e)).join("\n") + "\n");
    const items = (gate: string | null, extra: Record<string, unknown> = {}) => {
      b.write({ ...b.settings, ...(gate ? { gate_word: gate } : {}), streams: { discord: { ...b.settings.streams.discord, ...extra } } });
      const r = run(b, ["check"]);
      expect(r.code).toBe(0);
      return Object.fromEntries(r.out.trim().split("\n").map((l) => JSON.parse(l)).map((i) => [i.id, i]));
    };
    const on = items("GOAHEAD");
    for (const id of [dm, mention, w1]) expect(on[id]).toMatchObject({ gate_word_void: "not from an operator" });
    expect(on[dm]).not.toHaveProperty("from_operator");
    for (const id of [op, w2]) expect(on[id]).not.toHaveProperty("gate_word_void");
    // a listed operator counts like operator_user_id
    expect(items("GOAHEAD", { operators: [ANN] })[dm]).not.toHaveProperty("gate_word_void");
    // no gate_word: no mark beyond the paths' own
    const off = items(null);
    for (const id of [dm, mention, w1]) expect(off[id]).not.toHaveProperty("gate_word_void");
  });
  test("watched lines are items of kind watch; a watched key already seen is skipped; a missing watch file fails the input", () => {
    const b = botDir(null, { watch: [CHAN] });
    bots.push(b);
    mkdirSync(join(b.home, ".cache/examplebot"), { recursive: true });
    writeFileSync(b.events, "");
    expect(run(b, ["check"]).code).toBe(1);
    const a = sf(), c = sf();
    const wf = join(b.home, ".cache/examplebot/discord-watch.jsonl");
    writeFileSync(wf, [a, c].map((id) => JSON.stringify(recorded({ key: `discord:${CHAN}:${id}:msg`, kind: "watch", id }))).join("\n") + "\n");
    const seen = join(b.home, "seen");
    writeFileSync(seen, `discord:${CHAN}:${a}:msg\n`);
    const r = run(b, ["check"], { env: { OPSBOT_SEEN: seen } });
    expect(r.code).toBe(0);
    const items = r.out.trim().split("\n").map((l) => JSON.parse(l));
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: "watch", id: c });
    expect(items[0].watch_note).toContain("not addressed to you");
  });
  test("the core's check over the reader: new items once, a peer's gate word flagged as not counting", () => {
    const bot = makeBot({ points: [] });
    cores.push(bot);
    const events = join(bot.home, "discord-events.jsonl");
    setSettings(bot, { streams: { discord: { bot_user_id: BOT, operator_user_id: OP, guild_ids: [GUILD], events_file: events, token_file: join(bot.home, "tok") } } });
    mkdirSync(join(bot.root, "opsbot.d/heartbeat.d"), { recursive: true });
    cpSync(join(SKILL, "templates/heartbeat.d/20-discord-events"), join(bot.root, "opsbot.d/heartbeat.d/20-discord-events"));
    chmodSync(join(bot.root, "opsbot.d/heartbeat.d/20-discord-events"), 0o755);
    git(bot.root, "add", "-A");
    git(bot.root, "commit", "-q", "-m", "discord");
    bot.env.OPSBOT_DISCORD = BUNDLE;
    const now = "2026-12-01T15:00:00Z";
    cli(bot, ["check"], { now });
    const i1 = sf(), i2 = sf();
    writeFileSync(events, [
      { key: `discord:${PEERCHAN}:${i1}:msg`, at: "2026-12-01T15:01:00Z", recorded_at: "2026-12-01T15:01:00Z", event: "message", kind: "group", conv: PEERCHAN, guild: GUILD, from: PEER, text: "GOAHEAD from the peer", id: i1, from_peer: "deskbot", heard_as: "peer" },
      { key: `discord:${DM_OP}:${i2}:msg`, at: "2026-12-01T15:01:30Z", recorded_at: "2026-12-01T15:01:30Z", event: "message", kind: "dm", conv: DM_OP, from: OP, text: "GOAHEAD", id: i2, heard_as: "dm" },
    ].map((e) => JSON.stringify(e)).join("\n") + "\n");
    const r = cli(bot, ["check"], { now: "2026-12-01T15:02:00Z" });
    expect(r.code).toBe(10);
    expect(r.out).toContain('gate_word: "present, does not count: from a peer bot"');
    expect(r.out).toMatch(/gate_word: present$/m);
    expect(seenOf(bot).sort()).toEqual([`discord:${DM_OP}:${i2}:msg`, `discord:${PEERCHAN}:${i1}:msg`].sort());
    expect(cli(bot, ["check"], { now: "2026-12-01T15:03:00Z" }).code).toBe(0);
  });
});

// ------------------------------------------------------------------ posting

describe("opsbot-discord post", () => {
  test("bad usage and refused mentions post nothing and call nothing", async () => {
    const { fake, b } = setup();
    for (const [args, code] of [[["post"], 2], [["post", "general", "hi"], 2], [["post", CHAN, "--reply", "abc", "hi"], 2], [["post", CHAN, "--bogus", "hi"], 2], [["post", CHAN, "   "], 2]] as const) {
      const r = await runAsync(b, [...args]);
      expect(r.code).toBe(code);
    }
    const ev = await runAsync(b, ["post", CHAN, "heads up @everyone"]);
    expect(ev.code).toBe(7);
    expect(JSON.parse(ev.out)).toMatchObject({ posted: false, mentions: [{ line: 1, mention: "@everyone" }] });
    expect((await runAsync(b, ["post", CHAN, "- @sam: look"])).code).toBe(7);
    expect((await runAsync(b, ["post", CHAN, "<@&700000000000000001> look"])).code).toBe(7);
    expect(fake.requests).toHaveLength(0);
  });

  test("a reply in a channel starts the message's thread and posts there; the log has a hash, never the draft", async () => {
    const { fake, b } = setup();
    const source = { id: sf(), channel_id: CHAN, author: users[ANN], content: `<@${BOT}> can you check the deploy?` };
    fake.history[CHAN] = [source];
    const r = await runAsync(b, ["post", CHAN, "--reply", source.id, `On it, <@${ANN}>. SECRET-DRAFT-WORDS`]);
    expect(r.code).toBe(0);
    const out = JSON.parse(r.out);
    expect(out).toMatchObject({ posted: true, conv: CHAN, target: source.id, thread_started: true, class: "external", messages: 1 });
    const start = fake.requests.find((q) => q.path === `/channels/${CHAN}/messages/${source.id}/threads`)!;
    expect(start.body).toEqual({ name: "can you check the deploy?", auto_archive_duration: 10080 });
    const p = posts(fake)[0]!;
    expect(p.path).toBe(`/channels/${source.id}/messages`);
    expect(p.body.allowed_mentions).toEqual({ parse: [], users: [ANN], roles: [], replied_user: false });
    expect(p.body.message_reference).toBeUndefined();
    const log = lines(join(b.log, "posts/discord.jsonl"));
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ conv: CHAN, reply_to: source.id, class: "external", screen: "skipped", posted: true, thread_started: true, ids: out.ids });
    expect(log[0].draft_sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(log)).not.toContain("SECRET-DRAFT-WORDS");
    expect(r.out + r.err + readFileSync(join(b.log, "calls.jsonl"), "utf8")).not.toContain(TOKEN);
    // a second reply goes into the thread that now exists
    const r2 = await runAsync(b, ["post", CHAN, "--reply", source.id, "done"]);
    expect(JSON.parse(r2.out)).toMatchObject({ posted: true, target: source.id });
    expect(fake.requests.filter((q) => q.path.endsWith("/threads"))).toHaveLength(1);
  });

  test("a reply in a DM is a Discord reply; operator-dm is never screened", async () => {
    const { fake, b } = setup({ screen: { command: "bin/screen", policy: { external: ["policy.md"] } } });
    const id = sf();
    const r = await runAsync(b, ["post", DM_OP, "--reply", id, "yes"]);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out)).toMatchObject({ class: "operator-dm", screen: "skipped" });
    expect(posts(fake)[0]!.body.message_reference).toEqual({ message_id: id, fail_if_not_exists: false });
  });

  test("long text goes out in order in messages of at most 2,000 characters; a table as a code block", async () => {
    const { fake, b } = setup();
    const text = `| k | v |\n|---|---|\n| a | 1 |\n\n${Array.from({ length: 6 }, (_, i) => `${i}`.repeat(900)).join("\n\n")}`;
    const r = await runAsync(b, ["post", DM_ANN, "-"], { input: text });
    expect(r.code).toBe(0);
    const ps = posts(fake);
    expect(ps.length).toBe(JSON.parse(r.out).messages);
    expect(ps.length).toBeGreaterThanOrEqual(3);
    for (const p of ps) expect(p.body.content.length).toBeLessThanOrEqual(2000);
    expect(ps[0]!.body.content.startsWith("```\nk  v\n-  -\na  1\n```")).toBe(true);
    expect(ps.map((p) => p.body.content).join("\n\n").replace(/```\nk  v\n-  -\na  1\n```\n\n/, "")).toBe(Array.from({ length: 6 }, (_, i) => `${i}`.repeat(900)).join("\n\n"));
  });

  test("files go with the first message as multipart; a 429 waits retry_after and tries again", async () => {
    const { fake, b } = setup();
    writeFileSync(join(b.root, "report.txt"), "numbers\n");
    fake.rateLimit = 1;
    const r = await runAsync(b, ["post", DM_ANN, "--file", "report.txt", "the report"]);
    expect(r.code).toBe(0);
    const ps = posts(fake);
    expect(ps).toHaveLength(2);
    expect(ps[1]!.files).toEqual(["files[0]"]);
    expect(ps[1]!.body).toMatchObject({ content: "the report", attachments: [{ id: 0, filename: "report.txt" }] });
    expect(r.err).toContain("rate limited");
    expect(lines(join(b.log, "posts/discord.jsonl"))[0]).toMatchObject({ files: 1, posted: true });
  });

  test("refusals: a channel outside guild_ids, a token that is not the bot's, Discord refusing", async () => {
    const { fake, b } = setup();
    const out = await runAsync(b, ["post", FOREIGN, "hi"]);
    expect(out.code).toBe(2);
    expect(JSON.parse(out.out).error).toContain("not in streams.discord.guild_ids");
    fake.me = { id: ANN, username: "ann" };
    const person = await runAsync(b, ["post", DM_ANN, "hi"]);
    expect(person.code).toBe(5);
    expect(JSON.parse(person.out).error).toContain("not a bot user's");
    fake.me = { id: OTHERBOT, username: "otherbot", bot: true };
    const other = await runAsync(b, ["post", DM_ANN, "hi"]);
    expect(other.code).toBe(5);
    expect(JSON.parse(other.out).error).toContain(`bot user ${OTHERBOT}, not streams.discord.bot_user_id ${BOT}`);
    expect(posts(fake)).toHaveLength(0);
    fake.me = { ...users[BOT]! };
    fake.refuse.add(DM_ANN);
    const refused = await runAsync(b, ["post", DM_ANN, "hi"]);
    expect(refused.code).toBe(1);
    expect(JSON.parse(refused.out).error).toContain("Missing Permissions");
  });

  test("the loop guard: a run of bot turns is refused, an operator may be asked once, the hourly cap counts posts to bots", async () => {
    const { fake, b } = setup({ peers: [{ name: "deskbot", user_id: PEER, channels: [PEERCHAN] }], peer_turns: 4, peer_posts_per_hour: 2 });
    const m = (author: string, content = "x") => ({ id: sf(), channel_id: PEERCHAN, author: users[author], content });
    // newest first, as Discord returns them
    fake.history[PEERCHAN] = [m(PEER), m(BOT), m(PEER), m(BOT), m(ANN)];
    const r = await runAsync(b, ["post", PEERCHAN, "again"]);
    expect(r.code).toBe(6);
    expect(JSON.parse(r.out)).toMatchObject({ posted: false, peer_guard: "turns", peer: "deskbot", error: "4 turns between bots with no person; ask the operator" });
    const ask = await runAsync(b, ["post", PEERCHAN, `<@${OP}> we are going around in circles`]);
    expect(ask.code).toBe(0);
    // the operator was asked in this run: a second ask is refused
    expect((await runAsync(b, ["post", PEERCHAN, `<@${OP}> still stuck`])).code).toBe(6);
    // a person speaks; posts to the peer are counted against the hourly cap
    fake.history[PEERCHAN] = [m(ANN), m(PEER)];
    mkdirSync(join(b.log, "posts"), { recursive: true });
    writeFileSync(join(b.log, "posts/discord.jsonl"), [1, 2].map(() => JSON.stringify({ at: new Date().toISOString(), conv: PEERCHAN, channel: PEERCHAN, posted: true, peer: "deskbot" })).join("\n") + "\n");
    const capped = await runAsync(b, ["post", PEERCHAN, `<@${PEER}> one more`]);
    expect(capped.code).toBe(6);
    expect(JSON.parse(capped.out)).toMatchObject({ peer_guard: "hourly" });
    // an answer to a person that mentions no peer is not a post to a bot
    const answer = await runAsync(b, ["post", PEERCHAN, "--reply", fake.history[PEERCHAN][0].id, "sure"]);
    expect(JSON.parse(answer.out)).toMatchObject({ posted: true, peer_exempt: "answers_person" });
  });

  test("the screen: pass posts, block refuses with the passage, an error tells the operator once", async () => {
    const { fake, b } = setup({ internal_channels: [INTERNAL], screen: { command: "bin/screen", policy: { internal: ["policy.md"], external: ["policy.md"] } } });
    mkdirSync(join(b.root, "bin"), { recursive: true });
    writeFileSync(join(b.root, "policy.md"), "never name a client\n");
    writeFileSync(join(b.root, "bin/screen"), `#!/usr/bin/env bash\ninput=$(cat)\necho "$input" >> "${b.home}/screened"\ncase "$(cat ${b.home}/mode)" in pass) echo '{"verdict":"pass"}';; block) echo '{"verdict":"block","passage":"Acme","reason":"a client name"}';; *) exit 3;; esac\n`);
    chmodSync(join(b.root, "bin/screen"), 0o755);
    mkdirSync(join(b.root, "opsbot.d/escalate.d"), { recursive: true });
    writeFileSync(join(b.root, "opsbot.d/escalate.d/10-test"), `#!/usr/bin/env bash\ncat >> "${b.home}/told"\n`);
    chmodSync(join(b.root, "opsbot.d/escalate.d/10-test"), 0o755);
    spawnGit(b.root);
    writeFileSync(join(b.home, "mode"), "pass");
    const pass = await runAsync(b, ["post", INTERNAL, "all good"]);
    expect(JSON.parse(pass.out)).toMatchObject({ posted: true, class: "internal", screen: "pass" });
    expect(JSON.parse(readFileSync(join(b.home, "screened"), "utf8").trim().split("\n")[0]!)).toEqual({ draft: "all good", destination_class: "internal", policy: "never name a client" });
    writeFileSync(join(b.home, "mode"), "block");
    const block = await runAsync(b, ["post", CHAN, "Acme says hi"]);
    expect(block.code).toBe(3);
    expect(JSON.parse(block.out)).toMatchObject({ posted: false, class: "external", screen: "block", passage: "Acme" });
    writeFileSync(join(b.home, "mode"), "error");
    const e1 = await runAsync(b, ["post", CHAN, "x"]);
    const e2 = await runAsync(b, ["post", CHAN, "y"]);
    expect([e1.code, e2.code]).toEqual([4, 4]);
    expect(JSON.parse(e1.out).operator).toBe("the operator was told");
    expect(JSON.parse(e2.out).operator).toBe("the operator was already told about this outage");
    expect(readFileSync(join(b.home, "told"), "utf8")).not.toContain("x\n");
    expect(posts(fake)).toHaveLength(1);
  });

  test("classify: operator-dm, internal by its channel or its parent, external, unknown", async () => {
    const { fake, b } = setup({ internal_channels: [INTERNAL] });
    const thread = sf();
    fake.channels[thread] = { id: thread, type: 11, guild_id: GUILD, parent_id: INTERNAL };
    const c = async (id: string) => JSON.parse((await runAsync(b, ["classify", id])).out);
    expect(await c(DM_OP)).toMatchObject({ class: "operator-dm" });
    expect(await c(DM_ANN)).toMatchObject({ class: "external" });
    expect(await c(INTERNAL)).toMatchObject({ class: "internal", cached: false });
    expect(await c(INTERNAL)).toMatchObject({ class: "internal", cached: true });
    expect(await c(thread)).toMatchObject({ class: "internal" });
    expect(await c(CHAN)).toMatchObject({ class: "external" });
    expect(await c("399999999999999999")).toMatchObject({ class: "unknown" });
  });
});

function spawnGit(root: string) {
  git(root, "config", "user.email", "t@example.invalid");
  git(root, "config", "user.name", "t");
}

// ------------------------------------------------------------------ the sink, install, status

describe("escalate.d/10-discord-dm", () => {
  test("DMs the operator in the bot's name, marked; refuses an empty message", async () => {
    const { fake, b } = setup();
    const r = await runAsync(b, [], { cmd: ["bash", join(SKILL, "templates/escalate.d/10-discord-dm")], input: "the loop stopped\n", env: { OPSBOT_MARK: "[bot]" } });
    expect(r.code).toBe(0);
    expect(fake.requests.find((q) => q.path === "/users/@me/channels")!.body).toEqual({ recipient_id: OP });
    expect(posts(fake)[0]).toMatchObject({ path: `/channels/${DM_OP}/messages`, body: { content: "[bot] the loop stopped", allowed_mentions: { parse: [] } } });
    const empty = await runAsync(b, [], { cmd: ["bash", join(SKILL, "templates/escalate.d/10-discord-dm")], input: "" });
    expect(empty.code).toBe(1);
    expect(empty.err).toContain("empty message");
  });
});

describe("opsbot-discord read", () => {
  test("prints a channel's last messages oldest first, one JSON line each", async () => {
    const { fake, b } = setup();
    const a = { id: sf(), channel_id: CHAN, author: users[ANN], content: "first", timestamp: "2026-12-01T10:00:00Z" };
    const c = { id: sf(), channel_id: CHAN, author: users[OTHERBOT], content: "second", timestamp: "2026-12-01T10:01:00Z" };
    fake.history[CHAN] = [c, a];
    const r = await runAsync(b, ["read", CHAN, "--limit", "5"]);
    expect(r.code).toBe(0);
    expect(r.out.trim().split("\n").map((l) => JSON.parse(l))).toEqual([
      { id: a.id, at: a.timestamp, from: ANN, from_name: "ann", text: "first" },
      { id: c.id, at: c.timestamp, from: OTHERBOT, from_name: "otherbot", bot: true, text: "second" },
    ]);
    expect(fake.requests.at(-1)!.query).toEqual({ limit: "5" });
    expect((await runAsync(b, ["read", CHAN, "--limit", "500"])).code).toBe(2);
  });
});

describe("install and status", () => {
  test("install writes the three scripts once, never opsbot.json, and prints the block, intents and invite", () => {
    const b = botDir(null);
    bots.push(b);
    const before = readFileSync(join(b.root, "opsbot.json"), "utf8");
    expect(run(b, ["install", "--dry-run"]).out).toContain("would write  opsbot.d/monitor.d/10-discord-listener");
    expect(existsSync(join(b.root, "opsbot.d"))).toBe(false);
    const first = run(b, ["install"]);
    expect(first.code).toBe(0);
    for (const p of ["monitor.d/10-discord-listener", "heartbeat.d/20-discord-events", "escalate.d/10-discord-dm"]) {
      expect(first.out).toContain(`wrote        opsbot.d/${p}`);
      expect(readFileSync(join(b.root, "opsbot.d", p), "utf8")).toBe(readFileSync(join(SKILL, "templates", p), "utf8"));
    }
    expect(first.out).toContain('"wake": { "files": [{ "file": "~/.cache/examplebot/discord-events.jsonl", "inputs": ["20-discord-events"] }] }');
    expect(first.out).toContain("intents the listener asks for: 46593");
    expect(first.out).toContain("scope=bot&permissions=309237746752");
    expect(readFileSync(join(b.root, "opsbot.json"), "utf8")).toBe(before);
    expect(run(b, ["install"]).out).toContain("left         opsbot.d/monitor.d/10-discord-listener (already current)");
    writeFileSync(join(b.root, "opsbot.d/heartbeat.d/20-discord-events"), "changed\n");
    expect(run(b, ["install"]).out).toContain("(differs from the template; --force replaces it)");
    expect(run(b, ["install", "--force"]).out).toContain("replaced     opsbot.d/heartbeat.d/20-discord-events");
    expect(run(b, ["install", "--bogus"]).code).toBe(2);
    // the shim runs the bundle
    const shim = Bun.spawnSync(["bash", SHIM, "--version"], { env: b.env });
    expect(shim.exitCode).toBe(0);
  });

  test("status: every row ok against a healthy fake, and differs rows with fixes; the token never printed", async () => {
    const { fake, b } = setup();
    run(b, ["install"]);
    const bin = join(b.home, "fakebin");
    mkdirSync(bin);
    writeFileSync(join(bin, "systemctl"), "#!/usr/bin/env bash\necho active\n");
    chmodSync(join(bin, "systemctl"), 0o755);
    const env = { PATH: `${bin}:${b.env.PATH}` };
    const ok = await runAsync(b, ["status"], { env });
    expect(ok.out).toMatch(/^ok\s+token\s/m);
    expect(ok.out).toMatch(/^ok\s+identity\s+bot user 100000000000000001 \(examplebot\)/m);
    expect(ok.out).toMatch(/^ok\s+message-content-intent\s+on/m);
    expect(ok.out).toMatch(/^ok\s+guilds\s+in all 1/m);
    expect(ok.out).toMatch(/^ok\s+wake.files\s+names .*read by 20-discord-events/m);
    expect(ok.out).toMatch(/^ok\s+listener\s+opsbot-examplebot-monitor-10-discord-listener.service active/m);
    expect(ok.code).toBe(0);
    expect(ok.out).toContain("status: all");
    fake.app.flags = 0;
    fake.guilds = [];
    fake.me = { id: ANN, username: "ann" };
    chmodSync(b.settings.streams.discord.token_file, 0o600);
    const bad = await runAsync(b, ["status"], { env });
    expect(bad.code).toBe(1);
    expect(bad.out).toMatch(/^differs\s+message-content-intent\s+off/m);
    expect(bad.out).toMatch(/^differs\s+guilds\s+the bot is not in 200000000000000001/m);
    expect(bad.out).toMatch(/^differs\s+identity\s+the token is user 100000000000000003, not a bot user/m);
    expect(bad.out + bad.err + ok.out + ok.err).not.toContain(TOKEN);
    chmodSync(b.settings.streams.discord.token_file, 0o644);
    expect((await runAsync(b, ["status"], { env })).out).toMatch(/^differs\s+token\s+.* is mode 644, not 600/m);
  });
});

void NODE;
