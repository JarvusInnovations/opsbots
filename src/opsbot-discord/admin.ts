/**
 * `escalate` (the sink), `read`, `install` and `status`.
 */
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { discordProblems, expandHome, SNOWFLAKE } from "./config.js";
import { loadCtx, readToken, tokenShaped, UsageError } from "./common.js";
import { LISTENER_INTENTS } from "./gateway.js";
import { stateFile } from "./listener.js";
import { splitMessage, toDiscord } from "./markdown.js";
import { rest } from "./rest.js";
import { send } from "./post.js";
import { DISCORD_CMD, CORE_CMD } from "./paths.js";

export const PIECES = ["monitor.d/10-discord-listener", "heartbeat.d/20-discord-events", "escalate.d/10-discord-dm"];
/** VIEW_CHANNEL, SEND_MESSAGES, ADD_REACTIONS, ATTACH_FILES, READ_MESSAGE_HISTORY, CREATE_PUBLIC_THREADS, SEND_MESSAGES_IN_THREADS. */
export const PERMISSIONS = 1024n + 2048n + 64n + 32768n + 65536n + 34359738368n + 274877906944n;
/** Application flags: GATEWAY_MESSAGE_CONTENT and GATEWAY_MESSAGE_CONTENT_LIMITED. */
const MESSAGE_CONTENT_FLAGS = (1 << 18) | (1 << 19);

/** The skill's templates, beside the bundle (scripts/../templates) or the source (src/opsbot-discord/../../skills/…). */
export function templatesDir(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const a = resolve(here, "..", "templates");
  if (existsSync(join(a, PIECES[0]!))) return a;
  return resolve(here, "..", "..", "skills", "opsbot-discord", "templates");
}

// ------------------------------------------------------------------ escalate

export async function escalate(env: NodeJS.ProcessEnv = process.env): Promise<number> {
  const fail = (m: string) => { process.stderr.write(`${m}\n`); return 1; };
  let ctx;
  try { ctx = loadCtx(env); } catch (e) { return fail(e instanceof Error ? e.message : String(e)); }
  const { s } = ctx;
  if (!s.operatorUserId) return fail("streams.discord.operator_user_id is not set: no one to escalate to");
  let body = "";
  try { body = readFileSync(0, "utf8").trim(); } catch { body = ""; }
  if (!body) return fail("empty message; nothing sent");
  const mark = env.OPSBOT_MARK || (typeof ctx.cfg.mark === "string" ? ctx.cfg.mark : "");
  const text = mark && !body.startsWith(mark) ? `${mark} ${body}` : body;
  let token: string;
  try { token = readToken(s.tokenFile); } catch (e) { return fail(e instanceof Error ? e.message : String(e)); }
  const api = rest(token, { env, log: (l) => process.stderr.write(`${l}\n`) });
  try {
    const me = await api.call<any>("GET", "/users/@me");
    if (!me || me.bot !== true || (s.botUserId && me.id !== s.botUserId)) return fail("the token is not streams.discord.bot_user_id's bot user; nothing sent");
    const dm = await api.call<any>("POST", "/users/@me/channels", { json: { recipient_id: s.operatorUserId } });
    if (!dm || typeof dm.id !== "string") return fail("Discord gave no DM channel");
    const r = await send(api, dm.id, splitMessage(toDiscord(text)), { allowed: { parse: [] } });
    if (r.error) return fail(`Discord refused the DM: ${r.error}`);
    return 0;
  } catch (e) {
    return fail(`Discord refused the DM: ${e instanceof Error ? e.message : e}`);
  }
}

// ------------------------------------------------------------------ read

export async function readCommand(args: string[], env: NodeJS.ProcessEnv = process.env): Promise<number> {
  let limit = 50;
  const pos: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "--limit") { limit = Number(args[++i]); if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new UsageError("--limit takes a whole number from 1 to 100"); }
    else if (a.startsWith("--")) throw new UsageError(`unknown flag for read: ${a}`);
    else pos.push(a);
  }
  if (pos.length !== 1 || !SNOWFLAKE.test(pos[0]!)) throw new UsageError("read takes one channel or thread id");
  const ctx = loadCtx(env);
  const token = readToken(ctx.s.tokenFile);
  const msgs = await rest(token, { env }).call<any[]>("GET", `/channels/${pos[0]}/messages`, { query: { limit: String(limit) } });
  for (const m of (Array.isArray(msgs) ? msgs : []).slice().reverse()) {
    const a = m.author || {};
    process.stdout.write(`${JSON.stringify({ id: m.id, at: m.timestamp, from: a.id, from_name: a.global_name || a.username, ...(a.bot ? { bot: true } : {}), text: m.content ?? "" })}\n`);
  }
  return 0;
}

// ------------------------------------------------------------------ install

export function install(args: string[], env: NodeJS.ProcessEnv = process.env): number {
  let dry = false, force = false;
  for (const a of args) {
    if (a === "--dry-run") dry = true;
    else if (a === "--force") force = true;
    else throw new UsageError(`unknown flag for install: ${a}`);
  }
  const ctx = loadCtx(env);
  const name = typeof ctx.cfg.name === "string" ? ctx.cfg.name : "";
  if (!name) throw new UsageError("opsbot.json has no name");
  const tdir = templatesDir();
  for (const p of PIECES) {
    const src = join(tdir, p), dst = join(ctx.root, "opsbot.d", p);
    const same = existsSync(dst) && readFileSync(src).equals(readFileSync(dst));
    if (!existsSync(dst)) {
      if (dry) console.log(`would write  opsbot.d/${p}`);
      else { mkdirSync(dirname(dst), { recursive: true }); copyFileSync(src, dst); chmodSync(dst, 0o755); console.log(`wrote        opsbot.d/${p}`); }
    } else if (same) {
      if ((statSync(dst).mode & 0o111) === 0) {
        if (dry) console.log(`would chmod  opsbot.d/${p} (not executable)`);
        else { chmodSync(dst, 0o755); console.log(`made executable opsbot.d/${p}`); }
      } else console.log(`left         opsbot.d/${p} (already current)`);
    } else if (force) {
      if (dry) console.log(`would replace opsbot.d/${p} (differs from the template)`);
      else { copyFileSync(src, dst); chmodSync(dst, 0o755); console.log(`replaced     opsbot.d/${p} (it differed from the template)`); }
    } else console.log(`left         opsbot.d/${p} (differs from the template; --force replaces it)`);
  }
  console.log(`
Merge into opsbot.json yourself (this command never writes it), then commit:

  "streams": {
    "discord": {
      "bot_user_id": "<the bot user's id: Developer Portal, the application's Bot page, or Copy User ID on the bot>",
      "operator_user_id": "<your own user id: Copy User ID on yourself (Developer Mode on)>",
      "guild_ids": ["<the server's id: Copy Server ID>"],
      "token_file": "~/.config/${name}/discord-bot-token",
      "events_file": "~/.cache/${name}/discord-events.jsonl"
    }
  },
  "wake": { "files": [{ "file": "~/.cache/${name}/discord-events.jsonl", "inputs": ["20-discord-events"] }] }

Optional keys under streams.discord: operators, listen_to, trusted, watch, watch_wake_seconds, peers,
peer_turns, peer_posts_per_hour, receipt_emoji, ack_emoji, peer_receipt_emoji, ack_timeout_minutes,
wake_grace_seconds, lookback_minutes, internal_channels, allow_mentions, screen (see SKILL.md).

The gateway intents the listener asks for: ${LISTENER_INTENTS} (Guilds, Guild Messages, Guild Message
Reactions, Direct Messages, Direct Message Reactions, Message Content). Message Content is privileged:
switch it on in the Developer Portal, on the application's Bot page.

Invite the bot with the least it needs (scope bot, permissions ${PERMISSIONS}: View Channels,
Send Messages, Send Messages in Threads, Create Public Threads, Read Message History, Add Reactions,
Attach Files):

  https://discord.com/oauth2/authorize?client_id=<application id>&scope=bot&permissions=${PERMISSIONS}

Then: ${CORE_CMD} infra install, and ${DISCORD_CMD} status.`);
  return 0;
}

// ------------------------------------------------------------------ status

export async function status(args: string[], env: NodeJS.ProcessEnv = process.env): Promise<number> {
  for (const a of args) throw new UsageError(`unknown flag for status: ${a}`);
  const ctx = loadCtx(env);
  const { s, root, cfg } = ctx;
  const name = typeof cfg.name === "string" ? cfg.name : "";
  let rows = 0, bad = 0;
  const row = (state: "ok" | "missing" | "differs", piece: string, detail: string, fix?: string) => {
    rows++;
    console.log(`${state.padEnd(8)} ${piece.padEnd(26)} ${detail}`);
    if (state !== "ok") { bad++; if (fix) console.log(`${"".padEnd(8)} ${"".padEnd(26)} fix: ${fix}`); }
  };
  const raw = cfg.streams && cfg.streams.discord;
  const tfCfg = raw && typeof raw.token_file === "string" ? raw.token_file : `~/.config/${name}/discord-bot-token`;
  const fixToken = `install -d -m 700 ${dirname(tfCfg)} && (umask 077; cat > ${tfCfg})   # paste the bot token, then Ctrl-D`;

  // the token: present, mode 600, shaped like a bot token. Never printed.
  let token = "";
  if (!existsSync(s.tokenFile)) row("missing", "token", tfCfg, fixToken);
  else {
    const mode = (statSync(s.tokenFile).mode & 0o777).toString(8);
    const t = readFileSync(s.tokenFile, "utf8").trim();
    if (mode !== "600") row("differs", "token", `${tfCfg} is mode ${mode}, not 600`, `chmod 600 ${tfCfg}`);
    else if (!tokenShaped(t)) row("differs", "token", `${tfCfg} does not hold a bot token`, fixToken);
    else { row("ok", "token", `${tfCfg} (600)`); token = t; }
  }

  // streams.discord
  if (!raw) row("missing", "streams.discord", "no streams.discord in opsbot.json", `${DISCORD_CMD} install prints the block to merge`);
  else {
    const problems = discordProblems(raw);
    if (problems.length) row("differs", "streams.discord", problems.join("; "), `fix streams.discord in opsbot.json; ${CORE_CMD} settings validate lists the same`);
    else row("ok", "streams.discord", `bot_user_id, operator_user_id and ${s.guildIds.length} guild${s.guildIds.length === 1 ? "" : "s"} set; listen_to ${s.listenTo}`);
  }

  // live checks with the token
  if (token) {
    const api = rest(token, { env });
    try {
      const me = await api.call<any>("GET", "/users/@me");
      if (me.bot !== true) row("differs", "identity", `the token is user ${me.id}, not a bot user`, "use the bot token from the Developer Portal (Bot, Reset Token); a bot never runs on a person's account");
      else if (me.id !== s.botUserId) row("differs", "identity", `the token is bot user ${me.id}, not bot_user_id ${s.botUserId || "(unset)"}`, `set streams.discord.bot_user_id to ${me.id}, or put this bot's token in ${tfCfg}`);
      else row("ok", "identity", `bot user ${me.id} (${me.username})`);
    } catch (e) { row("missing", "identity", `GET /users/@me failed: ${e instanceof Error ? e.message : e}`, "check the token; reset it in the Developer Portal if it was revoked"); }
    try {
      const app = await api.call<any>("GET", "/applications/@me");
      const flags = Number(app && app.flags) || 0;
      if (flags & MESSAGE_CONTENT_FLAGS) row("ok", "message-content-intent", "on");
      else row("differs", "message-content-intent", "off: a tagged thread's follow-ups and watched channels arrive with no words", "Developer Portal, the application's Bot page: switch on Message Content Intent, save, then restart the listener");
    } catch (e) { row("missing", "message-content-intent", `GET /applications/@me failed: ${e instanceof Error ? e.message : e}`); }
    try {
      const guilds = await api.call<any[]>("GET", "/users/@me/guilds", { query: { limit: "200" } });
      const have = new Set((Array.isArray(guilds) ? guilds : []).map((g) => String(g.id)));
      const out = s.guildIds.filter((g) => !have.has(g));
      if (out.length) row("differs", "guilds", `the bot is not in ${out.join(", ")}`, `invite it with the URL ${DISCORD_CMD} install prints, or drop the id from streams.discord.guild_ids`);
      else row("ok", "guilds", `in all ${s.guildIds.length}`);
    } catch (e) { row("missing", "guilds", `GET /users/@me/guilds failed: ${e instanceof Error ? e.message : e}`); }
    for (const [what, list] of [["watch", s.watch], ["internal_channels", s.internalChannels]] as const) {
      const unread: string[] = [];
      for (const c of list) {
        try {
          const ch = await api.call<any>("GET", `/channels/${c}`);
          if (ch.guild_id && !s.guildIds.includes(String(ch.guild_id))) unread.push(`${c} (in server ${ch.guild_id}, not in guild_ids)`);
        } catch (e) { unread.push(`${c} (${e instanceof Error ? e.message : e})`); }
      }
      if (unread.length) row("differs", `${what}-channels`, `cannot read ${unread.join(", ")}`, "give the bot View Channels and Read Message History there, or drop the id");
      else if (list.length) row("ok", `${what}-channels`, `all ${list.length} readable`);
    }
  }

  // the scripts
  const tdir = templatesDir();
  for (const p of PIECES) {
    const dst = join(root, "opsbot.d", p);
    if (!existsSync(dst)) row("missing", p, "not installed", `${DISCORD_CMD} install`);
    else if (!readFileSync(join(tdir, p)).equals(readFileSync(dst))) row("differs", p, "differs from the template", `${DISCORD_CMD} install --force   (after keeping any change you meant)`);
    else if ((statSync(dst).mode & 0o111) === 0) row("differs", p, "not executable", `chmod 755 opsbot.d/${p}`);
    else row("ok", p, "matches the template");
  }

  // wake.files
  const evCfg = raw && typeof raw.events_file === "string" ? raw.events_file : `~/.cache/${name}/discord-events.jsonl`;
  const entries: Array<{ file: string; inputs: string[] }> = (Array.isArray(cfg.wake?.files) ? cfg.wake.files : []).map((e: any) =>
    typeof e === "string" ? { file: e, inputs: [] } : { file: String(e?.file ?? ""), inputs: Array.isArray(e?.inputs) ? e.inputs : [] });
  const hit = entries.find((e) => expandHome(e.file) === s.eventsFile);
  if (hit && hit.inputs.includes("20-discord-events")) row("ok", "wake.files", `names ${evCfg}, read by 20-discord-events (a wake from it runs a fast check)`);
  else if (hit) row("ok", "wake.files", `names ${evCfg} (no inputs named: every wake runs a full check)`);
  else row("missing", "wake.files", `does not name ${evCfg}`, `add {"file": "${evCfg}", "inputs": ["20-discord-events"]} to wake.files in opsbot.json`);

  // the listener: its unit, and its own last word
  const unit = `opsbot-${name}-monitor-10-discord-listener.service`;
  const sc = spawnSync("systemctl", ["--user", "is-active", unit], { encoding: "utf8" });
  if (sc.error) row("missing", "listener", `${unit}: no systemctl on this host`, `${CORE_CMD} infra install (on a systemd host)`);
  else {
    const st = (sc.stdout || "").trim().split("\n")[0] || "unknown";
    if (st === "active") row("ok", "listener", `${unit} active`);
    else row("missing", "listener", `${unit} ${st}`, `${CORE_CMD} infra install; journalctl --user -u ${unit}`);
  }
  try {
    const st = JSON.parse(readFileSync(stateFile(s.eventsFile), "utf8"));
    if (st.state === "parked") row("differs", "gateway", `parked since ${st.at}: ${st.reason}`, "fix what it names; the listener tries again when the token file changes, or within the hour");
    else row("ok", "gateway", `${st.state} since ${st.at}`);
  } catch { /* the listener has not connected yet: the unit row says why */ }

  console.log("");
  if (bad === 0) { console.log(`status: all ${rows} ok`); return 0; }
  console.log(`status: ${bad} of ${rows} to fix`);
  return 1;
}
