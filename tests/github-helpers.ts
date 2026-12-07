/**
 * Shared set-up for the opsbot-github tests: a throwaway bot checkout, a world file the stand-in
 * `gh` (tests/fixtures/github/gh) answers from, and a wrapper that runs that stand-in with the
 * world and a call log baked in, so it works even from a script that clears its environment.
 * Every name, login and repo here is invented.
 */
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

export const SKILL = resolve(import.meta.dir, "..", "skills", "opsbot-github");
export const CLI = join(SKILL, "scripts/opsbot-github");
export const STUB = resolve(import.meta.dir, "fixtures", "github", "gh");
export const NODE = spawnSync("node", ["-p", "process.execPath"], { encoding: "utf8" }).stdout.trim();

export interface Env {
  dir: string;
  root: string;
  home: string;
  gh: string;
  worldPath: string;
  logPath: string;
  world(): any;
  setWorld(w: any): void;
  calls(): string[][];
  settings(s: any): void;
  run(file: string, env?: Record<string, string>, args?: string[]): { status: number | null; stdout: string; stderr: string; items: any[] };
  cleanup(): void;
}

export function setup(world: any = {}, settings: any = {}): Env {
  const dir = mkdtempSync(join(tmpdir(), "opsbot-github-"));
  const root = join(dir, "bot");
  const home = join(dir, "home");
  mkdirSync(root);
  mkdirSync(home);
  const worldPath = join(dir, "world.json");
  const logPath = join(dir, "gh.log");
  writeFileSync(worldPath, JSON.stringify(world));
  const gh = join(dir, "bin", "gh");
  mkdirSync(join(dir, "bin"));
  writeFileSync(gh, `#!/bin/bash\nSTUB_GH_WORLD=${JSON.stringify(worldPath)} STUB_GH_LOG=${JSON.stringify(logPath)} exec ${JSON.stringify(NODE)} ${JSON.stringify(STUB)} "$@"\n`);
  chmodSync(gh, 0o755);
  const g = (...a: string[]) => spawnSync("git", a, { cwd: root, encoding: "utf8" });
  g("init", "-q", "-b", "main");
  g("config", "user.name", "Test");
  g("config", "user.email", "test@example.invalid");
  g("config", "commit.gpgsign", "false");
  const env: Env = {
    dir, root, home, gh, worldPath, logPath,
    world: () => JSON.parse(readFileSync(worldPath, "utf8")),
    setWorld: (w) => writeFileSync(worldPath, JSON.stringify(w)),
    calls: () => (existsSync(logPath) ? readFileSync(logPath, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []),
    settings: (s) => writeFileSync(join(root, "opsbot.json"), JSON.stringify({ name: "testbot", mark: "🧪", ...s }, null, 2)),
    run(file, extra = {}, args = []) {
      const r = spawnSync(file, args, {
        cwd: root, encoding: "utf8", timeout: 60000,
        env: { PATH: `${join(dir, "bin")}:${dirname(NODE)}:${process.env.PATH}`, HOME: home, OPSBOT_ROOT: root, OPSBOT_CONFIG: join(root, "opsbot.json"), OPSBOT_NAME: "testbot", OPSBOT_MARK: "🧪", OPSBOT_GH: gh, ...extra },
      });
      const items = String(r.stdout || "").split("\n").filter((l) => l.startsWith("{")).map((l) => JSON.parse(l));
      return { status: r.status, stdout: r.stdout, stderr: r.stderr, items };
    },
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
  env.settings({ streams: { github: settings } });
  return env;
}

// ------------------------------------------------------------------ world builders

export const T = (min: number) => new Date(Date.parse("2026-11-20T12:00:00Z") + min * 60000).toISOString().replace(/\.000Z$/, "Z");
export const SINCE = T(0);
export const person = (login: string) => ({ __typename: "User", login });
export const botUser = (login: string) => ({ __typename: "Bot", login });

export function issue(n: number, o: any = {}) {
  return { number: n, type: "issue", title: `Issue ${n}`, state: "OPEN", createdAt: T(-600), updatedAt: T(10), body: "", author: person("alice"), timeline: [], ...o };
}
export function pr(n: number, o: any = {}) {
  return { number: n, type: "pr", title: `Change ${n}`, state: "OPEN", isDraft: false, createdAt: T(-600), updatedAt: T(10), body: "", author: person("alice"), timeline: [], ...o };
}
export const comment = (id: number, min: number, login: string, body: string, author: any = person(login)) =>
  ({ __typename: "IssueComment", databaseId: id, url: `https://github.com/x/c${id}`, body, createdAt: T(min), author });
export const review = (id: number, min: number, login: string, state: string, body = "", comments: any[] = []) =>
  ({ __typename: "PullRequestReview", id: `R${id}`, databaseId: id, url: `https://github.com/x/r${id}`, body, state, submittedAt: T(min), createdAt: T(min), author: person(login), comments });
export const rc = (id: number, min: number, login: string, path: string, line: number | null, body: string, o: any = {}) =>
  ({ databaseId: id, url: `https://github.com/x/rc${id}`, body, path, line, originalLine: o.originalLine ?? line, createdAt: T(min), author: person(login), replyTo: o.replyTo ?? null });
export const ev = (type: string, min: number, login: string) => ({ __typename: type, id: `E${type}${min}`, createdAt: T(min), actor: person(login) });
