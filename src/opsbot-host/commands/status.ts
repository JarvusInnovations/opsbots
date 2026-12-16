import { setExit } from "../../opsbot-core/args.js";
import { existsSync, statSync } from "node:fs";
import { cliInvocation } from "../invocation.js";
import {
  envDAll, RETENTION_DAYS, userClaudeSettings, shell, unitCore, bashrcState, envDFile, envValues, home, loadHost, readText, renderUnits, repoEnv, run, tailnetIp, unitPath,
  vncPasswd, vncPasswordFile, type HostConfig,
} from "../host.js";
import { join } from "node:path";
import { MIN_GITSHEETS, versionAtLeast } from "../../opsbot-core/log.js";
import { userInfo } from "node:os";
import { SESSION_OWNED_ENV } from "../session.js";
import { dockerRows, worktreeRows } from "../worktrees.js";

/** `differs` when the repo settings env block sets a variable the browser session owns: with
 * auto-connect the tool ignores the profile, and the others split the one browser in two. */
export function browserEnvRow(repo: Record<string, string> | null, cli: string): Row {
  const set = repo ? SESSION_OWNED_ENV.filter((k) => k in repo) : [];
  return set.length
    ? { piece: "browser env (repo settings)", state: "differs", detail: `sets ${set.join(", ")}`,
      fix: `remove ${set.join(", ")} from the env block of .claude/settings.json in a PR; ${cli} browser session sets them for its own launch` }
    : { piece: "browser env (repo settings)", state: "ok", detail: "leaves the browser session's own variables alone", fix: "" };
}

export interface Row { piece: string; state: "ok" | "missing" | "differs"; detail: string; fix: string }

const TOOLS = ["claude", "herdr", "gh-axi", "gws-axi", "slack-axi", "gitsheets-axi", "agent-recall-axi", "chrome-devtools-axi"];

/** The one tool a bot cannot run without (opsbot-core start refuses when it is missing), and why. */
export const RECALL = "agent-recall-axi";
export const RECALL_WHY = "a bot that cannot read its own past sessions cannot recover what a compaction or a restart took";
export const RECALL_HOOK_CMD = `${RECALL} setup hooks --scope user --agent claude`;
export const RECALL_FIX = `npm i -g ${RECALL} && ${RECALL_HOOK_CMD}`;

export function statusRows(h: HostConfig): Row[] {
  const cli = cliInvocation();
  const rows: Row[] = [];
  const add = (piece: string, ok: boolean | "differs", detail: string, fix: string) =>
    rows.push({ piece, state: ok === true ? "ok" : ok === "differs" ? "differs" : "missing", detail, fix: ok === true ? "" : fix });

  const user = userInfo().username;
  const lg = run("loginctl", ["show-user", user, "-p", "Linger", "--value"]);
  add("linger", lg.out.trim() === "yes", lg.out.trim() || "unknown", `as root: loginctl enable-linger ${user}`);

  let keep: unknown;
  try { keep = JSON.parse(readText(userClaudeSettings()) ?? "{}").cleanupPeriodDays; } catch { keep = "unreadable"; }
  add("session retention", keep === RETENTION_DAYS ? true : keep === undefined ? false : "differs",
    keep === undefined ? "unset: Claude Code prunes session logs after 30 days" : `cleanupPeriodDays ${String(keep)}`, `${cli} sessions keep`);

  const node = shell("node --version");
  const major = Number((node.out.match(/v(\d+)/) ?? [])[1] ?? 0);
  add("node", node.code === 0 && major >= 22 ? true : node.code === 0 ? "differs" : false, node.out.trim() || "not on PATH", "asdf set -u nodejs 22 && asdf install");

  for (const t of TOOLS) {
    const w = shell(`command -v ${t}`);
    if (t === "gitsheets-axi" && w.code === 0) {
      // the log branch needs its commit options: the row shows the version
      const v = (shell("gitsheets-axi --version").out.match(/\d+\.\d+\.\d+/) ?? [])[0] ?? null;
      const ok = v !== null && versionAtLeast(v, MIN_GITSHEETS);
      add(`tool ${t}`, ok ? true : "differs", `${v ?? "version unknown"} · ${w.out.trim()}${ok ? "" : ` (the log branch needs ${MIN_GITSHEETS} or later)`}`, `npm i -g ${t}@latest`);
      continue;
    }
    if (t === RECALL) {
      add(`tool ${t} (required)`, w.code === 0, `${w.out.trim() || "not on PATH"} · required: ${RECALL_WHY}`, RECALL_FIX);
      continue;
    }
    add(`tool ${t}`, w.code === 0, w.out.trim() || "not on PATH", t === "claude" ? "curl -fsSL https://claude.ai/install.sh | bash" : t === "herdr" ? "install herdr (see the kit README)" : `npm i -g ${t}`);
  }

  // the recall hook bootstrap installs at user scope: every session starts with its history in reach
  const settings = readText(userClaudeSettings()) ?? "";
  const hook = settings.includes(RECALL);
  add("recall hook", hook, hook ? `in ${userClaudeSettings().replace(home(), "~")}` : `${RECALL}'s SessionStart hook is not in ~/.claude/settings.json`, RECALL_HOOK_CMD);

  // opsbot-github's scripts need jq; installing it needs root, so the fix is the root command
  const jq = shell("command -v jq && jq --version");
  add("tool jq", jq.code === 0, jq.code === 0 ? jq.out.split("\n").reverse().join(" · ") : "not on PATH (opsbot-github needs it)", "as root: apt install -y jq");

  const ip = tailnetIp();
  const want = renderUnits(h, ip ?? "<tailnet-ip>");
  for (const u of ["xvfb", "openbox", "x11vnc"] as const) {
    const have = readText(unitPath(u));
    const same = have !== null && ip !== null && unitCore(have) === unitCore(want[u]);
    const active = run("systemctl", ["--user", "is-active", `${u}.service`]).out.trim();
    add(`unit ${u}`, have === null ? false : same && active === "active" ? true : "differs",
      have === null ? "not installed" : `${same ? "matches" : "differs from the render"} · ${active || "unknown"}`, `${cli} desktop install`);
  }

  const pw = vncPasswordFile(h);
  const pwMode = existsSync(pw) ? (statSync(pw).mode & 0o777) : null;
  add("vnc password", pwMode === 0o600 && existsSync(vncPasswd()) ? true : pwMode === null ? false : "differs",
    pwMode === null ? "none" : `${pw.replace(home(), "~")} mode ${pwMode.toString(8)}`, `${cli} desktop install`);

  const chrome = shell("command -v google-chrome || command -v google-chrome-stable || command -v chromium || command -v chromium-browser");
  add("chrome", chrome.code === 0, chrome.out.trim().split("\n")[0] || "no Chrome or Chromium on PATH: the browser tool has nothing to drive",
    "as root: install Google Chrome or Chromium (see the skill's README section)");

  const env = envValues(h);
  const mcp = env.CHROME_DEVTOOLS_AXI_MCP_PATH;
  add("browser mcp", !!mcp && existsSync(mcp), mcp ?? "npm root -g failed", `${cli} browser install`);

  const envD = envDAll();
  const bashrc = readText(join(home(), ".bashrc"));
  const repo = repoEnv(h.root);
  for (const [k, v] of Object.entries(env)) {
    const inEnvD = new RegExp(`^${k}=${v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "m").test(envD);
    add(`env ${k} (environment.d)`, inEnvD, inEnvD ? v : "absent or different", `${cli} browser install`);
    const b = bashrcState(bashrc, k);
    add(`env ${k} (.bashrc)`, b.value === v && b.beforeGuard ? true : b.value === null ? false : "differs",
      b.value === null ? "absent" : `${b.value}${b.beforeGuard ? "" : " (below the interactive guard)"}`, `${cli} browser install`);
    const r = repo ? repo[k] : undefined;
    add(`env ${k} (repo settings)`, r === v ? true : r === undefined ? false : "differs", r ?? "absent",
      `${cli} browser install --dry-run, then commit the printed env block in a PR`);
  }
  rows.push(browserEnvRow(repo, cli));
  rows.push(...worktreeRows(h, cli));
  rows.push(...dockerRows(h));
  return rows;
}

export function statusCommand(): Record<string, unknown> {
  const h = loadHost();
  const rows = statusRows(h);
  const bad = rows.filter((r) => r.state !== "ok");
  setExit(bad.length ? 1 : 0);
  return {
    host: `${h.bot} · display :${h.display} · vnc ${h.vncPort} · bridge ${h.bridgePort}`,
    status: bad.length ? `${bad.length} of ${rows.length} to fix` : `all ${rows.length} ok`,
    rows: rows.map((r) => ({ piece: r.piece, state: r.state, detail: r.detail })),
    ...(bad.length ? { fix: [...new Set(bad.map((r) => r.fix))] } : {}),
  };
}
