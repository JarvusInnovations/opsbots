/**
 * The small read-mostly commands: next-delay, lock, log tail, hooks list,
 * settings validate.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { userInfo } from "node:os";
import { AxiError } from "axi-sdk-js";
import { intFlag, parseArgs, setExit, usageError } from "../args.js";
import { delayLine, nextDelay } from "../cadence.js";
import { cliInvocation, siblingInvocation } from "../invocation.js";
import { POINTS, POINT_DIRS, discover, parsePoint, type Point } from "../lifecycle.js";
import { git, nowMs, parseIso, requireRoot, showHead } from "../repo.js";
import { autoMemoryDirectoryProblem } from "../memory.js";
import { DEFAULT_LOG_BRANCH, MIN_GITSHEETS, gitsheetsVersion, versionAtLeast } from "../log.js";
import { logAppend, logRead, logSeen, logState, logUsageHelp, logWriter } from "./logbranch.js";
import { logMigrate } from "./migrate.js";
import { SETTINGS_FILE, buildLoopPrompt, loadSettings, parseSettingsText, pathPrependEntries, theirsPathProblems, withDefaults } from "../settings.js";
import { routineProblems } from "./routines.js";
import { queryRecall, recallSheetProblems } from "../record.js";
import { judgeLock, pidAlive, readCycleLog, readLock, releaseLock, type LogLine } from "../state.js";
import { syncPaths } from "../sync.js";
import { hostWorktreesProblems } from "../treehouse.js";
import { RECALL, RECALL_INSTALL } from "./start.js";
import { prependWarnings, resolveOn } from "../unitpath.js";

// ------------------------------------------------------------ next-delay

export function nextDelayCommand(args: string[]): Record<string, unknown> {
  parseArgs(args, {}, "next-delay");
  const root = requireRoot();
  const { settings } = loadSettings(root);
  return { next: delayLine(nextDelay(settings, readCycleLog(root), nowMs())) };
}

// ------------------------------------------------------------------ lock

export const LOCK_USAGE = "lock status | lock release [--abandon]";

export function lockCommand(args: string[]): Record<string, unknown> {
  const [sub, ...rest] = args;
  const root = requireRoot();
  if (sub === "status") {
    parseArgs(rest, {}, LOCK_USAGE);
    const { settings } = loadSettings(root);
    const v = judgeLock(root, settings.lock_max_minutes);
    if (v.state === "free") return { lock: "free" };
    const started = parseIso(v.hold.started);
    return {
      lock: {
        state: v.state,
        session: v.hold.session || "unknown",
        pid: v.hold.pid || "unknown",
        alive: v.hold.pid ? pidAlive(v.hold.pid) : "unknown",
        started: v.hold.started || "unknown",
        age_minutes: started === null ? "unknown" : Math.floor((nowMs() - started) / 60_000),
        ...(v.state === "abandoned" ? { abandoned: v.note } : {}),
      },
    };
  }
  if (sub === "release") {
    const { flags } = parseArgs(rest, { bool: ["abandon"] }, LOCK_USAGE);
    const { hold } = readLock(root);
    if (!hold) return { lock: "free (no-op)" };
    const { settings } = loadSettings(root);
    const v = judgeLock(root, settings.lock_max_minutes);
    const mine = !!process.env.CLAUDE_CODE_SESSION_ID && hold.session === process.env.CLAUDE_CODE_SESSION_ID;
    if (v.state === "held" && !mine && !flags.abandon) {
      throw new AxiError(`refused: ${v.why}, and it is alive`, "REFUSED", [
        `Run \`${cliInvocation()} lock release --abandon\` only if you know that cycle is gone`,
      ]);
    }
    releaseLock(root);
    return { lock: `released · was held by session ${hold.session || "unknown"} since ${hold.started || "unknown"}` };
  }
  throw new AxiError(sub ? `unknown lock subcommand ${sub}` : "lock needs a subcommand", "VALIDATION_ERROR", [
    `${cliInvocation()} ${LOCK_USAGE}`,
  ]);
}

// -------------------------------------------------------------- log tail

export function detail(l: LogLine): string {
  switch (l.outcome) {
    case "nothing-new":
    case "new":
    case "degraded": {
      const failed = Array.isArray(l.failed) ? l.failed.length : 0;
      return `${l.new ?? 0} new${failed ? ` · ${failed} failed` : ""}`;
    }
    case "finished":
      return `${l.records ?? 0} records${l.degraded ? " · degraded" : ""}${l.summary ? ` · ${String(l.summary)}` : ""}`;
    case "outage":
      return `${l.kind ?? ""} from ${l.started ?? ""}`;
    case "outage-end":
      return `outage from ${l.started ?? ""} ended ${l.ended ?? ""}`;
    case "sleep":
      return `quiet since ${l.quiet_since ?? ""}${l.due ? ` · due ${String(l.due)}` : ""}`;
    case "memory-review":
      return `kept ${l.kept ?? 0} · updated ${l.updated ?? 0} · removed ${l.removed ?? 0} · added ${l.added ?? 0}${l.note ? ` · ${String(l.note)}` : ""}`;
    case "wake":
      return `${l.reason ?? ""}${typeof l.latency_s === "number" ? ` · ${l.latency_s} s after the event` : ""}`;
    default:
      return "";
  }
}

export function logCommand(args: string[]): string | Record<string, unknown> {
  const [sub, ...rest] = args;
  if (sub === "writer") return logWriter(rest);
  if (sub === "append") return logAppend(rest);
  if (sub === "state") return logState(rest);
  if (sub === "read") return logRead(rest);
  if (sub === "seen") return logSeen(rest);
  if (sub === "migrate") return logMigrate(rest);
  if (sub !== "tail") {
    throw new AxiError(sub ? `unknown log subcommand ${sub}` : "log needs a subcommand", "VALIDATION_ERROR", logUsageHelp());
  }
  const usage = "log tail [--n N]";
  const { flags } = parseArgs(rest, { value: ["n"] }, usage);
  const n = intFlag(flags, "n", usage, { min: 1, max: 1000 }) ?? 10;
  const root = requireRoot();
  const lines = readCycleLog(root);
  if (lines.length === 0) return { cycles: "0 lines: no cycle has logged in this checkout" };
  const tail = lines.slice(-n);
  const out: Record<string, unknown> = {
    count: `${tail.length} of ${lines.length} lines`,
    cycles: tail.map((l) => ({
      at: l.at,
      outcome: l.outcome,
      detail: detail(l),
      watermark: (l.watermark as string | null | undefined) ?? "",
    })),
  };
  if (tail.length < lines.length) out.help = [`Run \`${cliInvocation()} log tail --n ${Math.min(lines.length, 1000)}\` for more`];
  return out;
}

// ------------------------------------------------------------ hooks list

export function hooksCommand(args: string[]): Record<string, unknown> {
  const [sub, ...rest] = args;
  const usage = "hooks list [--point P]";
  if (sub !== "list") throw usageError(sub ? `unknown hooks subcommand ${sub}` : "hooks needs a subcommand", usage);
  const { flags } = parseArgs(rest, { value: ["point"] }, usage);
  let points: readonly Point[] = POINTS;
  if (typeof flags.point === "string") {
    const pt = parsePoint(flags.point);
    if (!pt) throw usageError(`unknown point ${flags.point}`, usage, `points: ${POINTS.join(", ")}`);
    points = [pt];
  }
  const root = requireRoot();
  const rows: Array<Record<string, unknown>> = [];
  const skipped: Array<Record<string, unknown>> = [];
  for (const pt of points) {
    const d = discover(root, pt);
    d.scripts.forEach((s, i) => rows.push({ point: pt, order: i + 1, name: s.name, source: s.source }));
    for (const k of d.skipped) skipped.push({ point: pt, name: k.name, reason: k.reason });
  }
  const out: Record<string, unknown> = {};
  out.scripts = rows.length
    ? rows
    : `0 scripts in ${points.map((p) => `opsbot.d/${POINT_DIRS[p]}/`).join(", ")}`;
  if (skipped.length) out.skipped = skipped;
  return out;
}

// ------------------------------------------------------- settings validate

/**
 * One warning when opsbot-github is installed in the checkout and its input is not in opsbot.d/:
 * the bot does not hear its own repository (specs/skills/opsbot-core.md, GitHub installed but
 * not hearing). Null otherwise.
 */
export function githubInputWarning(root: string): string | null {
  if (!existsSync(join(root, ".agents", "skills", "opsbot-github"))) return null;
  if (existsSync(join(root, "opsbot.d", "heartbeat.d", "20-github"))) return null;
  return `opsbot-github is installed but opsbot.d/heartbeat.d/20-github is not, so the bot does not hear its own repository (pull requests and issues opened, merged, commented on); run \`${siblingInvocation("opsbot-github")} install\` and commit what it writes`;
}

export function settingsCommand(args: string[]): Record<string, unknown> {
  const [sub, ...rest] = args;
  const usage = "settings validate [--head]";
  if (sub !== "validate") throw usageError(sub ? `unknown settings subcommand ${sub}` : "settings needs a subcommand", usage);
  const { flags } = parseArgs(rest, { bool: ["head"] }, usage);
  const root = requireRoot();
  let text: string | null;
  let where: string;
  if (flags.head) {
    text = showHead(root, SETTINGS_FILE);
    where = `${SETTINGS_FILE} at HEAD`;
  } else {
    const p = join(root, SETTINGS_FILE);
    text = existsSync(p) ? readFileSync(p, "utf8") : null;
    where = SETTINGS_FILE;
  }
  if (text === null) {
    throw new AxiError(`${where} does not exist`, "CANNOT_RUN", [
      `Run \`${cliInvocation()} init\` to write a minimal ${SETTINGS_FILE} (or copy the skill's templates/opsbot.json and fill it in)${flags.head ? ", then commit it" : ""}`,
    ]);
  }
  const { raw, problems } = parseSettingsText(text, where);
  const notes: string[] = [];
  // the pack opens with the rule card, read at HEAD: a card nobody wrote or committed is never read
  if (raw && typeof raw.rule_card === "string" && raw.rule_card) {
    const card = raw.rule_card;
    const atHead = git(root, ["cat-file", "-e", `HEAD:${card}`]).code === 0;
    const inTree = existsSync(join(root, card));
    if (!atHead && inTree && !flags.head) {
      notes.push(`rule_card ${JSON.stringify(card)} is in the working tree but not at HEAD; the pack reads it at HEAD, so commit it`);
    } else if (!atHead) {
      problems.push(
        `rule_card ${JSON.stringify(card)} does not exist at HEAD${inTree ? " (it is in the working tree: commit it)" : ""}; run \`${cliInvocation()} init\` to write a stub there, or write the card and commit it`,
      );
    }
  }
  // the worktree root may not be the checkout or inside it: a test only a checkout can make
  if (raw) {
    const host = raw.host as Record<string, unknown> | undefined;
    const known = new Set(hostWorktreesProblems(host));
    for (const p of hostWorktreesProblems(host, root)) if (!known.has(p)) problems.push(p);
  }
  // another writer's paths stay inside the allowlist; unset, that is derived from the sheets at HEAD
  if (raw && problems.length === 0 && raw.repo_sync_paths === undefined) {
    const s = withDefaults(raw, root);
    if (s.repo_sync_theirs_paths.length) problems.push(...theirsPathProblems(s.repo_sync_theirs_paths, syncPaths(root, s)));
  }
  // one value, one place: Claude Code's own autocompact setting must agree
  const claude = join(root, ".claude", "settings.json");
  if (raw && existsSync(claude)) {
    try {
      const cs = JSON.parse(readFileSync(claude, "utf8"));
      const loop = (raw.loop ?? {}) as Record<string, unknown>;
      if (cs && cs.autoMemoryEnabled !== undefined) {
        problems.push(`.claude/settings.json sets autoMemoryEnabled; auto memory is set by memory in opsbot.json, which start passes to Claude Code, so set it in one place`);
      }
      // the same directory as memory.dir is accepted: a session start did not launch shares it
      if (cs && cs.autoMemoryDirectory !== undefined) {
        let memory: { dir: string } | null | undefined;
        try {
          memory = withDefaults(raw, root).memory;
        } catch {
          memory = undefined; // opsbot.json's own problems are already listed
        }
        if (memory !== undefined) {
          const p = autoMemoryDirectoryProblem(root, cs.autoMemoryDirectory, memory);
          if (p) problems.push(p);
        }
      }
      // idle compaction is always off for a bot: start passes idleCompaction false; a repo file
      // that turns it on says the opposite of what runs
      if (cs && cs.idleCompaction !== undefined && cs.idleCompaction !== false) {
        problems.push(`.claude/settings.json sets idleCompaction ${JSON.stringify(cs.idleCompaction)}; a bot is never compacted for being idle (start passes idleCompaction false), so remove it or set it to false`);
      }
      if (cs && cs.autoCompactWindow !== undefined && String(cs.autoCompactWindow) !== String(loop.autocompact ?? "")) {
        problems.push(
          `.claude/settings.json sets autoCompactWindow ${JSON.stringify(cs.autoCompactWindow)} but loop.autocompact is ${JSON.stringify(loop.autocompact ?? null)}; set it in one place`,
        );
      }
    } catch {
      // not our file to judge
    }
  }
  // the routine definitions are the bot's program: validated with its settings
  if (raw && problems.length === 0) problems.push(...routineProblems(root, withDefaults(raw, root), flags.head === true));
  // every recall names a sheet that exists, and its query runs (read only: nothing is written)
  if (raw && problems.length === 0) {
    const s = withDefaults(raw, root);
    const missing = recallSheetProblems(root, s.record.recall, flags.head === true);
    problems.push(...missing);
    if (missing.length === 0) {
      s.record.recall.forEach((r, i) => {
        const q = queryRecall(root, r, nowMs(), s.timezone);
        if ("error" in q) problems.push(`record.recall[${i}] (${r.sheet}) cannot run: ${q.error}`);
      });
    }
  }
  // the log branch needs gitsheets-axi with its commit options, and is never the program's branch
  if (raw) {
    const branch = isLogObj(raw.log) && typeof raw.log.branch === "string" && raw.log.branch ? raw.log.branch : DEFAULT_LOG_BRANCH;
    const v = gitsheetsVersion();
    if (v === null || !versionAtLeast(v, MIN_GITSHEETS)) {
      problems.push(`the log branch needs gitsheets-axi ${MIN_GITSHEETS} or later (${v ? `found ${v}` : "it does not run here"}); \`${siblingInvocation("opsbot-host")} bootstrap\` installs it`);
    }
    // the one tool a session cannot run without: start refuses without it, so this says so first
    if (!resolveOn(RECALL, process.env.PATH ?? "")) problems.push(`${RECALL} is not on this PATH, and \`start\` refuses without it (a bot that cannot read its own past sessions cannot recover what a compaction or a restart took); install it and its session hook: \`${RECALL_INSTALL}\`, or \`${siblingInvocation("opsbot-host")} bootstrap\``);
    const cur = git(root, ["symbolic-ref", "--short", "-q", "HEAD"]).stdout.trim();
    if (cur && cur === branch) problems.push(`the log branch ${JSON.stringify(branch)} is the branch checked out here; the log's branch is never checked out`);
  }
  // a versioned install directory in host.path_prepend works today and breaks on the next upgrade:
  // a warning, never a refusal
  const warnings = raw ? prependWarnings(pathPrependEntries(raw.host), userInfo().homedir) : [];
  // the GitHub skill is standard: installed without its input, the bot does not hear its own repo
  const github = githubInputWarning(root);
  if (github) warnings.push(github);
  if (problems.length) {
    setExit(1);
    return { settings: `invalid · ${where} · ${problems.length} problem${problems.length === 1 ? "" : "s"}`, problems, ...(warnings.length ? { warnings } : {}) };
  }
  // an explicit loop.prompt wins; say so when it is not what the kit would build (a note only)
  if (raw) {
    const st = withDefaults(raw, root);
    if (!st.loop.prompt_built) {
      const built = buildLoopPrompt({ name: st.name, display_name: st.display_name, suffix: st.loop.prompt_suffix, schedule: st.loop.schedule }, root);
      if (st.loop.prompt.trim() !== built) notes.push(`loop.prompt differs from the standard prompt the kit would build: ${JSON.stringify(built)}. Remove loop.prompt to use it (set display_name or loop.prompt_suffix for the parts that vary), or keep yours`);
    }
  }
  return { settings: `valid · ${where}`, ...(notes.length ? { notes } : {}), ...(warnings.length ? { warnings } : {}) };
}

function isLogObj(v: unknown): v is { branch?: unknown } {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
