/**
 * The kit's commands are not on PATH (specs/architecture.md, The composition): every command
 * this skill prints names one by its real path, found from this file's own place in the skills
 * directory (bundled: skills/opsbot-discord/scripts/opsbot-discord.mjs; unbundled, in tests:
 * src/opsbot-discord/, beside the repo's skills/), with the home directory shown as `~`.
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

export const DISCORD_CMD = kitCmd("opsbot-discord");
export const CORE_CMD = kitCmd("opsbot-core");
