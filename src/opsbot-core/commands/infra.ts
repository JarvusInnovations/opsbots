/**
 * infra install | uninstall | status — the liveness units, as systemd user
 * units rendered from the skill's templates with this repo's paths and
 * opsbot.json's values (read at HEAD):
 *
 *   opsbot-<name>-watchdog.{service,timer}   every liveness.interval_minutes
 *   opsbot-<name>-nudge.{service,timer}      the same interval, half an interval later
 *   opsbot-<name>-monitor-<m>.service        per opsbot.d/monitor.d/<m> (always on)
 *   opsbot-<name>-probe-<m>.{service,timer}  per opsbot.d/monitor.d/<m>@<interval>
 *   opsbot-<name>-sleep.{service,timer}      every sleep.probe_minutes, only when `sleep` is set
 *
 * Units go to $XDG_CONFIG_HOME/systemd/user (~/.config/systemd/user).
 * `status` re-renders and compares, so a unit that no longer matches
 * opsbot.json is reported stale (one value, one place). It also says whether the runtime
 * adapter finds the bot's session (the `runtime` line). OPSBOT_SYSTEMCTL
 * replaces `systemctl` in tests.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { isAbsolute, join } from "node:path";
import { AxiError } from "axi-sdk-js";
import { parseArgs, setExit, usageError } from "../args.js";
import { absoluteInvocation, cliInvocation, skillDir } from "../invocation.js";
import { discover, POINT_DIRS, type Point } from "../lifecycle.js";
import { firstLine, nowMs, parseIso, requireRoot, run } from "../repo.js";
import { loadSettings, streamEnvOf, type Settings } from "../settings.js";
import { readSleep, sleepStatusLine } from "../sleep.js";
import { lastCycleTime } from "../state.js";
import { runtimeFor } from "../runtime.js";
import { SCREEN_LINES, classifyScreen, shortCause } from "../screen.js";
import { WRITER_KEY, markWriter } from "./logbranch.js";
import {
  addNeeds, deltaText, judgeNeeds, lossFixes, pathDelta, prependWarnings, scriptNeeds, tilde, verdictLine, type Reference, type Verdict,
} from "../unitpath.js";

export const INFRA_USAGE = "infra install|uninstall|status [--dry-run]";

export interface Unit {
  file: string;
  content: string;
  /** enabled and started by install */
  enable: boolean;
}

export function unitDir(): string {
  const base = process.env.XDG_CONFIG_HOME || join(homedir(), ".config");
  return join(base, "systemd", "user");
}

export function templatesDir(): string {
  const env = process.env.OPSBOT_TEMPLATES;
  if (env) return env;
  return join(skillDir(), "templates");
}

function template(name: string): string {
  const p = join(templatesDir(), name);
  if (!existsSync(p)) {
    throw new AxiError(`the unit template ${name} is missing from ${templatesDir()}`, "CANNOT_RUN", [
      "Reinstall the skill: npx skills add JarvusInnovations/opsbots --skill opsbot-core",
    ]);
  }
  return readFileSync(p, "utf8");
}

function fill(t: string, vars: Record<string, string>): string {
  return t.replace(/@([A-Z_]+)@/g, (m, k: string) => (k in vars ? vars[k]! : m));
}

const SPAN_RE = /^(\d+)(s|sec|m|min|h|hr)$/;

export function prefix(s: Settings): string {
  return `opsbot-${s.name}-`;
}

const LOGIN_MARK = "__OPSBOT_LOGIN_PATH__=";
const BASE_PATH = "/usr/local/bin:/usr/bin:/bin";

/** A PATH with empty and repeated entries dropped, the first of each kept. */
export function dedupePath(p: string): string {
  const seen = new Set<string>();
  return p.split(":").filter((d) => d && !seen.has(d) && (seen.add(d), true)).join(":");
}

let loginCache: { path: string | null; why: string } | undefined;

/**
 * The bot user's login PATH: `bash -l` with an empty environment but the user's HOME, USER,
 * LOGNAME and SHELL (from the password database, not this process), plus what ~/.bashrc
 * exports above its interactive guard (where the host bootstrap puts the tools). This is what
 * `sudo -u <bot> -i` sees, whoever runs `infra install`. Printed after a marker, so a profile
 * that prints cannot corrupt it. `OPSBOT_LOGIN_SHELL` replaces bash in tests. Null, with why,
 * when it cannot be read.
 */
export function loginPath(): { path: string | null; why: string } {
  if (loginCache) return loginCache;
  const u = userInfo();
  const shell = process.env.OPSBOT_LOGIN_SHELL || "/bin/bash";
  const script = `[ -r "$HOME/.bashrc" ] && . "$HOME/.bashrc" >/dev/null 2>&1 </dev/null; printf '\n${LOGIN_MARK}%s\n' "$PATH"`;
  const r = run(shell, ["-lc", script], {
    cwd: u.homedir,
    env: { HOME: u.homedir, USER: u.username, LOGNAME: u.username, SHELL: u.shell || "/bin/bash", PATH: BASE_PATH },
    timeoutMs: 20_000,
  });
  const line = r.stdout.split("\n").reverse().find((l) => l.startsWith(LOGIN_MARK));
  const path = line ? dedupePath(line.slice(LOGIN_MARK.length).trim()) : "";
  loginCache = path
    ? { path, why: "" }
    : { path: null, why: `${shell} -l exited ${r.code}${r.stderr.trim() ? `: ${r.stderr.trim().split("\n")[0]}` : ""}` };
  return loginCache;
}

/** `host.path_prepend` with `~/` as the bot user's home. */
export function prependDirs(s: Settings): string[] {
  const home = userInfo().homedir;
  return s.unitPath.prepend.map((d) => (d.startsWith("~/") ? join(home, d.slice(2)) : d));
}

/** The PATH the units carry (specs/skills/opsbot-core.md, *The units' PATH*): `host.path_prepend`,
 * then the login PATH, else this process's own; duplicates dropped, first kept. */
export function unitPathValue(s: Settings): string {
  return dedupePath([...prependDirs(s), loginPath().path ?? process.env.PATH ?? BASE_PATH].join(":"));
}

/** The value of a unit's Environment=PATH= line, or null when it has none. */
export function unitPathOf(content: string): string | null {
  const m = content.match(/^Environment=PATH=(.*)$/m);
  return m ? m[1]! : null;
}

/** Every unit `install` would write now, from the settings and opsbot.d/monitor.d/. */
export function renderUnits(root: string, s: Settings): { units: Unit[]; problems: string[] } {
  const core = absoluteInvocation();
  const interval = s.liveness.interval_minutes;
  const base = {
    NAME: s.name,
    ROOT: root,
    PATH: unitPathValue(s),
    CORE: core,
    INTERVAL: String(interval).padStart(2, "0"),
    OFFSET: String(Math.floor(interval / 2)).padStart(2, "0"),
  };
  const pre = prefix(s);
  const units: Unit[] = [
    { file: `${pre}watchdog.service`, content: fill(template("opsbot-watchdog.service"), base), enable: false },
    { file: `${pre}watchdog.timer`, content: fill(template("opsbot-watchdog.timer"), base), enable: true },
    { file: `${pre}nudge.service`, content: fill(template("opsbot-nudge.service"), base), enable: false },
    { file: `${pre}nudge.timer`, content: fill(template("opsbot-nudge.timer"), base), enable: true },
  ];
  if (s.sleep) {
    const vars = { ...base, PROBE: String(s.sleep.probe_minutes) };
    units.push(
      { file: `${pre}sleep.service`, content: fill(template("opsbot-sleep.service"), vars), enable: false },
      { file: `${pre}sleep.timer`, content: fill(template("opsbot-sleep.timer"), vars), enable: true },
    );
  }
  const problems: string[] = [];
  for (const sc of discover(root, "monitor").scripts) {
    const at = sc.name.lastIndexOf("@");
    const monitor = (at > 0 ? sc.name.slice(0, at) : sc.name).replace(/[^A-Za-z0-9_.-]/g, "-");
    const vars = { ...base, SCRIPT: sc.path, SCRIPT_NAME: sc.name, MONITOR: monitor };
    if (at > 0) {
      const span = sc.name.slice(at + 1);
      if (!SPAN_RE.test(span)) {
        problems.push(`monitor.d/${sc.name}: the interval after @ must look like 30s, 5m or 1h`);
        continue;
      }
      units.push(
        { file: `${pre}probe-${monitor}.service`, content: fill(template("opsbot-probe.service"), { ...vars, SPAN: span }), enable: false },
        { file: `${pre}probe-${monitor}.timer`, content: fill(template("opsbot-probe.timer"), { ...vars, SPAN: span }), enable: true },
      );
    } else {
      units.push({ file: `${pre}monitor-${monitor}.service`, content: fill(template("opsbot-monitor.service"), vars), enable: true });
    }
  }
  // the bot's stream environment (streams.slack.config_dir) in every service, after its own lines
  const extra = Object.entries(streamEnvOf(s)).map(([k, v]) => `Environment=${k}=${v}`);
  if (extra.length) for (const u of units) if (u.file.endsWith(".service")) u.content = withEnv(u.content, extra);
  return { units, problems };
}

/** A unit with these Environment= lines after its last one (or right after [Service]). */
export function withEnv(content: string, lines: string[]): string {
  const rows = content.split("\n");
  let at = -1;
  rows.forEach((r, i) => { if (r.startsWith("Environment=")) at = i; });
  if (at < 0) at = rows.indexOf("[Service]");
  if (at < 0) return content;
  rows.splice(at + 1, 0, ...lines);
  return rows.join("\n");
}

/** Units compared without their PATH line, which `status` judges on its own (`path-differs`). */
export function samePathless(a: string, b: string): boolean {
  const strip = (t: string) => t.replace(/^Environment=PATH=.*$/m, "");
  return strip(a) === strip(b);
}

/** The points whose scripts the units run: the monitors, the watchdog's escalation, and the sleep
 * timer's checks and due scripts. */
const UNIT_POINTS: Point[] = ["monitor", "escalate", "due", "heartbeat"];

/** Every command the units need from PATH, and who needs it: each service's program (its
 * shebang and `requires:` lines when it is a file), every script of the points the units run,
 * and the core's own (`git`, the runtime's `herdr`). */
export function unitNeeds(root: string, units: Unit[]): Array<{ command: string; by: string[] }> {
  const needs = new Map<string, Set<string>>();
  for (const u of units) {
    if (!u.file.endsWith(".service")) continue;
    const exec = u.content.match(/^ExecStart=(\S+)/m)?.[1];
    if (!exec) continue;
    // a monitor's own script is read with its point's, below
    if (exec.startsWith(`${join(root, "opsbot.d")}/`)) continue;
    if (isAbsolute(exec)) addNeeds(needs, scriptNeeds(exec), exec === absoluteInvocation().split(" ")[0] ? "opsbot-core" : u.file);
    else addNeeds(needs, [exec], u.file);
  }
  for (const p of UNIT_POINTS) {
    for (const sc of discover(root, p).scripts) addNeeds(needs, scriptNeeds(sc.path), `${POINT_DIRS[p]}/${sc.name}`);
  }
  addNeeds(needs, ["git"], "opsbot-core");
  if (!process.env.OPSBOT_RUNTIME_FAKE) addNeeds(needs, ["herdr"], "the nudge, watchdog and sleep timer (runtime herdr)");
  return [...needs.entries()].map(([command, by]) => ({ command, by: [...by].sort() }));
}

/** The PATHs a render is compared with: this process's own first (a loss there names the
 * directory the operator knows), then each distinct PATH of the services installed now. */
export function pathReferences(dir: string, s: Settings): Reference[] {
  const refs: Reference[] = [];
  if (process.env.PATH) refs.push({ label: "this shell", path: process.env.PATH });
  const seen = new Set<string>();
  for (const f of installed(s)) {
    if (!f.endsWith(".service")) continue;
    let p: string | null = null;
    try { p = unitPathOf(readFileSync(join(dir, f), "utf8")); } catch { /* unreadable: no reference */ }
    if (p !== null && !seen.has(p)) {
      seen.add(p);
      refs.push({ label: `the installed ${f}`, path: p });
    }
  }
  return refs;
}

/** The check before a write: the verdict per need and the ones that block it. */
export function pathCheck(root: string, s: Settings, units: Unit[]): { verdicts: Verdict[]; lost: Verdict[]; rendered: string } {
  const rendered = unitPathValue(s);
  const verdicts = judgeNeeds(unitNeeds(root, units), rendered, pathReferences(unitDir(), s), userInfo().homedir);
  return { verdicts, lost: verdicts.filter((v) => v.state === "lost"), rendered };
}

/** A loud line per command the render would take from a system copy in place of a managed install. */
function downgradeWarnings(verdicts: Verdict[], home: string): string[] {
  return verdicts.filter((v) => v.downgrade).map((v) => `DOWNGRADE ${verdictLine(v, home)}`);
}

/** The `commands` field: every need that is not ok, or that all resolve. */
function commandsField(verdicts: Verdict[]): string | string[] {
  const home = userInfo().homedir;
  const bad = verdicts.filter((v) => v.state !== "ok");
  if (!bad.length) return `all ${verdicts.length} commands the units need resolve on the rendered PATH`;
  return bad.map((v) => `${v.state}: ${verdictLine(v, home)}`);
}

function systemctl(args: string[]): { ok: boolean; out: string } {
  const bin = process.env.OPSBOT_SYSTEMCTL || "systemctl";
  const r = run(bin, ["--user", ...args], { timeoutMs: 60_000 });
  return { ok: r.code === 0, out: (r.stdout + r.stderr).trim() };
}

/** The suffixes of the unit files the kit renders. */
const UNIT_SUFFIXES = [".service", ".timer"];

/** The bot's unit files in the user unit directory: only regular files named
 * `opsbot-<bot>-*.service` or `*.timer`, the kind `install` could have written. A drop-in directory
 * (`opsbot-<bot>-.service.d/`) or anything else a person put there is never the kit's to remove. */
function installed(s: Settings): string[] {
  const dir = unitDir();
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isFile() && e.name.startsWith(prefix(s)) && UNIT_SUFFIXES.some((x) => e.name.endsWith(x)))
    .map((e) => e.name)
    .sort();
}

export function infraCommand(args: string[]): Record<string, unknown> {
  const [sub, ...rest] = args;
  if (sub !== "install" && sub !== "uninstall" && sub !== "status") {
    throw usageError(sub ? `unknown infra subcommand ${sub}` : "infra needs a subcommand", INFRA_USAGE);
  }
  const { flags } = parseArgs(rest, { bool: sub === "status" ? [] : ["dry-run"] }, INFRA_USAGE);
  const dry = flags["dry-run"] === true;
  const root = requireRoot();
  const { settings } = loadSettings(root);
  const dir = unitDir();

  if (sub === "status") {
    const { units, problems } = renderUnits(root, settings);
    const login = loginPath();
    const check = pathCheck(root, settings, units);
    const home = userInfo().homedir;
    const want = new Set(units.map((u) => u.file));
    const rows = units.map((u) => {
      const p = join(dir, u.file);
      const have = existsSync(p) ? readFileSync(p, "utf8") : null;
      const havePath = have === null ? null : unitPathOf(have);
      const pathDiffers = login.path !== null && havePath !== null && havePath !== check.rendered;
      const state = have === null ? "missing" : !samePathless(have, u.content) ? "stale" : pathDiffers ? "path-differs" : "current";
      let active = "-";
      if (u.enable && state !== "missing") {
        const r = systemctl(["is-active", u.file]);
        active = firstLine(r.out) || (r.ok ? "active" : "unknown");
      }
      const path = pathDiffers ? deltaText(pathDelta(havePath!, check.rendered), home) || "reordered" : "-";
      return { unit: u.file, state, active, path };
    });
    for (const f of installed(settings)) {
      if (!want.has(f)) rows.push({ unit: f, state: "orphaned", active: "-", path: "-" });
    }
    const bad = rows.filter((r) => r.state !== "current").length;
    const blocked = check.lost.length > 0;
    const out: Record<string, unknown> = {
      infra: !bad
        ? `all ${rows.length} units current`
        : blocked
          ? `${bad} of ${rows.length} units differ from the render, but \`infra install\` would refuse: it would lose ${check.lost.map((v) => v.command).join(", ")}`
          : `${bad} of ${rows.length} units need \`infra install\``,
      dir,
      units: rows,
    };
    if (problems.length) out.problems = problems;
    out.commands = commandsField(check.verdicts);
    if (rows.some((r) => r.state === "path-differs")) {
      out.path = `path-differs: a service's PATH is not the rendered one (host.path_prepend, then the bot user's login PATH): ${tilde(check.rendered, home)}; the path column says what \`infra install\` would add (+) and drop (-)`;
    } else if (login.path === null) {
      out.path = `the login PATH could not be read (${login.why}); the units' PATH was not checked`;
    }
    // the watchdog and the sleep timer reach the operator only through escalate.d/
    if (discover(root, "escalate").scripts.length === 0) {
      out.escalate = "no script in opsbot.d/escalate.d/: the watchdog cannot tell anyone the loop stopped. A channel skill's install adds one (opsbot-slack, opsbot-whatsapp, opsbot-discord), or add your own";
    }
    out.runtime = runtimeLine(settings, root);
    if (settings.sleep) {
      const st = readSleep(root);
      out.sleep = st ? sleepStatusLine(settings, st) : "awake";
    }
    const warnings = [...downgradeWarnings(check.verdicts, home), ...prependWarnings(settings.unitPath.prepend, home)];
    if (warnings.length) out.warnings = warnings;
    if (blocked) out.help = lossFixes(check.lost, home);
    else if (bad) out.help = [`Run \`${cliInvocation()} infra install\` to render them from opsbot.json`];
    return out;
  }

  if (sub === "install") {
    const { units, problems } = renderUnits(root, settings);
    if (problems.length) {
      throw new AxiError(`cannot render every unit: ${problems.join("; ")}`, "VALIDATION_ERROR", [
        "Rename the monitor script, then run infra install again",
      ]);
    }
    const want = new Set(units.map((u) => u.file));
    const stale = installed(settings).filter((f) => !want.has(f));
    const timers = units.filter((u) => u.enable).map((u) => u.file);
    const check = pathCheck(root, settings, units);
    const home = userInfo().homedir;
    const refusal = `the rendered PATH would lose ${check.lost.length === 1 ? "a command" : "commands"} the units need: ${check.lost.map((v) => verdictLine(v, home)).join("; ")}`;
    if (dry) {
      const out: Record<string, unknown> = {
        infra: check.lost.length
          ? `would refuse: ${refusal}`
          : `would write ${units.length} units to ${dir}, remove ${stale.length}, and enable ${timers.join(", ")}`,
        path: tilde(check.rendered, home),
        changes: pathReferences(dir, settings)
          .filter((r) => r.label !== "this shell")
          .map((r) => ({ from: r.label, path: deltaText(pathDelta(r.path, check.rendered), home) || "same" })),
        commands: commandsField(check.verdicts),
        units: units.map((u) => ({ unit: u.file, content: u.content })),
      };
      const warnings = [...downgradeWarnings(check.verdicts, home), ...prependWarnings(settings.unitPath.prepend, home)];
      if (warnings.length) out.warnings = warnings;
      if (check.lost.length) {
        out.help = lossFixes(check.lost, home);
        setExit(1);
      }
      return out;
    }
    if (check.lost.length) {
      // never write units worse than the ones in place: nothing is written
      throw new AxiError(`not installed: ${refusal}`, "PATH_LOSS", lossFixes(check.lost, home));
    }
    mkdirSync(dir, { recursive: true });
    if (stale.length) {
      systemctl(["disable", "--now", ...stale]);
      for (const f of stale) rmSync(join(dir, f), { force: true });
    }
    for (const u of units) writeFileSync(join(dir, u.file), u.content);
    const steps: Array<Record<string, unknown>> = [];
    const reload = systemctl(["daemon-reload"]);
    steps.push({ step: "daemon-reload", ok: reload.ok, detail: firstLine(reload.out) });
    const en = systemctl(["enable", "--now", ...timers]);
    steps.push({ step: `enable --now ${timers.join(" ")}`, ok: en.ok, detail: firstLine(en.out) });
    // the checkout the timers run in is the one that writes the log (an explicit value is kept)
    const w = markWriter(root);
    if (w !== "kept") steps.push({ step: `git config ${WRITER_KEY} true`, ok: w === "set", detail: w === "set" ? "this checkout writes the log" : "could not set it" });
    if (!reload.ok || !en.ok) setExit(1);
    const login = loginPath();
    if (login.path === null) steps.push({ step: "PATH", ok: false, detail: `the login PATH could not be read (${login.why}); the units carry this shell's PATH` });
    for (const v of check.verdicts) {
      if (v.state === "changed") steps.push({ step: `PATH ${v.command}`, ok: true, detail: verdictLine(v, home) });
      if (v.state === "missing") steps.push({ step: `PATH ${v.command}`, ok: false, detail: verdictLine(v, home) });
    }
    return {
      infra: `${reload.ok && en.ok ? "installed" : "written, but systemctl failed"} · ${units.length} units in ${dir}${stale.length ? ` · removed ${stale.length} no longer wanted` : ""}`,
      steps,
      note: "the timers run while logged out only with lingering (loginctl enable-linger)",
    };
  }

  // uninstall
  const files = installed(settings);
  if (files.length === 0) return { infra: `no ${prefix(settings)}* units installed (no-op)` };
  if (dry) return { infra: `would disable and remove ${files.length} units from ${dir}`, units: files };
  const dis = systemctl(["disable", "--now", ...files]);
  for (const f of files) rmSync(join(dir, f), { force: true });
  const reload = systemctl(["daemon-reload"]);
  if (!reload.ok) setExit(1);
  return {
    infra: `removed ${files.length} units from ${dir}`,
    steps: [
      { step: "disable --now", ok: dis.ok, detail: firstLine(dis.out) },
      { step: "daemon-reload", ok: reload.ok, detail: firstLine(reload.out) },
    ],
  };
}

/** Whether the runtime adapter finds the bot's session now: the nudge, the backstop and the sleep
 * timer reach it only through the adapter, and herdr is the only one. Information, never a unit
 * problem: a session that is not running yet is not a broken install. */
export function runtimeLine(settings: Settings, root?: string): string {
  const rt = runtimeFor(settings);
  const found = rt.get(settings.runtime.agent);
  if (found.ok) {
    // the cause, when the screen shows a limit or sign-in message, as the watchdog words it
    let cause = "";
    const screen = rt.read(settings.runtime.agent, SCREEN_LINES);
    if (screen.ok) {
      let last: string | null = null;
      try { last = root ? lastCycleTime(root) : null; } catch { last = null; }
      const c = classifyScreen(screen.text, { anchor: parseIso(last ?? "") ?? nowMs(), timezone: settings.timezone });
      if (c) cause = ` · the screen shows: ${shortCause(c, settings.timezone)} ("${c.line}")`;
    }
    return `${rt.name} · session found (pane ${found.pane}, ${found.status}): the nudge can reach it${cause}`;
  }
  return `${rt.name} cannot find the session (${found.code}: ${found.message}): the nudge cannot reach it. herdr is the only runtime the kit supports; start the session in a herdr pane`;
}
