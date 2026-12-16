/**
 * The guard a bot cannot move: the places a person merges, the kit's own code, and the merge
 * command's scope. One module, imported by the repo sync (opsbot-core) and by
 * `opsbot-github merge`, so the direct-commit path and the merge path can never disagree.
 * Pure functions; no I/O.
 *
 * specs/permissions.md, specs/skills/opsbot-github.md#the-merge-command-opsbot-github-merge,
 * specs/skills/opsbot-core.md#the-checkout-and-its-remote
 */

/** The kit's repository: the only source a kit update may name. */
export const KIT_REPO = "JarvusInnovations/opsbots";
/** A kit release tag. */
export const RELEASE_TAG_RE = /^v\d+\.\d+\.\d+$/;

// ------------------------------------------------------------------ the guarded places

export const GUARDED_PATHS = "bin/, .github/, .claude/settings.json and .claude/settings.local.json";

/**
 * True for a path a person merges: anything under `bin/` or `.github/`, and a file named
 * `.claude/settings.json` or `.claude/settings.local.json` at any depth. Case is ignored.
 */
export function isGuardedPath(p: string): boolean {
  const l = p.toLowerCase();
  return l.startsWith("bin/") || l.startsWith(".github/") || /(^|\/)\.claude\/settings(\.local)?\.json$/.test(l);
}

// ------------------------------------------------------------------ the kit's own code

export const LOCK_FILE = "skills-lock.json";
const KIT_SCRIPTS_RE = /^\.agents\/skills\/(opsbot-[^/]+)\/scripts\//i;

/** The kit skill whose scripts a path is under (the folder name as written), else null. */
export function kitSkillOfPath(p: string): string | null {
  const m = KIT_SCRIPTS_RE.exec(p);
  return m ? m[1]! : null;
}

/** True for the kit's installed code: a path under `.agents/skills/opsbot-*\/scripts/`, or the lock file. */
export function isKitCodePath(p: string): boolean {
  return kitSkillOfPath(p) !== null || p.toLowerCase() === LOCK_FILE;
}

/** A lock entry the kit owns: its name starts with `opsbot-`. */
export function isKitSkillName(name: string): boolean {
  return name.toLowerCase().startsWith("opsbot-");
}

export interface LockEntry {
  source?: unknown;
  sourceType?: unknown;
  ref?: unknown;
  commit?: unknown;
  skillPath?: unknown;
  computedHash?: unknown;
  [k: string]: unknown;
}
export interface Lock {
  skills: Record<string, LockEntry>;
}

/** `skills-lock.json` parsed; null when the text is null (no file); throws when it cannot be read. */
export function parseLock(text: string | null): Lock | null {
  if (text === null) return null;
  const v = JSON.parse(text) as unknown;
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error("skills-lock.json is not an object");
  const skills = (v as { skills?: unknown }).skills ?? {};
  if (!skills || typeof skills !== "object" || Array.isArray(skills)) throw new Error("skills-lock.json's skills is not an object");
  for (const [k, e] of Object.entries(skills)) {
    if (!e || typeof e !== "object" || Array.isArray(e)) throw new Error(`skills-lock.json's entry ${k} is not an object`);
  }
  return { skills: skills as Record<string, LockEntry> };
}

/** The kit entries (`opsbot-*`) added, changed or removed between two locks, sorted. */
export function kitEntriesChanged(before: Lock | null, after: Lock | null): string[] {
  const a = before?.skills ?? {};
  const b = after?.skills ?? {};
  const names = new Set([...Object.keys(a), ...Object.keys(b)].filter(isKitSkillName));
  return [...names].filter((n) => canonicalJson(a[n]) !== canonicalJson(b[n])).sort();
}

/**
 * What is wrong with a lock entry for kit skill `name` as a release install; empty when it
 * names the kit's repository at a release tag. The tag's commit and the files are checked
 * against GitHub by the caller.
 */
export function kitEntryProblems(name: string, e: LockEntry | undefined): string[] {
  if (!e) return [`skills-lock.json has no ${name} entry`];
  const out: string[] = [];
  if (typeof e.source !== "string" || e.source.toLowerCase() !== KIT_REPO.toLowerCase()) out.push(`${name}'s source is ${JSON.stringify(e.source ?? null)}, not ${KIT_REPO}`);
  if (e.sourceType !== "github") out.push(`${name}'s sourceType is ${JSON.stringify(e.sourceType ?? null)}, not github`);
  if (e.skillPath !== `skills/${name}/SKILL.md`) out.push(`${name}'s skillPath is ${JSON.stringify(e.skillPath ?? null)}, not skills/${name}/SKILL.md`);
  if (typeof e.ref !== "string" || !RELEASE_TAG_RE.test(e.ref)) out.push(`${name}'s ref is ${JSON.stringify(e.ref ?? null)}, not a release tag (vX.Y.Z)`);
  if (e.commit !== undefined && !(typeof e.commit === "string" && /^[0-9a-f]{40}$/.test(e.commit))) out.push(`${name}'s commit is not a full commit SHA`);
  return out;
}

// ------------------------------------------------------------------ the merge command's scope

/** JSON with object keys sorted, so equal values print the same. `undefined` prints "undefined". */
export function canonicalJson(v: unknown): string {
  if (v === undefined) return "undefined";
  if (v === null || typeof v !== "object") return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(",")}}`;
}

export const SETTINGS_FILE_NAME = "opsbot.json";
export const MERGE_KEY = "merge";

/** The `merge` object of an `opsbot.json` text in canonical form; null when the text cannot be read as an object. No file is `undefined`. */
export function mergeScopeOf(text: string | null): string | null {
  if (text === null) return "undefined";
  try {
    const v = JSON.parse(text) as unknown;
    if (!v || typeof v !== "object" || Array.isArray(v)) return null;
    return canonicalJson((v as Record<string, unknown>)[MERGE_KEY]);
  } catch {
    return null;
  }
}

/** True when the `merge` object differs between two `opsbot.json` texts (null: no file), or either cannot be read. */
export function mergeScopeChanged(before: string | null, after: string | null): boolean {
  const a = mergeScopeOf(before);
  const b = mergeScopeOf(after);
  return a === null || b === null || a !== b;
}

/** Where `opsbot-google mail-send`'s scope sits in opsbot.json: whom the bot may mail, from which mailbox. */
export const SEND_SCOPE_KEY = "streams.gmail.send";

/** `streams.gmail.send` of an `opsbot.json` text in canonical form; null when the text cannot be read as an object. */
export function sendScopeOf(text: string | null): string | null {
  if (text === null) return "undefined";
  try {
    let v = JSON.parse(text) as unknown;
    if (!v || typeof v !== "object" || Array.isArray(v)) return null;
    for (const k of SEND_SCOPE_KEY.split(".")) v = v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>)[k] : undefined;
    return canonicalJson(v);
  } catch {
    return null;
  }
}

/** True when `streams.gmail.send` differs between two `opsbot.json` texts (null: no file), or either cannot be read. */
export function sendScopeChanged(before: string | null, after: string | null): boolean {
  const a = sendScopeOf(before);
  const b = sendScopeOf(after);
  return a === null || b === null || a !== b;
}

export interface MergeSettings {
  repos: string[];
  authors: string[];
  ignore_checks: string[];
  /** Repository (`owner/repo`, or `*` for the default) → check names that must be present and succeed. */
  required_checks: Record<string, string[]>;
}

const REPO_RE = /^[\w.-]+\/[\w.-]+$/;
const LOGIN_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})(\[bot\])?$/;
const MERGE_KEYS = ["repos", "authors", "ignore_checks", "required_checks"] as const;

/** Problems with `merge` in opsbot.json, one string each; empty when sane or absent. */
export function mergeSettingsProblems(v: unknown): string[] {
  if (v === undefined) return [];
  if (!v || typeof v !== "object" || Array.isArray(v)) return ["merge must be an object"];
  const o = v as Record<string, unknown>;
  const out: string[] = [];
  for (const k of Object.keys(o)) if (k !== "//" && !(MERGE_KEYS as readonly string[]).includes(k)) out.push(`merge.${k} is not a setting: merge takes repos, authors, ignore_checks and required_checks`);
  const list = (k: string, re: RegExp | null, what: string) => {
    const x = o[k];
    if (x === undefined) return;
    if (!Array.isArray(x) || !x.every((s) => typeof s === "string" && s.trim() !== "" && (!re || re.test(s)))) out.push(`merge.${k} must be ${what}`);
  };
  list("repos", REPO_RE, "a list of owner/repo");
  list("authors", LOGIN_RE, "a list of GitHub logins");
  list("ignore_checks", null, "a list of check names");
  const rc = o.required_checks;
  if (rc !== undefined) {
    if (!rc || typeof rc !== "object" || Array.isArray(rc)) out.push(`merge.required_checks must be an object from owner/repo or "*" to a list of check names`);
    else {
      const ignored = new Set(Array.isArray(o.ignore_checks) ? o.ignore_checks : []);
      for (const [k, names] of Object.entries(rc as Record<string, unknown>)) {
        if (k === "//") continue;
        if (k !== "*" && !REPO_RE.test(k)) out.push(`merge.required_checks key ${JSON.stringify(k.slice(0, 60))} is neither owner/repo nor "*"`);
        if (!Array.isArray(names) || !names.every((s) => typeof s === "string" && s.trim() !== "")) {
          out.push(`merge.required_checks[${JSON.stringify(k.slice(0, 60))}] must be a list of check names`);
          continue;
        }
        const both = names.filter((n) => ignored.has(n));
        if (both.length) out.push(`merge.required_checks[${JSON.stringify(k.slice(0, 60))}] names ${both.join(", ")}, which merge.ignore_checks ignores: a check cannot be both`);
      }
    }
  }
  return out;
}

/** `merge` with defaults; call after `mergeSettingsProblems` found none. */
export function mergeSettings(v: unknown): MergeSettings {
  const o = (v && typeof v === "object" && !Array.isArray(v) ? v : {}) as Record<string, unknown>;
  const arr = (k: string) => (Array.isArray(o[k]) ? (o[k] as string[]) : []);
  const rc = o.required_checks && typeof o.required_checks === "object" && !Array.isArray(o.required_checks) ? (o.required_checks as Record<string, unknown>) : {};
  const required_checks: Record<string, string[]> = {};
  for (const [k, v] of Object.entries(rc)) if (k !== "//" && Array.isArray(v)) required_checks[k] = v as string[];
  return { repos: arr("repos"), authors: arr("authors"), ignore_checks: arr("ignore_checks"), required_checks };
}

/** The check names `merge.required_checks` requires in `repo`: its own key (any case) replaces `*`. */
export function requiredChecksFor(ms: MergeSettings, repo: string): string[] {
  const own = Object.keys(ms.required_checks).find((k) => k !== "*" && k.toLowerCase() === repo.toLowerCase());
  return [...new Set(own !== undefined ? ms.required_checks[own]! : (ms.required_checks["*"] ?? []))];
}

/**
 * The required checks a rollup does not satisfy, as "<name> missing", "<name> pending" or
 * "<name> <state>"; empty when every one is reported and succeeded. A name matches a check run's
 * `name` or a status's `context` exactly, case included. A run succeeds only with conclusion
 * `SUCCESS` (a skipped job ran nothing); a status only with state `SUCCESS`. A name reported more
 * than once must succeed every time.
 */
export function requiredCheckProblems(rollup: unknown[], required: string[]): string[] {
  const seen = new Map<string, string[]>();
  for (const c of rollup) {
    if (!c || typeof c !== "object") continue;
    const o = c as Record<string, unknown>;
    let name: unknown, verdict: string;
    if (o.__typename === "StatusContext") {
      name = o.context;
      verdict = o.state === "SUCCESS" ? "ok" : ["PENDING", "EXPECTED"].includes(String(o.state)) ? "pending" : String(o.state ?? "no state");
    } else {
      name = o.name;
      verdict = o.status !== "COMPLETED" ? "pending" : o.conclusion === "SUCCESS" ? "ok" : String(o.conclusion ?? "no conclusion");
    }
    if (typeof name !== "string") continue;
    seen.set(name, [...(seen.get(name) ?? []), verdict]);
  }
  const out: string[] = [];
  for (const r of required) {
    const v = seen.get(r);
    if (!v) out.push(`${r} missing`);
    else {
      const bad = v.find((x) => x !== "ok");
      if (bad) out.push(`${r} ${bad.toLowerCase()}`);
    }
  }
  return out;
}
