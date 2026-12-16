/**
 * The units' PATH (specs/skills/opsbot-core.md, *The units' PATH*): what a unit needs on it,
 * where each need resolves, and whether a render would lose one that resolves now.
 */
import { accessSync, closeSync, constants, openSync, readSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";

/** A `requires:` line in a comment: `# requires: gh jq` or `// requires: slack-axi`. */
const REQUIRES_RE = /^\s*(?:#|\/\/)\s*requires:\s*(.*)$/;
/** A command name a `requires:` line may carry: no slash, no space. */
const NAME_RE = /^[A-Za-z0-9._+-]+$/;
/** How far down a script its `requires:` lines are looked for. */
const HEAD_LINES = 30;

/** One command the units need, and who needs it. */
export interface Need {
  /** A bare name, resolved on a PATH, or an absolute file (a shebang's interpreter). */
  command: string;
  by: string[];
}

export type NeedState = "ok" | "changed" | "lost" | "missing";

export interface Verdict {
  command: string;
  by: string[];
  state: NeedState;
  /** Where the rendered PATH resolves it; null when it does not. */
  rendered: string | null;
  /** For changed and lost: where it resolves now, and under which reference. */
  now?: string;
  ref?: string;
}

/** A PATH to compare the render with: the installed units' or the invoking shell's. */
export interface Reference {
  label: string;
  path: string;
}

function headOf(file: string): string {
  let fd: number | undefined;
  try {
    fd = openSync(file, "r");
    const buf = Buffer.alloc(8192);
    const n = readSync(fd, buf, 0, buf.length, 0);
    return buf.subarray(0, n).toString("utf8");
  } catch {
    return "";
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** What one executable file needs: its shebang's interpreter (`env X` gives the name `X`, an
 * absolute interpreter itself) and the names on its `requires:` lines. A binary needs nothing. */
export function scriptNeeds(file: string): string[] {
  const text = headOf(file);
  if (!text.startsWith("#!")) return [];
  const lines = text.split("\n").slice(0, HEAD_LINES);
  const out: string[] = [];
  const words = lines[0]!.slice(2).trim().split(/\s+/).filter(Boolean);
  const interp = words[0];
  if (interp) {
    if (interp.endsWith("/env")) {
      out.push(interp);
      // env's own options come first: -u NAME and -C DIR take an argument, NAME=value sets one
      const rest = words.slice(1);
      for (let i = 0; i < rest.length; i++) {
        const w = rest[i]!;
        if (w === "-u" || w === "--unset" || w === "-C" || w === "--chdir") { i++; continue; }
        if (w.startsWith("-") || w.includes("=")) continue;
        out.push(w);
        break;
      }
    } else out.push(interp);
  }
  for (const l of lines.slice(1)) {
    const m = l.match(REQUIRES_RE);
    if (!m) continue;
    // names up to the first word that is not one (a trailing remark is not a command)
    for (const n of m[1]!.split(/[\s,]+/).filter(Boolean)) {
      if (!NAME_RE.test(n)) break;
      out.push(n);
    }
  }
  return [...new Set(out)];
}

/** Add `who` as needing each of `commands`. */
export function addNeeds(needs: Map<string, Set<string>>, commands: string[], who: string): void {
  for (const c of commands) {
    if (!needs.has(c)) needs.set(c, new Set());
    needs.get(c)!.add(who);
  }
}

function executable(p: string): boolean {
  try {
    if (!statSync(p).isFile()) return false;
    accessSync(p, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** The absolute directories of a PATH, in order (an empty or relative entry is never searched
 * by a unit's exec, so it is left out). */
export function pathDirs(path: string): string[] {
  return path.split(":").filter((d) => d && isAbsolute(d));
}

/** Where `command` resolves on `path`: the first executable `<dir>/<command>`; an absolute
 * command is itself, when executable. Null when it does not resolve. */
export function resolveOn(command: string, path: string): string | null {
  if (command.includes("/")) return executable(command) ? command : null;
  for (const d of pathDirs(path)) {
    const p = join(d, command);
    if (executable(p)) return p;
  }
  return null;
}

function real(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
}

/**
 * One verdict per need. `lost`: a reference resolves it from a directory the rendered PATH does
 * not have, so the units would not find it or would fall through to another file. `changed`:
 * the rendered PATH resolves it to another file because a directory it puts earlier shadows
 * it, the reference's directory still there. `missing`: nothing resolves it.
 */
export function judgeNeeds(needs: Need[], rendered: string, refs: Reference[]): Verdict[] {
  const dirs = new Set(pathDirs(rendered));
  return needs.map((n) => {
    const r = resolveOn(n.command, rendered);
    const base = { command: n.command, by: n.by, rendered: r };
    if (n.command.includes("/")) return { ...base, state: r ? "ok" : "missing" } as Verdict;
    let changed: Verdict | null = null;
    let found = false;
    for (const ref of refs) {
      const was = resolveOn(n.command, ref.path);
      if (!was) continue;
      found = true;
      // the same file by another directory (/bin and /usr/bin on a merged /usr) is not a loss
      const same = r !== null && real(r) === real(was);
      if (!dirs.has(dirname(was)) && !same) return { ...base, state: "lost", now: was, ref: ref.label };
      if (!changed && !same) changed = { ...base, state: "changed", now: was, ref: ref.label };
    }
    if (changed) return changed;
    return { ...base, state: r ? "ok" : found ? "lost" : "missing" } as Verdict;
  });
}

/** The directories `to` has that `from` lacks, and those it drops. */
export function pathDelta(from: string, to: string): { gained: string[]; lost: string[] } {
  const a = pathDirs(from);
  const b = pathDirs(to);
  return { gained: b.filter((d) => !a.includes(d)), lost: a.filter((d) => !b.includes(d)) };
}

/** A path with the home directory as `~`. */
export function tilde(p: string, home: string): string {
  return home && (p === home || p.startsWith(`${home}/`)) ? `~${p.slice(home.length)}` : p;
}

/** `+a +b -c`, or "" when nothing changes. */
export function deltaText(d: { gained: string[]; lost: string[] }, home: string): string {
  return [...d.gained.map((x) => `+${tilde(x, home)}`), ...d.lost.map((x) => `-${tilde(x, home)}`)].join(" ");
}

/** One line per verdict that is not `ok`. */
export function verdictLine(v: Verdict, home: string): string {
  const by = v.by.join(", ");
  const t = (p: string | null | undefined) => (p ? tilde(p, home) : "");
  switch (v.state) {
    case "lost":
      return v.rendered
        ? `${v.command} (${by}): ${v.ref} has ${t(v.now)}; the rendered PATH drops ${t(dirname(v.now!))} and finds ${t(v.rendered)} instead`
        : `${v.command} (${by}): ${v.ref} has ${t(v.now)}; not found on the rendered PATH`;
    case "changed":
      return `${v.command} (${by}): ${t(v.rendered)} in place of ${t(v.now)} (${v.ref}), a directory put earlier shadows it`;
    case "missing":
      return `${v.command} (${by}): not found on any PATH compared; install it`;
    default:
      return `${v.command}: ${t(v.rendered)}`;
  }
}

/** The fix for the lost needs: the directories they come from, as a path_prepend value, and
 * the line in ~/.bashrc to move. */
export function lossFixes(lost: Verdict[], home: string): string[] {
  const dirs = [...new Set(lost.map((v) => dirname(v.now!)))].map((d) => tilde(d, home));
  const list = dirs.join(", ");
  return [
    `Move the line in ~/.bashrc that puts ${dirs.join(" and ")} on PATH above its interactive guard (\`grep -n PATH ~/.bashrc\`), so every non-interactive shell gets it`,
    `Or, where the shell files cannot change, add ${list} to host.path_prepend in opsbot.json (a list of directories) and commit it`,
    "Then run `infra status` again: it recommends `infra install` once nothing would be lost",
  ];
}
