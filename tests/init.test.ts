import { afterEach, describe, expect, test } from "bun:test";
import { accessSync, constants, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decode } from "@toon-format/toon";
import { REPO, cli, git, hostEnv, makeBot, setSettings, type Bot } from "./helpers";

const made: string[] = [];
let bot: Bot | undefined;
afterEach(() => {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
  bot?.cleanup();
  bot = undefined;
});

/** An empty git repo in a directory named `dir`. */
function emptyRepo(dir = "my-bot"): string {
  const home = mkdtempSync(join(tmpdir(), "opsbot-init-"));
  made.push(home);
  const root = join(home, dir);
  mkdirSync(root);
  git(root, "init", "-q", "-b", "main");
  git(root, "config", "user.name", "Test");
  git(root, "config", "user.email", "test@example.invalid");
  git(root, "config", "commit.gpgsign", "false");
  return root;
}

// the host env (a stand-in agent-recall-axi on PATH and the login PATH) sits beside the repo
const run = (root: string, args: string[]) => cli(null, args, { cwd: root, env: hostEnv(join(root, "..")) });
const FILES = ["opsbot.json", "protocols/rule-card.md", "bin/start", "CLAUDE.md", ".claude/settings.json"];

describe("init", () => {
  test("in an empty repo writes the five files; after a commit settings validate --head passes and start --dry-run would run", () => {
    const root = emptyRepo();
    const r = run(root, ["init"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("init: wrote 5 · skipped 0 · bot my-bot");
    for (const f of FILES) expect(existsSync(join(root, f))).toBe(true);
    accessSync(join(root, "bin", "start"), constants.X_OK);

    const s = JSON.parse(readFileSync(join(root, "opsbot.json"), "utf8"));
    expect(s.name).toBe("my-bot");
    expect(s.runtime).toEqual({ adapter: "herdr", agent: "my-bot" });
    expect(s.rule_card).toBe("protocols/rule-card.md");
    expect(readFileSync(join(root, "protocols/rule-card.md"), "utf8")).toContain("# my-bot: rule card");
    const claude = readFileSync(join(root, "CLAUDE.md"), "utf8");
    expect(claude).toMatch(/^## Routine operations$/m);
    expect(claude).toMatch(/^## What is in your context, and how to get back what is not$/m);
    expect(claude).toMatch(/^## Skills and specs$/m);
    expect(claude.indexOf("## What is in your context")).toBeGreaterThan(claude.indexOf("## Routine operations"));
    expect(claude.indexOf("## Skills and specs")).toBeGreaterThan(claude.indexOf("## What is in your context"));
    expect(claude).toContain("templates/skill/");
    expect(claude).toContain("templates/specs/skill.md");
    const cs = JSON.parse(readFileSync(join(root, ".claude/settings.json"), "utf8"));
    expect(cs.autoCompactEnabled).toBe(true);
    expect(cs.permissions.allow).toEqual(["Bash(.agents/skills/opsbot-core/scripts/opsbot-core:*)"]);

    git(root, "add", "-A");
    git(root, "commit", "-q", "-m", "scaffold");
    const v = run(root, ["settings", "validate", "--head"]);
    expect(v.out).toContain("settings: valid · opsbot.json at HEAD");
    expect(v.code).toBe(0);
    const st = run(root, ["start", "--dry-run"]);
    expect(st.code).toBe(0);
    expect(st.out).toContain("start: would run");
    expect(st.out).toContain("my-bot cycle. Follow the opsbot-core skill");
  });

  test("never overwrites: a second run writes nothing and lists five skips", () => {
    const root = emptyRepo();
    run(root, ["init"]);
    writeFileSync(join(root, "protocols/rule-card.md"), "# mine\n");
    const r = run(root, ["init"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("init: wrote 0 · skipped 5");
    expect(readFileSync(join(root, "protocols/rule-card.md"), "utf8")).toBe("# mine\n");
    expect(r.out).not.toContain("git add");
  });

  test("--dry-run writes nothing and prints the plan", () => {
    const root = emptyRepo();
    const r = run(root, ["init", "--dry-run", "--name", "deskbot"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("init: would write 5 · skipped 0 · bot deskbot");
    expect(r.out).toContain("would_write[5]");
    for (const f of FILES) expect(existsSync(join(root, f))).toBe(false);
  });

  test("an existing opsbot.json is kept and its names and rule card path are used; a CLAUDE.md without the section is named", () => {
    const root = emptyRepo();
    writeFileSync(
      join(root, "opsbot.json"),
      JSON.stringify({ name: "helper", display_name: "Desk Helper", mark: "🦉", rule_card: "rules/card.md", gate_word: "ENGAGE", runtime: { agent: "helper" } }),
    );
    writeFileSync(join(root, "CLAUDE.md"), "# Notes\n");
    const r = run(root, ["init"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("bot helper");
    const card = readFileSync(join(root, "rules/card.md"), "utf8");
    expect(card).toContain("You are Desk Helper 🦉");
    expect(card).toContain("writes ENGAGE for");
    expect(existsSync(join(root, "protocols/rule-card.md"))).toBe(false);
    expect(readFileSync(join(root, "CLAUDE.md"), "utf8")).toBe("# Notes\n");
    expect(r.out).toContain('without a \\"Routine operations\\" section; paste it from');
    expect(r.out).toContain("templates/claude/routine-operations.md");
    expect(r.out).toContain('without a \\"What is in your context\\" section; paste it from');
    expect(r.out).toContain("templates/claude/context.md");
    expect(r.out).toContain('without a \\"Skills and specs\\" section; paste it from');
    expect(r.out).toContain("templates/claude/skills-and-specs.md");
  });

  test("a CLAUDE.md with Routine operations but no Skills and specs section is named for that one only", () => {
    const root = emptyRepo();
    writeFileSync(join(root, "CLAUDE.md"), "# Bot\n\n## Routine operations\n\nTK\n");
    const r = run(root, ["init"]);
    expect(r.code).toBe(0);
    expect(readFileSync(join(root, "CLAUDE.md"), "utf8")).toBe("# Bot\n\n## Routine operations\n\nTK\n");
    expect(r.out).toContain("templates/claude/skills-and-specs.md");
    expect(r.out).toContain("templates/claude/context.md");
    expect(r.out).not.toContain("templates/claude/routine-operations.md");
  });

  test("the context section carries the look-before-you-ask line word for word, as the spec quotes it", () => {
    const spec = readFileSync(join(REPO, "specs", "skills", "opsbot-core.md"), "utf8");
    const quoted = spec.match(/^> \*\*Look before you ask\.\*\*[\s\S]*?(?=\n\n)/m)?.[0] ?? "";
    const line = quoted.replace(/^> ?/gm, "").replace(/\s+/g, " ").trim();
    expect(line).toBe(
      "**Look before you ask.** When something is referred to as if you know it and you do not, read the thread from the top, search your own past sessions (`agent-recall-axi`), your record and the chat you may read. Then answer, or ask one narrow question that says what you checked.",
    );
    const template = readFileSync(join(REPO, "skills", "opsbot-core", "templates", "claude", "context.md"), "utf8").replace(/\s+/g, " ");
    expect(template).toContain(line);
    // it points at the pack section that holds the steps
    expect(template).toContain('The pack\'s "Look before you ask" section');
    // the rule card stays as it was: ring 0's line lives in CLAUDE.md
    expect(readFileSync(join(REPO, "skills", "opsbot-core", "templates", "rule-card.md"), "utf8")).not.toContain("Look before you ask");
  });

  test("a rule card path outside the repo is never written", () => {
    const root = emptyRepo();
    writeFileSync(join(root, "opsbot.json"), JSON.stringify({ name: "helper", mark: "🦉", rule_card: "../card.md", runtime: { agent: "helper" } }));
    const r = run(root, ["init"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("rule_card is outside the repo");
    expect(existsSync(join(root, "..", "card.md"))).toBe(false);
  });

  test("the next steps install the GitHub skill's input, by path, so the bot hears its own repository", () => {
    const root = emptyRepo();
    const r = run(root, ["init"]);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/Hear the bot's own repository: \S+\/opsbot-github\/scripts\/opsbot-github install/);
  });

  test("settings validate warns when opsbot-github is installed and its input is not; never a refusal", () => {
    const root = emptyRepo();
    run(root, ["init"]);
    git(root, "add", "-A");
    git(root, "commit", "-q", "-m", "scaffold");
    mkdirSync(join(root, ".agents/skills/opsbot-github"), { recursive: true });
    const v = run(root, ["settings", "validate"]);
    expect(v.code).toBe(0);
    expect(v.out).toContain("opsbot-github is installed but opsbot.d/heartbeat.d/20-github is not");
    mkdirSync(join(root, "opsbot.d/heartbeat.d"), { recursive: true });
    writeFileSync(join(root, "opsbot.d/heartbeat.d/20-github"), "#!/bin/sh\n");
    expect(run(root, ["settings", "validate"]).out).not.toContain("opsbot-github is installed");
  });

  test("--surface slack allows its guarded post and names its install by path", () => {
    const root = emptyRepo();
    const r = run(root, ["init", "--surface", "slack"]);
    expect(r.code).toBe(0);
    const cs = JSON.parse(readFileSync(join(root, ".claude/settings.json"), "utf8"));
    expect(cs.permissions.allow).toContain("Bash(.agents/skills/opsbot-slack/scripts/opsbot-slack post:*)");
    expect(r.out).toMatch(/\S+\/opsbot-slack\/scripts\/opsbot-slack install/);
    const g = run(emptyRepo("other"), ["init", "--surface", "google-chat"]);
    expect(g.code).toBe(0);
    const dRoot = emptyRepo("third");
    expect(run(dRoot, ["init", "--surface", "discord"]).code).toBe(0);
    expect(JSON.parse(readFileSync(join(dRoot, ".claude/settings.json"), "utf8")).permissions.allow).toContain(
      "Bash(.agents/skills/opsbot-discord/scripts/opsbot-discord post:*)",
    );
  });

  test("every next step names a command by its path, never a bare kit command", () => {
    const root = emptyRepo();
    const r = run(root, ["init", "--surface", "whatsapp"]);
    const out = decode(r.out) as { next: string[] };
    for (const line of out.next) {
      const step = line.replace(/^\d+\.\s+/, "");
      expect(step).not.toMatch(/^(opsbot-core|opsbot-host|opsbot-slack|opsbot-whatsapp|opsbot-google|opsbot-github)\b/);
      expect(step).not.toMatch(/(^|[\s:;,])(opsbot-core|opsbot-slack|opsbot-whatsapp) (settings|start|install)/);
    }
    expect(out.next.some((l) => /\/opsbot-core settings validate --head$/.test(l))).toBe(true);
    expect(out.next.some((l) => l.includes(`${root}/bin/start`) || l.includes("/bin/start"))).toBe(true);
  });

  test("bad --name, bad --surface, an unusable directory name and no git checkout are refused (exit 2)", () => {
    const root = emptyRepo();
    expect(run(root, ["init", "--name", "Bad Name"]).code).toBe(2);
    expect(run(root, ["init", "--surface", "teams"]).code).toBe(2);
    const odd = emptyRepo("123");
    const r = run(odd, ["init"]);
    expect(r.code).toBe(2);
    expect(r.out).toContain("--name");
    const bare = mkdtempSync(join(tmpdir(), "opsbot-init-nogit-"));
    made.push(bare);
    const n = cli(null, ["init"], { cwd: bare, env: { GIT_CEILING_DIRECTORIES: tmpdir() } });
    expect(n.code).toBe(2);
    expect(n.out).toContain("not inside a git checkout");
  });
});

describe("settings validate and the rule card", () => {
  test("refuses a rule card missing at HEAD, naming init; notes one only in the working tree", () => {
    bot = makeBot();
    setSettings(bot, { rule_card: "protocols/rule-card.md" });
    const v = cli(bot, ["settings", "validate"]);
    expect(v.code).toBe(1);
    expect(v.out).toContain('rule_card \\"protocols/rule-card.md\\" does not exist at HEAD');
    expect(v.out).toMatch(/opsbot-core init/);

    mkdirSync(join(bot.root, "protocols"));
    writeFileSync(join(bot.root, "protocols", "rule-card.md"), "# card\n");
    const wt = cli(bot, ["settings", "validate"]);
    expect(wt.code).toBe(0);
    expect(wt.out).toContain("is in the working tree but not at HEAD");
    const head = cli(bot, ["settings", "validate", "--head"]);
    expect(head.code).toBe(1);
    expect(head.out).toContain("(it is in the working tree: commit it)");

    git(bot.root, "add", "protocols");
    git(bot.root, "commit", "-q", "-m", "card");
    const ok = cli(bot, ["settings", "validate", "--head"]);
    expect(ok.code).toBe(0);
    expect(ok.out).not.toContain("rule_card");
  });

  test("a missing opsbot.json names init", () => {
    const root = emptyRepo();
    const r = run(root, ["settings", "validate"]);
    expect(r.code).toBe(2);
    expect(r.out).toMatch(/opsbot-core init/);
  });
});
