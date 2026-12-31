/**
 * init — scaffold a bot in the checkout it runs in: opsbot.json, the rule-card stub, the
 * bin/start shim, CLAUDE.md with its "Routine operations", "What is in your context" and
 * "Skills and specs" sections, and the starter .claude/settings.json. Never overwrites a file;
 * --dry-run prints the plan. Prints the next steps with every file by its absolute path and every
 * command by the path it runs from.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { AxiError } from "axi-sdk-js";
import { parseArgs, usageError } from "../args.js";
import { cliInvocation, collapseHome, skillDir } from "../invocation.js";
import { findRoot } from "../repo.js";
import { SETTINGS_FILE } from "../settings.js";

export const INIT_USAGE = "init [--name <bot>] [--surface slack|whatsapp|google-chat|discord|none] [--dry-run]";

const NAME_RE = /^[a-z][a-z0-9-]{0,31}$/;
const DEFAULT_RULE_CARD = "protocols/rule-card.md";
const DEFAULT_GATE_WORD = "GOAHEAD";
const DEFAULT_MARK = "🤖";

/** The sections init writes into a new CLAUDE.md, in order, and names when an existing one lacks them. */
const CLAUDE_SECTIONS = [
  { title: "Routine operations", heading: /^#+\s*Routine operations\b/im, template: "claude/routine-operations.md" },
  { title: "What is in your context", heading: /^#+\s*What is in your context\b/im, template: "claude/context.md" },
  { title: "Skills and specs", heading: /^#+\s*Skills and specs\b/im, template: "claude/skills-and-specs.md" },
];

export const SURFACES = ["slack", "whatsapp", "google-chat", "discord", "none"] as const;
export type Surface = (typeof SURFACES)[number];

/** The skill each surface is set up with, the guarded post command it allows, and its guide. */
const SURFACE: Record<Exclude<Surface, "none">, { skill: string; post: string | null; guide: string }> = {
  slack: { skill: "opsbot-slack", post: "post", guide: "docs/surfaces/slack.md" },
  whatsapp: { skill: "opsbot-whatsapp", post: "post", guide: "docs/surfaces/whatsapp.md" },
  "google-chat": { skill: "opsbot-google", post: null, guide: "docs/surfaces/google-chat.md" },
  discord: { skill: "opsbot-discord", post: "post", guide: "docs/surfaces/discord.md" },
};
const GUIDES = "https://github.com/JarvusInnovations/opsbots/blob/main/";

/** The checkout's directory name made a bot name, or null when nothing usable is left. */
export function nameFromDir(dir: string): string | null {
  const n = basename(dir)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^[^a-z]+/, "")
    .slice(0, 32)
    .replace(/-+$/, "");
  return NAME_RE.test(n) ? n : null;
}

/** The host's IANA zone, or UTC. */
function hostTimeZone(): string {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return tz && tz !== "Etc/Unknown" ? tz : "UTC";
  } catch {
    return "UTC";
  }
}

function fill(text: string, vars: Record<string, string>): string {
  return text.replace(/\{\{(\w+)\}\}/g, (m, k: string) => vars[k] ?? m);
}

function template(rel: string): string {
  return readFileSync(join(skillDir(), "templates", rel), "utf8");
}

interface Planned {
  path: string; // repo-relative
  content: string;
  mode?: number;
}

export function initCommand(args: string[]): Record<string, unknown> {
  const { flags } = parseArgs(args, { bool: ["dry-run"], value: ["name", "surface"] }, INIT_USAGE);
  const root = findRoot();
  if (!root) {
    throw new AxiError("not inside a git checkout", "CANNOT_RUN", [
      "Clone the bot's repo (or run `git init`), then run init from inside it",
    ]);
  }
  const surface = (flags.surface ?? "none") as string;
  if (!(SURFACES as readonly string[]).includes(surface)) {
    throw usageError(`unknown surface ${JSON.stringify(surface)}`, INIT_USAGE, `surfaces: ${SURFACES.join(", ")}`);
  }

  // an opsbot.json already here is the source of the names; init never rewrites it
  const settingsPath = join(root, SETTINGS_FILE);
  let existing: Record<string, unknown> | null = null;
  if (existsSync(settingsPath)) {
    try {
      const v = JSON.parse(readFileSync(settingsPath, "utf8"));
      if (v && typeof v === "object" && !Array.isArray(v)) existing = v as Record<string, unknown>;
    } catch {
      existing = null;
    }
  }

  let name: string;
  if (typeof flags.name === "string") {
    if (!NAME_RE.test(flags.name)) {
      throw usageError(`--name ${JSON.stringify(flags.name)} is not a bot name`, INIT_USAGE, "a bot name is a lowercase letter, then lowercase letters, digits and dashes, at most 32 characters");
    }
    name = flags.name;
  } else if (existing && typeof existing.name === "string" && NAME_RE.test(existing.name)) {
    name = existing.name;
  } else {
    const derived = nameFromDir(root);
    if (!derived) {
      throw usageError(`cannot make a bot name from the directory ${JSON.stringify(basename(root))}`, INIT_USAGE, "Pass --name <bot>");
    }
    name = derived;
  }
  const str = (k: string, d: string) => (existing && typeof existing[k] === "string" && existing[k] ? (existing[k] as string) : d);
  const displayName = str("display_name", existing ? str("name", name) : name);
  const mark = str("mark", DEFAULT_MARK);
  const gateWord = existing ? str("gate_word", "the gate word") : DEFAULT_GATE_WORD;
  const ruleCard = existing ? (typeof existing.rule_card === "string" && existing.rule_card ? existing.rule_card : null) : DEFAULT_RULE_CARD;
  const vars = { name, display_name: displayName, mark, gate_word: gateWord };

  const planned: Planned[] = [];
  if (!existing && !existsSync(settingsPath)) {
    const settings = {
      name,
      display_name: name,
      mark: DEFAULT_MARK,
      timezone: hostTimeZone(),
      rule_card: DEFAULT_RULE_CARD,
      gate_word: DEFAULT_GATE_WORD,
      loop: { mode: "dispatcher", schedule: "monitor" },
      runtime: { adapter: "herdr", agent: name },
      repo_sync: "sync",
    };
    planned.push({ path: SETTINGS_FILE, content: `${JSON.stringify(settings, null, 2)}\n` });
  } else {
    planned.push({ path: SETTINGS_FILE, content: "" }); // exists: listed as skipped
  }
  const outside = !!ruleCard && (isAbsolute(ruleCard) || !resolve(root, ruleCard).startsWith(`${root}/`));
  if (ruleCard && !outside) planned.push({ path: ruleCard, content: fill(template("rule-card.md"), vars) });
  planned.push({ path: "bin/start", content: template("bin/start"), mode: 0o755 });
  const claudeSections = CLAUDE_SECTIONS.map((c) => fill(template(c.template), vars)).join("\n");
  planned.push({ path: "CLAUDE.md", content: `# ${displayName}\n\n${claudeSections}` });
  const cs = JSON.parse(template("claude/settings.json")) as { permissions: { allow: string[] } };
  if (surface !== "none") {
    const s = SURFACE[surface as Exclude<Surface, "none">];
    if (s.post) cs.permissions.allow.push(`Bash(.agents/skills/${s.skill}/scripts/${s.skill} ${s.post}:*)`);
  }
  planned.push({ path: ".claude/settings.json", content: `${JSON.stringify(cs, null, 2)}\n` });

  const wrote: string[] = [];
  const skipped: Array<{ path: string; why: string }> = [];
  for (const f of planned) {
    const abs = resolve(root, f.path);
    if (existsSync(abs)) {
      let why = "exists; left as it is";
      if (f.path === "CLAUDE.md") {
        const text = readFileSync(abs, "utf8");
        const missing = CLAUDE_SECTIONS.filter((c) => !c.heading.test(text));
        if (missing.length) {
          why = missing
            .map((c) => `exists without a "${c.title}" section; paste it from ${collapseHome(join(skillDir(), "templates", ...c.template.split("/")))}`)
            .join("; ");
        }
      }
      skipped.push({ path: f.path, why });
      continue;
    }
    if (!flags["dry-run"]) {
      mkdirSync(dirname(abs), { recursive: true });
      writeFileSync(abs, f.content);
      if (f.mode) chmodSync(abs, f.mode);
    }
    wrote.push(f.path);
  }
  if (existing && !ruleCard) skipped.push({ path: "(rule card)", why: "opsbot.json names no rule_card" });
  if (ruleCard && outside) skipped.push({ path: ruleCard, why: "rule_card is outside the repo; init writes only inside it" });

  const core = cliInvocation();
  const at = (p: string) => collapseHome(resolve(root, p));
  const next: string[] = [];
  const fillIn = [ruleCard, "CLAUDE.md"].filter((p): p is string => !!p && wrote.includes(p));
  if (fillIn.length) next.push(`Replace every TK in ${fillIn.map(at).join(" and ")}`);
  if (wrote.length) {
    const add = [...wrote, ...[".agents", ".claude/skills", "skills-lock.json"].filter((p) => existsSync(join(root, p)))];
    next.push(`cd ${collapseHome(root)} && git add ${add.join(" ")} && git commit -m "feat: ${name} scaffold"`);
  }
  next.push(`${core} settings validate --head`);
  next.push(`${core} start --dry-run`);
  // standard on every bot: it hears its own repository with no setting
  const githubCmd = collapseHome(resolve(skillDir(), "..", "opsbot-github", "scripts", "opsbot-github"));
  if (!existsSync(resolve(skillDir(), "..", "opsbot-github"))) next.push(`npx skills add JarvusInnovations/opsbots -s opsbot-github -y`);
  next.push(`Hear the bot's own repository: ${githubCmd} install, then commit opsbot.d/`);
  if (surface !== "none") {
    const s = SURFACE[surface as Exclude<Surface, "none">];
    const skillCmd = collapseHome(resolve(skillDir(), "..", s.skill, "scripts", s.skill));
    if (!existsSync(resolve(skillDir(), "..", s.skill))) {
      next.push(`npx skills add JarvusInnovations/opsbots -s ${s.skill} -y`);
    }
    next.push(`Set up ${surface} by its guide, ${GUIDES}${s.guide}; its install step is ${skillCmd} install`);
  } else {
    next.push(`Choose a control surface: ${GUIDES}docs/surfaces/ (or rerun with --surface slack|whatsapp|google-chat|discord)`);
  }
  next.push(`Start the session in herdr: ${collapseHome(join(root, "bin", "start"))}`);

  const dry = flags["dry-run"] === true;
  return {
    init: `${dry ? "would write" : "wrote"} ${wrote.length} · skipped ${skipped.length} · bot ${name}${surface !== "none" ? ` · surface ${surface}` : ""}`,
    root: collapseHome(root),
    [dry ? "would_write" : "wrote"]: wrote.length ? wrote : "nothing",
    ...(skipped.length ? { skipped } : {}),
    next: next.map((l, i) => `${i + 1}. ${l}`),
  };
}
