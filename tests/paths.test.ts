/**
 * No skill's command is on PATH (specs/architecture.md, The composition): every command the kit
 * prints names it by its real path. This runs what a newcomer runs first (each channel skill's
 * usage, `install --dry-run`, `install` and `status`, the core's and the host's hints) in a
 * throwaway bot repo, with none of the tools those commands would call, and fails on a bare kit
 * command name at a command position.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const REPO = resolve(import.meta.dir, "..");
const CORE_ENTRY = join(REPO, "src", "opsbot-core", "bin.ts");
const HOST_ENTRY = join(REPO, "src", "opsbot-host", "bin.ts");
const NODE = spawnSync("node", ["-p", "process.execPath"], { encoding: "utf8" }).stdout.trim();
const TOOLS = ["opsbot-core", "opsbot-host", "opsbot-slack", "opsbot-github", "opsbot-google", "opsbot-whatsapp", "opsbot-discord"];

/**
 * Lines naming a kit command bare: the name, not inside a path or a unit name (`opsbot-<bot>-…`),
 * followed by a space and a lowercase word, except in prose about the tool itself ("the
 * opsbot-google skill", "written by opsbot-host from").
 */
export function bareNames(text: string): string[] {
  const re = new RegExp(`(?<![\\w/.$~-])(?<!\\b(?:by|the) )(?<!(?:<<<|>>>) )(${TOOLS.join("|")}) (?!skill\\b)[a-z<-]`);
  return text.split("\n").filter((l) => re.test(l));
}

const dirs: string[] = [];
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

/** A bot repo and a PATH with node, git and the basic commands, and none of the kit's tools. */
function setup(): { root: string; home: string; env: Record<string, string> } {
  const home = mkdtempSync(join(tmpdir(), "opsbot-paths-"));
  dirs.push(home);
  const root = join(home, "bot");
  mkdirSync(root);
  spawnSync("git", ["init", "-q", "-b", "main"], { cwd: root });
  writeFileSync(join(root, "opsbot.json"), JSON.stringify({
    name: "examplebot", mark: "🧪", timezone: "UTC", rule_card: "rules.md", gate_word: "GOAHEAD",
    loop: { prompt: "/loop examplebot cycle", autocompact: "300k" }, runtime: { adapter: "herdr", agent: "examplebot" },
  }, null, 2));
  writeFileSync(join(root, "rules.md"), "# Rule card\n");
  for (const a of [["add", "-A"], ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "init"]]) spawnSync("git", a, { cwd: root });
  const bin = join(home, "bin");
  mkdirSync(bin);
  const want = ["bash", "sh", "env", "cat", "cmp", "cp", "chmod", "mkdir", "rm", "mv", "ls", "sed", "grep", "awk", "head", "tail", "sort", "uniq",
    "tr", "cut", "wc", "date", "mktemp", "dirname", "basename", "readlink", "realpath", "stat", "id", "uname", "find", "printf", "test", "touch", "tee", "sleep", "git"];
  for (const t of want) {
    const p = ["/usr/bin", "/bin"].map((d) => join(d, t)).find((x) => existsSync(x));
    if (p && !existsSync(join(bin, t))) symlinkSync(p, join(bin, t));
  }
  symlinkSync(NODE, join(bin, "node"));
  return { root, home, env: { HOME: home, PATH: bin, XDG_CONFIG_HOME: join(home, "config"), XDG_CACHE_HOME: join(home, "cache") } };
}

function sh(cmd: string, args: string[], cwd: string, env: Record<string, string>): string {
  const r = spawnSync(cmd, args, { cwd, env, encoding: "utf8", timeout: 60_000 });
  return `${r.stdout ?? ""}${r.stderr ?? ""}`;
}

describe("printed commands name the kit's commands by their path", () => {
  test("the matcher finds a bare name and passes a path, a unit name and the skill's name", () => {
    expect(bareNames("Then: opsbot-core infra install")).toHaveLength(1);
    expect(bareNames('fix: "opsbot-slack install --force"')).toHaveLength(1);
    expect(bareNames("usage: opsbot-github <command>")).toHaveLength(1);
    expect(bareNames("~/bot/.agents/skills/opsbot-core/scripts/opsbot-core infra install")).toHaveLength(0);
    expect(bareNames("opsbot-examplebot-monitor-10-slack-listener.service inactive")).toHaveLength(0);
    expect(bareNames("install the opsbot-google skill")).toHaveLength(0);
    expect(bareNames("# Written by opsbot-host from opsbot.json")).toHaveLength(0);
    expect(bareNames("# <<< opsbot-host worktrees <<<")).toHaveLength(0);
  });

  for (const skill of ["opsbot-slack", "opsbot-github", "opsbot-google", "opsbot-whatsapp", "opsbot-discord"]) {
    test(`${skill}: usage, install --dry-run, install and status`, () => {
      const { root, env } = setup();
      const cli = join(REPO, "skills", skill, "scripts", skill);
      const sources = skill === "opsbot-google" ? [["--source", "gmail,meet,chat,gmail-read"], ["--source", "gmail-read"]] : [[]];
      const outputs: string[] = [sh("bash", [cli, "--help"], root, env), sh("bash", [cli, "bogus-command"], root, env)];
      if (skill === "opsbot-github") outputs.push(sh("bash", [cli, "merge", "--help"], root, env), sh("bash", [cli, "merge", "12"], root, env));
      for (const src of sources) {
        outputs.push(sh("bash", [cli, "install", "--dry-run", ...src], root, env));
        outputs.push(sh("bash", [cli, "install", ...src], root, env));
        outputs.push(sh("bash", [cli, "status", ...src], root, env));
      }
      const all = outputs.join("\n");
      // the commands did run and print steps (a usage line, the next steps or a fix)
      expect(all).toContain(`${skill}/scripts/${skill}`);
      expect(bareNames(all)).toEqual([]);
    }, 60_000);
  }

  test("the core's hints that name the host name it by its path", () => {
    const { root, env } = setup();
    // no gitsheets-axi on PATH: settings validate names the host's bootstrap
    const out = sh(process.execPath, [CORE_ENTRY, "settings", "validate"], root, { ...env, PATH: `${env.PATH}` });
    expect(out).toContain("opsbot-host/scripts/opsbot-host bootstrap");
    const infra = sh(process.execPath, [CORE_ENTRY, "infra", "status"], root, { ...env, OPSBOT_SYSTEMCTL: "true", OPSBOT_LOGIN_SHELL: "/bin/false" });
    expect(infra).toContain("opsbot-core/scripts/opsbot-core infra install");
    expect(bareNames(out + infra)).toEqual([]);
  });

  test("the host's worktree hint names the core by its path", () => {
    const { root, env } = setup();
    const out = sh(process.execPath, [HOST_ENTRY, "worktrees", "install", "--dry-run"], root, env);
    expect(out).toContain("opsbot-core/scripts/opsbot-core start --continue");
    expect(bareNames(out)).toEqual([]);
  });
});
