/**
 * `opsbot-github merge <pr> [--repo <owner/name>] [--head <sha>] [--dry-run]`: merge one of the
 * bot's own pull requests, a real merge commit pinned to the reviewed head, or refuse.
 *
 * specs/skills/opsbot-github.md#the-merge-command-opsbot-github-merge. The guard itself is
 * src/shared/guard.ts, the module the repo sync imports too.
 *
 * Exit 0 merged (or would merge) · 1 a tool or GitHub failed · 2 refused or bad usage · 3 this
 * install failed its own verification.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { encode } from "@toon-format/toon";
import {
  GUARDED_PATHS,
  isGuardedPath,
  isKitCodePath,
  KIT_REPO,
  kitEntriesChanged,
  kitEntryProblems,
  kitSkillOfPath,
  LOCK_FILE,
  type Lock,
  mergeScopeChanged,
  SEND_SCOPE_KEY,
  sendScopeChanged,
  mergeSettings,
  mergeSettingsProblems,
  parseLock,
  requiredChecksFor,
  requiredCheckProblems,
  SETTINGS_FILE_NAME,
} from "../shared/guard.js";
import { lockHashMatch } from "./lockhash.js";
import { installedCmd } from "../shared/kit-paths.js";

export const SKILL_NAME = "opsbot-github";
const SHA_RE = /^[0-9a-f]{40}$/;
const REPO_RE = /^[\w.-]+\/[\w.-]+$/;
const HOOK_TIMEOUT_MS = 60_000;
// Every command line this prints names the kit's commands relative to the checkout's root, the
// form the allow rules match (`Bash(.agents/skills/opsbot-github/scripts/opsbot-github merge *)`),
// never the real path: the self-check refuses any copy that is not
// <checkout>/.agents/skills/opsbot-github, so this form is always right where it runs
// (specs/architecture.md, The composition).
export const GH_CMD = installedCmd("opsbot-github");
const CORE_CMD = installedCmd("opsbot-core");
const USAGE = `${GH_CMD} merge <pr> [--repo <owner/name>] [--head <sha>] [--dry-run]`;

// ------------------------------------------------------------------ failures

/** Exit 1: a tool or GitHub failed. */
class ToolError extends Error {}
/** Exit 2: bad usage, or refused before the checks could run. */
class Refused extends Error {
  constructor(message: string, readonly help: string[] = [], readonly code = "REFUSED") {
    super(message);
  }
}
const usage = (message: string, help: string[] = [USAGE]) => new Refused(message, help, "USAGE");
/** Exit 3: this install failed its own verification. */
class SelfCheck extends Error {
  constructor(message: string, readonly help: string[] = []) {
    super(message);
  }
}

// ------------------------------------------------------------------ tools, with a narrow environment

const KEEP_ENV = ["HOME", "PATH", "USER", "LANG", "LC_ALL", "TMPDIR", "XDG_CONFIG_HOME", "GH_CONFIG_DIR", "GH_TOKEN", "GITHUB_TOKEN"];
function toolEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const k of KEEP_ENV) if (process.env[k] !== undefined) env[k] = process.env[k];
  env.GH_PROMPT_DISABLED = "1";
  env.GH_NO_UPDATE_NOTIFIER = "1";
  env.GIT_TERMINAL_PROMPT = "0";
  return env;
}

interface Out {
  code: number;
  stdout: string;
  stderr: string;
}
function run(cmd: string, args: string[], opts: { cwd?: string; input?: string; timeoutMs?: number } = {}): Out {
  const r = spawnSync(cmd, args, { cwd: opts.cwd ?? "/", env: toolEnv(), input: opts.input, encoding: "utf8", timeout: opts.timeoutMs ?? 120_000, maxBuffer: 256 * 1024 * 1024 });
  if (r.error) return { code: 127, stdout: "", stderr: `${cmd}: ${(r.error as NodeJS.ErrnoException).code ?? r.error.message}` };
  return { code: r.status ?? 1, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}
const firstLine = (s: string) => (s.split("\n").find((l) => l.trim()) ?? "").trim().slice(0, 200);

function git(root: string, args: string[]): Out {
  return run("git", ["-c", "core.fsmonitor=false", "-C", root, ...args]);
}

function gh(args: string[]): Out {
  return run("gh", args);
}
function ghJson(args: string[], what: string): unknown {
  const r = gh(args);
  if (r.code !== 0) throw new ToolError(`could not read ${what}: ${firstLine(r.stderr) || `gh exit ${r.code}`}`);
  try {
    return JSON.parse(r.stdout);
  } catch {
    throw new ToolError(`could not read ${what}: GitHub's answer is not JSON`);
  }
}
/** Concatenated JSON values (gh api --paginate), parsed one by one. */
function jsonStream(text: string): unknown[] {
  const out: unknown[] = [];
  let depth = 0, start = -1, inStr = false, esc = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (inStr) {
      if (esc) esc = false;
      else if (c === "\\") esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === "[" || c === "{") {
      if (depth === 0) start = i;
      depth++;
    } else if (c === "]" || c === "}") {
      depth--;
      if (depth === 0) out.push(JSON.parse(text.slice(start, i + 1)));
    }
  }
  if (depth !== 0 || inStr) throw new Error("truncated JSON");
  return out;
}

/** A file's text at a ref through the contents API; null when the ref has no such file. */
function fileAt(repo: string, path: string, ref: string): string | null {
  const r = gh(["api", `repos/${repo}/contents/${path}?ref=${ref}`]);
  if (r.code !== 0) {
    if (/\b404\b|Not Found/i.test(r.stderr)) return null;
    throw new ToolError(`could not read ${path} at ${ref.slice(0, 12)} in ${repo}: ${firstLine(r.stderr) || `gh exit ${r.code}`}`);
  }
  let v: { content?: unknown; encoding?: unknown; type?: unknown };
  try {
    v = JSON.parse(r.stdout);
  } catch {
    throw new ToolError(`could not read ${path} at ${ref.slice(0, 12)} in ${repo}: GitHub's answer is not JSON`);
  }
  if (v.type !== undefined && v.type !== "file") throw new ToolError(`${path} at ${ref.slice(0, 12)} in ${repo} is not a file`);
  if (v.encoding !== "base64" || typeof v.content !== "string") throw new ToolError(`${path} at ${ref.slice(0, 12)} in ${repo} is too large to read through the contents API`);
  return Buffer.from(v.content, "base64").toString("utf8");
}

interface TreeEntry {
  path: string;
  mode: string;
  type: string;
  sha: string;
}
const trees = new Map<string, { truncated: boolean; tree: TreeEntry[] }>();
function treeAt(repo: string, ref: string): { truncated: boolean; tree: TreeEntry[] } {
  const k = `${repo}@${ref}`;
  const c = trees.get(k);
  if (c) return c;
  const v = ghJson(["api", `repos/${repo}/git/trees/${ref}?recursive=1`], `the tree of ${repo} at ${ref}`) as { truncated?: unknown; tree?: unknown };
  if (!Array.isArray(v.tree)) throw new ToolError(`could not read the tree of ${repo} at ${ref}`);
  const t = { truncated: v.truncated !== false, tree: v.tree as TreeEntry[] };
  trees.set(k, t);
  return t;
}
/** The blobs under `prefix` in a tree, as relative path → "<link|file>:<blob id>". */
function blobsUnder(tree: TreeEntry[], prefix: string): Map<string, string> {
  const m = new Map<string, string>();
  for (const e of tree) if (e.type === "blob" && e.path.startsWith(prefix)) m.set(e.path.slice(prefix.length), `${e.mode === "120000" ? "link" : "file"}:${e.sha}`);
  return m;
}
function sameBlobs(a: Map<string, string>, b: Map<string, string>): string | null {
  for (const [p, v] of a) {
    if (!b.has(p)) return `${p} is not in the release`;
    if (b.get(p) !== v) return `${p} differs from the release`;
  }
  for (const p of b.keys()) if (!a.has(p)) return `${p} is missing`;
  return null;
}
const tagCommits = new Map<string, string>();
function tagCommit(tag: string): string {
  const c = tagCommits.get(tag);
  if (c) return c;
  const v = ghJson(["api", `repos/${KIT_REPO}/commits/${tag}`], `${KIT_REPO} at ${tag}`) as { sha?: unknown };
  if (typeof v.sha !== "string" || !SHA_RE.test(v.sha)) throw new ToolError(`could not read the commit of ${KIT_REPO} ${tag}`);
  tagCommits.set(tag, v.sha);
  return v.sha;
}

// ------------------------------------------------------------------ the install verifies itself

export interface Self {
  root: string;
  selfRepo: string;
  defaultBranch: string;
  release: string;
  lockHash: string;
}

/** The repository `origin` names, as owner/name; null when it is not a GitHub URL. */
export function repoOfUrl(url: string): string | null {
  const m = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(url.trim());
  return m ? m[1]! : null;
}

function verifySelf(skillDir: string): Self {
  const fix = [`npx skills add ${KIT_REPO}#<release tag> -s ${SKILL_NAME} -y, commit it, and merge it to the default branch`];
  const top = git(skillDir, ["rev-parse", "--show-toplevel"]);
  if (top.code !== 0) throw new SelfCheck(`${skillDir} is not in a git checkout: the merge command runs only as a bot's installed skill`, fix);
  const root = realpathSync(top.stdout.trim());
  const want = join(root, ".agents", "skills", SKILL_NAME);
  if (!existsSync(want) || realpathSync(want) !== skillDir) throw new SelfCheck(`this copy is ${skillDir}, not <checkout>/.agents/skills/${SKILL_NAME}: the merge command runs only as a bot's installed skill`, fix);

  // the lock names a release of the kit
  let lock: Lock | null;
  try {
    lock = parseLock(existsSync(join(root, LOCK_FILE)) ? readFileSync(join(root, LOCK_FILE), "utf8") : null);
  } catch (e) {
    throw new SelfCheck(`${LOCK_FILE} cannot be read: ${(e as Error).message}`, fix);
  }
  const entry = lock?.skills[SKILL_NAME];
  const problems = kitEntryProblems(SKILL_NAME, entry);
  if (problems.length) throw new SelfCheck(`this install is not a release of the kit: ${problems.join("; ")}`, fix);
  const release = entry!.ref as string;

  // identical to origin's default branch
  const url = git(root, ["config", "--get", "remote.origin.url"]).stdout.trim();
  const selfRepo = repoOfUrl(url);
  if (!selfRepo) throw new SelfCheck(`cannot tell the bot's repository from origin (${url || "no origin"}): origin must be a GitHub URL`);
  const sym = git(root, ["ls-remote", "--symref", "origin", "HEAD"]);
  const m = /^ref: refs\/heads\/(\S+)\s+HEAD$/m.exec(sym.stdout);
  if (sym.code !== 0 || !m) throw new ToolError(`could not read origin's default branch: ${firstLine(sym.stderr) || "no HEAD"}`);
  const def = m[1]!;
  const f = git(root, ["fetch", "-q", "--no-tags", "origin", `+refs/heads/${def}:refs/remotes/origin/${def}`]);
  if (f.code !== 0) throw new ToolError(`could not fetch origin's ${def}: ${firstLine(f.stderr)}`);
  const paths = [relative(root, want), LOCK_FILE];
  const d = git(root, ["diff", "--quiet", `refs/remotes/origin/${def}`, "--", ...paths]);
  if (d.code !== 0) throw new SelfCheck(`the installed ${SKILL_NAME} or ${LOCK_FILE} differs from origin's ${def}: the merge command runs only as merged there`, [`git diff origin/${def} -- ${paths.join(" ")}`, "a change to the kit's code lands by pull request, as a kit release"]);
  const u = git(root, ["ls-files", "--others", "-z", "--", ...paths]);
  const untracked = u.stdout.split("\0").filter(Boolean);
  if (u.code !== 0 || untracked.length) throw new SelfCheck(`files not on origin's ${def} are in the installed skill: ${untracked.slice(0, 3).join(", ") || "unknown"}`);

  // the same bytes as the release
  const local = new Map<string, string>();
  const walk = (dir: string, prefix: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, e.name);
      if (e.isDirectory()) walk(full, `${prefix}${e.name}/`);
      else {
        const h = e.isSymbolicLink() ? null : git(root, ["hash-object", "--no-filters", "--", full]);
        if (!h || h.code !== 0) throw new SelfCheck(`cannot hash ${prefix}${e.name} in the installed scripts`);
        local.set(`${prefix}${e.name}`, `file:${h.stdout.trim()}`);
      }
    }
  };
  walk(join(want, "scripts"), "");
  const tree = treeAt(KIT_REPO, release);
  if (tree.truncated) throw new ToolError(`the tree of ${KIT_REPO} at ${release} is too large to read whole`);
  const diff = sameBlobs(local, blobsUnder(tree.tree, `skills/${SKILL_NAME}/scripts/`));
  if (diff) throw new SelfCheck(`the installed scripts are not ${KIT_REPO} ${release}: ${diff}`, fix);
  if (typeof entry!.commit === "string" && tagCommit(release) !== entry!.commit) throw new SelfCheck(`${LOCK_FILE} records commit ${(entry!.commit as string).slice(0, 12)} for ${release}, which names ${tagCommit(release).slice(0, 12)}`, fix);

  const how = lockHashMatch(want, entry!.computedHash);
  return { root, selfRepo, defaultBranch: def, release, lockHash: how ? `matches (${how} framing)` : "not recomputed (unknown framing or no hash)" };
}

// ------------------------------------------------------------------ arguments

interface Args {
  pr: string;
  repo: string | null;
  head: string | null;
  dry: boolean;
}
function parse(argv: string[]): Args | "help" {
  const a: Args = { pr: "", repo: null, head: null, dry: false };
  const pos: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const x = argv[i]!;
    if (x === "--help" || x === "-h") return "help";
    if (x === "--dry-run") a.dry = true;
    else if (x === "--repo" || x === "--head") {
      const v = argv[++i];
      if (v === undefined || v.startsWith("--")) throw usage(`${x} needs a value`);
      if (x === "--repo") a.repo = v;
      else a.head = v;
    } else if (x.startsWith("-")) throw usage(`unknown flag ${x.slice(0, 40)}`, ["valid flags: --repo, --head, --dry-run", USAGE]);
    else pos.push(x);
  }
  if (pos.length !== 1) throw usage(pos.length ? `one pull request at a time (got ${pos.length})` : "which pull request?");
  a.pr = pos[0]!;
  if (a.repo !== null && !REPO_RE.test(a.repo)) throw usage(`--repo is owner/name, not ${a.repo.slice(0, 60)}`);
  if (a.head !== null && !SHA_RE.test(a.head)) throw usage("--head is the full head commit SHA, 40 hex characters");
  if (a.head === null && !a.dry) throw usage("--head <sha> is required: the head commit that was reviewed (--dry-run prints it)", [`${GH_CMD} merge ${a.pr} --dry-run`]);
  return a;
}

/** The repo and number a `<pr>` names. */
export function target(pr: string, repoFlag: string | null, selfRepo: string, tags: Record<string, string>): { repo: string; number: number } {
  const t = pr.trim();
  let m = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)\/?$/.exec(t) ?? /^([\w.-]+\/[\w.-]+)#(\d+)$/.exec(t);
  let repo: string | null = null;
  let n: string | null = null;
  if (m) [repo, n] = [m[1]!, m[2]!];
  else if ((m = /^([A-Z][A-Z0-9]*)(?: PR)?#(\d+)$/.exec(t))) {
    if (!tags[m[1]!]) throw new Refused(`${m[1]} is not a tag in references.repos`);
    [repo, n] = [tags[m[1]!]!, m[2]!];
  } else if (/^\d+$/.test(t)) [repo, n] = [repoFlag ?? selfRepo, t];
  else throw new Refused(`not a pull request: ${t.slice(0, 60)}; give a number, owner/name#<n>, a URL or TAG#<n>`, [USAGE]);
  if (repoFlag && repo.toLowerCase() !== repoFlag.toLowerCase()) throw new Refused(`${t} is in ${repo}, not --repo ${repoFlag}`);
  const num = Number(n);
  if (!Number.isSafeInteger(num) || num < 1 || n!.length > 7) throw new Refused(`a pull request number is digits only: ${n}`);
  return { repo, number: num };
}

// ------------------------------------------------------------------ the checks

interface Row {
  check: string;
  result: "ok" | "refused";
  detail: string;
}

interface PR {
  number: number;
  url: string;
  state: string;
  isDraft: boolean;
  title: string;
  author: { login: string } | null;
  baseRefName: string;
  baseRefOid: string;
  headRefName: string;
  headRefOid: string;
  isCrossRepository: boolean;
  headRepositoryOwner: { login: string } | null;
  headRepository: { name: string } | null;
  mergeable: string;
  mergeStateStatus: string;
  reviewDecision: string | null;
  statusCheckRollup: unknown[];
  changedFiles: number;
}
const FIELDS = "number,url,state,isDraft,title,author,baseRefName,baseRefOid,headRefName,headRefOid,isCrossRepository,headRepositoryOwner,headRepository,mergeable,mergeStateStatus,reviewDecision,statusCheckRollup,changedFiles";

interface FileRow {
  filename: string;
  status: string;
  previous_filename?: string;
}

/** A title that is a release's: it starts with the word "release", any case, after any non-letters. */
export function isReleaseTitle(title: string): boolean {
  return /^[^\p{L}\p{N}]*release(?![\p{L}])/iu.test(title);
}

/** The failing or pending checks of a rollup, as "name state" strings; ignored names are skipped. */
export function badChecks(rollup: unknown[], ignore: string[]): string[] {
  const skip = new Set(ignore);
  const out: string[] = [];
  for (const c of rollup) {
    if (!c || typeof c !== "object") {
      out.push("a check that cannot be read");
      continue;
    }
    const o = c as Record<string, unknown>;
    if (o.__typename === "StatusContext") {
      const name = String(o.context ?? "a status");
      if (skip.has(name)) continue;
      if (o.state !== "SUCCESS") out.push(`${name} ${String(o.state ?? "no state")}`);
    } else {
      const name = String(o.name ?? "a check");
      if (skip.has(name)) continue;
      const ok = o.status === "COMPLETED" && typeof o.conclusion === "string" && ["SUCCESS", "SKIPPED", "NEUTRAL"].includes(o.conclusion);
      if (!ok) out.push(`${name} ${String(o.status ?? "no status")}/${String(o.conclusion ?? "none")}`);
    }
  }
  return out;
}

/** The kit-update exception: null when the pull request is exactly a kit release, else why not. */
function kitUpdate(repo: string, pr: PR, paths: string[]): { ok: true; detail: string } | { ok: false; detail: string } {
  const touched = new Set<string>();
  for (const p of paths) {
    const s = kitSkillOfPath(p);
    if (s) touched.add(s);
  }
  let base: Lock | null, head: Lock | null;
  try {
    base = parseLock(fileAt(repo, LOCK_FILE, pr.baseRefOid));
  } catch (e) {
    if (e instanceof ToolError) throw e;
    base = null; // an unreadable lock at the base: every head entry counts as changed
  }
  try {
    head = parseLock(fileAt(repo, LOCK_FILE, pr.headRefOid));
  } catch (e) {
    if (e instanceof ToolError) throw e;
    return { ok: false, detail: `${LOCK_FILE} at the head cannot be read: ${(e as Error).message}` };
  }
  for (const n of kitEntriesChanged(base, head)) touched.add(n);
  if (!touched.size) return { ok: true, detail: `${LOCK_FILE} changes no kit entry` };
  const why: string[] = [];
  let tree: TreeEntry[] | null = null;
  const done: string[] = [];
  for (const s of [...touched].sort()) {
    const e = head?.skills[s];
    if (!e) {
      why.push(`${s} is removed or has no lock entry at the head`);
      continue;
    }
    const p = kitEntryProblems(s, e);
    if (p.length) {
      why.push(...p);
      continue;
    }
    const tag = e.ref as string;
    if (typeof e.commit === "string" && tagCommit(tag) !== e.commit) {
      why.push(`${s} records commit ${e.commit.slice(0, 12)}, but ${tag} is ${tagCommit(tag).slice(0, 12)}`);
      continue;
    }
    if (!tree) {
      const t = treeAt(repo, pr.headRefOid);
      if (t.truncated) return { ok: false, detail: "the head's tree is too large to read whole, so the kit's files cannot be compared" };
      tree = t.tree;
    }
    const kit = treeAt(KIT_REPO, tag);
    if (kit.truncated) return { ok: false, detail: `${KIT_REPO} at ${tag} is too large to read whole` };
    const d = sameBlobs(blobsUnder(tree, `.agents/skills/${s}/scripts/`), blobsUnder(kit.tree, `skills/${s}/scripts/`));
    if (d) why.push(`${s}: ${d} ${tag}`);
    else done.push(`${s} ${tag}`);
  }
  return why.length ? { ok: false, detail: why.slice(0, 4).join("; ") } : { ok: true, detail: `a kit release: ${done.join(", ")}` };
}

/** Executable files in opsbot.d/merge.d/, in name order. */
function hooks(root: string): string[] {
  const dir = join(root, "opsbot.d", "merge.d");
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .sort()
    .map((n) => join(dir, n))
    .filter((p) => {
      try {
        const st = statSync(p);
        return st.isFile() && (st.mode & 0o111) !== 0;
      } catch {
        return false;
      }
    });
}

// ------------------------------------------------------------------ the command

function print(v: unknown): void {
  process.stdout.write(`${encode(v)}\n`);
}

export async function mergeMain(argv: string[]): Promise<number> {
  try {
    return await mergeRun(argv);
  } catch (e) {
    if (e instanceof SelfCheck) {
      print({ error: e.message, code: "SELF_CHECK", help: e.help.length ? e.help : undefined });
      return 3;
    }
    if (e instanceof Refused) {
      print({ error: e.message, code: e.code, help: e.help.length ? e.help : undefined });
      return 2;
    }
    print({ error: e instanceof Error ? e.message : String(e), code: e instanceof ToolError ? "TOOL_ERROR" : "UNKNOWN" });
    return 1;
  }
}

async function mergeRun(argv: string[]): Promise<number> {
  const args = parse(argv);
  if (args === "help") {
    process.stdout.write(`usage: ${USAGE}
  Merge one of the bot's own pull requests, a merge commit pinned to the reviewed head, or refuse.
  <pr>        a number (in --repo, else the bot's own repo), owner/name#<n>, a URL, or TAG#<n>
  --repo      the repository, owner/name (default: the bot's own, from origin)
  --head      the head commit that was reviewed, 40 hex characters; required to merge
  --dry-run   print every check and the decision; merge nothing
Refuses: ${GUARDED_PATHS}; the kit's scripts unless a kit release; merge in opsbot.json; a release
PR; checks not green; a merge.required_checks name missing or not passed; anything not opened by
merge.authors. Type it from the checkout's root, as below: that is the form the allow rule matches. Exit 0 merged · 1 failed · 2 refused · 3
this install failed its own verification.
examples:
  ${GH_CMD} merge 12 --dry-run
  ${GH_CMD} merge 12 --head <sha>
  ${GH_CMD} merge example-org/app#7 --head <sha>
`);
    return 0;
  }
  const skillDir = realpathSync(join(dirname(fileURLToPath(import.meta.url)), ".."));
  const self = verifySelf(skillDir);
  const ref = `refs/remotes/origin/${self.defaultBranch}`;

  // the scope, as merged on origin's default branch
  const cfgText = git(self.root, ["show", `${ref}:${SETTINGS_FILE_NAME}`]);
  let cfg: Record<string, unknown> = {};
  if (cfgText.code === 0) {
    try {
      cfg = JSON.parse(cfgText.stdout) as Record<string, unknown>;
    } catch {
      throw new Refused(`${SETTINGS_FILE_NAME} on origin's ${self.defaultBranch} is not JSON`);
    }
  }
  const problems = mergeSettingsProblems(cfg.merge);
  if (problems.length) throw new Refused(`${SETTINGS_FILE_NAME} on origin's ${self.defaultBranch}: ${problems.join("; ")}`, [`${CORE_CMD} settings validate`]);
  const ms = mergeSettings(cfg.merge);
  const refs = (cfg.references as { repos?: Record<string, unknown> } | undefined)?.repos ?? {};
  const tags = Object.fromEntries(Object.entries(refs).filter((e): e is [string, string] => typeof e[1] === "string"));
  const t = target(args.pr, args.repo, self.selfRepo, tags);
  const scope = [self.selfRepo, ...ms.repos];
  const repo = scope.find((r) => r.toLowerCase() === t.repo.toLowerCase());
  if (!repo) throw new Refused(`${t.repo} is not in scope: ${scope.join(", ")}`, [`a person adds it to merge.repos in ${SETTINGS_FILE_NAME}`]);
  const n = t.number;
  const name = `${repo}#${n}`;

  // read it whole, or fail
  const pr = ghJson(["pr", "view", String(n), "--repo", repo, "--json", FIELDS], name) as PR;
  if (pr.number !== n) throw new ToolError(`GitHub answered for another pull request than ${name}`);
  if (typeof pr.headRefOid !== "string" || !SHA_RE.test(pr.headRefOid)) throw new ToolError(`${name} has no readable head commit`);
  if (typeof pr.baseRefOid !== "string" || !SHA_RE.test(pr.baseRefOid)) throw new ToolError(`${name} has no readable base commit`);
  if (!Array.isArray(pr.statusCheckRollup)) throw new ToolError(`could not read the checks of ${name}`);
  const repoInfo = ghJson(["api", `repos/${repo}`], repo) as { default_branch?: unknown };
  const def = repoInfo.default_branch;
  if (typeof def !== "string" || !def) throw new ToolError(`could not read ${repo}'s default branch`);
  let authors = ms.authors;
  if (!authors.length) {
    const u = ghJson(["api", "user"], "the login gh is signed in as") as { login?: unknown };
    if (typeof u.login !== "string" || !u.login) throw new ToolError("could not read the login gh is signed in as");
    authors = [u.login];
  }
  const fr = gh(["api", "--paginate", `repos/${repo}/pulls/${n}/files?per_page=100`]);
  if (fr.code !== 0) throw new ToolError(`could not list the changed files of ${name}: ${firstLine(fr.stderr)}`);
  let files: FileRow[];
  try {
    files = jsonStream(fr.stdout).flatMap((p) => (Array.isArray(p) ? (p as FileRow[]) : []));
  } catch {
    throw new ToolError(`could not read the changed files of ${name}`);
  }
  const paths = files.flatMap((f) => [f.filename, ...(f.previous_filename ? [f.previous_filename] : [])]).filter((p) => typeof p === "string" && p);

  const rows: Row[] = [];
  const check = (name: string, ok: boolean, okDetail: string, badDetail: string) => rows.push({ check: name, result: ok ? "ok" : "refused", detail: ok ? okDetail : badDetail });
  const login = pr.author?.login ?? "";
  check("author", authors.some((a) => a.toLowerCase() === login.toLowerCase()), `opened by ${login}`, `opened by ${login || "unknown"}, not ${authors.join(" or ")}`);
  check("state", pr.state === "OPEN", "open", `${String(pr.state).toLowerCase()}, not open`);
  check("draft", pr.isDraft === false, "not a draft", "a draft");
  const headRepo = `${pr.headRepositoryOwner?.login ?? "?"}/${pr.headRepository?.name ?? "?"}`;
  check("head-repo", pr.isCrossRepository === false && headRepo.toLowerCase() === repo.toLowerCase(), `head in ${repo}`, `head in another repository (${headRepo})`);
  check("base", pr.baseRefName === def, `into ${def}, the default branch`, `into ${pr.baseRefName}, not the default branch ${def}`);
  const release = isReleaseTitle(pr.title) ? "its title says release" : [def, "main", "develop"].includes(pr.headRefName) ? `its head is ${pr.headRefName}` : null;
  check("release", release === null, "not a release pull request", `a release pull request (${release}): a person merges it`);
  if (args.head) check("head", pr.headRefOid === args.head, `the reviewed commit ${args.head.slice(0, 7)}`, `head is ${pr.headRefOid.slice(0, 7)}, not the reviewed ${args.head.slice(0, 7)}: review the new head`);
  else check("head", true, `${pr.headRefOid} (pass --head with it to merge)`, "");
  check("files", files.length === pr.changedFiles, `all ${files.length} changed files read`, `${files.length} files listed but ${pr.changedFiles} changed`);
  const guarded = [...new Set(paths.filter(isGuardedPath))];
  check("guarded", guarded.length === 0, `nothing under ${GUARDED_PATHS}`, `changes ${guarded.slice(0, 5).join(", ")}${guarded.length > 5 ? ` and ${guarded.length - 5} more` : ""}: a person merges it`);
  const kitPaths = paths.filter(isKitCodePath);
  if (kitPaths.length) {
    const k = kitUpdate(repo, pr, paths);
    check("kit-code", k.ok, k.detail, `changes the kit's code and is not exactly a kit release (${k.detail}): a person merges it`);
  } else check("kit-code", true, "no kit code changed", "");
  if (paths.some((p) => p === SETTINGS_FILE_NAME)) {
    const changed = mergeScopeChanged(fileAt(repo, SETTINGS_FILE_NAME, pr.baseRefOid), fileAt(repo, SETTINGS_FILE_NAME, pr.headRefOid));
    check("merge-scope", !changed, `${SETTINGS_FILE_NAME} changes, its merge scope does not`, `changes merge in ${SETTINGS_FILE_NAME}, the merge command's scope: a person merges it`);
    const sendChanged = sendScopeChanged(fileAt(repo, SETTINGS_FILE_NAME, pr.baseRefOid), fileAt(repo, SETTINGS_FILE_NAME, pr.headRefOid));
    check("send-scope", !sendChanged, `${SETTINGS_FILE_NAME} changes, mail-send's scope does not`, `changes ${SEND_SCOPE_KEY} in ${SETTINGS_FILE_NAME}, mail-send's scope: a person merges it`);
  }
  if (pr.statusCheckRollup.length) {
    const bad = badChecks(pr.statusCheckRollup, ms.ignore_checks);
    check("checks", bad.length === 0, `${pr.statusCheckRollup.length} checks passed${ms.ignore_checks.length ? ` (ignoring ${ms.ignore_checks.join(", ")})` : ""}`, `failing or pending: ${bad.slice(0, 3).join(", ")}`);
  } else {
    const tr = treeAt(repo, pr.headRefOid);
    const wf = tr.tree.some((e) => e.path.startsWith(".github/workflows/"));
    if (tr.truncated) check("checks", false, "", "no check reported, and the head's tree is too large to tell whether CI exists");
    else check("checks", !wf, "no checks, and the head has no workflow to report one", "workflows but no check reported yet");
  }
  const required = requiredChecksFor(ms, repo);
  if (required.length) {
    const bad = requiredCheckProblems(pr.statusCheckRollup, required);
    check("required-checks", bad.length === 0, `${required.join(", ")} passed`, `required by merge.required_checks: ${bad.join(", ")}`);
  } else check("required-checks", true, "none named for this repository", "");
  check("mergeable", pr.mergeable === "MERGEABLE", "mergeable", pr.mergeable === "UNKNOWN" ? "GitHub has not worked out whether it can merge (UNKNOWN): try again" : `not mergeable (${pr.mergeable})`);
  check("merge-state", pr.mergeStateStatus === "CLEAN" || pr.mergeStateStatus === "HAS_HOOKS", `merge state ${String(pr.mergeStateStatus).toLowerCase()}`, `merge state is ${pr.mergeStateStatus}, not clean`);
  const dec = pr.reviewDecision ?? "";
  check("review", dec === "" || dec === "APPROVED", "no review outstanding", dec === "CHANGES_REQUESTED" ? "changes requested" : `review decision is ${dec}`);

  // the bot's hooks, only once everything above passed; they can only refuse
  if (rows.every((r) => r.result === "ok")) {
    const input = JSON.stringify({
      repo, number: n, url: pr.url, title: pr.title, author: login, base: pr.baseRefName, head: pr.headRefName, head_sha: pr.headRefOid,
      files: files.map((f) => ({ path: f.filename, status: f.status, ...(f.previous_filename ? { previous_path: f.previous_filename } : {}) })),
      dry_run: args.dry,
    });
    for (const h of hooks(self.root)) {
      const r = spawnSync(h, [], { cwd: self.root, input, encoding: "utf8", timeout: HOOK_TIMEOUT_MS, env: process.env });
      const said = `${r.stdout ?? ""}${r.stderr ?? ""}`.trim().replace(/\s+/g, " ").slice(0, 300);
      const hn = `hook/${relative(join(self.root, "opsbot.d", "merge.d"), h)}`;
      // a hook that exits without reading its stdin is not an error (EPIPE on our side)
      const err = r.error && !((r.error as NodeJS.ErrnoException).code === "EPIPE" && typeof r.status === "number") ? r.error : null;
      if (err) check(hn, false, "", (err as NodeJS.ErrnoException).code === "ETIMEDOUT" ? `did not finish in ${HOOK_TIMEOUT_MS / 1000} s` : `could not run: ${err.message}`);
      else check(hn, r.status === 0, said || "passed", said || `exit ${r.status ?? r.signal}`);
      if (r.status !== 0 || err) break;
    }
  }

  const refused = rows.filter((r) => r.result === "refused");
  const head = { pr: name, url: pr.url, title: pr.title, head: pr.headRefOid, release: self.release, lock_hash: self.lockHash };
  if (refused.length) {
    const help = guarded.length || rows.some((r) => r.result === "refused" && ["kit-code", "merge-scope", "send-scope", "release"].includes(r.check))
      ? [`a person merges ${pr.url}, or the bot splits the change`]
      : ["fix the cause, then run the command again; --dry-run prints every check"];
    print({ merge: { ...head, decision: "refused" }, ...(args.dry ? { checks: rows } : { refused: refused.map(({ check, detail }) => ({ check, detail })) }), help });
    return 2;
  }
  if (args.dry) {
    print({ merge: { ...head, decision: `would merge into ${def} as a merge commit` }, checks: rows, help: [`${GH_CMD} merge ${name} --head ${pr.headRefOid}`] });
    return 0;
  }

  // the merge, on the checked head only
  const put = gh(["api", "-X", "PUT", `repos/${repo}/pulls/${n}/merge`, "-f", "merge_method=merge", "-f", `sha=${pr.headRefOid}`]);
  if (put.code !== 0) throw new ToolError(`the merge of ${name} was not made (GitHub refuses it when the head moved from ${pr.headRefOid.slice(0, 7)}): ${firstLine(put.stderr || put.stdout)}`);
  const after = gh(["pr", "view", String(n), "--repo", repo, "--json", "state,mergeCommit"]);
  let st: { state?: unknown; mergeCommit?: { oid?: unknown } | null } = {};
  try {
    st = JSON.parse(after.stdout);
  } catch {
    /* said below */
  }
  if (after.code !== 0 || st.state !== "MERGED") throw new ToolError(`GitHub answered the merge, but ${name} does not read back as merged: check it by hand (${pr.url})`);
  print({ merge: { ...head, decision: "merged", merge_commit: String(st.mergeCommit?.oid ?? "unknown") } });
  return 0;
}
