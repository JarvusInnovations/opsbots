/**
 * worktree get | return | guard | create-hook | remove-hook — the one way a bot gets a git
 * worktree, and the hooks that refuse or redirect the others (specs/skills/opsbot-core.md,
 * Worktrees). Every worktree is a lease from treehouse's pool under host.worktrees.root.
 */
import { existsSync } from "node:fs";
import { userInfo } from "node:os";
import { resolve } from "node:path";
import { AxiError } from "axi-sdk-js";
import { parseArgs, setExit, usageError } from "../args.js";
import { runsWorktreeAdd } from "../guard.js";
import { cliInvocation } from "../invocation.js";
import { findRoot, git, nowIso, requireRoot } from "../repo.js";
import { trySettings } from "../settings.js";
import {
  baseRef, blockerLines, blockers, dropLease, hasIfClean, inPool, inside, installHint, lastSaid, mainCheckout, missingTreehouse, poolStatus, readLeases,
  recordLease, rootFrom, rootSetting, th, type RootInfo, type Slot,
} from "../treehouse.js";
import { defaultRef } from "../worktrees.js";

export const WORKTREE_USAGE =
  "worktree get [--branch <name>] [--base <branch>] [--label <text>] [--repo <path>] [--no-fetch] | return <path|lease id> [--force] | guard | create-hook | remove-hook";
const GET_USAGE = "worktree get [--branch <name>] [--base <branch>] [--label <text>] [--repo <path>] [--no-fetch]";
const RETURN_USAGE = "worktree return <path|lease id> [--force]";

const LABEL_RE = /^[A-Za-z0-9._/-]{1,64}$/;

interface Ctx {
  checkout: string | null;
  name: string;
  info: RootInfo;
}

/** The bot's name and root from its checkout's settings; without a checkout (a hook run
 * elsewhere), the root `start` put in the environment, else the home directory. */
function context(checkout: string | null): Ctx {
  if (checkout) {
    const s = trySettings(checkout);
    const value = s ? (s.worktrees.root ?? undefined) : rootSetting(checkout);
    return { checkout, name: s?.name ?? userInfo().username, info: rootFrom(value, checkout) };
  }
  return { checkout: null, name: userInfo().username, info: rootFrom(process.env.TREEHOUSE_ROOT || undefined, null) };
}

interface Leased {
  path: string;
  lease_id: string;
  holder: string;
  base: string | null;
}

/** `treehouse get --lease --json` in `repo`; the lease, or the reason it failed. */
function lease(ctx: Ctx, repo: string, holder: string, opts: { branch?: string; base?: string; noFetch?: boolean }): Leased | { error: string; missing: boolean } {
  const args = ["get", "--lease", "--json", "--lease-holder", holder];
  if (opts.branch) args.push("--branch", opts.branch);
  if (opts.base) args.push("--base", opts.base);
  if (opts.noFetch) args.push("--no-fetch");
  const r = th(ctx.info.root, repo, args);
  if (r.code !== 0) return { error: missingTreehouse(r) ? "treehouse is not installed for this user" : `treehouse get failed: ${lastSaid(r)}`, missing: missingTreehouse(r) };
  const line = r.stdout.split("\n").reverse().find((l) => l.trim().startsWith("{"));
  try {
    const j = JSON.parse(line ?? "");
    if (typeof j.path !== "string" || !j.path) throw new Error("no path");
    return { path: j.path, lease_id: String(j.lease_id ?? ""), holder: String(j.lease_holder ?? holder), base: typeof j.base_branch === "string" && j.base_branch ? j.base_branch : null };
  } catch {
    return { error: `treehouse get printed no lease: ${lastSaid(r)}`, missing: false };
  }
}

function getCommand(args: string[]): Record<string, unknown> {
  const { flags } = parseArgs(args, { bool: ["no-fetch"], value: ["branch", "base", "label", "repo"] }, GET_USAGE);
  setExit(0);
  const ctx = context(requireRoot());
  const cli = cliInvocation();
  const str = (k: string) => (typeof flags[k] === "string" ? (flags[k] as string) : undefined);
  const branch = str("branch");
  const label = str("label") ?? branch ?? "worktree";
  if (!LABEL_RE.test(label)) throw usageError(`--label ${JSON.stringify(label)} must be letters, digits, ., _, / and -, at most 64`, GET_USAGE);
  const repoArg = str("repo");
  const repo = repoArg ? (existsSync(repoArg) ? mainCheckout(resolve(repoArg)) : null) : (mainCheckout(ctx.checkout!) ?? ctx.checkout!);
  if (!repo) throw usageError(`--repo ${JSON.stringify(repoArg)} is not a git checkout`, GET_USAGE);
  const holder = `${ctx.name}:${label}`;
  const got = lease(ctx, repo, holder, { branch, base: str("base"), noFetch: flags["no-fetch"] === true });
  if ("error" in got) {
    setExit(1);
    return { error: got.error, help: got.missing ? [installHint()] : [`${cli} worktrees`] };
  }
  recordLease(ctx.checkout!, { path: got.path, lease_id: got.lease_id, holder: got.holder, label, repo, branch: branch ?? null, base: got.base, at: nowIso() });
  return {
    worktree: got.path,
    lease: got.lease_id,
    holder: got.holder,
    branch: branch ?? "(detached: create a branch before you commit)",
    base: got.base ?? "(the repository's default)",
    help: [`Work in ${got.path}`, `Return it when its pull request merged or was abandoned: ${cli} worktree return ${got.path}`],
  };
}

interface Found {
  repo: string;
  slot: Slot;
}

/** The pool slot holding `path`, from treehouse's status of its repository. */
function findSlot(ctx: Ctx, path: string): Found | { error: string; missing?: boolean; stray?: boolean } {
  if (!inPool(path, ctx.info.pool)) return { error: `${path} is not in the pool under ${ctx.info.pool}`, stray: true };
  if (!existsSync(path)) return { error: `${path} does not exist` };
  const repo = mainCheckout(path);
  if (!repo) return { error: `${path} is not inside a git worktree` };
  const st = poolStatus(ctx.info.root, repo);
  if ("error" in st) return { error: `treehouse status failed: ${st.error}`, missing: st.missing };
  const want = resolve(path);
  const slot = st.slots.find((s) => inside(want, resolve(s.path)));
  if (!slot) return { error: `treehouse has no slot holding ${path}` };
  return { repo, slot };
}

interface Returned {
  ok: boolean;
  lines: string[];
}

/** Return a slot to the pool only when nothing would be lost; with `force`, let treehouse discard
 * changes and stop processes, unless commits would be orphaned. */
function returnSlot(ctx: Ctx, f: Found, force: boolean, baseName: string | null): Returned {
  const { repo, slot } = f;
  const base = baseName ? baseRef(repo, baseName) : defaultRef(repo);
  const id = slot.lease_id;
  const idArgs = id ? ["--if-lease-id", id] : [];
  const refused = (b = blockers(slot.path, base, slot.processes)): Returned => {
    const lines = blockerLines(b);
    return { ok: false, lines: [`kept: ${slot.path} (lease ${id || "none"})`, ...(lines.length ? lines : ["treehouse refused to return it"])] };
  };
  if (force) {
    const b = blockers(slot.path, base, slot.processes);
    if (b.orphaned > 0) {
      return {
        ok: false,
        lines: [
          `kept: ${slot.path}: ${b.orphaned} commit${b.orphaned === 1 ? "" : "s"} on no branch and no remote branch, which a reset would orphan`,
          `Put them on a branch first (git -C ${slot.path} switch -c <name>) or push them`,
        ],
      };
    }
    const r = th(ctx.info.root, repo, ["return", "--force", ...idArgs, slot.path]);
    if (r.code !== 0) return { ok: false, lines: [`treehouse return --force failed: ${lastSaid(r)}`] };
    return { ok: true, lines: [`returned ${slot.path} (forced: uncommitted changes discarded, processes there stopped by treehouse)`] };
  }
  if (hasIfClean()) {
    const r = th(ctx.info.root, repo, ["return", "--if-clean", ...idArgs, slot.path]);
    if (r.code === 4) return refused();
    if (r.code !== 0) return { ok: false, lines: [`treehouse return failed: ${lastSaid(r)}`] };
    return { ok: true, lines: [`returned ${slot.path}`] };
  }
  const b = blockers(slot.path, base, slot.processes);
  if (b.dirty.length || b.unpushed.length || b.processes.length) return refused(b);
  const r = th(ctx.info.root, repo, ["return", ...idArgs, slot.path]);
  if (r.code === 3) return refused();
  if (r.code !== 0) return { ok: false, lines: [`treehouse return failed: ${lastSaid(r)}`] };
  return { ok: true, lines: [`returned ${slot.path}`] };
}

function returnCommand(args: string[]): Record<string, unknown> {
  const { flags, positionals } = parseArgs(args, { bool: ["force"], maxPositionals: 1 }, RETURN_USAGE);
  setExit(0);
  const arg = positionals[0];
  if (!arg) throw usageError("worktree return needs a path or a lease id", RETURN_USAGE);
  const ctx = context(requireRoot());
  const cli = cliInvocation();
  const rows = readLeases(ctx.checkout!);
  const row = rows.find((r) => r.lease_id === arg) ?? rows.find((r) => resolve(r.path) === resolve(arg));
  const path = row ? row.path : resolve(arg);
  const f = findSlot(ctx, path);
  if ("error" in f) {
    setExit(1);
    const help = f.stray
      ? [`A worktree outside the pool is a stray: ${cli} worktrees lists it, and --prune removes it when it is safe`]
      : f.missing ? [installHint()] : [`${cli} worktrees`];
    return { error: f.error, help };
  }
  if (!f.slot.lease_id && f.slot.status !== "leased") {
    dropLease(ctx.checkout!, f.slot.path);
    return { worktree: `${f.slot.path} is not leased (${f.slot.status}): nothing to return` };
  }
  if (!f.slot.lease_holder.startsWith(`${ctx.name}:`)) {
    setExit(1);
    return { error: `${f.slot.path} is leased by ${f.slot.lease_holder || "someone else"}, not by ${ctx.name}`, help: ["Leave it: its holder returns it"] };
  }
  const r = returnSlot(ctx, f, flags.force === true, row?.base ?? null);
  if (!r.ok) {
    setExit(1);
    return {
      worktree: "kept",
      lines: r.lines,
      help: [
        "Say in the record which worktree, what is in it, and why it stays",
        `When the work is abandoned: ${cli} worktree return ${f.slot.path} --force (discards uncommitted changes and stops its processes)`,
      ],
    };
  }
  dropLease(ctx.checkout!, f.slot.path);
  return { worktree: "returned", lines: r.lines };
}

// ------------------------------------------------------------------ hooks

async function readStdin(): Promise<string> {
  if (process.stdin.isTTY) return "";
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

async function hookInput(): Promise<Record<string, unknown>> {
  try {
    const j = JSON.parse((await readStdin()) || "{}");
    return typeof j === "object" && j !== null ? (j as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export function guardMessage(cli: string): string {
  return [
    "Refused: this runs `git worktree add`. This bot's worktrees come only from its pool.",
    `Run instead: ${cli} worktree get --branch <branch> --label <what> (add --repo <path> for another repository).`,
    `It prints the worktree's path. Work there, and return it with \`${cli} worktree return <path>\` when its pull request merged or was abandoned.`,
  ].join("\n");
}

/** The PreToolUse body on Bash. Anything it cannot read is let through. */
async function guardCommand(args: string[]): Promise<string> {
  parseArgs(args, {}, "worktree guard");
  setExit(0);
  const input = await hookInput();
  if (input.tool_name !== undefined && input.tool_name !== "Bash") return "";
  const ti = (input.tool_input ?? {}) as Record<string, unknown>;
  const command = typeof ti.command === "string" ? ti.command : "";
  let hit = false;
  try {
    hit = command ? runsWorktreeAdd(command) : false;
  } catch {
    hit = false;
  }
  if (!hit) return "";
  const msg = guardMessage(cliInvocation());
  process.stderr.write(`${msg}\n`);
  setExit(2);
  return msg;
}

const slugOf = (v: unknown) => (typeof v === "string" ? v.replace(/[^A-Za-z0-9._-]/g, "-").replace(/^-+|-+$/g, "").slice(0, 48) : "") || "agent";

/** WorktreeCreate: Claude Code's own worktree becomes a lease; the path is the last stdout line. */
async function createHookCommand(args: string[]): Promise<string> {
  parseArgs(args, {}, "worktree create-hook");
  setExit(0);
  const input = await hookInput();
  const cwd = typeof input.cwd === "string" && input.cwd ? input.cwd : process.cwd();
  const fail = (why: string) => {
    process.stderr.write(`opsbot-core worktree create-hook: ${why}\n`);
    setExit(1);
    return "";
  };
  let ctx: Ctx;
  try {
    ctx = context(findRoot(cwd) ?? findRoot());
  } catch (e) {
    return fail((e as Error).message);
  }
  const repo = mainCheckout(cwd);
  if (!repo) return fail(`${cwd} is not inside a git checkout`);
  const slug = slugOf(input.name);
  const branch = `worktree-${slug}`;
  const exists = git(repo, ["rev-parse", "--verify", "-q", `refs/heads/${branch}`]).code === 0;
  const got = lease(ctx, repo, `${ctx.name}:agent:${slug}`, exists ? {} : { branch });
  if ("error" in got) return fail(`${got.error}${got.missing ? `. ${installHint()}` : ""}`);
  if (ctx.checkout) {
    recordLease(ctx.checkout, { path: got.path, lease_id: got.lease_id, holder: got.holder, label: `agent:${slug}`, repo, branch: exists ? null : branch, base: got.base, at: nowIso() });
  }
  process.stderr.write(`leased ${got.path} from the pool as ${got.holder}${exists ? ` (branch ${branch} exists, so the worktree is on a detached HEAD)` : ` on a new branch ${branch}`}\n`);
  return got.path;
}

/** WorktreeRemove: return the slot only when nothing would be lost; otherwise exit 1 and keep it. */
async function removeHookCommand(args: string[]): Promise<string> {
  parseArgs(args, {}, "worktree remove-hook");
  setExit(0);
  const input = await hookInput();
  const path = typeof input.worktree_path === "string" ? input.worktree_path : "";
  const fail = (lines: string[]) => {
    process.stderr.write(`${lines.map((l) => `opsbot-core worktree remove-hook: ${l}`).join("\n")}\n`);
    setExit(1);
    return "";
  };
  if (!path) return fail(["no worktree_path in the hook input"]);
  const cwd = typeof input.cwd === "string" && input.cwd ? input.cwd : process.cwd();
  let ctx: Ctx;
  try {
    ctx = context(findRoot(cwd) ?? findRoot());
  } catch (e) {
    return fail([(e as Error).message]);
  }
  const f = findSlot(ctx, path);
  if ("error" in f) return fail([`${f.error}; left in place`]);
  if (!f.slot.lease_id && f.slot.status !== "leased") return "";
  const row = ctx.checkout ? readLeases(ctx.checkout).find((r) => resolve(r.path) === resolve(f.slot.path)) : undefined;
  const r = returnSlot(ctx, f, false, row?.base ?? null);
  if (!r.ok) return fail([...r.lines, "the worktree stays leased with its work in it"]);
  if (ctx.checkout) dropLease(ctx.checkout, f.slot.path);
  // the branch this hook made, once its work is in the base
  if (row?.branch?.startsWith("worktree-")) git(f.repo, ["branch", "-d", row.branch]);
  return "";
}

export function worktreeCommand(args: string[]): Record<string, unknown> | Promise<Record<string, unknown> | string> {
  const [sub, ...rest] = args;
  switch (sub) {
    case "get":
      return getCommand(rest);
    case "return":
      return returnCommand(rest);
    case "guard":
      return guardCommand(rest);
    case "create-hook":
      return createHookCommand(rest);
    case "remove-hook":
      return removeHookCommand(rest);
    default:
      throw new AxiError(sub ? `unknown worktree subcommand ${sub}` : "worktree needs a subcommand", "VALIDATION_ERROR", [`${cliInvocation()} ${WORKTREE_USAGE}`]);
  }
}
