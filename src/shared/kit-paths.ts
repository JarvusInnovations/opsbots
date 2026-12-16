/**
 * The kit's commands are not on PATH (specs/architecture.md, The composition): a bundled skill
 * command names another (or itself) by its real path, found from the running file's place in
 * the skills directory (bundled: skills/<skill>/scripts/<file>.mjs; unbundled, in tests:
 * src/<dir>/, beside the repo's skills/), with the home directory shown as `~`.
 */
import { homedir } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

function skillsDir(): string {
  let self: string;
  try {
    self = fileURLToPath(import.meta.url);
  } catch {
    self = process.argv[1] ?? "";
  }
  if (self.endsWith(".mjs")) return resolve(dirname(self), "..", "..");
  return resolve(dirname(self), "..", "..", "skills");
}

/** A kit skill's command as a runnable path. */
export function kitCmd(tool: string): string {
  const p = resolve(skillsDir(), tool, "scripts", tool);
  const h = homedir();
  const shown = h && p.startsWith(`${h}/`) ? `~${p.slice(h.length)}` : p;
  return /\s/.test(shown) ? `"${shown}"` : shown;
}

/**
 * A kit skill's command where `npx skills` installs it, relative to a bot checkout's root:
 * `.agents/skills/<tool>/scripts/<tool>`. The form the documented allow rules match, printed by
 * a command that runs only from a bot's installed checkout (specs/architecture.md, The
 * composition: the one exception to the real-path rule; today `opsbot-github merge`).
 */
export function installedCmd(tool: string): string {
  return `.agents/skills/${tool}/scripts/${tool}`;
}

/** A file of a kit skill, found the same way: `skills/<skill>/<rel…>` beside the running file's skill. */
export function kitFile(skill: string, ...rel: string[]): string {
  return resolve(skillsDir(), skill, ...rel);
}
