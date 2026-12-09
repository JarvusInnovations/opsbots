/**
 * Session drift: the running session does not match what opsbot.json's loop mode calls for.
 *
 * `start` sets the model, the compaction window and idle compaction off when it launches the
 * session. A session started any other way (by hand, by a runtime's own launcher, by a bare
 * resume) has none of them,
 * and nothing says so until the context runs out. `cycle begin` runs inside the session, so it
 * can see them: the window and start's idle-compaction mark are in its environment, and the
 * model is on the last reply in the session log. A bot cannot fix either from inside; it tells its operator, once.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { autocompactTokens, IDLE_COMPACTION_ENV } from "./commands/start.js";
import { gitPath } from "./repo.js";
import { MODE_MODEL, type Settings } from "./settings.js";
import { WORKTREE_HOOKS_ENV } from "./treehouse.js";
import { KIT_HOOKS_ENV } from "./commands/hook.js";

export const WINDOW_ENV = "CLAUDE_CODE_AUTO_COMPACT_WINDOW";

/** "opus[1m]" → "opus"; a full id stays whole. */
const cls = (m: string) => m.replace(/\[.*\]$/, "").trim().toLowerCase();

export function modelMatches(want: string, have: string): boolean {
  const w = cls(want);
  const h = cls(have);
  return h === w || h.includes(w) || w.includes(h);
}

/**
 * What differs, as lines; empty when nothing does or when this is not running inside a session
 * (`CLAUDECODE` unset: a timer, a test, a person's shell). `wt`, when given, adds the worktree
 * hooks and root: `root` is the expanded root the settings call for, `hooksInFiles` whether a
 * settings file the session loads carries all three hooks itself. `kitInFiles`, when given, is
 * whether one carries both cold-start hooks; without them and without start's mark, drift says so.
 */
export function sessionDrift(s: Settings, env: NodeJS.ProcessEnv, model: string | null, wt?: { root: string; hooksInFiles: boolean }, kitInFiles?: boolean): string[] {
  if (!env.CLAUDECODE) return [];
  const out: string[] = [];
  const want = autocompactTokens(s.loop.autocompact);
  const have = env[WINDOW_ENV] ? autocompactTokens(env[WINDOW_ENV]!) : null;
  if (want !== null && have !== want) {
    out.push(`compaction window: this session has ${have ?? "none set"}, the ${s.loop.mode} loop calls for ${want}`);
  }
  // start marks the session it launched with idleCompaction false; any other launch has it on
  if (env[IDLE_COMPACTION_ENV] !== "off") {
    out.push("idle compaction: this session was not started with it off, so Claude Code may compact it while it idles between cycles or sleeps");
  }
  const wantModel = s.loop.model ?? MODE_MODEL[s.loop.mode];
  if (model && !modelMatches(wantModel, model)) {
    out.push(`model: this session last replied as ${model}, the ${s.loop.mode} loop calls for ${wantModel}`);
  }
  // the cold-start hooks: start passed them (its mark), or a settings file carries both
  if (kitInFiles === false && env[KIT_HOOKS_ENV] !== "on") {
    out.push("cold-start hooks: this session was not started with them and no settings file carries both, so a compaction or restart writes no pack and no tool waits for it to be read");
  }
  if (wt) {
    if (env[WORKTREE_HOOKS_ENV] !== "on" && !wt.hooksInFiles) {
      out.push("worktree hooks: this session was not started with them, so `git worktree add` is not refused and Claude Code's own worktrees are made outside the pool");
    }
    if (env.TREEHOUSE_ROOT !== wt.root) {
      out.push(`worktree root: this session has TREEHOUSE_ROOT ${env.TREEHOUSE_ROOT ? JSON.stringify(env.TREEHOUSE_ROOT) : "unset"}, opsbot.json calls for ${JSON.stringify(wt.root)}`);
    }
  }
  return out;
}

/**
 * The lines to print now: the drift plus what to do, the first time this drift is seen in this
 * session; nothing on later cycles, so a quiet cycle stays one small call.
 */
export function driftReport(root: string, sessionId: string | null, lines: string[], startLine: string): string[] {
  const marker = gitPath(root, "opsbot-session-drift");
  const sig = `${sessionId ?? "?"}\n${lines.join("\n")}\n`;
  let prev = "";
  try { prev = readFileSync(marker, "utf8"); } catch { /* first time */ }
  if (lines.length === 0) {
    if (prev) try { writeFileSync(marker, ""); } catch { /* a convenience */ }
    return [];
  }
  if (prev === sig) return [];
  try { writeFileSync(marker, sig); } catch { /* shown again next cycle */ }
  return [
    ...lines,
    `The session was not started by \`start\`, or the mode changed since. You cannot change this from inside. Tell your operator once, with the line that fixes it at the next restart: ${startLine}`,
  ];
}
