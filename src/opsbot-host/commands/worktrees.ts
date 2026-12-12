import { AxiError } from "axi-sdk-js";
import { parseArgs, setExit } from "../../opsbot-core/args.js";
import { TREEHOUSE_VERSION } from "../../opsbot-core/treehouse.js";
import { loadHost } from "../host.js";
import { cliInvocation, siblingInvocation } from "../invocation.js";
import { hostRoot, installSteps } from "../worktrees.js";

const USAGE = "worktrees install [--dry-run]";

/** `worktrees install`: treehouse at the pinned version, the root and pool directory, and the root
 * in the user config, environment.d and .bashrc (specs/skills/opsbot-host.md, Worktrees). */
export function worktreesCommand(args: string[]): Record<string, unknown> {
  const [sub, ...rest] = args;
  if (sub !== "install") throw new AxiError(sub ? `unknown worktrees subcommand ${sub}` : "worktrees needs a subcommand", "VALIDATION_ERROR", [`${cliInvocation()} ${USAGE}`]);
  const { flags } = parseArgs(rest, { bool: ["dry-run"] }, USAGE);
  const dry = flags["dry-run"] === true;
  const h = loadHost();
  const info = hostRoot(h); // a bad root stops here, exit 2
  const { steps, rootOnly } = installSteps(h, dry);
  const failed = steps.filter((s) => s.state === "failed");
  setExit(failed.length ? 1 : 0);
  return {
    worktrees: `${dry ? "dry run: " : ""}root ${info.root} (${info.source}) · pool ${info.pool} · treehouse v${TREEHOUSE_VERSION}${failed.length ? ` · ${failed.length} step${failed.length === 1 ? "" : "s"} failed` : ""}`,
    steps: steps.map((s) => ({ piece: s.piece, state: s.state, detail: s.detail })),
    ...(rootOnly.length ? { root_only: rootOnly } : {}),
    help: [
      ...(rootOnly.length ? ["Ask a person with sudo to run the root_only command, then run this again"] : []),
      `Restart the bot's session with \`${siblingInvocation("opsbot-core")} start --continue\` so it carries TREEHOUSE_ROOT and the worktree hooks`,
      `${cliInvocation()} status`,
    ],
  };
}
