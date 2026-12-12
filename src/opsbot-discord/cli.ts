/**
 * opsbot-discord: the bot in Discord. One bundle, every command.
 *
 *   install [--dry-run] [--force]   copy the three scripts into opsbot.d/; print the blocks to merge
 *   status                          one row per piece: ok, missing or differs, with the fix
 *   post <channel> [--reply <id>] [--file <path>]... [--dry-run] [<markdown> | -]
 *   classify <channel>              the destination's class alone
 *   read <channel> [--limit <n>]    the last messages of a channel or thread, oldest first
 *   listen | check | escalate       the listener, the reader and the sink, run by the templates
 *
 * Exit 2 on bad usage. The token is never printed.
 */
import { escalate, install, readCommand, status } from "./admin.js";
import { check } from "./check.js";
import { UsageError } from "./common.js";
import { listen } from "./listener.js";
import { classifyCommand, post } from "./post.js";
import { VERSION } from "./version.js";
import { DISCORD_CMD } from "./paths.js";

export const USAGE = `usage: ${DISCORD_CMD} <command> [flags]
commands:
  install [--dry-run] [--force]  copy the listener, the reader and the escalation sink into opsbot.d/
                                 (a file that differs is left unless --force), then print the
                                 opsbot.json blocks to merge, the intents and the invite URL
  status                         check the token, the identity, the Message Content intent, the
                                 servers, the scripts, opsbot.json and the listener; exit 0 all ok,
                                 1 something to fix
  post <channel> [--reply <message id>] [--file <path>]... [--dry-run] [<markdown> | -]
                                 the only way the bot posts. The first arguments are an item's
                                 reply column, whole; the text is the last argument, or stdin.
                                 Exit 0 posted, 1 Discord refused, 2 bad usage or setting,
                                 3 blocked, 4 the screen failed, 5 the token is not the bot's,
                                 6 the loop guard refused it, 7 a mention is refused
  classify <channel>             the destination's class: operator-dm, internal, external or unknown
  read <channel> [--limit <n>]   the last messages (default 50, at most 100), oldest first
  listen | check | escalate      the listener, the reader and the escalation sink (opsbot.d/ runs them)
`;

export async function main(argv = process.argv.slice(2)): Promise<number> {
  const [cmd, ...args] = argv;
  try {
    switch (cmd) {
      case undefined: process.stderr.write(USAGE); return 2;
      case "-h": case "--help": case "help": process.stdout.write(USAGE); return 0;
      case "-v": case "--version": process.stdout.write(`${VERSION}\n`); return 0;
      case "install": return install(args);
      case "status": return await status(args);
      case "post": {
        if (args[0] === "-h" || args[0] === "--help") { process.stdout.write(USAGE); return 0; }
        const r = await post(args);
        process.stdout.write(`${JSON.stringify(r.out)}\n`);
        return r.code;
      }
      case "classify": {
        const r = await classifyCommand(args);
        process.stdout.write(`${JSON.stringify(r.out)}\n`);
        return r.code;
      }
      case "read": return await readCommand(args);
      case "listen": await listen(); return -1;
      case "check": return check();
      case "escalate": return await escalate();
      default: throw new UsageError(`unknown command: ${cmd}`);
    }
  } catch (e) {
    if (e instanceof UsageError) { process.stderr.write(`error: ${e.message}\n${USAGE}`); return 2; }
    process.stderr.write(`error: ${e instanceof Error ? e.message : String(e)}\n`);
    return 1;
  }
}
