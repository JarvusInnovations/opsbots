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
  /** When `now` is inside a version manager's versioned install: its stable shims directory,
   * the one a fix names, and whether the shim for this command is missing (a reshim is due). */
  shims?: string;
  reshim?: boolean;
  /** For changed: a system copy in place of a managed install (the units may run an older one). */
  downgrade?: boolean;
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

/** A file a version manager runs through its shims: `<D>/installs/<tool>/<version>/…/<cmd>` (the
 * versioned install the shim dispatches to, which the manager puts at the front of the `PATH` of
 * what it runs) or `<D>/plugins/<plugin>/shims/<cmd>`, where `<D>/shims` is a directory. asdf lays
 * its data directory out this way, and so does mise. Null for any other file. */
export function shimFor(file: string): { shims: string; shim: string; present: boolean } | null {
  const m = file.match(/^(.+)\/installs\/[^/]+\/[^/]+\/(?:.*\/)?([^/]+)$/) ?? file.match(/^(.+)\/plugins\/[^/]+\/shims\/([^/]+)$/);
  if (!m) return null;
  const shims = join(m[1]!, "shims");
  try {
    if (!statSync(shims).isDirectory()) return null;
  } catch {
    return null;
  }
  const shim = join(shims, m[2]!);
  return { shims, shim, present: executable(shim) };
}

/** The data directories a versioned entry is recognised under without looking at the disk: a
 * directory named `.asdf`, `asdf` or `mise`, or `$ASDF_DATA_DIR` / `$MISE_DATA_DIR`. */
function managerRoot(d: string): boolean {
  const base = d.split("/").pop() ?? "";
  if (base === ".asdf" || base === "asdf" || base === "mise") return true;
  return [process.env.ASDF_DATA_DIR, process.env.MISE_DATA_DIR].some((x) => x && x.replace(/\/+$/, "") === d);
}

/** For a `host.path_prepend` entry that is a version manager's versioned install directory
 * (`<D>/installs/<tool>/<version>[/…]`), the shims directory to use in its place; else null.
 * `home` expands a leading `~/` for the look at the disk; the answer keeps the entry's own form. */
export function versionedEntry(entry: string, home: string): string | null {
  const m = entry.match(/^(.+)\/installs\/[^/]+\/[^/]+(?:\/.*)?$/);
  if (!m) return null;
  const d = m[1]!;
  const abs = d.startsWith("~/") ? join(home, d.slice(2)) : d === "~" ? home : d;
  let onDisk = false;
  try {
    onDisk = statSync(join(abs, "shims")).isDirectory();
  } catch {
    onDisk = false;
  }
  return onDisk || managerRoot(d) || managerRoot(abs) ? `${d}/shims` : null;
}

/** One warning per versioned entry in `host.path_prepend`: it goes stale on the tool's next upgrade. */
export function prependWarnings(entries: string[], home: string): string[] {
  const out: string[] = [];
  for (const e of entries) {
    const shims = versionedEntry(e, home);
    if (shims) out.push(`host.path_prepend has ${e}, a version manager's versioned install directory: it goes stale when that tool is upgraded, and the units then lose what it held. Put ${shims} there in its place (the shims run whichever version is set)`);
  }
  return out;
}

/** Whether a file is a managed install: a version manager's (its shims or a versioned install), a
 * `shims` directory of any kind, or anything under the bot user's home. The rest (/usr/bin, /opt)
 * is a system copy. */
export function managed(file: string, home: string): boolean {
  if (shimFor(file) !== null) return true;
  if (dirname(file).split("/").pop() === "shims") return true;
  return home !== "" && file.startsWith(`${home}/`);
}

/**
 * One verdict per need. `lost`: a reference resolves it and the rendered PATH does not resolve
 * it at all, so the units would not find it: the only state that refuses. `changed`: the rendered
 * PATH resolves it to another file (a version manager's shim in place of the versioned install a
 * shell had, or a directory put earlier); `downgrade` marks a system copy in place of a managed
 * install, a loud warning but no refusal. `missing`: nothing resolves it.
 */
export function judgeNeeds(needs: Need[], rendered: string, refs: Reference[], home = ""): Verdict[] {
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
      // a version manager's versioned install (on a shell's PATH through asdf exec or a direnv-style
      // export) is reached the stable way through its shim: the fix names the shims, never it
      const via = shimFor(was);
      const extra = via ? { shims: via.shims, ...(via.present ? {} : { reshim: true }) } : {};
      if (r === null) return { ...base, state: "lost", now: was, ref: ref.label, ...extra };
      // the same file by another directory (/bin and /usr/bin on a merged /usr) is no change
      if (real(r) === real(was)) continue;
      if (!changed) {
        changed = { ...base, state: "changed", now: was, ref: ref.label, ...extra };
        if (managed(was, home) && !managed(r, home)) changed.downgrade = true;
      }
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
      if (v.shims && v.reshim) return `${v.command} (${by}): ${v.ref} has ${t(v.now)}, a version manager's versioned install, but ${t(join(v.shims, v.command))} does not exist; run \`asdf reshim\``;
      if (v.shims) {
        return v.rendered
          ? `${v.command} (${by}): ${v.ref} has ${t(v.now)} through a version manager; the rendered PATH lacks ${t(v.shims)} and finds ${t(v.rendered)} instead`
          : `${v.command} (${by}): ${v.ref} has ${t(v.now)} through a version manager; the rendered PATH lacks ${t(v.shims)}`;
      }
      return v.rendered
        ? `${v.command} (${by}): ${v.ref} has ${t(v.now)}; the rendered PATH drops ${t(dirname(v.now!))} and finds ${t(v.rendered)} instead`
        : `${v.command} (${by}): ${v.ref} has ${t(v.now)}; not found on the rendered PATH`;
    case "changed": {
      const line = `${v.command} (${by}): now ${t(v.rendered)}, was ${t(v.now)} (${v.ref})`;
      if (!v.downgrade) return line;
      return `${line}. WARNING: a system copy in place of a managed install, so the units may run an older version; put ${t(v.shims ?? dirname(v.now!))} on the units' PATH (above the guard in ~/.bashrc, or in host.path_prepend)`;
    }
    case "missing":
      return `${v.command} (${by}): not found on any PATH compared; install it`;
    default:
      return `${v.command}: ${t(v.rendered)}`;
  }
}

/** The fix for the lost needs: the directories they come from, as a path_prepend value, and
 * the line in ~/.bashrc to move. */
export function lossFixes(lost: Verdict[], home: string): string[] {
  // a version manager's versioned directory is never the fix: it goes stale on the next upgrade
  const dirs = [...new Set(lost.map((v) => v.shims ?? dirname(v.now!)))].map((d) => tilde(d, home));
  const list = dirs.join(", ");
  const reshim = [...new Set(lost.filter((v) => v.reshim).map((v) => v.command))];
  return [
    ...(reshim.length ? [`Run \`asdf reshim\` as the bot user, so the shims for ${reshim.join(", ")} exist (a tool installed with npm -g needs one)`] : []),
    `Move the line in ~/.bashrc that puts ${dirs.join(" and ")} on PATH above its interactive guard (\`grep -n PATH ~/.bashrc\`), so every non-interactive shell gets it`,
    `Or, where the shell files cannot change, add ${list} to host.path_prepend in opsbot.json (a list of directories) and commit it`,
    "Then run `infra status` again: it recommends `infra install` once nothing would be lost",
  ];
}
