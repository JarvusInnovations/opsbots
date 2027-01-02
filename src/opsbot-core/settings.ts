/**
 * opsbot.json: the one committed file that holds every loop value.
 *
 * `validateSettings` refuses an unknown key, a missing required key, a value of
 * the wrong shape, and a cadence value over the cap. A key named "//" is a
 * comment and is allowed anywhere. `streams.<name>` objects belong to the
 * heartbeat scripts and are not checked inside, but for the keys in STREAM_ENV,
 * `streams.discord`, checked whole by opsbot-discord's own validator, and `streams.gmail.send`,
 * by opsbot-google mail-send's.
 *
 * `loadSettings` reads the file as committed at HEAD (what runs is what was
 * reviewed) and fills defaults.
 */
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, relative } from "node:path";
import { AxiError } from "axi-sdk-js";
import { OLD_TOP_KEYS, oldSettingProblems } from "./legacy.js";
import { DEFAULT_LOG_BRANCH } from "./log.js";
import { cliInvocation, shimPath } from "./invocation.js";
import { isValidTimeZone, showHead } from "./repo.js";
import { recallEntries, recordProblems, type Recall } from "./record.js";
import { hostWorktreesProblems } from "./treehouse.js";
import { DEFAULT_TELLS } from "./askcheck.js";
import { discordProblems } from "../opsbot-discord/config.js";
import { sendProblems as mailSendProblems } from "../opsbot-google/send-settings.js";
import { mergeSettingsProblems } from "../shared/guard.js";

export const SETTINGS_FILE = "opsbot.json";

/** specs/principles.md#the-loops-class-follows-its-work-strategist-or-dispatcher */
export const LOOP_MODES = ["strategist", "dispatcher"] as const;
export type LoopMode = (typeof LOOP_MODES)[number];
/**
 * The compaction window when `loop.autocompact` is unset. Every call reads the whole window from
 * cache, so the window is priced per call. A strategist uses its context on most turns: 750k,
 * with room to spare under 1M. A dispatcher mostly re-reads a context it does not use: 300k.
 * Measured on a support bot (floor 75k after a compaction, 2k of growth a call): 300k costs half
 * of a 715k window per call and about a fifth more than 200k, with half of 200k's compactions.
 */
export const MODE_AUTOCOMPACT: Record<LoopMode, string> = { strategist: "750k", dispatcher: "300k" };
/**
 * How the session schedules its next cycle. `self`: the self-paced call with the loop prompt.
 * `monitor`: one bounded Monitor armed at the end of every cycle, which exits on a new line in a
 * wake file or when the next cycle is due (specs/skills/opsbot-core.md, The schedule monitor).
 */
export const LOOP_SCHEDULES = ["self", "monitor"] as const;
export type LoopSchedule = (typeof LOOP_SCHEDULES)[number];
/** The model `start` passes when `loop.model` is not set. */
export const MODE_MODEL: Record<LoopMode, string> = { strategist: "fable", dispatcher: "opus" };

export interface Cadence {
  hot: number;
  warm: number;
  quiet_working: number;
  quiet: number;
  night: number;
  cap: number;
  working_hours: { days: number[]; start: string; end: string };
  night_hours: { start: string; end: string };
}

export interface Liveness {
  watchdog_minutes: number;
  /** How long a session that is mid-turn may go without a cycle before the watchdog notes it. */
  working_minutes: number;
  nudge_minutes: number;
  nudge_cooldown_minutes: number;
  wake_cooldown_minutes: number;
  interval_minutes: number;
  /** How long after a usage limit's reset (or the nudge's prompt after it) the session may stay
   * stopped before the nudge tells the operator once (What the session's screen says). */
  limit_recheck_minutes: number;
}

/** Sleep after a quiet stretch, wake on an event (specs/skills/opsbot-core.md, Sleep). */
export interface Sleep {
  after_minutes: number;
  probe_minutes: number;
  max_minutes: number;
  compact: boolean;
}

/** Auto memory in the bot's repo (specs/skills/opsbot-core.md, Auto memory). */
export interface Memory {
  /** Repo-relative directory the session's auto memory lives in. */
  dir: string;
  /** Days after the last review that the next one is due. */
  review_days: number;
}

export const DEFAULT_MEMORY: Memory = { dir: "memory", review_days: 7 };

/** Where the routine definitions and their run records live (specs/skills/opsbot-core.md, Routines). */
export interface Routines {
  /** Repo-relative directory of the definitions, one markdown file per routine; read at HEAD. */
  dir: string;
}

export const DEFAULT_ROUTINES: Routines = { dir: "routines" };

/** One `wake.files` entry, normalised: the path as written, and the heartbeat.d inputs that read
 * it (null when it names none: a bare string, or an object without `inputs`). */
export interface WakeEntry {
  file: string;
  inputs: string[] | null;
}

/**
 * The one reader of a `wake.files` entry: a bare string is a file that names no inputs; an object
 * `{file, inputs}` names the heartbeat.d scripts that read it. Returns the entry, or a problem.
 */
export function wakeEntry(v: unknown): { entry: WakeEntry } | { problem: string } {
  if (typeof v === "string") return v.trim() ? { entry: { file: v, inputs: null } } : { problem: "wake.files entries must not be empty" };
  if (typeof v !== "object" || v === null || Array.isArray(v)) return { problem: "wake.files entries must be file paths (strings) or {file, inputs} objects" };
  const o = v as Record<string, unknown>;
  const extra = Object.keys(o).filter((k) => k !== "file" && k !== "inputs" && k !== "//");
  if (extra.length) return { problem: `unknown key wake.files[].${extra[0]}` };
  if (typeof o.file !== "string" || !o.file.trim()) return { problem: "wake.files[].file must be a non-empty file path" };
  if (o.inputs === undefined) return { entry: { file: o.file, inputs: null } };
  if (!Array.isArray(o.inputs) || o.inputs.some((i) => typeof i !== "string" || !i.trim() || i.includes("/"))) {
    return { problem: `wake.files[].inputs for ${o.file} must be an array of heartbeat.d script names` };
  }
  return { entry: { file: o.file, inputs: o.inputs.length ? [...new Set(o.inputs as string[])] : null } };
}

/** Every valid `wake.files` entry, normalised; invalid ones are dropped (validation names them). */
export function wakeEntries(v: unknown): WakeEntry[] {
  if (!Array.isArray(v)) return [];
  const out: WakeEntry[] = [];
  for (const x of v) {
    const r = wakeEntry(x);
    if ("entry" in r) out.push(r.entry);
  }
  return out;
}

export const DEFAULT_CHECK = { full_minutes: 10, tell_after: 2 };

export const DEFAULT_SLEEP: Sleep = { after_minutes: 60, probe_minutes: 10, max_minutes: 480, compact: true };

export interface Settings {
  name: string;
  /** How the bot is named in its own loop prompt; `name` when unset. */
  display_name: string;
  mark: string;
  timezone: string;
  rule_card: string | null;
  gate_word: string | null;
  /** `prompt` is what is typed: `loop.prompt` when set, else the kit's standard prompt
   * (`prompt_built` true), `/loop `-prefixed with `schedule: "self"`. */
  loop: { prompt: string; prompt_built: boolean; prompt_suffix: string | null; autocompact: string | null; model: string | null; permission_mode: string; mode: LoopMode; session_name: string; schedule: LoopSchedule };
  cadence: Cadence;
  lock_max_minutes: number;
  liveness: Liveness;
  runtime: { adapter: "herdr"; agent: string };
  streams: Record<string, Record<string, unknown>>;
  /** `pull` (default): `cycle begin` fast-forwards a clean checkout that is behind; `sync`: that,
   * and the checkout's own commits pushed (rebased first when origin moved too, only when every
   * one stays under `repo_sync_paths`); `never`: it leaves the checkout alone. */
  repo_sync: "pull" | "sync" | "push" | "never";
  /** `repo_sync_paths` as written, cleaned; null when unset (the default is derived where it is
   * used, `syncPaths` in sync.ts, since it reads the sheet configs at HEAD). */
  repo_sync_paths: string[] | null;
  /** A fast cycle runs the repository sync too (default false: it leaves it to the next full one). */
  repo_sync_fast: boolean;
  /** `repo_sync: sync` only: prefixes inside the allowlist where origin's file wins a conflict. */
  repo_sync_theirs_paths: string[];
  /** Files a stream's monitor appends one line per event to; the session arms a bounded
   * Monitor on each between cycles (the live wake), and the listener's nudge is the backstop.
   * `files` are the paths as written; `entries` pair each with the heartbeat.d inputs that read
   * it (null: it names none), as `wakeEntries` normalises them. */
  wake: { files: string[]; entries: WakeEntry[] };
  /** How long after a full check a wake from a wake file may run a fast check; 0: never. */
  /** full_minutes: how long a full check lets a wake run a fast one; tell_after: how many checks in a
   * row an input must fail before the check says to tell the operator (A failed input). */
  check: { full_minutes: number; tell_after: number };
  /** Null when `sleep` is absent: the bot never sleeps. */
  sleep: Sleep | null;
  /** Null when `memory: false`: auto memory is off. Never Claude Code's default location. */
  memory: Memory | null;
  /** Always set; absent directories mean no routines of the bot's own. */
  routines: Routines;
  /** The recalls that put record rows back in front of the session; empty when none. */
  record: { recall: Recall[] };
  /** The branch the loop's own log is written to (specs/behaviors/log-branch.md). */
  log: LogSettings;
  /** The short tags the bot writes issue and pull request references with, tag to
   * `owner/repo`, in the order written; empty when unset. */
  references: { repos: Record<string, string> };
  /** `console.ask_check`: the Stop hook that refuses a question put to the operator only in the
   * terminal; null when unset (off). */
  console: { ask_check: AskCheck | null };
  /** `host.worktrees` (opsbot-host's block, which the core also reads): the treehouse root as
   * written, `~/` unexpanded; null when unset (the home directory). */
  worktrees: { root: string | null };
  /** `host.path_prepend` (opsbot-host's block, which the core also reads): directories put first
   * on every unit's PATH, as written, `~/` unexpanded; empty when unset. */
  unitPath: { prepend: string[] };
}

/** `log` in opsbot.json. `ledgers` and `state` map each name a bot declares to the fields a
 * record must carry; empty when none are declared. */
export interface LogSettings {
  branch: string;
  ledgers: Record<string, string[]>;
  state: Record<string, string[]>;
}

/** A ledger, state or channel name: one path segment of lower-case letters, digits, `-` and `_`. */
export const LOG_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
/** Fields the log sets on a ledger record itself; a declared field or a record may not use them. */
export const LEDGER_RESERVED = ["ledger", "hash"];

/** The kit's defaults (specs/architecture.md, Next wake; specs/skills/opsbot-core.md). */
export const DEFAULT_CADENCE: Cadence = {
  hot: 180,
  warm: 600,
  quiet_working: 600,
  quiet: 1800,
  night: 2700,
  cap: 2700,
  working_hours: { days: [1, 2, 3, 4, 5], start: "09:00", end: "17:00" },
  night_hours: { start: "22:00", end: "07:00" },
};

export const DEFAULT_LIVENESS: Liveness = {
  watchdog_minutes: 60,
  working_minutes: 180,
  nudge_minutes: 50,
  nudge_cooldown_minutes: 50,
  wake_cooldown_minutes: 10,
  interval_minutes: 10,
  limit_recheck_minutes: 15,
};

/** With `loop.schedule: "monitor"` the nudge's unset quiet limit and cooldown: one missed wake
 * (29 minutes at most) plus a margin, so a session whose monitor was not re-armed is noticed. */
export const MONITOR_NUDGE_MINUTES = 35;

const NAME_RE = /^[a-z][a-z0-9-]{0,31}$/;
const AGENT_RE = /^[a-z][a-z0-9_-]{0,31}$/;
const HM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const CADENCE_SECONDS = ["hot", "warm", "quiet_working", "quiet", "night", "cap"] as const;
const LIVENESS_KEYS = Object.keys(DEFAULT_LIVENESS) as Array<keyof Liveness>;
const ONE_HOUR = 3600;
/** A branch name git accepts and the loop can bind: segments of letters, digits, `.`, `_`, `-`. */
const LOG_BRANCH_RE = /^(?!-)(?!.*\.\.)(?!.*\/\/)(?!.*\.lock(?:\/|$))[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/;

type Json = Record<string, unknown>;

function isObj(v: unknown): v is Json {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function keysOf(o: Json): string[] {
  return Object.keys(o).filter((k) => k !== "//");
}

/** A `host.path_prepend` entry: absolute or under `~/`, nothing systemd's `Environment=` or a
 * PATH would read another way (`:`, whitespace, `%` specifiers, `$`, quotes, backslash). */
const PATH_ENTRY_RE = /^(?:\/|~\/)[^:\s%$"'\\]*$/;

/** Problems with `host.path_prepend`; empty when it is unset or valid. */
export function pathPrependProblems(host: unknown): string[] {
  if (!isObj(host) || host.path_prepend === undefined) return [];
  const v = host.path_prepend;
  if (!Array.isArray(v)) return ["host.path_prepend must be a list of directories (strings)"];
  return v
    .filter((d) => typeof d !== "string" || !PATH_ENTRY_RE.test(d))
    .map((d) => `host.path_prepend: ${JSON.stringify(d)} must be an absolute directory or one under ~/, with no ':', whitespace, '%', '$', quote or backslash`);
}

/** The usable entries of `host.path_prepend` as written (`~/` kept). */
export function pathPrependEntries(host: unknown): string[] {
  return pathPrepend(host);
}

function pathPrepend(host: unknown): string[] {
  if (!isObj(host) || !Array.isArray(host.path_prepend)) return [];
  return host.path_prepend.filter((d): d is string => typeof d === "string" && PATH_ENTRY_RE.test(d));
}

function worktreesRoot(host: unknown): string | null {
  if (!isObj(host) || !isObj(host.worktrees)) return null;
  const r = host.worktrees.root;
  return typeof r === "string" && r.trim() ? r : null;
}

/** Problems with a parsed settings object; empty when it is valid. */
export function validateSettings(raw: unknown): string[] {
  const problems: string[] = [];
  if (!isObj(raw)) return ["the file is not a JSON object"];

  const allow = (o: Json, where: string, allowed: string[]) => {
    for (const k of keysOf(o)) {
      if (!allowed.includes(k)) problems.push(`unknown key ${where}${k}`);
    }
  };
  const str = (o: Json, k: string, where: string, required: boolean, re?: RegExp, hint?: string) => {
    const v = o[k];
    if (v === undefined) {
      if (required) problems.push(`missing required key ${where}${k}`);
      return;
    }
    if (typeof v !== "string" || v === "") {
      problems.push(`${where}${k} must be a non-empty string`);
      return;
    }
    if (re && !re.test(v)) problems.push(`${where}${k} ${hint ?? `must match ${re}`} (got ${JSON.stringify(v)})`);
  };
  const posInt = (o: Json, k: string, where: string) => {
    const v = o[k];
    if (v === undefined) return;
    if (typeof v !== "number" || !Number.isInteger(v) || v <= 0) {
      problems.push(`${where}${k} must be a positive whole number`);
    }
  };
  const obj = (o: Json, k: string, where: string, required: boolean): Json | null => {
    const v = o[k];
    if (v === undefined) {
      if (required) problems.push(`missing required key ${where}${k}`);
      return null;
    }
    if (!isObj(v)) {
      problems.push(`${where}${k} must be an object`);
      return null;
    }
    return v;
  };

  allow(raw, "", [
    "name",
    "mark",
    "timezone",
    "rule_card",
    "gate_word",
    "display_name",
    "loop",
    "cadence",
    "lock_max_minutes",
    "liveness",
    "runtime",
    "streams",
    "repo_sync",
    "repo_sync_paths",
    "repo_sync_fast",
    "repo_sync_theirs_paths",
    "wake",
    "host",
    ...OLD_TOP_KEYS,
    "sleep",
    "memory",
    "routines",
    "check",
    "record",
    "log",
    "references",
    "console",
    "merge",
  ]);
  str(raw, "name", "", true, NAME_RE, "must be lowercase letters, digits and dashes, starting with a letter");
  str(raw, "mark", "", true);
  str(raw, "display_name", "", false, /^[^\n]+$/, "must be one line");
  str(raw, "timezone", "", false);
  if (typeof raw.timezone === "string" && raw.timezone && !isValidTimeZone(raw.timezone)) {
    problems.push(`timezone ${JSON.stringify(raw.timezone)} is not an IANA time zone`);
  }
  str(raw, "rule_card", "", false);
  str(raw, "gate_word", "", false, /^[A-Z]{3,}$/, "must be three or more capital letters");
  posInt(raw, "lock_max_minutes", "");
  // what only the log files needed is named with the command that removes it
  problems.push(...oldSettingProblems(raw));
  if (raw.repo_sync !== undefined && raw.repo_sync !== "pull" && raw.repo_sync !== "sync" && raw.repo_sync !== "push" && raw.repo_sync !== "never" && raw.repo_sync !== "pull-on-clean" && raw.repo_sync !== "never-pull") {
    problems.push(`repo_sync must be pull, sync, push or never (got ${JSON.stringify(raw.repo_sync)})`);
  }
  if (raw.repo_sync_paths !== undefined) {
    if (!Array.isArray(raw.repo_sync_paths)) problems.push("repo_sync_paths must be a list of repo-relative path prefixes");
    else raw.repo_sync_paths.forEach((p, i) => problems.push(...syncPathProblems(p, `repo_sync_paths[${i}]`)));
  }
  if (raw.repo_sync_fast !== undefined) {
    if (typeof raw.repo_sync_fast !== "boolean") problems.push("repo_sync_fast must be true or false");
    else if (raw.repo_sync_fast && raw.repo_sync === "never") problems.push("repo_sync_fast has nothing to run with repo_sync: never; remove it, or set repo_sync to pull, sync or push");
  }
  if (raw.repo_sync_theirs_paths !== undefined) {
    if (raw.repo_sync !== "sync") problems.push("repo_sync_theirs_paths needs repo_sync: sync, the only mode that rebases");
    if (!Array.isArray(raw.repo_sync_theirs_paths)) problems.push("repo_sync_theirs_paths must be a list of repo-relative path prefixes");
    else {
      raw.repo_sync_theirs_paths.forEach((p, i) => problems.push(...syncPathProblems(p, `repo_sync_theirs_paths[${i}]`)));
      // unset, the allowlist is derived from the sheets at HEAD: `settings validate` checks that one
      if (Array.isArray(raw.repo_sync_paths)) problems.push(...theirsPathProblems(raw.repo_sync_theirs_paths, raw.repo_sync_paths));
    }
  }

  const loop = obj(raw, "loop", "", false);
  if (loop) {
    allow(loop, "loop.", ["prompt", "prompt_suffix", "autocompact", "model", "permission_mode", "mode", "session_name", "schedule"]);
    if (loop.mode !== undefined && !LOOP_MODES.includes(loop.mode as LoopMode)) problems.push(`loop.mode must be one of ${LOOP_MODES.join(", ")}`);
    if (loop.schedule !== undefined && !LOOP_SCHEDULES.includes(loop.schedule as LoopSchedule)) problems.push(`loop.schedule must be one of ${LOOP_SCHEDULES.join(", ")}`);
    // unset, the kit builds the standard prompt (buildLoopPrompt)
    str(loop, "prompt", "loop.", false);
    str(loop, "prompt_suffix", "loop.", false, /^[^\n]+$/, "must be one line");
    str(loop, "session_name", "loop.", false, /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/, "must be one word of letters, digits, dots, colons, dashes or underscores");
    if (loop.schedule === "monitor" && typeof loop.prompt === "string" && loop.prompt.trimStart().startsWith("/")) {
      problems.push("loop.prompt must not start with a slash command when loop.schedule is monitor: every wake would re-read the command's body");
    }
    if (loop.model !== undefined && (typeof loop.model !== "string" || loop.model === "")) problems.push("loop.model must be a non-empty string (a Claude Code model name or alias)");
    const PM = ["auto", "default", "acceptEdits", "plan"];
    if (loop.permission_mode !== undefined && !PM.includes(loop.permission_mode as string)) problems.push(`loop.permission_mode must be one of ${PM.join(", ")}`);
    const ac = loop.autocompact;
    if (ac !== undefined && !(typeof ac === "string" && ac !== "") && !(typeof ac === "number" && ac > 0)) {
      problems.push("loop.autocompact must be a window such as \"750k\" or a number");
    }
  }

  const cadence = obj(raw, "cadence", "", false);
  if (cadence) {
    allow(cadence, "cadence.", [...CADENCE_SECONDS, "working_hours", "night_hours"]);
    for (const k of CADENCE_SECONDS) posInt(cadence, k, "cadence.");
    const cap = typeof cadence.cap === "number" ? cadence.cap : DEFAULT_CADENCE.cap;
    if (cap > ONE_HOUR) problems.push(`cadence.cap ${cap} is over 3600, the one-hour cache`);
    for (const k of CADENCE_SECONDS) {
      if (k === "cap") continue;
      const v = cadence[k];
      if (typeof v === "number" && v > cap) problems.push(`cadence.${k} ${v} is over the cap of ${cap}`);
    }
    const wh = obj(cadence, "working_hours", "cadence.", false);
    if (wh) {
      allow(wh, "cadence.working_hours.", ["days", "start", "end"]);
      if (wh.days !== undefined) {
        const d = wh.days;
        if (!Array.isArray(d) || !d.every((x) => Number.isInteger(x) && x >= 1 && x <= 7)) {
          problems.push("cadence.working_hours.days must be ISO weekday numbers, 1 (Monday) to 7 (Sunday)");
        }
      }
      str(wh, "start", "cadence.working_hours.", false, HM_RE, "must be HH:MM");
      str(wh, "end", "cadence.working_hours.", false, HM_RE, "must be HH:MM");
    }
    const nh = obj(cadence, "night_hours", "cadence.", false);
    if (nh) {
      allow(nh, "cadence.night_hours.", ["start", "end"]);
      str(nh, "start", "cadence.night_hours.", false, HM_RE, "must be HH:MM");
      str(nh, "end", "cadence.night_hours.", false, HM_RE, "must be HH:MM");
    }
  }

  const liveness = obj(raw, "liveness", "", false);
  if (liveness) {
    allow(liveness, "liveness.", LIVENESS_KEYS);
    for (const k of LIVENESS_KEYS) posInt(liveness, k, "liveness.");
    const iv = liveness.interval_minutes;
    if (typeof iv === "number" && iv > 60) problems.push("liveness.interval_minutes must be 60 or less");
    // unset, working_minutes follows a longer watchdog_minutes (withDefaults); set, it must not be shorter
    const wm = typeof liveness.watchdog_minutes === "number" ? liveness.watchdog_minutes : DEFAULT_LIVENESS.watchdog_minutes;
    const wk = liveness.working_minutes;
    if (typeof wk === "number" && wk < wm) problems.push(`liveness.working_minutes (${wk}) must be at least liveness.watchdog_minutes (${wm})`);
  }

  const runtime = obj(raw, "runtime", "", true);
  if (runtime) {
    allow(runtime, "runtime.", ["adapter", "agent"]);
    if (runtime.adapter !== undefined && runtime.adapter !== "herdr") {
      problems.push(`runtime.adapter must be herdr, the one adapter this version has (got ${JSON.stringify(runtime.adapter)})`);
    }
    str(runtime, "agent", "runtime.", true, AGENT_RE, "must be a runtime agent name ([a-z][a-z0-9_-]{0,31})");
  }

  const streams = obj(raw, "streams", "", false);
  if (streams) {
    for (const k of keysOf(streams)) {
      if (!isObj(streams[k])) problems.push(`streams.${k} must be an object`);
    }
    // the one stream key the core reads: the environment start and the units carry
    for (const e of STREAM_ENV) {
      const st = streams[e.stream];
      if (!isObj(st) || !(e.key in st)) continue;
      const v = (st as Json)[e.key];
      if (typeof v !== "string" || !/^(\/|~\/)/.test(v)) problems.push(`streams.${e.stream}.${e.key} must be an absolute path or one under ~/ (got ${JSON.stringify(v)})`);
    }
    // streams.discord is checked whole, by the validator the opsbot-discord bundle runs too
    if (isObj(streams.discord)) problems.push(...discordProblems(streams.discord));
    // streams.gmail.send is checked whole, by the validator opsbot-google mail-send runs too
    problems.push(...mailSendProblems(raw));
  }
  // `merge` is opsbot-github merge's scope, checked by the command's own code
  problems.push(...mergeSettingsProblems(raw.merge));
  // `host` belongs to opsbot-host (display, ports); it is checked there, not here, except
  // `host.worktrees`, which the core reads too (worktree get, start)
  const host = obj(raw, "host", "", false);
  if (host) problems.push(...hostWorktreesProblems(host), ...pathPrependProblems(host));
  const wake = obj(raw, "wake", "", false);
  if (wake) {
    allow(wake, "wake.", ["files"]);
    const files = wake.files;
    if (files !== undefined) {
      if (!Array.isArray(files)) problems.push("wake.files must be an array of file paths (strings) or {file, inputs} objects");
      else {
        for (const f of files) {
          const r = wakeEntry(f);
          if ("problem" in r) problems.push(r.problem);
        }
      }
    }
  }
  const check = obj(raw, "check", "", false);
  if (check) {
    allow(check, "check.", ["full_minutes", "tell_after"]);
    const ta = check.tell_after;
    if (ta !== undefined && (typeof ta !== "number" || !Number.isInteger(ta) || ta < 1)) {
      problems.push("check.tell_after must be a whole number of checks, 1 or more (1 tells the operator at the first failure)");
    }
    const fm = check.full_minutes;
    if (fm !== undefined && (typeof fm !== "number" || !Number.isInteger(fm) || fm < 0)) {
      problems.push("check.full_minutes must be a whole number of minutes, 0 or more (0 turns fast checks off)");
    }
  }
  if (raw.memory !== undefined && raw.memory !== false) {
    if (!isObj(raw.memory)) problems.push("memory must be an object ({dir, review_days}) or false");
    else {
      allow(raw.memory, "memory.", ["dir", "review_days"]);
      posInt(raw.memory, "review_days", "memory.");
      if (raw.memory.dir !== undefined) problems.push(...memoryDirProblems(raw.memory.dir));
    }
  }
  const routines = obj(raw, "routines", "", false);
  if (routines) {
    allow(routines, "routines.", ["dir", "runs_dir"]);
    if (routines.dir !== undefined) problems.push(...repoDirProblems(routines.dir, "routines.dir"));
  }
  if (raw.record !== undefined) problems.push(...recordProblems(raw.record));
  const log = obj(raw, "log", "", false);
  if (log) {
    allow(log, "log.", ["branch", "ledgers", "state"]);
    str(log, "branch", "log.", false, LOG_BRANCH_RE, `must be a branch name such as ${JSON.stringify("opsbot/log")}`);
    for (const k of ["ledgers", "state"] as const) {
      const v = log[k];
      if (v === undefined) continue;
      if (!isObj(v)) {
        problems.push(`log.${k} must be an object: each name with the list of fields a record must carry`);
        continue;
      }
      for (const [name, fields] of Object.entries(v)) {
        if (name === "//") continue;
        if (!LOG_NAME_RE.test(name)) problems.push(`log.${k} name ${JSON.stringify(name)} must be lower-case letters, digits, - and _ (64 at most)`);
        if (!Array.isArray(fields) || !fields.every((f) => typeof f === "string" && f !== "")) {
          problems.push(`log.${k}.${name} must be a list of field names`);
          continue;
        }
        if (new Set(fields).size !== fields.length) problems.push(`log.${k}.${name} names a field twice`);
        if (k === "ledgers") for (const f of fields) if (LEDGER_RESERVED.includes(f)) problems.push(`log.ledgers.${name}: ${f} is set by the log itself; name the field otherwise`);
      }
    }
  }
  if (raw.references !== undefined) problems.push(...referenceProblems(raw.references));
  if (raw.console !== undefined) problems.push(...consoleProblems(raw.console));
  const sleep = obj(raw, "sleep", "", false);
  if (sleep) {
    allow(sleep, "sleep.", ["after_minutes", "probe_minutes", "max_minutes", "compact"]);
    for (const k of ["after_minutes", "probe_minutes", "max_minutes"]) posInt(sleep, k, "sleep.");
    if (sleep.compact !== undefined && typeof sleep.compact !== "boolean") problems.push("sleep.compact must be true or false");
    // the compaction on the way down must land while the one-hour cache is warm
    if (typeof sleep.probe_minutes === "number" && sleep.probe_minutes > 60) problems.push("sleep.probe_minutes must be 60 or less");
    const loopSchedule = isObj(raw.loop) ? raw.loop.schedule : undefined;
    if (loopSchedule !== "monitor") {
      problems.push("sleep requires loop.schedule to be monitor: the prompt is then a plain message the sleep timer can type, and there is no self-paced loop to end");
    }
  }
  return problems;
}

/** A repository tag: capital letters and digits, starting with a letter (`OPS`, `WEB2`). */
export const REFERENCE_TAG = /^[A-Z][A-Z0-9]*$/;
/** A repository: `owner/repo`. */
export const REFERENCE_REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

/**
 * `references`: an object with only `repos`, an object of tag to `owner/repo`. A tag is capital
 * letters and digits starting with a letter; one repository has one tag
 * (specs/skills/opsbot-core.md, Issue and pull request references).
 */
export function referenceProblems(v: unknown): string[] {
  if (!isObj(v)) return ["references must be an object ({repos})"];
  const problems: string[] = [];
  for (const k of keysOf(v)) if (k !== "repos") problems.push(`unknown key references.${k}`);
  const repos = v.repos;
  if (repos === undefined) return problems;
  if (!isObj(repos)) return [...problems, 'references.repos must be an object of tag to repository ({"OPS": "owner/repo"})'];
  const byRepo = new Map<string, string>();
  for (const tag of keysOf(repos)) {
    const repo = repos[tag];
    if (!REFERENCE_TAG.test(tag)) problems.push(`references.repos tag ${JSON.stringify(tag)} must be capital letters and digits, starting with a letter`);
    if (typeof repo !== "string" || !REFERENCE_REPO.test(repo)) {
      problems.push(`references.repos.${tag} must be a repository as owner/repo (got ${JSON.stringify(repo)})`);
      continue;
    }
    const other = byRepo.get(repo.toLowerCase());
    if (other !== undefined) problems.push(`references.repos names ${repo} twice (${other} and ${tag}): one repository has one tag`);
    else byRepo.set(repo.toLowerCase(), tag);
  }
  return problems;
}

/** The valid tags of `references.repos`, in the order written; invalid ones are dropped. */
export function referenceRepos(v: unknown): Record<string, string> {
  if (!isObj(v) || !isObj(v.repos)) return {};
  const out: Record<string, string> = {};
  for (const tag of keysOf(v.repos)) {
    const repo = v.repos[tag];
    if (REFERENCE_TAG.test(tag) && typeof repo === "string" && REFERENCE_REPO.test(repo)) out[tag] = repo;
  }
  return out;
}

/**
 * `memory.dir`: a repo-relative directory inside the checkout. Refuses an absolute path, a `..`
 * segment, the repo itself, and anything under `.git/`, `.claude/` or `.scratch/`.
 */
function memoryDirProblems(v: unknown): string[] {
  return repoDirProblems(v, "memory.dir");
}

/** A repo-relative directory inside the checkout, committed: `memory.dir`, `routines.dir`. */
function repoDirProblems(v: unknown, key: string): string[] {
  if (typeof v !== "string" || !v.trim()) return [`${key} must be a non-empty repo-relative path`];
  const segs = v.split(/[\\/]+/).filter((x) => x !== "" && x !== ".");
  const q = JSON.stringify(v);
  if (v.startsWith("/") || v.startsWith("~") || /^[A-Za-z]:/.test(v)) return [`${key} ${q} must be relative to the repo, not absolute`];
  if (segs.includes("..")) return [`${key} ${q} must not contain a .. segment: it stays inside the repo`];
  if (segs.length === 0) return [`${key} ${q} names the repo itself, not a directory in it`];
  if ([".git", ".claude", ".scratch"].includes(segs[0]!)) return [`${key} ${q} is under ${segs[0]}/, which is never committed`];
  return [];
}

/**
 * A `repo_sync_paths` entry: a repo-relative prefix the bot's direct commits may change. Refuses
 * what `repoDirProblems` refuses, except that `.claude/` is allowed (`.claude/CLAUDE.md` and
 * `.claude/skills` are the bot's own); and refuses a prefix that is or holds a path a person
 * merges: `bin/`, `.github/`, `.claude/settings.json`, `.claude/settings.local.json` (all of
 * `.claude` holds them).
 */
function syncPathProblems(v: unknown, key: string): string[] {
  if (typeof v !== "string" || !v.trim()) return [`${key} must be a non-empty repo-relative path`];
  const segs = v.split(/[\\/]+/).filter((x) => x !== "" && x !== ".");
  const q = JSON.stringify(v);
  if (segs[0]?.toLowerCase() !== ".claude" || segs.includes("..")) {
    const p = repoDirProblems(v, key);
    if (p.length) return p;
  }
  const top = segs[0]!.toLowerCase();
  if (top === "bin" || top === ".github") return [`${key} ${q} is under ${segs[0]}/, which a person merges: the sync never pushes it`];
  if (top !== ".claude") return [];
  const rest = segs.slice(1).join("/").toLowerCase();
  if (rest === "") return [`${key} ${q} holds .claude/settings.json and .claude/settings.local.json, which a person merges: name .claude/CLAUDE.md or .claude/skills instead`];
  if (rest === "settings.json" || rest === "settings.local.json") return [`${key} ${q} is a settings file, which a person merges: the sync never pushes it`];
  return [];
}

/** Each `repo_sync_theirs_paths` entry that is not under one of the allowlist's prefixes. */
export function theirsPathProblems(theirs: unknown[], allowed: unknown[]): string[] {
  const list = allowed.map((a) => cleanDir(a, "")).filter((a) => a !== "");
  return theirs.flatMap((t, i) => {
    const p = cleanDir(t, "");
    if (p === "" || list.some((a) => p === a || p.startsWith(`${a}/`))) return [];
    return [`repo_sync_theirs_paths[${i}] ${JSON.stringify(t)} is not under repo_sync_paths (${list.join(", ") || "none"})`];
  });
}

/** A settings directory value made canonical: `/`-separated, no empty or `.` segments. */
function cleanDir(v: unknown, d: string): string {
  return typeof v === "string" ? v.split(/[\\/]+/).filter((x) => x !== "" && x !== ".").join("/") : d;
}

/** Fill defaults into a settings object that validated. */
export function withDefaults(raw: Json, root?: string): Settings {
  const loop = (raw.loop ?? {}) as Json;
  const displayName = typeof raw.display_name === "string" && raw.display_name.trim() ? raw.display_name.trim() : (raw.name as string);
  const promptSuffix = typeof loop.prompt_suffix === "string" && loop.prompt_suffix.trim() ? loop.prompt_suffix.trim() : null;
  const explicitPrompt = typeof loop.prompt === "string" && loop.prompt.trim() ? loop.prompt : null;
  const cad = (raw.cadence ?? {}) as Json;
  const wh = (cad.working_hours ?? {}) as Json;
  const nh = (cad.night_hours ?? {}) as Json;
  const lv = (raw.liveness ?? {}) as Json;
  const rt = (raw.runtime ?? {}) as Json;
  const pick = <T>(v: unknown, d: T): T => (v === undefined ? d : (v as T));
  const mode: LoopMode = LOOP_MODES.includes(loop.mode as LoopMode) ? (loop.mode as LoopMode) : "strategist";
  const wakeList = wakeEntries((raw.wake as Json | undefined)?.files);
  const cadence: Cadence = {
    hot: pick(cad.hot, DEFAULT_CADENCE.hot),
    warm: pick(cad.warm, DEFAULT_CADENCE.warm),
    quiet_working: pick(cad.quiet_working, DEFAULT_CADENCE.quiet_working),
    quiet: pick(cad.quiet, DEFAULT_CADENCE.quiet),
    night: pick(cad.night, DEFAULT_CADENCE.night),
    cap: pick(cad.cap, DEFAULT_CADENCE.cap),
    working_hours: {
      days: pick(wh.days, DEFAULT_CADENCE.working_hours.days),
      start: pick(wh.start, DEFAULT_CADENCE.working_hours.start),
      end: pick(wh.end, DEFAULT_CADENCE.working_hours.end),
    },
    night_hours: {
      start: pick(nh.start, DEFAULT_CADENCE.night_hours.start),
      end: pick(nh.end, DEFAULT_CADENCE.night_hours.end),
    },
  };
  // A dispatcher with a live wake (wake.files) is woken by its streams, so its timer between
  // arrivals only keeps the cache warm: the quiet delays default to the cap. Without wake files
  // the timer is still how it notices anything, and the table stands.
  if (mode === "dispatcher" && wakeList.length > 0) {
    if (cad.quiet_working === undefined) cadence.quiet_working = cadence.cap;
    if (cad.quiet === undefined) cadence.quiet = cadence.cap;
  }
  const schedule: LoopSchedule = loop.schedule === "monitor" ? "monitor" : "self";
  const liveness = Object.fromEntries(
    LIVENESS_KEYS.map((k) => [k, pick(lv[k], DEFAULT_LIVENESS[k])]),
  ) as unknown as Liveness;
  // An unset working limit is never shorter than the stop limit.
  if (lv.working_minutes === undefined) liveness.working_minutes = Math.max(liveness.working_minutes, liveness.watchdog_minutes);
  // A monitor schedule tightens the backstop's unset values; explicit values always win.
  if (schedule === "monitor") {
    if (lv.nudge_minutes === undefined) liveness.nudge_minutes = MONITOR_NUDGE_MINUTES;
    if (lv.nudge_cooldown_minutes === undefined) liveness.nudge_cooldown_minutes = MONITOR_NUDGE_MINUTES;
  }
  const streams = Object.fromEntries(
    Object.entries((raw.streams ?? {}) as Json).filter(([k]) => k !== "//"),
  ) as Record<string, Record<string, unknown>>;
  return {
    name: raw.name as string,
    display_name: displayName,
    mark: raw.mark as string,
    timezone: pick(raw.timezone, "UTC"),
    rule_card: pick(raw.rule_card, null),
    gate_word: pick(raw.gate_word, null),
    loop: {
      prompt: explicitPrompt ?? buildLoopPrompt({ name: raw.name as string, display_name: displayName, suffix: promptSuffix, schedule }, root),
      prompt_built: explicitPrompt === null,
      prompt_suffix: promptSuffix,
      autocompact: loop.autocompact === undefined ? MODE_AUTOCOMPACT[mode] : String(loop.autocompact),
      model: loop.model === undefined ? null : String(loop.model),
      permission_mode: loop.permission_mode === undefined ? "auto" : String(loop.permission_mode),
      mode,
      // the main session's name: set when it is created, and how it is found again
      session_name: typeof loop.session_name === "string" && loop.session_name ? loop.session_name : defaultSessionName(raw.name as string),
      schedule,
    },
    cadence,
    lock_max_minutes: pick(raw.lock_max_minutes, 60),
    liveness,
    runtime: { adapter: "herdr", agent: rt.agent as string },
    streams,
    repo_sync: raw.repo_sync === "never" ? "never" : raw.repo_sync === "sync" ? "sync" : raw.repo_sync === "push" ? "push" : "pull",
    repo_sync_paths: Array.isArray(raw.repo_sync_paths) ? raw.repo_sync_paths.map((p) => cleanDir(p, "")).filter((p) => p !== "") : null,
    repo_sync_fast: raw.repo_sync_fast === true,
    repo_sync_theirs_paths: Array.isArray(raw.repo_sync_theirs_paths) ? raw.repo_sync_theirs_paths.map((p) => cleanDir(p, "")).filter((p) => p !== "") : [],
    wake: { files: wakeList.map((e) => e.file), entries: wakeList },
    check: {
      full_minutes: isObj(raw.check) && typeof raw.check.full_minutes === "number" ? raw.check.full_minutes : DEFAULT_CHECK.full_minutes,
      tell_after: isObj(raw.check) && typeof raw.check.tell_after === "number" ? raw.check.tell_after : DEFAULT_CHECK.tell_after,
    },
    sleep: isObj(raw.sleep)
      ? {
          after_minutes: pick(raw.sleep.after_minutes, DEFAULT_SLEEP.after_minutes),
          probe_minutes: pick(raw.sleep.probe_minutes, DEFAULT_SLEEP.probe_minutes),
          max_minutes: pick(raw.sleep.max_minutes, DEFAULT_SLEEP.max_minutes),
          compact: pick(raw.sleep.compact, DEFAULT_SLEEP.compact),
        }
      : null,
    memory:
      raw.memory === false
        ? null
        : {
            dir: isObj(raw.memory) && typeof raw.memory.dir === "string" ? raw.memory.dir.split(/[\\/]+/).filter((x) => x !== "" && x !== ".").join("/") : DEFAULT_MEMORY.dir,
            review_days: isObj(raw.memory) && typeof raw.memory.review_days === "number" ? raw.memory.review_days : DEFAULT_MEMORY.review_days,
          },
    routines: {
      dir: cleanDir(isObj(raw.routines) ? raw.routines.dir : undefined, DEFAULT_ROUTINES.dir),
    },
    record: { recall: recallEntries(raw.record) },
    log: {
      branch: isObj(raw.log) && typeof raw.log.branch === "string" && raw.log.branch ? raw.log.branch : DEFAULT_LOG_BRANCH,
      ledgers: logNames(isObj(raw.log) ? raw.log.ledgers : undefined),
      state: logNames(isObj(raw.log) ? raw.log.state : undefined),
    },
    references: { repos: referenceRepos(raw.references) },
    console: { ask_check: askCheckOf(raw.console) },
    worktrees: { root: worktreesRoot(raw.host) },
    unitPath: { prepend: pathPrepend(raw.host) },
  };
}

function logNames(v: unknown): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  if (!isObj(v)) return out;
  for (const [name, fields] of Object.entries(v)) {
    if (name === "//" || !Array.isArray(fields)) continue;
    out[name] = fields.filter((f): f is string => typeof f === "string" && f !== "");
  }
  return out;
}

/** The main session's name when `loop.session_name` is unset: `bot:<name>`, so a bot's session
 * stands out among a person's own sessions in the picker and in peer lists. */
export function defaultSessionName(name: string): string {
  return `bot:${name}`;
}

/** Where `npx skills` installs the core in a bot's repo; the standard prompt names it. */
export const INSTALLED_CORE = ".agents/skills/opsbot-core/scripts/opsbot-core";

/** The core as the standard prompt names it: the running shim relative to the bot's repo when
 * it is inside it, else the path `npx skills` installs it at. Never absolute: the session's
 * working directory is the repo. */
export function promptCorePath(root?: string): string {
  if (root) {
    const shim = shimPath();
    const rel = relative(root, shim);
    if (rel && !rel.startsWith("..") && !isAbsolute(rel) && !/\.(ts|mjs)$/.test(rel)) return rel;
  }
  return INSTALLED_CORE;
}

/**
 * The kit's standard loop prompt, for a bot that sets no `loop.prompt`:
 * `<display name> cycle[ (<suffix>)]. Follow the opsbot-core skill: start with \`<core> cycle begin\`.`
 * With `schedule: "self"` it is `/loop `-prefixed (the self-paced loop); with `"monitor"` it is a
 * plain message (a monitor-scheduled prompt never starts with a slash command).
 */
export function buildLoopPrompt(o: { name: string; display_name?: string | null; suffix?: string | null; schedule: LoopSchedule }, root?: string): string {
  const who = o.display_name && o.display_name.trim() ? o.display_name.trim() : o.name;
  const body = `${who} cycle${o.suffix ? ` (${o.suffix})` : ""}. Follow the opsbot-core skill: start with \`${promptCorePath(root)} cycle begin\`.`;
  return o.schedule === "self" ? `/loop ${body}` : body;
}

/** The forms the loop prompt shows up in a session log: as typed, and without a leading `/loop `
 * (the self-paced loop's later turns carry the body). What compares or excludes the loop prompt
 * matches any of them. */
export function loopPromptForms(prompt: string): string[] {
  const p = prompt.trim();
  if (!p) return [];
  const body = p.replace(/^\/loop\s+/, "").trim();
  return body && body !== p ? [p, body] : [p];
}

export interface LoadedSettings {
  settings: Settings;
  /** The committed text, as read. */
  text: string;
}

export function parseSettingsText(text: string, where: string): { raw: Json | null; problems: string[] } {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    return { raw: null, problems: [`${where} is not JSON: ${(e as Error).message}`] };
  }
  const problems = validateSettings(raw);
  return { raw: isObj(raw) ? raw : null, problems };
}

/**
 * The settings as committed at HEAD, with defaults. Throws a CANNOT_RUN error
 * (exit 2 at the edge) when the file is not committed or does not validate.
 */
export function loadSettings(root: string): LoadedSettings {
  const text = showHead(root, SETTINGS_FILE);
  if (text === null) {
    throw new AxiError(`${SETTINGS_FILE} is not committed in this checkout`, "CANNOT_RUN", [
      existsSync(join(root, SETTINGS_FILE))
        ? `Commit ${SETTINGS_FILE}: what runs is what was reviewed`
        : `Run \`${cliInvocation()} init\` to write a minimal ${SETTINGS_FILE}, then commit it (or copy the skill's templates/opsbot.json, fill it in, and commit it)`,
    ]);
  }
  const { raw, problems } = parseSettingsText(text, `${SETTINGS_FILE} at HEAD`);
  if (!raw || problems.length) {
    throw new AxiError(`${SETTINGS_FILE} at HEAD is not valid: ${problems.join("; ")}`, "CANNOT_RUN", [
      "Fix it, commit it, and run `settings validate`",
    ]);
  }
  return { settings: withDefaults(raw, root), text };
}

/** Settings at HEAD, else the working tree, else null. Never throws (home, gate). */
export function trySettings(root: string): Settings | null {
  const tryText = (text: string | null) => {
    if (text === null) return null;
    const { raw, problems } = parseSettingsText(text, SETTINGS_FILE);
    return raw && problems.length === 0 ? withDefaults(raw, root) : null;
  };
  const head = tryText(showHead(root, SETTINGS_FILE));
  if (head) return head;
  const p = join(root, SETTINGS_FILE);
  return existsSync(p) ? tryText(readFileSync(p, "utf8")) : null;
}

/**
 * Stream settings that are environment for every process of the bot: `start` puts them in the
 * session's environment and `infra install` in every unit's. Today one: the bot's own slack-axi
 * store, for a bot whose Unix user also holds a person's slack-axi login.
 */
export const STREAM_ENV: Array<{ stream: string; key: string; env: string }> = [
  { stream: "slack", key: "config_dir", env: "SLACK_AXI_CONFIG_DIR" },
];

/** The environment STREAM_ENV gives for these settings, `~` expanded. */
export function streamEnvOf(s: { streams: Record<string, Record<string, unknown>> }, home = homedir()): Record<string, string> {
  const out: Record<string, string> = {};
  for (const e of STREAM_ENV) {
    const v = s.streams?.[e.stream]?.[e.key];
    if (typeof v === "string" && v) out[e.env] = v.startsWith("~/") ? join(home, v.slice(2)) : v;
  }
  return out;
}

/** `console.ask_check`, with its defaults filled. */
export interface AskCheck {
  /** The gitsheet that holds the asks (`.gitsheets/<sheet>.toml`). */
  sheet: string;
  /** The gitsheets filter clauses an open ask matches; default `status=open`. */
  open: string[];
  /** The field that holds an ask's id; default `id`. */
  id_field: string;
  /** A regular expression whose first matching capture group is an ask's id; null: the default
   * (`#190`, `ask 190`, `asks 190 and 191`, never `PR #7`). */
  id_pattern: string | null;
  /** The tells, regular expressions matched case-blind: the defaults, or the list given. */
  tells: string[];
  /** How the message names the operator; default "the operator". */
  operator: string;
}

const ASK_KEYS = ["sheet", "open", "id_field", "id_pattern", "tells", "operator"];

function regexProblem(v: unknown, where: string, needGroup = false): string | null {
  if (typeof v !== "string" || !v) return `${where} must be a regular expression as a string`;
  try {
    const r = new RegExp(v, "i");
    if (needGroup && new RegExp(`${r.source}|`).exec("")!.length < 2) return `${where} needs a capture group around the id`;
  } catch (e) {
    return `${where} is not a valid regular expression: ${(e as Error).message}`;
  }
  return null;
}

/** `console`: an object with only `ask_check`, which needs `sheet` (specs/skills/opsbot-core.md,
 * The console, and the record). */
export function consoleProblems(v: unknown): string[] {
  if (!isObj(v)) return ["console must be an object ({ask_check})"];
  const problems: string[] = [];
  for (const k of keysOf(v)) if (k !== "ask_check") problems.push(`unknown key console.${k}`);
  const a = v.ask_check;
  if (a === undefined) return problems;
  if (!isObj(a)) return [...problems, "console.ask_check must be an object ({sheet, ...})"];
  for (const k of keysOf(a)) if (!ASK_KEYS.includes(k)) problems.push(`unknown key console.ask_check.${k}`);
  if (typeof a.sheet !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(a.sheet)) problems.push("console.ask_check.sheet must name the gitsheet that holds the asks");
  if (a.open !== undefined && (typeof a.open !== "string" || !a.open.trim())) problems.push("console.ask_check.open must be a gitsheets filter such as \"status=open\"");
  if (a.id_field !== undefined && (typeof a.id_field !== "string" || !a.id_field)) problems.push("console.ask_check.id_field must be a field name");
  if (a.id_pattern !== undefined) {
    const p = regexProblem(a.id_pattern, "console.ask_check.id_pattern", true);
    if (p) problems.push(p);
  }
  if (a.tells !== undefined) {
    if (!Array.isArray(a.tells) || a.tells.length === 0) problems.push("console.ask_check.tells must be a list of regular expressions");
    else a.tells.forEach((t, i) => { const p = regexProblem(t, `console.ask_check.tells[${i}]`); if (p) problems.push(p); });
  }
  if (a.operator !== undefined && (typeof a.operator !== "string" || !a.operator.trim())) problems.push("console.ask_check.operator must be a name");
  return problems;
}

/** The ask check as configured, or null when it is off (unset, or unusable: validate says why). */
export function askCheckOf(v: unknown): AskCheck | null {
  if (!isObj(v) || !isObj(v.ask_check) || consoleProblems(v).length) return null;
  const a = v.ask_check;
  return {
    sheet: a.sheet as string,
    open: typeof a.open === "string" ? a.open.trim().split(/\s+/) : ["status=open"],
    id_field: typeof a.id_field === "string" ? a.id_field : "id",
    id_pattern: typeof a.id_pattern === "string" ? a.id_pattern : null,
    tells: Array.isArray(a.tells) ? (a.tells as string[]) : DEFAULT_TELLS,
    operator: typeof a.operator === "string" ? a.operator.trim() : "the operator",
  };
}
