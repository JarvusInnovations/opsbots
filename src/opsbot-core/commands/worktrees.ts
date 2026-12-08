/**
 * worktrees [--prune] [--json-out <path>] — every worktree of the checkout and the processes left
 * running from one (specs/skills/opsbot-core.md, Worktrees and stray processes). Fetches origin
 * first (with --prune, so a deleted branch reads as gone) when there is one. `--prune` removes only
 * worktrees that are merged or gone from origin, clean, with nothing unpushed and not locked by a
 * running process, and deletes their merged local branches. It never stops a process.
 */
import { writeFileSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { parseArgs } from "../args.js";
import { cliInvocation } from "../invocation.js";
import { git, nowMs, requireRoot, run } from "../repo.js";
import { keepReason, listWorktrees, relOrAbs, removeWorktree, stale, strayProcesses, type Removal, type Worktree } from "../worktrees.js";

export const WORKTREES_USAGE = "worktrees [--prune] [--json-out <path>]";

const age = (s: number | null) => (s === null ? "unknown" : s < 3600 ? `${Math.floor(s / 60)}m` : s < 86_400 ? `${Math.floor(s / 3600)}h` : `${Math.floor(s / 86_400)}d`);

function stateOf(w: Worktree): string {
  if (w.main) return "checkout";
  if (w.missing) return "missing";
  if (w.merged) return "merged";
  if (w.gone) return "gone";
  return "open";
}

export function worktreesCommand(args: string[]): Record<string, unknown> {
  const { flags } = parseArgs(args, { bool: ["prune"], value: ["json-out"] }, WORKTREES_USAGE);
  const root = requireRoot();
  const cli = cliInvocation();
  const notes: string[] = [];
  if (git(root, ["remote", "get-url", "origin"]).code === 0) {
    const f = run("git", ["-C", root, "fetch", "-q", "--prune", "--no-tags", "origin"], { timeoutMs: 60_000 });
    if (f.code !== 0) notes.push(`fetch failed, so merged and gone are read from the last fetch: ${(f.stderr.split("\n").find((l) => l.trim()) ?? `exit ${f.code}`).trim().slice(0, 120)}`);
  }
  const now = nowMs();
  let wts = listWorktrees(root, now);
  const removed: Removal[] = [];
  if (flags.prune === true) {
    for (const w of wts) {
      if (!stale(w) || keepReason(w) !== null) continue;
      removed.push(removeWorktree(root, w));
    }
    if (removed.length) wts = listWorktrees(root, now);
  }
  const procs = strayProcesses(root, wts, now);
  if (procs.note) notes.push(procs.note);

  const rows = wts.map((w) => ({
    path: relOrAbs(root, w.path),
    branch: w.branch ?? "(detached)",
    state: stateOf(w),
    dirty: w.dirty ?? "unknown",
    unpushed: w.unpushed ?? "unknown",
    locked: w.locked === null ? "no" : w.lockPid !== null ? `pid ${w.lockPid} ${w.lockLive ? "running" : "not running"}` : w.locked || "yes",
    age: w.main ? "-" : age(w.ageS),
    prune: w.main ? "-" : !stale(w) ? "no: not merged or gone" : (keepReason(w) ?? "yes").replace(/^(?!yes)/, "no: "),
  }));
  const st = wts.filter(stale);
  const removable = st.filter((w) => keepReason(w) === null).length;
  const others = wts.length - 1;
  const out: Record<string, unknown> = {
    worktrees: `${others} worktree${others === 1 ? "" : "s"} besides the checkout · ${st.length} stale · ${removable} removable · ${procs.rows.length} stray process${procs.rows.length === 1 ? "" : "es"}${removed.length ? ` · removed ${removed.filter((r) => r.removed).length}` : ""}`,
    list: rows,
  };
  if (procs.rows.length) {
    out.processes = procs.rows.map((p) => ({ pid: p.pid, ppid: p.ppid ?? "unknown", age: age(p.ageS), where: p.where, cwd: p.cwd, cmd: p.cmd }));
  }
  if (removed.length) out.removed = removed.map((r) => ({ path: r.path, removed: r.removed, note: r.note }));
  if (notes.length) out.notes = notes;
  const help: string[] = [];
  if (removable && flags.prune !== true) help.push(`Run \`${cli} worktrees --prune\` to remove the ${removable} removable`);
  if (st.length > removable) help.push("A stale worktree kept for its changes or commits: say so in the record, and push or hand them over before removing it");
  if (procs.rows.length) help.push("Stop each process when the work that started it is done (`kill <pid>`); one that must keep running belongs in a unit under opsbot.d/monitor.d/");
  if (help.length) out.help = help;
  if (typeof flags["json-out"] === "string") {
    const p = flags["json-out"];
    writeFileSync(isAbsolute(p) ? p : resolve(process.cwd(), p), `${JSON.stringify({ worktrees: wts.map((w) => ({ ...w, path: w.path })), processes: procs.rows, removed })}\n`);
  }
  return out;
}
