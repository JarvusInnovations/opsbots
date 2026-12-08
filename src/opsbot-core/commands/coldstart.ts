/**
 * cold-start — what the bot reads first after a start, a resume, a clear or a
 * compaction. Prints the reground pack, in order:
 *
 *   1. the rule card (settings.rule_card at HEAD), whole
 *   1.1, 1.2, … the kit's own sections: every references/pack/*.md shipped with
 *      the skill, in order, whole (house style, delegation); they update with
 *      the skill, so no bot copies them into its CLAUDE.md
 *   1.N what the session log says: the operator's messages since the
 *      last compaction verbatim, the last tool calls as data, the bot's last statements as
 *      claims; read from the SessionStart hook's transcript_path (stdin JSON) or --transcript
 *   2. one section per opsbot.d/wake.d/ script, in order, each capped to its
 *      share of the wake budget (WAKE_BUDGET bytes across them all) ("… N more lines")
 *   3. the cycle log's last 48 hours: counts, longest gap, last degraded, outages, and one
 *      line when a memory review is due
 *   4. memory before this point, the auto-memory files included, is untrusted; open the
 *      source before saying
 *
 * --write first makes sure the checkout has .scratch/, excluded through the
 * repository's info/exclude, then writes the pack to
 * .scratch/opsbot-core/reground.md and sets reground.pending beside it, which
 * `gate check` holds until the pack is read whole. Inside the checkout, the
 * read needs no permission beyond the working directory.
 * Never fails a start: a part it cannot read says so in its place.
 *
 * gate check — the PreToolUse body. Exit 0 when nothing is pending, or when
 * this call is a Read of the pack with no offset, limit or pages (which
 * clears the flag); otherwise prints the deny reason and exits 2. A flag left
 * at the pack's earlier home (~/.cache/<bot>/) is honored once the same way.
 */
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseArgs, setExit, usageError } from "../args.js";
import { cliInvocation, skillDir } from "../invocation.js";
import { readEvents, sessionLogSection, sessionLogSectionLib } from "../transcript.js";
import { SCHEDULE_RULES, SLEEP_RULES, WAKE_RULES, readWakeBase, schedulePackLines, wakeFiles, wakeLines } from "../wake.js";
import { gitPath } from "../repo.js";
import { baseEnv, configSnapshot, discover, runScript } from "../lifecycle.js";
import { findRoot, firstLine, iso, nowIso, nowMs, parseIso, showHead } from "../repo.js";
import { SETTINGS_FILE, parseSettingsText, trySettings, withDefaults, type Settings } from "../settings.js";
import { CHECK_OUTCOMES, CYCLE_OUTCOMES, outages, readCycleLog } from "../state.js";
import { activeSleep, sleepSpans, sleepStatusLine } from "../sleep.js";
import { memoryDueLine } from "../memory.js";
import { worktreesLine } from "../worktrees.js";
import { loadRoutines, routineDueLines, type Routines } from "../routines.js";
import { runRecall } from "../record.js";

/** The most due routines the pack names one by one; the rest are counted. */
const PACK_ROUTINES = 5;

/** What the wake.d sections share, in bytes. The rule card, the kit's own sections and the
 * session log are whole and outside it: they are what the bot must read, and a long rule card
 * must not starve what the bot owes of room (one bot's card and the kit's sections alone passed
 * a single 16 000-byte pack budget, leaving each wake section 300 bytes). */
export const WAKE_BUDGET = 6000;
/** The session-log section's own cap; the operator's words come first and whole up to it. */
export const SESSION_LOG_CAP = 4000;
const MIN_SECTION = 300;
const DAY2 = 48 * 3600_000;
const MAX_OUTAGES = 5;

/** The bot's scratch directory, relative to its checkout, and the line that keeps it out of git. */
export const SCRATCH_DIR = ".scratch";
export const SCRATCH_EXCLUDE = ".scratch/";

/** The pack's earlier home, kept only to honor a flag set there before the move. */
export function legacyCacheDir(name: string): string {
  const base = process.env.XDG_CACHE_HOME || join(homedir(), ".cache");
  return join(base, name);
}

/** Create `.scratch/` in the checkout and add `.scratch/` to the repository's info/exclude,
 * each only when missing. The exclude path comes from `git rev-parse --git-path`, so a
 * worktree (where `.git` is a file) writes the shared one. Never `.gitignore`. */
export function ensureScratch(root: string): { dir: string; exclude: string; created: boolean; excluded: boolean } {
  const dir = join(root, SCRATCH_DIR);
  const created = !existsSync(dir);
  mkdirSync(dir, { recursive: true });
  const exclude = gitPath(root, "info/exclude");
  let text = "";
  try { text = readFileSync(exclude, "utf8"); } catch { /* no exclude file yet */ }
  const present = text.split("\n").some((l) => ["/.scratch", "/.scratch/", ".scratch", ".scratch/"].includes(l.trim()));
  if (!present) {
    mkdirSync(dirname(exclude), { recursive: true });
    appendFileSync(exclude, `${text && !text.endsWith("\n") ? "\n" : ""}${SCRATCH_EXCLUDE}\n`);
  }
  return { dir, exclude, created, excluded: !present };
}

/** Where this session's log lives, as the SessionStart hook told cold-start; read by cycle and nudge. */
export interface SessionPointer { transcript_path: string; session_id: string | null; at: string }

export function writeSessionPointer(root: string, p: SessionPointer): void {
  try { writeFileSync(gitPath(root, "opsbot-session"), `${JSON.stringify(p)}\n`); } catch { /* the pointer is a convenience */ }
}

export function sessionPointer(root: string): SessionPointer | null {
  try {
    const v = JSON.parse(readFileSync(gitPath(root, "opsbot-session"), "utf8"));
    return v && typeof v.transcript_path === "string" ? (v as SessionPointer) : null;
  } catch { return null; }
}

/** The pack and its flag: in the checkout's scratch directory, in a folder that is the kit's. */
export function packPaths(root: string): { dir: string; pack: string; pending: string } {
  const dir = join(root, SCRATCH_DIR, "opsbot-core");
  return { dir, pack: join(dir, "reground.md"), pending: join(dir, "reground.pending") };
}

export function legacyPackPaths(name: string): { pack: string; pending: string } {
  const dir = legacyCacheDir(name);
  return { pack: join(dir, "reground.md"), pending: join(dir, "reground.pending") };
}

function bytes(s: string): number {
  return Buffer.byteLength(s, "utf8");
}

/** Keep whole lines within `limit` bytes, then say how many were left out. */
export function capSection(text: string, limit: number): string {
  const lines = text.replace(/\n+$/, "").split("\n");
  if (bytes(lines.join("\n")) <= limit) return lines.join("\n");
  const kept: string[] = [];
  let used = 0;
  const tailRoom = 40;
  for (const l of lines) {
    const b = bytes(l) + 1;
    if (used + b > limit - tailRoom) break;
    kept.push(l);
    used += b;
  }
  if (kept.length === 0 && lines.length > 0) {
    // one line longer than the share: cut it
    kept.push(Buffer.from(lines[0]!, "utf8").subarray(0, Math.max(0, limit - tailRoom)).toString("utf8").replace(/�$/, ""));
  }
  const more = lines.length - kept.length;
  return `${kept.join("\n")}\n… ${more} more line${more === 1 ? "" : "s"}`;
}

export function logSummary(root: string, now: number): string[] {
  const all = readCycleLog(root).filter((l) => {
    const t = parseIso(l.at);
    return t !== null && t >= now - DAY2;
  });
  const checks = all.filter((l) => CHECK_OUTCOMES.includes(l.outcome));
  const out: string[] = [];
  if (checks.length === 0) out.push("no cycles in the last 48 hours");
  else {
    const count = (o: string) => checks.filter((c) => c.outcome === o).length;
    const items = checks.reduce((a, c) => a + Number(c.new ?? 0), 0);
    out.push(
      `cycles ${checks.length} · nothing new ${count("nothing-new")} · new ${count("new")} · degraded ${count("degraded")} · items ${items}`,
    );
    // a sleep...wake span is intended silence: the stretch that starts at a sleep line is no gap
    const times = all
      .filter((l) => CYCLE_OUTCOMES.includes(l.outcome) || l.outcome === "sleep" || l.outcome === "wake")
      .map((l) => ({
        t: parseIso(l.outcome === "wake" && typeof l.woken_at === "string" ? l.woken_at : l.at) ?? parseIso(l.at)!,
        sleep: l.outcome === "sleep",
      }))
      .sort((a, b) => a.t - b.t);
    let gap = 0;
    let from = 0;
    for (let i = 1; i < times.length; i++) {
      if (times[i - 1]!.sleep) continue;
      if (times[i]!.t - times[i - 1]!.t > gap) {
        gap = times[i]!.t - times[i - 1]!.t;
        from = times[i - 1]!.t;
      }
    }
    if (times.length > 1) out.push(`longest gap ${Math.floor(gap / 60_000)} min, from ${iso(from)}`);
    const spans = sleepSpans(all);
    if (spans.length) {
      const asleep = spans.reduce((a, sp) => a + ((sp.to ? parseIso(sp.to)! : now) - parseIso(sp.from)!), 0);
      out.push(`slept ${spans.length} time${spans.length === 1 ? "" : "s"}, ${Math.floor(asleep / 60_000)} min in all${spans[spans.length - 1]!.to ? "" : ", asleep now"}`);
    }
    const last = checks[checks.length - 1]!;
    out.push(`last cycle ${last.at} · ${last.outcome}`);
    const lastDeg = [...checks].reverse().find((c) => c.outcome === "degraded");
    if (lastDeg) {
      const f = Array.isArray(lastDeg.failed) ? (lastDeg.failed as Array<{ input?: string }>).map((x) => x.input).join(", ") : "";
      out.push(`last degraded ${lastDeg.at}: ${f}`);
    }
  }
  const recent = outages(root).filter((o) => {
    const t = parseIso(o.at);
    return (t !== null && t >= now - DAY2) || o.ended === null;
  });
  if (recent.length === 0) out.push("outages: none recorded");
  else {
    out.push(`outages: ${recent.length}`);
    const shown = recent.slice(-MAX_OUTAGES);
    if (recent.length > shown.length) out.push(`  … ${recent.length - shown.length} earlier: outage list`);
    for (const o of shown) {
      out.push(`  ${o.kind} from ${o.started} to ${o.ended ?? "OPEN"}${o.note ? `: ${o.note}` : ""}`.slice(0, 200));
    }
  }
  return out;
}

/** The bot's repository tags under the references section: a line and a table, or nothing. */
export function referenceTags(repos: Record<string, string> = {}): string {
  const tags = Object.entries(repos);
  if (tags.length === 0) return "";
  return ["Your tags:", "", "| Tag | Repository |", "| --- | --- |", ...tags.map(([t, r]) => `| \`${t}\` | \`${r}\` |`)].join("\n");
}

/** The kit's own pack sections: references/pack/*.md next to the running skill, lexical
 * order, each whole, titled by its first H1 (else its file name), leading HTML comment
 * dropped. `OPSBOT_PACK_DIR` overrides the directory (tests, a bot that ships its own).
 * `NN-references.md` gets the bot's tags (`references.repos`) appended when it has any. */
export function kitSections(mode?: string, opts: { memory?: boolean; routines?: boolean; repos?: Record<string, string> } = {}): { title: string; body: string }[] {
  const dir = process.env.OPSBOT_PACK_DIR || join(skillDir(), "references", "pack");
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".md"))
    // NN-mode-<mode>.md belongs to one loop mode; every other section rides every pack
    .filter((f) => { const m = f.match(/^\d+[-_]mode-([a-z]+)\.md$/); return !m || m[1] === (mode ?? "strategist"); })
    // NN-memory.md rides only while auto memory is on
    .filter((f) => opts.memory !== false || !/^\d+[-_]memory\.md$/.test(f))
    // NN-routines.md rides only when the bot has a routine definition of its own
    .filter((f) => opts.routines === true || !/^\d+[-_]routines\.md$/.test(f))
    .sort()
    .map((f) => {
      let text = readFileSync(join(dir, f), "utf8").replace(/^\s*<!--[\s\S]*?-->\s*/, "");
      const m = text.match(/^#\s+(.+)$/m);
      const title = m ? m[1]!.trim() : f.replace(/^\d+[-_]/, "").replace(/\.md$/, "");
      if (m) text = text.replace(m[0], "").replace(/^\n+/, "");
      let body = text.replace(/\n+$/, "");
      const tags = /^\d+[-_]references\.md$/.test(f) ? referenceTags(opts.repos) : "";
      if (tags) body = `${body}\n\n${tags}`;
      return { title, body };
    });
}

export function buildPack(root: string, s: Settings, settingsText: string | null, transcript?: string, sessionLog?: string | null): string {
  const now = nowMs();
  const head = `═══ Cold start, ${nowIso()}. Read all of this before acting. Until you have, what you remember is untrusted.\n`;

  let card: string;
  if (!s.rule_card) card = "═══ 1. The rule card\n(no rule_card is set in opsbot.json: say so to the operator in their channel)";
  else {
    const text = showHead(root, s.rule_card);
    card =
      text === null
        ? `═══ 1. The rule card (${s.rule_card})\n(the rule card is not committed at HEAD: say so to the operator in their channel)`
        : `═══ 1. The rule card (${s.rule_card})\n${text.replace(/\n+$/, "")}`;
  }

  let routines: Routines | null = null;
  try {
    routines = loadRoutines(root, s, now);
  } catch {
    routines = null;
  }
  const kit = kitSections(s.loop.mode, { memory: s.memory !== null, routines: (routines?.files ?? 0) > 0, repos: s.references.repos }).map((k, i) => `═══ 1.${i + 1} ${k.title} (the kit's; updates with the skill)\n${k.body}`);
  if (transcript) {
    const body = sessionLog ?? sessionLogSection(transcript, { loopPrompt: s.loop.prompt });
    if (body) kit.push(`═══ 1.${kit.length + 1} Before this start\n${capSection(body, SESSION_LOG_CAP)}`);
  }
  if (s.loop.schedule === "monitor") {
    // one monitor is the schedule and the live wake, with or without wake files
    const evs = transcript ? readEvents(transcript) : null;
    const slept = activeSleep(root, s);
    const state = slept
      ? [`${sleepStatusLine(s, slept)}; arm nothing now: when the loop prompt arrives, run \`cycle begin\``]
      : schedulePackLines(s, evs && evs.length ? evs : null, now);
    const lines = [...state, ...SCHEDULE_RULES, ...(s.sleep ? SLEEP_RULES : [])];
    kit.push(`═══ 1.${kit.length + 1} The schedule and live wake (arm it before anything else)\n${lines.join("\n")}`);
  } else if (wakeFiles(s).length) {
    const evs = transcript ? readEvents(transcript) : null;
    const lines = [...wakeLines(s, evs && evs.length ? evs : null, now, null, readWakeBase(root)), ...WAKE_RULES];
    kit.push(`═══ 1.${kit.length + 1} The live wake (arm it before anything else)\n${lines.join("\n")}`);
  }

  const scripts = discover(root, "wake").scripts;
  const recalls = s.record.recall.filter((r) => r.at === "cold-start");
  const summaryNo = 2 + scripts.length + recalls.length;
  const memoryDue = memoryDueLine(root, s, now, cliInvocation());
  const due = routines ? routineDueLines(routines, s, cliInvocation()) : [];
  const routineLines: string[] = [];
  if (due.length) {
    routineLines.push(`routines due: ${due.length}`, ...due.slice(0, PACK_ROUTINES).map((l) => `  ${l}`));
    if (due.length > PACK_ROUTINES) routineLines.push(`  … ${due.length - PACK_ROUTINES} more: \`${cliInvocation()} routines due\``);
  }
  if (routines?.problems.length) routineLines.push(`routines: ${routines.problems.length} problem${routines.problems.length === 1 ? "" : "s"} in the definitions or runs; \`${cliInvocation()} routines validate --head\``);
  let worktrees: string | null = null;
  try {
    worktrees = worktreesLine(root, now, cliInvocation());
  } catch {
    worktrees = null;
  }
  const summary = `═══ ${summaryNo}. The cycle log, last 48 hours\n${[...logSummary(root, now), ...(memoryDue ? [memoryDue] : []), ...routineLines, ...(worktrees ? [worktrees] : [])].join("\n")}`;
  const foot = "═══ What you remember is untrusted, your memory files included; the record and your session log are sources, and the operator's own words in them outrank everything else. Open the source before saying what a record holds, what was decided, or what was sent.";

  // the wake.d sections, then each cold-start recall's rows: one budget across them all
  const producers: Array<{ title: string; body: () => string }> = [];
  if (scripts.length) {
    const configPath = settingsText !== null ? configSnapshot(root, settingsText) : join(root, SETTINGS_FILE);
    for (const sc of scripts) {
      producers.push({
        title: sc.name.replace(/^\d+[-_]/, ""),
        body: () => {
          const r = runScript(sc, root, baseEnv(root, s, configPath, "wake"));
          let body = r.stdout.trim();
          if (r.code !== 0) {
            body = `(wake.d/${sc.name} failed, exit ${r.code}: ${firstLine(r.stderr) || "no message"})${body ? `\n${body}` : ""}`;
          }
          return body || "(nothing)";
        },
      });
    }
  }
  for (const rc of recalls) {
    producers.push({
      title: `${rc.title} (the record: ${rc.sheet})`,
      body: () => {
        const o = runRecall(root, rc, now, s.timezone);
        if (!o.ok) return o.lines.join("\n");
        if (o.count === 0) return `(no rows in ${rc.sheet} match ${o.filter})`;
        return [`${o.count} row${o.count === 1 ? "" : "s"} in ${rc.sheet} match ${o.filter}`, ...o.lines].join("\n");
      },
    });
  }
  const sections: string[] = [];
  let remaining = WAKE_BUDGET;
  producers.forEach((p, i) => {
    const title = `═══ ${i + 2}. ${p.title}`;
    const share = Math.max(MIN_SECTION, Math.floor(remaining / (producers.length - i)) - bytes(title) - 1);
    const section = `${title}\n${capSection(p.body(), share)}`;
    remaining -= bytes(section) + 2;
    sections.push(section);
  });
  return [head, card, ...kit, ...sections, summary, foot].join("\n\n").replace(/\n{3,}/g, "\n\n") + "\n";
}

export async function coldStartCommand(args: string[]): Promise<string> {
  const { flags } = parseArgs(args, { bool: ["write"], value: ["transcript"] }, "cold-start [--write] [--transcript <jsonl>]");
  let transcript = typeof flags.transcript === "string" ? flags.transcript : undefined;
  let sessionId: string | null = null;
  if (!transcript) {
    // The SessionStart hook hands us JSON on stdin with transcript_path (and session_id, source).
    try {
      const raw = (await readStdin()).trim();
      if (raw) {
        const v = JSON.parse(raw);
        if (v && typeof v.transcript_path === "string") transcript = v.transcript_path;
        if (v && typeof v.session_id === "string") sessionId = v.session_id;
      }
    } catch { /* no payload or not JSON: no session-log section */ }
  }
  setExit(0);
  const root = findRoot();
  if (!root) return "cold-start: not inside a git checkout, so there is no pack to read.";
  if (transcript) writeSessionPointer(root, { transcript_path: transcript, session_id: sessionId, at: nowIso() });
  const text = showHead(root, SETTINGS_FILE);
  let s: Settings | null = null;
  if (text !== null) {
    const { raw, problems } = parseSettingsText(text, SETTINGS_FILE);
    if (raw && problems.length === 0) s = withDefaults(raw, root);
  }
  s ??= trySettings(root);
  if (!s) {
    return `cold-start: ${SETTINGS_FILE} is missing or invalid at HEAD, so the pack cannot be built. Say so to the operator in their channel, and run \`settings validate\`.`;
  }
  // The library's section when it can read the log; the kit's own reader otherwise.
  const libSection = transcript ? await sessionLogSectionLib(transcript, { loopPrompt: s.loop.prompt }) : null;
  const pack = buildPack(root, s, text, transcript, libSection);
  if (!flags.write) return pack.replace(/\n$/, "");
  ensureScratch(root);
  const { dir, pack: packFile, pending } = packPaths(root);
  mkdirSync(dir, { recursive: true });
  writeFileSync(packFile, pack);
  writeFileSync(pending, `${nowIso()}\n`);
  // the new pack supersedes any flag left at the earlier home; the old pack file is left alone
  try { rmSync(legacyPackPaths(s.name).pending, { force: true }); } catch { /* not ours to fail on */ }
  return [
    `═══ READ THE WHOLE PACK BEFORE ANYTHING ELSE: Read ${packFile} now, whole (no offset or limit).`,
    "═══ Every other tool is refused until you do (gate check). This hook output may be cut short; the file is not.",
    "",
    pack.replace(/\n$/, ""),
  ].join("\n");
}

// ------------------------------------------------------------- gate check

async function readStdin(): Promise<string> {
  if (process.stdin.isTTY) return "";
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

export async function gateCommand(args: string[]): Promise<Record<string, unknown> | string> {
  const [sub, ...rest] = args;
  if (sub !== "check") {
    throw usageError(sub ? `unknown gate subcommand ${sub}` : "gate needs a subcommand", "gate check");
  }
  parseArgs(rest, {}, "gate check");
  setExit(0);
  const root = findRoot();
  if (!root) return { gate: "open (not inside a git checkout)" };
  const s = trySettings(root);
  if (!s) return { gate: "open (no settings)" };
  // the flag in the checkout; else one left at the pack's earlier home, honored once
  const current = packPaths(root);
  const legacy = legacyPackPaths(s.name);
  const { pack, pending } = existsSync(current.pending) ? current : existsSync(legacy.pending) ? legacy : current;
  if (!existsSync(pending)) return { gate: "open" };
  let packSize = 0;
  try {
    packSize = statSync(pack).size;
  } catch {
    packSize = 0;
  }
  if (packSize === 0) {
    // no pack to read: never lock the session
    rmSync(pending, { force: true });
    return { gate: "open (no pack to read; flag cleared)" };
  }
  let input: Record<string, unknown> = {};
  try {
    input = JSON.parse((await readStdin()) || "{}");
  } catch {
    input = {};
  }
  const tool = String(input.tool_name ?? "");
  const ti = (input.tool_input ?? {}) as Record<string, unknown>;
  const path = typeof ti.file_path === "string" ? ti.file_path : "";
  const partial = ti.offset !== undefined || ti.limit !== undefined || ti.pages !== undefined;
  if (tool === "Read" && path && resolve(path) === resolve(pack) && !partial) {
    rmSync(pending, { force: true });
    return { gate: "open (pack read whole; flag cleared)" };
  }
  const reason = `Reground first: Read ${pack} whole (no offset or limit) before any other tool. The hook output you saw may have been cut short; the file holds the rule card, what is owed and the live state.`;
  process.stderr.write(`${reason}\n`);
  setExit(2);
  return { gate: "denied", reason };
}

