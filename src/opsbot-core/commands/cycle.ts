/**
 * cycle begin / cycle end — one cycle's hold on the checkout.
 *
 * begin: refuses a checkout still set up for the log files (exit 2, naming `log migrate`).
 * Refuses while another writer holds the checkout (a git operation in progress, the index
 * locked, or another live cycle's lock) with exit 30 "wait · <who> · next <s> <reason>". Takes
 * over an abandoned lock and records it as an outage. With `repo_sync: pull` a full cycle
 * fast-forwards a clean checkout that is behind; one that cannot is a heartbeat item. With
 * `repo_sync: sync` it also pushes the checkout's own commits (rebased onto origin when both
 * moved and every one stays under `repo_sync_paths`), and `cycle end` pushes again. Records a
 * `stopped` outage when no cycle logged within watchdog_minutes and none is open. Runs
 * cycle.d/begin/ (non-zero aborts the cycle as degraded), then the check: on 0 pushes the log,
 * releases and prints one line; on 10 or 20 prints the check's output and keeps the lock for
 * cycle end.
 *
 * end: pins the watermark to the time of this cycle's check (never "now"), refusing a future
 * time, a backwards move, or no check since the lock was taken; --degraded leaves the watermark
 * alone. Runs cycle.d/end/, writes {at, outcome: "finished", records, degraded} with what the
 * cycle staged as one log commit, pushes, releases, prints the closing line, what the end
 * scripts printed, and the next wake.
 */
import { AxiError } from "axi-sdk-js";
import { intFlag, parseArgs, setExit, usageError } from "../args.js";
import { delayLine, nextDelay } from "../cadence.js";
import { cliInvocation } from "../invocation.js";
import { baseEnv, configSnapshot, discover, runScript, scriptTimeoutMs } from "../lifecycle.js";
import { recordHookTimes, seconds } from "../hooktimes.js";
import { blockedBy, commitOnly, firstLine, nowIso, nowMs, parseIso, pushCommits, requireRoot, trailers } from "../repo.js";
import { loadSettings, type Settings } from "../settings.js";
import { commitStaged, dropStaged, forgetLogBranch, logBranch, logWriter, notMigratedError, pushLog, stage, type PushResult } from "../log.js";
import {
  appendCycleLine,
  judgeLock,
  lastCycleAt,
  openOutage,
  readCycleLog,
  readLock,
  readWatermark,
  recordOutage,
  releaseLock,
  takeLock,
} from "../state.js";
import { runCheck, type CoreInput } from "./check.js";
import { changedMemoryFiles, memoryDueLine } from "../memory.js";
import { clearDropped, droppedItems, pushNote, resetStaleSheetPaths, syncRepo, unpushedCount, type SyncItem, type SyncResult } from "../sync.js";
import { loadRoutines, routineDueLines } from "../routines.js";
import { worktreesDailyLine } from "../worktrees.js";
import { sessionPointer } from "./coldstart.js";
import { lastModel, readEvents } from "../transcript.js";
import { driftReport, sessionDrift } from "../drift.js";
import { rootFrom } from "../treehouse.js";
import { kitHooksInFiles, worktreeHooksInFiles } from "./hook.js";
import { basename, grownFiles, readWakeBase, readWakeRecord, recordWakeBase, scheduleLines, wakeCounts, wakeFiles, wakeLines } from "../wake.js";
import { decideFast } from "../fast.js";
import { runRecall } from "../record.js";
import { clearSleep, decideSleep, readSleep, silenceFrom, sleepFieldLines, sleepLogLine, wakeLogLine, writeSleep, writeWoke, type SleepState } from "../sleep.js";

/** A refused log push at `cycle begin`: a failed check, said out loud; the hold is kept so the
 * session ends the cycle as degraded. Nothing is lost: the commits stay on the local branch. */
function refusedPush(root: string, s: Settings, checkLine: string, pushed: PushResult): Record<string, unknown> {
  setExit(20);
  return {
    cycle: `degraded · ${pushed.why} · ${checkLine}`,
    failed: [{ input: "log push", error: pushed.why ?? "refused" }],
    help: [
      "Find the other host running this bot and stop one of them; the log's commits stay on this host's branch",
      `Then \`${cliInvocation()} cycle end --records 0 --degraded\``,
    ],
  };
}

export const CYCLE_USAGE = "cycle begin [--full] [--skip-hook <name>]... | cycle end --records N [--degraded] [--summary TEXT]";
const BEGIN_USAGE = "cycle begin [--full] [--skip-hook <name>]...";

function next(root: string, s: Settings): string {
  return delayLine(nextDelay(s, readCycleLog(root), nowMs()));
}

/** The live-wake lines for a cycle's output: state from the session log when the pointer is set,
 * the deadline bounded by the loop's next wake when `boundByNext`. Empty when no wake files. */
function wakeReport(root: string, s: Settings, boundByNext: boolean): string[] {
  if (s.loop.schedule === "monitor") return boundByNext ? scheduleReport(root, s) : [];
  if (wakeFiles(s).length === 0) return [];
  const ptr = sessionPointer(root);
  const evs = ptr ? readEvents(ptr.transcript_path) : [];
  const until = boundByNext ? nextDelay(s, readCycleLog(root), nowMs()).seconds * 1000 : null;
  return wakeLines(s, evs.length ? evs : null, nowMs(), until, readWakeBase(root));
}

/** With a monitor schedule: the schedule monitor's state and the one call to make now, due at the
 * next wake. Printed whenever the session is about to wait (begin's 0 and 30, and end). */
function scheduleReport(root: string, s: Settings): string[] {
  const ptr = sessionPointer(root);
  const evs = ptr ? readEvents(ptr.transcript_path) : [];
  return scheduleLines(s, evs.length ? evs : null, nowMs(), nextDelay(s, readCycleLog(root), nowMs()).seconds);
}

/** The session log's events, when the pointer names one. */
function sessionEvents(root: string) {
  const ptr = sessionPointer(root);
  return ptr ? readEvents(ptr.transcript_path) : [];
}

/** With `sleep` set: whether this quiet moment starts a sleep. The state is returned, not written:
 * the caller writes it once the log line that records it is committed. Its wake counts are the
 * ones this cycle's check recorded as it started, never "now": a line that landed while the check
 * ran wakes the sleeper at the timer's first look. */
function sleepDecision(root: string, s: Settings, text: string, by: SleepState["by"]): SleepState | null {
  if (!s.sleep) return null;
  const d = decideSleep(root, s, text, readCycleLog(root), nowMs(), sessionEvents(root), by, readWakeBase(root));
  return d.sleep ? d.state : null;
}

/** The session-drift lines for `cycle begin`: shown once per session and drift, else empty. */
function driftLines(root: string, s: Settings): string[] {
  const ptr = sessionPointer(root);
  const evs = ptr ? readEvents(ptr.transcript_path) : [];
  let wt: { root: string; hooksInFiles: boolean } | undefined;
  try {
    wt = { root: rootFrom(s.worktrees.root ?? undefined, root).root, hooksInFiles: worktreeHooksInFiles(root) };
  } catch {
    wt = undefined; // a bad root is settings validate's to name
  }
  const kit = kitHooksInFiles(root);
  return driftReport(root, ptr?.session_id ?? null, sessionDrift(s, process.env, lastModel(evs), wt, !!(kit.SessionStart && kit.PreToolUse)), `\`${cliInvocation()} start --continue\``);
}

export function cycleCommand(args: string[]): Record<string, unknown> {
  const [sub, ...rest] = args;
  if (sub === "begin") {
    const { flags, lists } = parseArgs(rest, { bool: ["full"], repeat: ["skip-hook"] }, BEGIN_USAGE);
    return cycleBegin(flags.full === true, [...new Set(lists["skip-hook"] ?? [])]);
  }
  if (sub === "end") return cycleEnd(rest);
  throw new AxiError(sub ? `unknown cycle subcommand ${sub}` : "cycle needs a subcommand", "VALIDATION_ERROR", [
    `${cliInvocation()} cycle begin`,
    `${cliInvocation()} cycle end --records <n> [--degraded]`,
  ]);
}

function wait(root: string, s: Settings, who: string): Record<string, unknown> {
  setExit(30);
  const out: Record<string, unknown> = { cycle: `wait · ${who} · next ${next(root, s)}` };
  if (s.loop.schedule === "monitor") out.wake = scheduleReport(root, s);
  return out;
}

const hhmm = (t: string) => `${t.slice(11, 16)}Z`;

function cycleBegin(forceFull: boolean, skip: string[] = []): Record<string, unknown> {
  const root = requireRoot();
  // one writer at a time: a checkout still set up for the log files writes nothing until the
  // migration's commit is merged into it
  const writer = logWriter(root);
  if ("notMigrated" in writer) throw notMigratedError(root, writer.notMigrated);
  let { settings, text } = loadSettings(root);

  // a begin script to skip must be one that is installed: refused before the lock
  if (skip.length) {
    const installed = discover(root, "cycle.begin").scripts.map((x) => x.name);
    const unknown = skip.filter((n) => !installed.includes(n));
    if (unknown.length) {
      throw usageError(
        `--skip-hook ${unknown.join(", ")}: no such script in cycle.d/begin/`,
        BEGIN_USAGE,
        installed.length ? `installed: ${installed.join(", ")}` : "cycle.d/begin/ holds no scripts",
      );
    }
  }
  const skipNote = skip.length ? ` · skipped ${skip.map((n) => `cycle.d/begin/${n}`).join(", ")}` : "";

  // another writer
  const blocked = blockedBy(root);
  if (blocked) return wait(root, settings, blocked);

  const verdict = judgeLock(root, settings.lock_max_minutes);
  if (verdict.state === "held") return wait(root, settings, verdict.why);
  if (verdict.state === "abandoned") {
    recordOutage(root, {
      kind: verdict.kind,
      started: verdict.hold.started || nowIso(),
      ended: nowIso(),
      note: verdict.note,
    });
    releaseLock(root);
  }
  if (!takeLock(root)) return wait(root, settings, "another cycle took the checkout at the same moment");

  // a gap; a sleep is intended silence, and only a wake left unanswered counts
  const lines = readCycleLog(root);
  const slept = readSleep(root);
  const last = silenceFrom(lines, slept, nowMs(), lastCycleAt(lines));
  if (last && !openOutage(root)) {
    const gap = nowMs() - (parseIso(last) ?? nowMs());
    if (gap >= settings.liveness.watchdog_minutes * 60_000) {
      recordOutage(root, {
        kind: "stopped",
        started: last,
        ended: nowIso(),
        note: slept?.woken
          ? `woken at ${slept.woken.at} for: ${slept.woken.reason}; no cycle began for ${Math.floor(gap / 60_000)} minutes`
          : `no cycle logged for ${Math.floor(gap / 60_000)} minutes; cause not seen from here`,
      });
    }
  }
  if (slept) {
    // the sleep is over: the wake is kept for the watchdog first (it counts silence from it), then
    // the file goes, and the log says why and how long the wake took
    const endedAt = nowMs();
    try { writeWoke(root, slept, endedAt); } catch { /* the log's wake line is the watchdog's fallback */ }
    clearSleep(root);
    appendCycleLine(root, wakeLogLine(slept, nowMs()));
  }

  // a wake from a wake file that names its inputs checks only those (A fast cycle). The counts are
  // taken once, here: they decide, and they are what the record says this check read from, so a
  // line that lands after this moment is past the record and reported at `cycle end`.
  const files = wakeFiles(settings);
  const counts = wakeCounts(files);
  const decide = () => decideFast({
    s: settings,
    forceFull,
    lines: readCycleLog(root),
    base: readWakeBase(root),
    counts,
    installed: discover(root, "heartbeat").scripts.map((x) => x.name),
    watermark: readWatermark(root),
    now: nowMs(),
  });
  let decision = decide();

  // the checkout follows its remote (repo_sync: pull): a full cycle fast-forwards it when it is
  // clean and behind, and one that cannot is an item, said once per remote head. A fast cycle
  // leaves it for the next full one, unless `repo_sync_fast` says it runs there too.
  const core: CoreInput[] = [];
  const syncItems: SyncItem[] = [];
  let unsynced: string | null = null;
  // `sync`: what happened to the checkout's own commits; the closing line says it
  let records: SyncResult["push"] = null;
  const synced = settings.repo_sync !== "never" && (!decision.fast || settings.repo_sync_fast);
  if (synced) {
    const sync = syncRepo(root, settings);
    records = sync.push ?? null;
    if (sync.item) syncItems.push(sync.item);
    unsynced = sync.why;
    if (sync.moved) {
      // the program changed under the loop: its settings are read again
      try {
        forgetLogBranch();
        logBranch(root);
        ({ settings, text } = loadSettings(root));
      } catch (e) {
        releaseLock(root);
        throw e;
      }
      // and so are the inputs a fast cycle would run, which the new program may have changed
      if (decision.fast) decision = decide();
    }
  }
  // what a sync dropped for another writer's version, here or since the last check
  const droppedNow = droppedItems(root);
  syncItems.push(...droppedNow);
  if (syncItems.length) core.push({ input: "repo-sync", items: syncItems.map((it) => ({ ...it })) });

  // housekeeping that must run first; on a fast cycle only what declares itself quick (`.fast`)
  // each is timed, for the cycle's record and the slow-script item; a skipped one is not run
  const configPath = configSnapshot(root, text);
  const hooks: Record<string, number> = {};
  const skipCommand = (name: string) => `\`${cliInvocation()} cycle begin --skip-hook ${name}\``;
  const timesItems = () => recordHookTimes(root, hooks, nowIso(), scriptTimeoutMs(), skipCommand);
  for (const s of discover(root, "cycle.begin").scripts) {
    if (decision.fast && !s.name.endsWith(".fast")) continue;
    if (skip.includes(s.name)) continue;
    const t0 = performance.now();
    const r = runScript(s, root, baseEnv(root, settings, configPath, "cycle.begin"));
    hooks[s.name] = seconds(performance.now() - t0);
    if (r.code !== 0) {
      timesItems();
      const error = `exit ${r.code}: ${firstLine(r.stderr) || firstLine(r.stdout) || "no message"}`;
      const failLine = {
        at: nowIso(),
        outcome: "degraded",
        inputs: {},
        new: 0,
        failed: [{ input: `cycle.d/begin/${s.name}`, error }],
        watermark: readWatermark(root),
        hooks,
        ...(skip.length ? { skipped_hooks: skip } : {}),
      };
      const branch = logBranch(root);
      let unwritten = "";
      // on the log branch as it happens, so the watchdog can quote it if no cycle follows
      const w = commitStaged(root, branch, { cycles: [failLine] }, { subject: `cycle: cycle.d/begin/${s.name} failed` }, trailers());
      if (!w.ok) {
        stage(root, { cycles: [failLine] });
        unwritten = ` · not yet on the log branch: ${w.why}`;
      } else {
        const pushed = pushLog(root, branch, nowMs());
        if (pushed.why && pushed.why !== "no remote named origin") unwritten = ` · ${pushed.why}`;
      }
      setExit(20);
      return {
        cycle: `degraded · cycle.d/begin/${s.name} failed, so the check did not run · ${error}${unwritten}${skipNote}`,
        help: [`Fix what it reports, then run \`${cliInvocation()} cycle end --records 0 --degraded\` to release the checkout`],
      };
    }
  }

  const slow = timesItems();
  if (slow.length) core.push({ input: "hook-times", items: slow });

  // where this check starts reading each wake file: the monitor armed after it starts there
  recordWakeBase(root, files, counts);

  // the check, with this session's trailers on its commit
  const prev = process.env.OPSBOT_COMMIT_TRAILERS;
  process.env.OPSBOT_COMMIT_TRAILERS = trailers();
  let r;
  try {
    r = runCheck(root, {
      commit: true,
      fast: decision.fast ? { inputs: decision.inputs, since: decision.since } : null,
      mode: decision.mode,
      core,
      record: { hooks, ...(skip.length ? { skipped_hooks: skip } : {}) },
    });
  } catch (e) {
    // the check could not run: treated as degraded, the hold kept
    setExit(20);
    return {
      cycle: `degraded · the check could not run: ${(e as Error).message}${skipNote}`,
      help: [`Run \`${cliInvocation()} cycle end --records 0 --degraded\` once it is fixed`],
    };
  } finally {
    if (prev === undefined) delete process.env.OPSBOT_COMMIT_TRAILERS;
    else process.env.OPSBOT_COMMIT_TRAILERS = prev;
  }
  if (droppedNow.length) clearDropped(root);

  const fastLine = decision.fast ? `${decision.inputs.join(", ")}; full check due ${hhmm(decision.fullDue)}${synced ? `; repo sync ${unsynced ? "failed" : "ran"}` : ""}` : null;
  const branch = logBranch(root);
  if (r.code === 0) {
    let sleep = sleepDecision(root, settings, text, "cycle begin");
    // not recorded, so not asleep: the loop goes on as usual
    if (sleep && !commitStaged(root, branch, { cycles: [sleepLogLine(sleep)] }, { subject: "cycle: sleep" }, trailers()).ok) sleep = null;
    if (sleep) writeSleep(root, sleep);
    const pushed = pushLog(root, branch, nowMs());
    if (pushed.refused) return refusedPush(root, settings, r.line, pushed);
    // a quiet cycle has no `cycle end`: what the check committed (memory) is pushed here
    let prog: string | null = null;
    if (settings.repo_sync === "sync" || settings.repo_sync === "push") {
      if (r.program || (decision.fast && !synced && unpushedCount(root) > 0)) records = syncRepo(root, settings).push ?? records;
    } else prog = r.program ? pushCommits(root) : null;
    const why = [pushed.why, prog].filter(Boolean).join("; ") || null;
    releaseLock(root);
    setExit(0);
    const out: Record<string, unknown> = { cycle: `${r.line}${why ? ` · not pushed: ${why}` : ""}${pushNote(records)}${unsynced ? ` · not pulled: ${unsynced}` : ""}${skipNote} · next ${next(root, settings)}` };
    if (fastLine) out.fast = fastLine;
    const wake = sleep ? [] : wakeReport(root, settings, true);
    if (sleep) out.sleep = sleepFieldLines(settings, sleep);
    if (wake.length) out.wake = wake;
    const drift = driftLines(root, settings);
    if (drift.length) out.session = drift;
    return out;
  }
  setExit(r.code);
  const { check: checkLine, ...rest } = r.output;
  const held: Record<string, unknown> = {
    check: `${String(checkLine)}${pushNote(records)}${unsynced ? ` · not pulled: ${unsynced}` : ""}${skipNote}`,
    ...(fastLine ? { fast: fastLine } : {}),
    ...rest,
    help: [
      `Work the items; then \`${cliInvocation()} cycle end --records <n>${r.code === 20 ? " --degraded" : ""}\` (the checkout stays held until then)`,
    ],
  };
  const wake = wakeReport(root, settings, false);
  if (wake.length) held.wake = wake;
  const drift = driftLines(root, settings);
  if (drift.length) held.session = drift;
  return held;
}

function cycleEnd(args: string[]): Record<string, unknown> {
  const usage = "cycle end --records N [--degraded] [--summary TEXT]";
  const { flags } = parseArgs(args, { bool: ["degraded"], value: ["records", "summary"] }, usage);
  if (flags.records === undefined) throw usageError("--records is required: how many records this cycle wrote", usage);
  const records = intFlag(flags, "records", usage, { max: 9999 })!;
  const degraded = flags.degraded === true;
  const summary = typeof flags.summary === "string" ? flags.summary : undefined;

  const root = requireRoot();
  const { settings, text } = loadSettings(root);
  const branch = logBranch(root);

  const refuse = (why: string): never => {
    releaseLock(root);
    throw new AxiError(`refused: ${why}; nothing written, the checkout released`, "REFUSED", [
      `Run \`${cliInvocation()} cycle begin\` to start a cycle with a check`,
    ]);
  };

  const { hold } = readLock(root);
  const me = process.env.CLAUDE_CODE_SESSION_ID ?? "";
  if (hold && me && hold.session && hold.session !== me) {
    throw new AxiError(`refused: session ${hold.session} holds the checkout, not this one`, "REFUSED", [
      `Run \`${cliInvocation()} lock status\` to see the hold`,
    ]);
  }
  const holdAt = hold?.started ?? "";

  const now = nowMs();
  const oldWm = readWatermark(root);
  let wm = oldWm;
  if (!degraded) {
    const lines = readCycleLog(root);
    let checkAt: string | null = null;
    let fastCheck = false;
    for (const l of lines) {
      if (["new", "degraded", "nothing-new"].includes(l.outcome) && l.at >= holdAt) {
        checkAt = l.at;
        fastCheck = l.fast === true;
      }
    }
    if (!checkAt) refuse(`no check has logged since this cycle began${holdAt ? ` at ${holdAt}` : ""}`);
    const ce = parseIso(checkAt);
    if (ce === null) refuse(`the check's time ${checkAt} cannot be read`);
    if (ce! > now) refuse(`the check's time ${checkAt} is later than the clock, ${nowIso()}`);
    if (oldWm) {
      const oe = parseIso(oldWm);
      if (oe === null) refuse(`the watermark on file, ${oldWm}, cannot be read`);
      if (ce! < oe!) refuse(`the watermark would move backwards, from ${oldWm} to ${checkAt}`);
    }
    // a fast check read only some inputs: the watermark stays with the last full check
    if (!fastCheck) wm = checkAt;
  }

  const blocked = blockedBy(root);
  if (blocked) {
    throw new AxiError(`cannot commit: ${blocked}; nothing written, the checkout still held`, "CANNOT_COMMIT", [
      `Run \`${cliInvocation()} cycle end --records ${records}${degraded ? " --degraded" : ""}\` again when it is done`,
    ]);
  }

  // what to show at the close
  const configPath = configSnapshot(root, text);
  const notes: string[] = [];
  for (const s of discover(root, "cycle.end").scripts) {
    const r = runScript(s, root, baseEnv(root, settings, configPath, "cycle.end", { OPSBOT_WATERMARK: wm ?? "" }));
    if (r.code !== 0) {
      notes.push(`cycle.d/end/${s.name} failed, exit ${r.code}: ${firstLine(r.stderr) || "no message"}`);
    }
    for (const line of r.stdout.split("\n")) if (line.trim()) notes.push(line);
  }

  return cycleEndBranch(root, settings, text, branch, { records, degraded, summary, wm, holdAt, notes, checkKind: lastCheckKind(root, holdAt) });
}

/** The kind of the check this cycle ran (`full` or `fast`), from its line. */
function lastCheckKind(root: string, holdAt: string): string {
  let kind = "full";
  for (const l of readCycleLog(root)) {
    if (["new", "degraded", "nothing-new"].includes(l.outcome) && l.at >= holdAt) kind = l.fast === true ? "fast" : "full";
  }
  return kind;
}

/**
 * The rest of `cycle end`: the finished line, and the sleep line when the bot goes to sleep, join
 * what the cycle staged (its check, the seen keys, outages, a wake, ledgers, posts, baselines) in
 * one log commit with the pinned watermark. Then the log is pushed up to its newest sealed commit;
 * a refused push is a failed check (exit 20). The program branch gets a commit only for the files
 * the cycle changed there (memory).
 */
function cycleEndBranch(
  root: string,
  settings: Settings,
  text: string,
  branch: string,
  o: { records: number; degraded: boolean; summary?: string; wm: string | null; holdAt: string; notes: string[]; checkKind: string },
): Record<string, unknown> {
  const { records, degraded, summary, wm, holdAt, notes } = o;
  const line: Record<string, unknown> = { at: nowIso(), outcome: "finished", records, degraded };
  if (summary !== undefined) line.summary = summary;
  // staged first, so the sleep decision reads the log with this cycle's finish in it
  stage(root, { cycles: [line] });
  const arrived = arrivals(root, settings, holdAt);
  const sleep = arrived.length ? null : sleepDecision(root, settings, text, "cycle end");
  const w = commitStaged(root, branch, sleep ? { cycles: [sleepLogLine(sleep)] } : {}, { subject: `cycle: finished, ${records} records`, watermark: wm, check: o.checkKind }, trailers());
  if (!w.ok) {
    dropStaged(root, { cycles: [line] });
    throw new AxiError(`cannot write the cycle to the log branch ${branch} (${w.why}); nothing written, the checkout still held`, "CANNOT_COMMIT", [
      "Fix it, then run cycle end again",
    ]);
  }
  if (sleep) writeSleep(root, sleep);
  const files = changedMemoryFiles(root, settings);
  const progWhy = files.length ? commitOnly(root, files, "chore(bot): the files the cycle changed") : null;
  // what gitsheets left in the index (a record write shown as its own undoing) is put back every
  // cycle, whatever repo_sync is: with none set, nothing else would
  resetStaleSheetPaths(root);
  // `sync`: everything the checkout has that origin does not (records written through gitsheets,
  // memory) goes up, rebased first when origin moved too; nothing to push, no fetch
  let own: SyncResult["push"] = null;
  let prog: string | null = null;
  if (settings.repo_sync === "sync") {
    if (unpushedCount(root) > 0) own = syncRepo(root, settings).push ?? null;
  } else if (settings.repo_sync === "push") {
    own = syncRepo(root, settings).push ?? null;
  } else prog = files.length && !progWhy ? pushCommits(root) : null;
  const pushed = pushLog(root, branch, nowMs());
  releaseLock(root);
  const not = [pushed.refused ? null : pushed.why, progWhy ? `the program branch's files not committed: ${progWhy}` : null, prog].filter(Boolean);
  const out: Record<string, unknown> = {
    cycle: `finished · ${records} records · watermark ${wm ?? "none"}${degraded ? " (held: degraded)" : ""}${not.length ? ` · not pushed: ${not.join("; ")}` : ""}${pushNote(own)}`,
  };
  if (pushed.refused) {
    setExit(20);
    out.cycle = `${String(out.cycle)} · degraded: ${pushed.why}`;
    out.failed = [{ input: "log push", error: pushed.why }];
  }
  return closing(root, settings, out, { notes, arrived, sleep });
}

/** What `cycle end` prints after its closing line: notes, recalls, arrivals, the next wake. */
function closing(
  root: string,
  settings: Settings,
  out: Record<string, unknown>,
  o: { notes: string[]; arrived: Array<{ file: string; n: number }>; sleep: SleepState | null },
): Record<string, unknown> {
  const { notes, arrived, sleep } = o;
  if (notes.length) out.notes = notes;
  const recall = cycleEndRecall(root, settings);
  if (recall.length) out.recall = recall;
  if (arrived.length) {
    out.arrived = arrived.map((a) => `${a.n} on ${basename(a.file)}`).join(", ");
    out.next = "0 arrived";
  } else out.next = next(root, settings);
  if (sleep) {
    out.sleep = sleepFieldLines(settings, sleep);
    return out;
  }
  // a due memory review: one line, never blocking, never beside a sleep
  const memory = memoryDueLine(root, settings, nowMs(), cliInvocation());
  if (memory) out.memory = memory;
  // the other due routines, one line each
  try {
    const due = routineDueLines(loadRoutines(root, settings, nowMs()), settings, cliInvocation());
    if (due.length) out.routines = due;
  } catch {
    // the check names a routine that cannot be read; the close does not repeat it
  }
  // stale worktrees or stray processes: one line, at most once a day, so the bot acts on it
  try {
    const wt = worktreesDailyLine(root, nowMs(), settings.timezone, cliInvocation());
    if (wt) out.worktrees = wt;
  } catch {
    // a checkout whose worktrees cannot be read says nothing here; the command says why
  }
  if (arrived.length) return out;
  const wake = wakeReport(root, settings, true);
  if (wake.length) out.wake = wake;
  return out;
}

/** Each `cycle-end` recall's rows, under a heading; a recall with no rows prints nothing, and one
 * that cannot run prints the one line saying why. Read only. */
function cycleEndRecall(root: string, s: Settings): string[] {
  const out: string[] = [];
  for (const r of s.record.recall.filter((x) => x.at === "cycle-end")) {
    const o = runRecall(root, r, nowMs(), s.timezone);
    if (!o.ok) out.push(...o.lines);
    else if (o.count > 0) out.push(`${o.head}: ${o.count}`, ...o.lines.map((l) => `  ${l}`));
  }
  return out;
}

/** The wake files that grew past the counts this cycle's check recorded. Only a record taken in
 * this cycle counts (one taken before the lock was a cycle that never checked, as when a
 * `cycle.d/begin/` script failed), so a broken begin cannot loop on its own arrivals. */
function arrivals(root: string, s: Settings, holdAt: string): Array<{ file: string; n: number }> {
  const files = wakeFiles(s);
  if (files.length === 0) return [];
  const rec = readWakeRecord(root);
  if (!rec || !rec.at || (holdAt && rec.at < holdAt)) return [];
  return grownFiles(files, rec.lines, wakeCounts(files));
}
