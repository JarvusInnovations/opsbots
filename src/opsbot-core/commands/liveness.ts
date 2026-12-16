/**
 * watchdog and nudge — run outside the session, with no model, from system
 * timers. Neither commits: the next cycle's commit carries what they append.
 *
 * watchdog (specs/skills/opsbot-core.md, The watchdog): silence counts from the
 * later of the last cycle and the last wake from sleep. Under watchdog_minutes,
 * quiet (and records the end of an open outage once cycles resume). Past it: a
 * cycle holding the checkout is alive; a session mid-turn is alive up to
 * working_minutes, then noted once (OPSBOT_ESCALATE_LEVEL=note, no outage);
 * otherwise it escalates once per outage through every opsbot.d/escalate.d/
 * script (the message on stdin, level urgent) and records a `stopped` outage
 * from the start of the silence. The told-once marker is kept in the git
 * directory; if no escalation script succeeds, nothing is kept, exit 1, and
 * the next run tries again. While a rebase or merge is in progress it writes
 * nothing to the logs and says so.
 *
 * nudge: re-issues loop.prompt to the runtime's named agent when the loop is
 * quiet past nudge_minutes, no live lock holds the checkout, no git operation
 * is in progress, it has not nudged within nudge_cooldown_minutes, and the
 * runtime reports the agent idle or done. --now skips the quiet test, for a
 * monitor that cannot wait, and has its own cooldown (wake_cooldown_minutes).
 * A prompt that may have landed counts as a nudge; a refused one does not.
 * The nudge never creates a second loop: it prompts the one named agent.
 */
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { AxiError } from "axi-sdk-js";
import { parseArgs, setExit } from "../args.js";
import { baseEnv, configSnapshot, discover, runScript } from "../lifecycle.js";
import { blockedBy, firstLine, gitPath, humanTime, nowIso, nowMs, parseIso, requireRoot } from "../repo.js";
import { loadSettings, type Settings } from "../settings.js";
import { runtimeFor, type Found } from "../runtime.js";
import { readEvents, turnEnded } from "../transcript.js";
import { sessionPointer } from "./coldstart.js";
import { activeSleep, lastWakeLine, readWoke, sleepStatusLine, writeSleep } from "../sleep.js";
import { CYCLE_OUTCOMES, judgeLock, lastCycleTime, openOutage, readCycleLog, readLock, recordOutage, recordOutageEnd, type LogLine } from "../state.js";

// --------------------------------------------------------------- watchdog

/** The later of two ISO times, either of which may be missing. */
const later = (a: string | null, b: string | null): string | null => (!a ? b : !b ? a : a > b ? a : b);

export function watchdogCommand(args: string[]): Record<string, unknown> {
  const { flags } = parseArgs(args, { bool: ["dry-run"] }, "watchdog [--dry-run]");
  const dry = flags["dry-run"] === true;
  const root = requireRoot();
  const { settings, text } = loadSettings(root);
  const now = nowMs();
  const watch = settings.liveness.watchdog_minutes;
  const working = settings.liveness.working_minutes;
  const told = gitPath(root, "opsbot-watchdog");
  const toldWorking = gitPath(root, "opsbot-watchdog-working");
  const blocked = blockedBy(root);
  // the last cycle: on the log branch, from the tip's trailers alone; the lines only when needed
  const last = lastCycleTime(root);
  let linesRead: LogLine[] | null = null;
  const lines = () => (linesRead ??= readCycleLog(root));
  const open = openOutage(root);
  const resumedAt = () => lines().find((l) => CYCLE_OUTCOMES.includes(l.outcome) && l.at > open!)?.at ?? last!;
  // asleep, the silence is intended; the sleep timer is the clock and escalates a wake left
  // unanswered. An outage that cycles ended before this sleep is still closed here.
  const asleep = activeSleep(root, settings);
  if (asleep) {
    const said = `asleep · ${sleepStatusLine(settings, asleep)}; the sleep timer watches`;
    if (open && last && last > open && !blocked && !dry) {
      const resumed = resumedAt();
      recordOutageEnd(root, open, resumed);
      return { watchdog: `${said} · outage from ${open} ended ${resumed}` };
    }
    return { watchdog: said };
  }

  // silence starts at the later of the last cycle and the last wake from sleep: a bot gets the
  // whole limit after it wakes, and time asleep is never silence (The watchdog)
  const sinceMs = (t: string | null) => (t ? now - (parseIso(t) ?? now) : null);
  let woke = readWoke(root)?.at ?? null;
  let from = later(last, woke);
  let gap = sinceMs(from);
  if (gap !== null && gap >= watch * 60_000 && !woke) {
    // no wake file (a checkout from before it was written): the log's last wake line
    woke = lastWakeLine(lines());
    from = later(last, woke);
    gap = sinceMs(from);
  }
  const fromWake = !!woke && from === woke && woke !== last;
  const quietFor = gap !== null ? Math.floor(gap / 60_000) : 0;

  // cycles resumed: the end of an open outage is recorded at the first cycle after it
  const closeOutage = (said: string): Record<string, unknown> | null => {
    if (!(open && last && last > open)) return null;
    const resumed = resumedAt();
    if (blocked) return { watchdog: `${said} · the outage from ${open} ended at ${resumed}; not recorded while ${blocked}` };
    if (dry) return { watchdog: `${said} · would record the end of the outage from ${open} at ${resumed}` };
    recordOutageEnd(root, open, resumed);
    return { watchdog: `${said} · outage from ${open} ended ${resumed}` };
  };

  if (gap !== null && gap < watch * 60_000) {
    const said = fromWake && (!last || woke! > last)
      ? `alive · woke from sleep ${woke}, ${quietFor} min ago; no cycle logged since yet`
      : `alive · last cycle ${last}`;
    return closeOutage(said) ?? { watchdog: fromWake ? said : `${said}, ${quietFor} min ago` };
  }

  // past the limit. A cycle that holds the checkout is alive, by the nudge's own judgment of the
  // lock: an abandoned hold (its process gone, too old, unreadable, this session's) is not.
  const v = judgeLock(root, settings.lock_max_minutes);
  if (v.state === "held") {
    return closeOutage(`alive · a cycle holds the checkout since ${v.hold.started}`) ?? { watchdog: `alive · a cycle holds the checkout since ${v.hold.started}` };
  }

  const started = from ?? "never";
  // the session: mid-turn is alive up to working_minutes, then a note, never a stop
  const found = runtimeFor(settings).get(settings.runtime.agent);
  const turn = found.ok && found.status === "working" ? sessionIdle(root, settings.runtime.agent, found) : null;
  const midTurn = turn && !turn.idle && turn.since ? turn.since : null;
  if (midTurn) {
    const since = `mid-turn since ${midTurn.slice(11, 16)}Z`;
    if (gap !== null && gap < working * 60_000) {
      return { watchdog: `alive · ${since}; no cycle for ${quietFor} min (working limit ${working})` };
    }
    const said = `working · working for ${quietFor} minutes without a cycle (${since})`;
    if (existsSync(toldWorking) && readFileSync(toldWorking, "utf8").split("\n")[0] === started) {
      return { watchdog: `${said} · the operator already told` };
    }
    const message = [
      `${settings.mark} ${settings.name} has been working for ${quietFor} minutes without logging a cycle (last ${fromWake ? "woke from sleep" : "cycle"} ${humanTime(parseIso(started) ?? now, settings.timezone)}).`,
      `The session is busy, not stopped: it is mid-turn, most likely on a long request. Nothing new is read or answered until the turn ends.`,
      "This is a note, not an outage. The watchdog will not repeat it for the same stretch, and pages if the turn ends with no cycle.",
    ].join("\n");
    if (dry) return { watchdog: `${said} · would note it to the operator`, message: message.split("\n") };
    const results = escalate(root, settings, text, message, "note");
    if (results === null) {
      setExit(1);
      return { watchdog: `${said} · cannot tell the operator: no script in opsbot.d/escalate.d/` };
    }
    if (!results.some((r) => r.ok)) {
      setExit(1);
      return { watchdog: `${said} · cannot tell the operator: every escalation script failed`, escalations: results };
    }
    writeFileSync(toldWorking, `${started}\n`);
    return { watchdog: `${said} · the operator noted`, escalations: results };
  }

  if (existsSync(told) && readFileSync(told, "utf8").split("\n")[0] === started) {
    return { watchdog: `stopped since ${started} · the operator already told` };
  }

  // what can be seen from outside the session
  const seen: string[] = [];
  if (blocked) seen.push(`In the bot's checkout, ${blocked}, so cycles are waiting for it to finish.`);
  const { hold } = readLock(root);
  if (hold) {
    const h = parseIso(hold.started);
    seen.push(`A cycle took hold of the checkout${h !== null ? ` at ${humanTime(h, settings.timezone)}` : ""} and has not let go.`);
  }
  if (found.ok) {
    if (found.status === "blocked") seen.push("The bot's session is waiting at a permission or question dialog.");
  } else if (found.code === "agent_not_found") {
    seen.push(`The runtime has no agent named ${settings.runtime.agent}, so the session itself is not running.`);
  }
  // a cycle.d/begin/ hook that failed or timed out is on the log as it happened (issue 119)
  const hook = lastHookFailure(lines());
  if (hook) seen.push(`The last cycle to begin stopped at its hook: ${hook}.`);
  if (seen.length === 0) seen.push("Nothing outside the session shows why.");

  const first = !from
    ? `${settings.mark} ${settings.name} has never logged a cycle in this checkout, so nothing is being read or answered.`
    : fromWake
      ? `${settings.mark} ${settings.name} woke from sleep at ${humanTime(parseIso(from)!, settings.timezone)} and has logged no cycle since, over ${watch} minutes ago, so nothing is being read or answered.`
      : `${settings.mark} ${settings.name} has logged no cycle since ${humanTime(parseIso(from)!, settings.timezone)}, over ${watch} minutes ago, so nothing is being read or answered.`;
  const message = [first, ...seen, "The watchdog will not repeat this for the same stop."].join("\n");

  if (dry) return { watchdog: `stopped since ${started} · would tell the operator`, message: message.split("\n") };

  const results = escalate(root, settings, text, message, "urgent");
  if (results === null) {
    setExit(1);
    return {
      watchdog: `stopped since ${started} · cannot tell the operator: no script in opsbot.d/escalate.d/`,
      help: ["Install an escalation script (a channel skill provides one) so the watchdog can reach the operator"],
    };
  }
  const sent = results.filter((r) => r.ok);
  if (sent.length === 0) {
    setExit(1);
    return { watchdog: `stopped since ${started} · cannot tell the operator: every escalation script failed`, escalations: results };
  }
  writeFileSync(told, `${started}\n`);

  if (blocked) {
    return { watchdog: `stopped since ${started} · the operator told · outage not recorded while ${blocked}`, escalations: results };
  }
  if (!open) {
    // from the start of the silence: after a wake, the wake, never the last cycle before the sleep
    recordOutage(root, {
      kind: "stopped",
      started: from ?? nowIso(),
      note: `${fromWake ? "woke from sleep and " : ""}no cycle logged for ${watch} minutes or more; seen from outside: ${seen.join(" ")}`,
    });
  }
  return { watchdog: `stopped since ${started} · the operator told · outage recorded`, escalations: results };
}

/** The newest `cycle.d/begin/` failure, when no check has run since it: "<script> at <time>, <error>". */
export function lastHookFailure(lines: LogLine[]): string | null {
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i]!;
    if (!["nothing-new", "new", "degraded"].includes(l.outcome)) continue;
    const f = Array.isArray(l.failed) ? (l.failed as Array<{ input?: unknown; error?: unknown }>)[0] : undefined;
    if (l.outcome === "degraded" && f && typeof f.input === "string" && f.input.startsWith("cycle.d/begin/")) {
      return `${f.input} at ${l.at}, ${String(f.error ?? "no message")}`;
    }
    return null;
  }
  return null;
}

export type EscalateLevel = "urgent" | "note";

/** Run every escalate.d/ script with the message on stdin and OPSBOT_ESCALATE_LEVEL (`urgent`, or
 * `note` for what is worth knowing and is not a stop); null when there is none. */
export function escalate(root: string, settings: Settings, text: string, message: string, level: EscalateLevel = "urgent"): Array<{ script: string; ok: boolean; error: string }> | null {
  const scripts = discover(root, "escalate").scripts;
  if (scripts.length === 0) return null;
  const configPath = configSnapshot(root, text);
  return scripts.map((s) => {
    const r = runScript(s, root, baseEnv(root, settings, configPath, "escalate", { OPSBOT_ESCALATE_LEVEL: level }), `${message}\n`);
    return { script: s.name, ok: r.code === 0, error: r.code === 0 ? "" : `exit ${r.code}: ${firstLine(r.stderr) || "no message"}` };
  });
}

// ------------------------------------------------------------------ idle

/**
 * Whether a prompt typed now lands on an idle session. The runtime's `idle` and `done` are
 * trusted, and `blocked` (a prompt would land in a dialog). Its `working` is not trusted alone:
 * the herdr adapter reads the terminal title, which keeps its spinner while background work runs
 * after the turn ended, so the session log decides. Shared by the nudge and the sleep timer.
 */
export function sessionIdle(root: string, agent: string, found: Extract<Found, { ok: true }>): { idle: true; via: string } | { idle: false; why: string; blocked: boolean; since?: string } {
  switch (found.status) {
    case "idle":
    case "done":
      return { idle: true, via: "" };
    case "working": {
      const log = found.log ?? sessionPointer(root)?.transcript_path ?? null;
      const evs = log ? readEvents(log) : [];
      if (evs.length === 0) return { idle: false, why: `${agent} is working (mid-turn; no session log to check)`, blocked: false };
      // a log tail with no assistant entry in it (one enormous line) says nothing about the turn
      if (!evs.some((e) => e.type === "assistant")) return { idle: false, why: `${agent} is working (mid-turn; the session log's tail shows no turn)`, blocked: false };
      const t = turnEnded(evs);
      // mid-turn, as the session log shows it: the watchdog counts this as alive (`since`)
      if (!t.ended) return { idle: false, why: `${agent} is working (mid-turn since ${t.since.slice(11, 16)}Z)`, blocked: false, since: t.since };
      return { idle: true, via: ` · the runtime said working, but the session log shows the turn ended${t.at ? ` at ${t.at.slice(11, 16)}Z` : ""} (background work only)` };
    }
    case "blocked":
      return { idle: false, why: `${agent} is blocked at a dialog; a prompt would land in it`, blocked: true };
    default:
      return { idle: false, why: `the runtime cannot tell what ${agent} is doing (${found.status}); treated as busy`, blocked: false };
  }
}

// ------------------------------------------------------------------ nudge

/**
 * Every reply carries `outcome`, the word a listener tests (never the prose):
 *   woke | nudged   the prompt was typed (`--now` / plain)
 *   cooldown        refused: the session was prompted moments ago by another nudge, or one is
 *                   typing it now (the claim below); for a listener, satisfied by another wake
 *   refused         refused for any other reason (lock held, mid-turn, blocked, asleep, quiet)
 *   cannot          the runtime could not be reached or refused the prompt (exit 1)
 */
export function nudgeCommand(args: string[]): Record<string, unknown> {
  const r = nudgeReply(args);
  if (r.outcome) return r;
  const text = String(r.nudge ?? "");
  const outcome = /^cannot\b/.test(text) ? "cannot" : /^nothing\b/.test(text) ? "refused" : /^would\b/.test(text) ? "dry-run" : /^woke\b/.test(text) ? "woke" : "nudged";
  return { ...r, outcome };
}

/** Claim the marker: one nudge at a time gets past the cooldown test to the prompt. */
function claimMarker(marker: string): (() => void) | null {
  const f = `${marker}.claim`;
  for (let i = 0; i < 2; i++) {
    try {
      writeFileSync(f, `${process.pid}\n`, { flag: "wx" });
      return () => rmSync(f, { force: true });
    } catch {
      // a claim left by a process that died: stale after a minute
      try { if (Date.now() - statSync(f).mtimeMs > 60_000) { rmSync(f, { force: true }); continue; } } catch { continue; }
      return null;
    }
  }
  return null;
}

function nudgeReply(args: string[]): Record<string, unknown> {
  const usage = "nudge [--now [--reason TEXT]] [--dry-run]";
  const { flags } = parseArgs(args, { bool: ["now", "dry-run"], value: ["reason"] }, usage);
  const wake = flags.now === true;
  const reason = typeof flags.reason === "string" ? flags.reason : "";
  if (reason && !wake) throw new AxiError("--reason goes with --now", "VALIDATION_ERROR", [usage]);
  const dry = flags["dry-run"] === true;

  const root = requireRoot();
  const { settings } = loadSettings(root);
  const agent = settings.runtime.agent;
  const line = settings.loop.prompt;
  const now = nowMs();
  const quiet = wake ? settings.liveness.wake_cooldown_minutes : settings.liveness.nudge_minutes;
  const cooldown = wake ? settings.liveness.wake_cooldown_minutes : settings.liveness.nudge_cooldown_minutes;
  const marker = gitPath(root, wake ? "opsbot-nudge-now" : "opsbot-nudge");
  // asleep: the plain nudge stands down; a listener's --now wakes, and is not held by the cooldown
  // until the sleep has been woken once
  const asleep = activeSleep(root, settings);
  if (asleep && !wake) return { nudge: `nothing · ${sleepStatusLine(settings, asleep)}` };
  const firstWake = !!asleep && !asleep.woken;

  const v = judgeLock(root, settings.lock_max_minutes);
  if (v.state === "held") return { nudge: `nothing · a cycle holds the checkout since ${v.hold.started}` };
  const blocked = blockedBy(root);
  if (blocked) return { nudge: `nothing · ${blocked}` };

  const last = lastCycleTime(root);
  if (!wake && last && now - (parseIso(last) ?? 0) < quiet * 60_000) {
    return { nudge: `nothing · last cycle ${last}` };
  }
  const release = dry ? () => {} : claimMarker(marker);
  if (!release) return { nudge: `nothing · another nudge is ${wake ? "waking" : "prompting"} ${agent} now`, outcome: "cooldown" };
  try {
    return nudgeClaimed(root, settings, { wake, reason, dry, agent, line, now, cooldown, marker, asleep, firstWake });
  } finally {
    release();
  }
}

function nudgeClaimed(
  root: string,
  settings: Settings,
  o: { wake: boolean; reason: string; dry: boolean; agent: string; line: string; now: number; cooldown: number; marker: string; asleep: ReturnType<typeof activeSleep>; firstWake: boolean },
): Record<string, unknown> {
  const { wake, reason, dry, agent, line, now, cooldown, marker, asleep, firstWake } = o;
  if (existsSync(marker) && !firstWake) {
    const [prev, why] = readFileSync(marker, "utf8").split("\n");
    if (prev && /^\d+$/.test(prev) && now - Number(prev) * 1000 < cooldown * 60_000) {
      const ago = Math.floor((now - Number(prev) * 1000) / 60_000);
      return { nudge: wake ? `nothing · woke ${ago} min ago${why ? ` for: ${why}` : ""}` : `nothing · nudged ${ago} min ago and no cycle since`, outcome: "cooldown" };
    }
  }

  const rt = runtimeFor(settings);
  const found = rt.get(agent);
  if (!found.ok) {
    setExit(1);
    return { nudge: found.code === "agent_not_found" ? `cannot · the runtime has no agent named ${agent}` : `cannot · ${rt.name}: ${found.code}: ${found.message}` };
  }
  const idle = sessionIdle(root, agent, found);
  if (!idle.idle) return { nudge: `nothing · ${idle.why}` };
  const via = idle.via;

  if (dry) return { nudge: `would prompt ${agent} (${found.pane}, ${found.status})${wake ? ` now${reason ? `, for: ${reason}` : ""}` : ""}: ${line}` };
  const stamp = `${Math.floor(now / 1000)}\n${reason}\n`;
  const r = rt.prompt(agent, line);
  if (asleep && (r.ok || (r.code !== "agent_blocked" && r.code !== "agent_not_found")) && !asleep.woken) {
    // the wake `cycle begin` answers; a prompt that may have landed counts, as for the cooldown
    const at = nowIso();
    writeSleep(root, { ...asleep, woken: { at, reason: `nudge --now${reason ? `: ${reason}` : ""}`, event_at: at, sent: true } });
  }
  if (!r.ok) {
    // refused before anything was sent: not a nudge; anything else may have landed
    if (r.code !== "agent_blocked" && r.code !== "agent_not_found") writeFileSync(marker, stamp);
    setExit(1);
    return { nudge: `cannot · ${rt.name} prompt ${agent}: ${r.code}: ${r.message}` };
  }
  writeFileSync(marker, stamp);
  return { nudge: `${wake ? `woke ${agent}${reason ? ` for: ${reason}` : ""}` : `nudged ${agent}: ${line}`}${via}`, at: nowIso() };
}
