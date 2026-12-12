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

export interface MergeSettings {
  repos: string[];
  authors: string[];
  ignore_checks: string[];
}

const REPO_RE = /^[\w.-]+\/[\w.-]+$/;
const LOGIN_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})(\[bot\])?$/;
const MERGE_KEYS = ["repos", "authors", "ignore_checks"] as const;

/** Problems with `merge` in opsbot.json, one string each; empty when sane or absent. */
export function mergeSettingsProblems(v: unknown): string[] {
  if (v === undefined) return [];
  if (!v || typeof v !== "object" || Array.isArray(v)) return ["merge must be an object"];
  const o = v as Record<string, unknown>;
  const out: string[] = [];
  for (const k of Object.keys(o)) if (k !== "//" && !(MERGE_KEYS as readonly string[]).includes(k)) out.push(`merge.${k} is not a setting: merge takes repos, authors and ignore_checks`);
  const list = (k: string, re: RegExp | null, what: string) => {
    const x = o[k];
    if (x === undefined) return;
    if (!Array.isArray(x) || !x.every((s) => typeof s === "string" && s.trim() !== "" && (!re || re.test(s)))) out.push(`merge.${k} must be ${what}`);
  };
  list("repos", REPO_RE, "a list of owner/repo");
  list("authors", LOGIN_RE, "a list of GitHub logins");
  list("ignore_checks", null, "a list of check names");
  return out;
}

/** `merge` with defaults; call after `mergeSettingsProblems` found none. */
export function mergeSettings(v: unknown): MergeSettings {
  const o = (v && typeof v === "object" && !Array.isArray(v) ? v : {}) as Record<string, unknown>;
  const arr = (k: string) => (Array.isArray(o[k]) ? (o[k] as string[]) : []);
  return { repos: arr("repos"), authors: arr("authors"), ignore_checks: arr("ignore_checks") };
}
