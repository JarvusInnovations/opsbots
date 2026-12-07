import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { AxiError } from "axi-sdk-js";
import { parseArgs } from "../../opsbot-core/args.js";
import { shell, BASHRC_BEGIN, BASHRC_END, bashrcBlock, envDFile, envDText, envValues, home, loadHost, mcpPath, readText, run } from "../host.js";
import { existsSync } from "node:fs";
import { setExit } from "../../opsbot-core/args.js";
import { cliInvocation } from "../invocation.js";
import { browserConfig, human, profileHeld, prune, requireBotUser, sessionRows, startSession, stopSession, validUrl } from "../session.js";

const PACKAGES = ["chrome-devtools-axi", "chrome-devtools-mcp"];

/** The new .bashrc: the managed block first (above any interactive guard), the rest as it was. */
export function withBashrcBlock(text: string | null, block: string): string {
  const body = (text ?? "").split("\n");
  const b = body.indexOf(BASHRC_BEGIN);
  const e = body.indexOf(BASHRC_END);
  const rest = b >= 0 && e > b ? [...body.slice(0, b), ...body.slice(e + 1)] : body;
  while (rest.length && rest[0] === "") rest.shift();
  return `${block}\n\n${rest.join("\n")}`;
}

const SESSION_USAGE = "browser session status | start [url] | stop | restart [url] | prune [--apply]";

/** `browser session …`: the one headed Chrome on the bot's profile (see session.ts). */
export async function sessionCommand(args: string[]): Promise<Record<string, unknown>> {
  const [sub, ...rest] = args;
  const cli = cliInvocation();
  const h = loadHost();
  const usage = (u: string) => `browser session ${u}`;
  const urlArg = (u: string) => {
    const { positionals } = parseArgs(rest, { maxPositionals: 1 }, usage(u));
    return positionals[0];
  };
  switch (sub) {
    case "status": {
      parseArgs(rest, {}, usage("status"));
      requireBotUser(h);
      const b = browserConfig(h);
      const s = await sessionRows(h, b, cli);
      setExit(s.usable ? 0 : 1);
      const bad = s.rows.filter((r) => r.state !== "ok");
      return {
        session: s.usable ? `usable: bridge pid ${s.bridge!.pid} on port ${h.bridgePort}, Chrome pid ${s.chrome} on display :${h.display}` : `not usable: ${bad.length} of ${s.rows.length} checks fail`,
        profile: b.profileDir,
        rows: s.rows.map((r) => ({ check: r.check, state: r.state, detail: r.detail })),
        ...(bad.length ? { fix: [...new Set(bad.map((r) => r.fix))] } : {}),
      };
    }
    case "start":
    case "restart": {
      const given = urlArg(`${sub} [url]`);
      requireBotUser(h);
      const b = browserConfig(h);
      const url = given ?? b.startUrl;
      if (!validUrl(url)) throw new AxiError(`refused: ${url} is not http(s) or about:blank`, "VALIDATION_ERROR", [`${cli} browser session ${sub} https://example.org/`]);
      const lines: string[] = [];
      if (sub === "restart") {
        const stop = await stopSession(h, b);
        lines.push(...stop.lines);
        if (!stop.ok) { setExit(1); return { session: "not restarted: the profile is still held", lines }; }
      }
      const r = await startSession(h, b, url, cli);
      lines.push(...r.lines);
      setExit(r.ok ? 0 : 1);
      return { session: r.ok ? "usable" : "not usable", lines, rows: r.rows.map((x) => ({ check: x.check, state: x.state, detail: x.detail })) };
    }
    case "stop": {
      parseArgs(rest, {}, usage("stop"));
      requireBotUser(h);
      const r = await stopSession(h, browserConfig(h));
      setExit(r.ok ? 0 : 1);
      return { session: r.ok ? "stopped" : "something still holds the profile", lines: r.lines };
    }
    case "prune": {
      const { flags } = parseArgs(rest, { bool: ["apply"] }, usage("prune [--apply]"));
      requireBotUser(h);
      const b = browserConfig(h);
      const apply = flags.apply === true;
      if (!existsSync(b.profileDir)) throw new AxiError(`refused: the profile ${b.profileDir} is missing`, "CANNOT_RUN", [`${cli} browser session status`]);
      const held = profileHeld(b.profileDir);
      if (apply && held) {
        setExit(1);
        return { prune: `refused: ${held}; nothing removed`, help: [`${cli} browser session stop`, `then ${cli} browser session prune --apply`] };
      }
      const r = prune(b, apply);
      return {
        prune: apply ? `removed ${human(r.total)} in ${r.items.length} item(s); Chrome rebuilds them on its next start` : `dry run: ${human(r.total)} in ${r.items.length} item(s) would be removed; nothing changed`,
        items: r.items,
        ...(apply ? {} : { help: [held ? `${held}: stop it first (${cli} browser session stop), then prune --apply` : `${cli} browser session prune --apply`] }),
      };
    }
    default:
      throw new AxiError(sub ? `unknown browser session subcommand ${sub}` : "browser session needs a subcommand", "VALIDATION_ERROR", [`${cli} ${SESSION_USAGE}`]);
  }
}

export function browserCommand(args: string[]): Record<string, unknown> | Promise<Record<string, unknown>> {
  const [sub, ...rest] = args;
  if (sub === "session") return sessionCommand(rest);
  const usage = "browser install [--dry-run] | browser session <status|start|stop|restart|prune>";
  if (sub !== "install") throw new AxiError(sub ? `unknown browser subcommand ${sub}` : "browser needs a subcommand", "VALIDATION_ERROR", [usage]);
  const { flags } = parseArgs(rest, { bool: ["dry-run"] }, "browser install [--dry-run]");
  const dry = flags["dry-run"] === true;
  const h = loadHost();
  const changed: string[] = [];
  const kept: string[] = [];
  const ran: string[] = [];
  const would: Record<string, string> = {};

  const missing = PACKAGES.filter((p) => shell(`npm ls -g --depth=0 ${p}`).code !== 0);
  if (missing.length) {
    const c = `npm i -g ${missing.join(" ")}`;
    if (dry) ran.push(`(would run) ${c}`);
    else {
      const r = shell(c);
      if (r.code !== 0) throw new AxiError(`${c} failed: ${r.out.split("\n").find((l) => l.trim()) ?? ""}`, "CANNOT_RUN", ["Check that node and npm resolve under this user (status)"]);
      ran.push(c);
    }
  } else kept.push(...PACKAGES.map((p) => `npm ${p}`));

  const env = envValues(h);
  if (!env.CHROME_DEVTOOLS_AXI_MCP_PATH || (!dry && !existsSync(env.CHROME_DEVTOOLS_AXI_MCP_PATH))) {
    if (!dry) throw new AxiError("chrome-devtools-mcp is not where npm root -g says; the bridge needs its path", "CANNOT_RUN", ["npm i -g chrome-devtools-mcp"]);
    env.CHROME_DEVTOOLS_AXI_MCP_PATH ??= mcpPath() ?? "<npm root -g>/chrome-devtools-mcp/build/src/bin/chrome-devtools-mcp.js";
  }

  const writes: Array<[string, string]> = [
    [envDFile(), envDText(env)],
    [join(home(), ".bashrc"), withBashrcBlock(readText(join(home(), ".bashrc")), bashrcBlock(env))],
  ];
  for (const [p, text] of writes) {
    if (readText(p) === text) { kept.push(p); continue; }
    if (dry) { would[p] = text; continue; }
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, text);
    changed.push(p);
  }
  const settingsEnv = JSON.stringify({ env }, null, 2);
  return {
    browser: dry ? `would set up the bridge on port ${h.bridgePort}` : `bridge on port ${h.bridgePort}; headless by default`,
    ...(dry ? { would_write: would } : { changed }),
    ...(ran.length ? { [dry ? "would_run" : "ran"]: ran } : {}),
    unchanged: kept,
    repo_settings: "Merge this into the repo's .claude/settings.json and commit it in a PR a person merges (this CLI never writes it):",
    env_block: settingsEnv,
  };
}
