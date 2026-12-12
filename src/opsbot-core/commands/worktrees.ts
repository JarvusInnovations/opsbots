/**
 * worktrees [--prune] [--json-out <path>] — the pool (who holds each worktree), the strays (any
 * other git worktree of the bot's repositories, and clones of them in temporary places) and the
 * processes left running (specs/skills/opsbot-core.md, Worktrees). Fetches origin first in each
 * repository. `--prune` removes only the strays that are merged or gone, clean, with nothing
 * unpushed and not locked by a running process, then runs treehouse's own prune on the pool. It
 * never stops a process and never removes a clone.
 */
import { writeFileSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { parseArgs } from "../args.js";
import { cliInvocation } from "../invocation.js";
import { git, nowMs, requireRoot, run } from "../repo.js";
import { trySettings } from "../settings.js";
import { installHint, lastSaid, leaseRepos, poolStatus, rootFrom, rootSetting, th, type RootInfo, type Slot } from "../treehouse.js";
import {
  cloneRoots, cloneSafe, dueBack, keepReason, originUrl, relOrAbs, removeWorktree, repoView, stale, strayProcesses, tempClones, type Clone, type Removal, type RepoView,
  type Worktree,
} from "../worktrees.js";

export const WORKTREES_USAGE = "worktrees [--prune] [--json-out <path>]";

const age = (s: number | null) => (s === null ? "unknown" : s < 3600 ? `${Math.floor(s / 60)}m` : s < 86_400 ? `${Math.floor(s / 3600)}h` : `${Math.floor(s / 86_400)}d`);

function stateOf(w: Worktree): string {
  if (w.missing) return "missing";
  if (w.merged) return "merged";
  if (w.gone) return "gone";
  return "open";
}

const since = (iso: string | null, now: number) => {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? age(Math.max(0, Math.floor((now - t) / 1000))) : "-";
};

export function worktreesCommand(args: string[]): Record<string, unknown> {
  const { flags } = parseArgs(args, { bool: ["prune"], value: ["json-out"] }, WORKTREES_USAGE);
  const checkout = requireRoot();
  const cli = cliInvocation();
  const notes: string[] = [];
  let info: RootInfo | null = null;
  try {
    const s = trySettings(checkout);
    info = rootFrom(s ? (s.worktrees.root ?? undefined) : rootSetting(checkout), checkout);
  } catch (e) {
    notes.push(`${(e as Error).message}: every worktree is listed as a stray until it is fixed`);
  }
  const repos = leaseRepos(checkout);
  for (const repo of repos) {
    if (git(repo, ["remote", "get-url", "origin"]).code !== 0) continue;
    const f = run("git", ["-C", repo, "fetch", "-q", "--prune", "--no-tags", "origin"], { timeoutMs: 60_000 });
    if (f.code !== 0) notes.push(`fetch failed in ${relOrAbs(checkout, repo)}, so merged and gone are read from the last fetch: ${(f.stderr.split("\n").find((l) => l.trim()) ?? `exit ${f.code}`).trim().slice(0, 120)}`);
  }
  const now = nowMs();
  const view = () => repos.map((r) => repoView(r, info?.pool ?? null, now));
  let views: RepoView[] = view();
  const clones: Clone[] = tempClones(repos.map(originUrl), cloneRoots(checkout), [...repos, ...views.flatMap((v) => [...v.pool, ...v.strays].map((w) => w.path))]);

  const removed: Removal[] = [];
  const pruned: string[] = [];
  if (flags.prune === true) {
    for (const v of views) {
      for (const w of v.strays) {
        if (!stale(w) || keepReason(w) !== null) continue;
        removed.push(removeWorktree(v.repo, w));
      }
    }
    if (info) {
      for (const repo of repos) {
        const r = th(info.root, repo, ["prune", "--yes"]);
        const said = `${r.stdout}\n${r.stderr}`.split("\n").map((l) => l.replace(/^🌳\s*/u, "").trim()).filter(Boolean)[0] ?? `exit ${r.code}`;
        pruned.push(`${relOrAbs(checkout, repo)}: ${r.code === 0 ? said : `treehouse prune failed: ${lastSaid(r)}`}`);
      }
    }
    views = view();
  }

  // the pool, as treehouse sees it, with git's merged/gone for each slot's branch
  const poolRows: Array<Record<string, unknown>> = [];
  let poolMissing = false;
  if (info) {
    for (const v of views) {
      const st = poolStatus(info.root, v.repo);
      if ("error" in st) {
        if (st.missing) poolMissing = true;
        else notes.push(`pool of ${relOrAbs(checkout, v.repo)}: ${st.error}`);
        continue;
      }
      const byPath = new Map(v.pool.map((w) => [resolve(w.path), w]));
      for (const s of st.slots as Slot[]) {
        const w = byPath.get(resolve(s.path));
        poolRows.push({
          repo: relOrAbs(checkout, v.repo),
          slot: s.name,
          path: s.path,
          status: s.status,
          branch: s.branch || "(detached)",
          holder: s.lease_holder || "-",
          since: since(s.leased_at, now),
          processes: s.processes.length ? s.processes.map((p) => `${p.name} ${p.pid}`).join(" ") : "-",
          due: w && s.lease_id && dueBack(w) ? `return it: its branch ${w.merged ? "merged" : "is gone from origin"}` : "-",
        });
      }
    }
  }
  if (poolMissing) notes.push(`treehouse is not installed for this user, so the pool is not listed. ${installHint()}`);

  const strays = views.flatMap((v) => v.strays.map((w) => ({ v, w })));
  const procs = strayProcesses(checkout, [...strays.map(({ w }) => ({ path: w.path, label: "stray" })), ...clones.map((c) => ({ path: c.path, label: "clone" }))], now);
  if (procs.note) notes.push(procs.note);

  const strayRows = strays.map(({ v, w }) => ({
    repo: relOrAbs(checkout, v.repo),
    path: relOrAbs(checkout, w.path),
    branch: w.branch ?? "(detached)",
    state: stateOf(w),
    dirty: w.dirty ?? "unknown",
    unpushed: w.unpushed ?? "unknown",
    locked: w.locked === null ? "no" : w.lockPid !== null ? `pid ${w.lockPid} ${w.lockLive ? "running" : "not running"}` : w.locked || "yes",
    age: age(w.ageS),
    prune: !stale(w) ? "no: not merged or gone" : (keepReason(w) ?? "yes").replace(/^(?!yes)/, "no: "),
  }));
  const staleStrays = strays.filter(({ w }) => stale(w));
  const removable = staleStrays.filter(({ w }) => keepReason(w) === null).length;
  const due = poolRows.filter((r) => r.due !== "-").length;
  const out: Record<string, unknown> = {
    worktrees: [
      info ? `pool under ${info.pool}: ${poolRows.length} slot${poolRows.length === 1 ? "" : "s"}, ${poolRows.filter((r) => r.status === "leased").length} leased${due ? `, ${due} due back` : ""}` : "pool: root not readable",
      `${strays.length} stray${strays.length === 1 ? "" : "s"} (${removable} removable)`,
      `${clones.length} temp clone${clones.length === 1 ? "" : "s"}`,
      `${procs.rows.length} stray process${procs.rows.length === 1 ? "" : "es"}`,
      ...(removed.length ? [`removed ${removed.filter((r) => r.removed).length}`] : []),
    ].join(" · "),
    pool: poolRows,
  };
  if (strayRows.length) out.strays = strayRows;
  if (clones.length) out.clones = clones.map((c) => ({ path: c.path, branch: c.branch ?? "(detached)", dirty: c.dirty ?? "unknown", unpushed: c.unpushed ?? "unknown", safe: cloneSafe(c) ? "yes: clean, nothing unpushed" : "no" }));
  if (procs.rows.length) {
    out.processes = procs.rows.map((p) => ({ pid: p.pid, ppid: p.ppid ?? "unknown", age: age(p.ageS), where: p.where, cwd: p.cwd, cmd: p.cmd }));
  }
  if (removed.length) out.removed = removed.map((r) => ({ path: r.path, removed: r.removed, note: r.note }));
  if (pruned.length) out.pool_prune = pruned;
  if (notes.length) out.notes = notes;
  const help: string[] = [];
  if (due) help.push(`Return each worktree whose pull request merged or was abandoned: ${cli} worktree return <path>`);
  if (removable && flags.prune !== true) help.push(`Run \`${cli} worktrees --prune\` to remove the ${removable} removable stray${removable === 1 ? "" : "s"} and the pool's idle, landed worktrees`);
  if (staleStrays.length > removable) help.push("A stray kept for its changes or commits: say so in the record, and push or hand them over before removing it (git worktree remove <path>)");
  if (clones.length) help.push("A temp clone is never removed for you: when it is safe and done, remove it yourself (rm -rf <path>); use worktree get next time");
  if (procs.rows.length) help.push("Stop each process when the work that started it is done (`kill <pid>`); one that must keep running belongs in a unit under opsbot.d/monitor.d/");
  if (help.length) out.help = help;
  if (typeof flags["json-out"] === "string") {
    const p = flags["json-out"];
    writeFileSync(
      isAbsolute(p) ? p : resolve(process.cwd(), p),
      `${JSON.stringify({ root: info?.root ?? null, pool: poolRows, strays: strays.map(({ v, w }) => ({ repo: v.repo, ...w })), clones, processes: procs.rows, removed, pool_prune: pruned })}\n`,
    );
  }
  return out;
}
