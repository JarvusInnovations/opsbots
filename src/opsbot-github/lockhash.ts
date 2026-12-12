/**
 * The `computedHash` `npx skills` writes into skills-lock.json for an installed skill folder,
 * recomputed. Two framings are known and the lock does not say which wrote it:
 *
 *   current: every file but metadata.json, .git/, __pycache__/ and __pypackages__/; sorted by
 *            the path's bytes; for each, path NUL length NUL bytes (CRLF made LF unless the
 *            file holds a NUL); SHA-256.
 *   legacy:  every file but .git/ and node_modules/; sorted with localeCompare; for each, path
 *            then bytes, no separator; SHA-256.
 *
 * Reported by `opsbot-github merge`, never a gate (specs/skills/opsbot-github.md): the bot
 * writes its own lock, so a match proves only that the two agree.
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { join } from "node:path";

interface File {
  path: string;
  content: Buffer;
}

function collect(dir: string, prefix: string, skip: (name: string, isDir: boolean) => boolean, out: File[], seen: Set<string>): void {
  const real = realpathSync(dir);
  if (seen.has(real)) return;
  const branch = new Set(seen).add(real);
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, e.name);
    let isDir = e.isDirectory();
    if (e.isSymbolicLink()) {
      try {
        isDir = statSync(full).isDirectory();
      } catch {
        continue;
      }
    } else if (!isDir && !e.isFile()) continue;
    if (skip(e.name, isDir)) continue;
    if (isDir) collect(full, `${prefix}${e.name}/`, skip, out, branch);
    else out.push({ path: `${prefix}${e.name}`, content: readFileSync(full) });
  }
}

function lf(b: Buffer): Buffer {
  if (b.includes(0) || !b.includes("\r\n")) return b;
  return Buffer.from(b.toString("latin1").replaceAll("\r\n", "\n"), "latin1");
}

export function currentHash(dir: string): string {
  const files: File[] = [];
  collect(dir, "", (n, d) => n === "metadata.json" || (d && [".git", "__pycache__", "__pypackages__"].includes(n)), files, new Set());
  const entries = files.map((f) => ({ path: Buffer.from(f.path, "utf8"), content: lf(f.content) }));
  entries.sort((a, b) => Buffer.compare(a.path, b.path));
  const h = createHash("sha256");
  for (const e of entries) {
    h.update(e.path);
    h.update("\0");
    h.update(String(e.content.length));
    h.update("\0");
    h.update(e.content);
  }
  return h.digest("hex");
}

export function legacyHash(dir: string): string {
  const files: File[] = [];
  collect(dir, "", (n, d) => d && (n === ".git" || n === "node_modules"), files, new Set());
  files.sort((a, b) => a.path.localeCompare(b.path));
  const h = createHash("sha256");
  for (const f of files) {
    h.update(f.path);
    h.update(f.content);
  }
  return h.digest("hex");
}

/** Which framing reproduces `want` for the folder, or null when neither does. */
export function lockHashMatch(dir: string, want: unknown): "current" | "legacy" | null {
  if (typeof want !== "string") return null;
  try {
    if (currentHash(dir) === want) return "current";
    if (legacyHash(dir) === want) return "legacy";
  } catch {
    return null;
  }
  return null;
}
