/**
 * The host side of worktrees and the docker group (specs/skills/opsbot-host.md, Worktrees
 * (treehouse), Docker): the root in each place treehouse reads it, `worktrees install`, and the
 * status rows, with stub `treehouse`, `docker` and `id` on PATH and a fake home.
 *
 * The real install is tested from the release archive when `OPSBOT_TEST_TREEHOUSE_ARCHIVE` names
 * a copy of it (the pinned linux archive); without one that test is skipped.
 */
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { dataDiskAdvice, mountOf, tomlRoot, withTomlRoot, withWorktreeBlock, wtBlock, worktreeEnv, type Mount } from "../src/opsbot-host/worktrees";
import { bashrcState } from "../src/opsbot-host/host";

setDefaultTimeout(120_000);

const ENTRY = resolve(import.meta.dir, "..", "src", "opsbot-host", "bin.ts");
const ARCHIVE = process.env.OPSBOT_TEST_TREEHOUSE_ARCHIVE;
let dirs: string[] = [];
afterEach(() => {
  for (const d of dirs) {
    spawnSync("chmod", ["-R", "u+w", d]);
    rmSync(d, { recursive: true, force: true });
  }
  dirs = [];
});

function bot(host: Record<string, unknown>) {
  const h = mkdtempSync(join(tmpdir(), "opsbot-host-wt-"));
  dirs.push(h);
  const root = join(h, "repo");
  mkdirSync(root);
  spawnSync("git", ["init", "-q"], { cwd: root });
  writeFileSync(join(root, "opsbot.json"), JSON.stringify({ name: "testbot", host }));
  const bin = join(h, "bin");
  mkdirSync(bin);
  return { home: h, root, bin };
}

function stub(bin: string, name: string, body: string) {
  writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
  chmodSync(join(bin, name), 0o755);
}

function host(b: { home: string; root: string; bin: string }, args: string[], env: Record<string, string> = {}) {
  const r = spawnSync(process.execPath, [ENTRY, ...args], {
    cwd: b.root,
    encoding: "utf8",
    env: {
      ...process.env, HOME: b.home, PATH: `${b.bin}:/usr/bin:/bin`, SHELL: "/bin/bash", OPSBOT_HOST_UID: "30034", OPSBOT_HOST_TAILNET_IP: "100.64.0.9",
      OPSBOT_VOLATILE_DIRS: "", TREEHOUSE_ROOT: "", ...env,
    },
  });
  return { code: r.status ?? -1, out: r.stdout, err: r.stderr };
}

const row = (out: string, piece: string) => out.split("\n").find((l) => l.trim().startsWith(`${piece},`) || l.trim().startsWith(`"${piece}",`)) ?? "";

describe("the root in its places", () => {
  test("the user config: root set at the top level, the rest kept; replaced, never duplicated", () => {
    expect(tomlRoot(withTomlRoot(null, "/mnt/data/bot"))).toBe("/mnt/data/bot");
    const cfg = 'max_trees = 8\n\n[hooks]\npost_create = ["./x"]\nroot = "not-top-level"\n';
    const once = withTomlRoot(cfg, "/mnt/data/bot");
    expect(once).toContain("max_trees = 8");
    expect(once).toContain('post_create = ["./x"]');
    expect(tomlRoot(once)).toBe("/mnt/data/bot");
    expect(withTomlRoot(once, "/mnt/data/bot")).toBe(once);
    const moved = withTomlRoot(once, "/srv/other");
    expect(tomlRoot(moved)).toBe("/srv/other");
    expect(moved.split("[hooks]")[0]!.match(/^root = /gm)?.length).toBe(1);
    expect(tomlRoot("root = '/single'\n")).toBe("/single");
  });

  test("the .bashrc block goes above the interactive guard and is left alone when it is already right", () => {
    const rc = "# ~/.bashrc\ncase $- in\n    *i*) ;;\n      *) return;;\nesac\nexport TREEHOUSE_ROOT=/old\n";
    const block = wtBlock(worktreeEnv("/mnt/data/bot"));
    const once = withWorktreeBlock(rc, block);
    expect(bashrcState(once, "TREEHOUSE_ROOT")).toEqual({ value: "/mnt/data/bot", beforeGuard: true });
    expect(withWorktreeBlock(once, block)).toBe(once);
    // another block put first later does not make this one move again
    const other = `# >>> other >>>\nexport X=1\n# <<< other <<<\n\n${once}`;
    expect(withWorktreeBlock(other, block)).toBe(other);
  });

  test("a data disk with a directory for this user is advised only when the root shares /", () => {
    const mounts: Mount[] = [
      { device: "/dev/sda", mountpoint: "/", fstype: "ext4" },
      { device: "/dev/sda1", mountpoint: "/boot", fstype: "ext4" },
      { device: "tmpfs", mountpoint: "/run", fstype: "tmpfs" },
      { device: "/dev/sdc", mountpoint: "/mnt/data", fstype: "ext4" },
    ];
    const owned = (p: string) => p === "/mnt/data/bot";
    const o = { mounts, user: "bot", uid: 1001, slashDevice: "/dev/sda", owned };
    expect(dataDiskAdvice({ ...o, rootOnSlash: true })).toBe("/mnt/data/bot");
    expect(dataDiskAdvice({ ...o, rootOnSlash: false })).toBeNull();
    expect(dataDiskAdvice({ ...o, rootOnSlash: true, owned: () => false })).toBeNull();
    expect(dataDiskAdvice({ ...o, rootOnSlash: true, owned: (p) => p === "/mnt/data/home/bot" })).toBe("/mnt/data/home/bot");
    expect(mountOf("/mnt/data/bot/x", mounts)?.mountpoint).toBe("/mnt/data");
    expect(mountOf("/home/bot", mounts)?.mountpoint).toBe("/");
  });
});

describe("worktrees install", () => {
  test("--dry-run writes nothing and prints every step; a root whose parent is not writable gets the root-only command", () => {
    const b = bot({});
    const locked = join(b.home, "locked");
    mkdirSync(locked);
    chmodSync(locked, 0o555);
    writeFileSync(join(b.root, "opsbot.json"), JSON.stringify({ name: "testbot", host: { worktrees: { root: join(locked, "bot") } } }));
    const r = host(b, ["worktrees", "install", "--dry-run"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("would");
    expect(r.out).toContain(`sudo install -d -o`);
    expect(r.out).toContain("root_only");
    expect(r.out).toContain("TREEHOUSE_ROOT");
    expect(existsSync(join(b.home, ".config", "treehouse"))).toBe(false);
    expect(existsSync(join(b.home, ".bashrc"))).toBe(false);
  });

  test("a bad root is refused before anything runs", () => {
    const b = bot({ worktrees: { root: "relative/wt" } });
    const r = host(b, ["worktrees", "install", "--dry-run"]);
    expect(r.code).toBe(2);
    expect(r.out).toContain("absolute");
  });

  test.skipIf(!ARCHIVE)("installs the pinned binary from its archive after checking the hash, makes the root, and a rerun changes nothing; a tampered archive is refused", () => {
    const b = bot({});
    const root = join(b.home, "data", "bot");
    writeFileSync(join(b.root, "opsbot.json"), JSON.stringify({ name: "testbot", host: { worktrees: { root } } }));
    const env = { OPSBOT_TREEHOUSE_URL: `file://${ARCHIVE}`, PATH: `${join(b.home, ".local", "bin")}:${b.bin}:/usr/bin:/bin` };
    const r = host(b, ["worktrees", "install"], env);
    expect(r.code).toBe(0);
    expect(r.out).toContain("SHA-256 checked");
    expect(existsSync(join(b.home, ".local", "bin", "treehouse"))).toBe(true);
    expect(statSync(join(root, ".treehouse")).mode & 0o777).toBe(0o700);
    expect(tomlRoot(readFileSync(join(b.home, ".config", "treehouse", "config.toml"), "utf8"))).toBe(root);
    expect(readFileSync(join(b.home, ".config", "environment.d", "20-opsbot-worktrees.conf"), "utf8")).toContain(`TREEHOUSE_ROOT=${root}`);
    const again = host(b, ["worktrees", "install"], env);
    expect(again.code).toBe(0);
    expect(again.out).not.toContain("added");
    const st = host(b, ["status"], env);
    for (const p of ["treehouse", "worktree root", "worktree pool dir", "treehouse config", "env TREEHOUSE_ROOT (environment.d)", "env TREEHOUSE_ROOT (.bashrc)", "treehouse resolves"]) {
      expect(row(st.out, p)).toContain(",ok,");
    }
    // tampered
    const bad = join(b.home, "bad.tar.gz");
    copyFileSync(ARCHIVE!, bad);
    writeFileSync(bad, Buffer.concat([readFileSync(bad), Buffer.from("x")]));
    rmSync(join(b.home, ".local", "bin", "treehouse"));
    const t = host(b, ["worktrees", "install"], { ...env, OPSBOT_TREEHOUSE_URL: `file://${bad}` });
    expect(t.code).toBe(1);
    expect(t.out).toContain("refused");
    expect(existsSync(join(b.home, ".local", "bin", "treehouse"))).toBe(false);
  });
});

describe("status rows", () => {
  test("treehouse: missing, another version, the pinned one; the root and its pool dir; the resolved root", () => {
    const b = bot({ worktrees: { root: join(tmpdir(), "placeholder") } });
    const root = join(b.home, "wt");
    writeFileSync(join(b.root, "opsbot.json"), JSON.stringify({ name: "testbot", host: { worktrees: { root }, docker: false } }));
    let st = host(b, ["status"]);
    expect(row(st.out, "treehouse")).toContain(",missing,");
    expect(row(st.out, "worktree root")).toContain(",missing,");
    stub(b.bin, "treehouse", 'echo "v3.0.0"');
    st = host(b, ["status"]);
    expect(row(st.out, "treehouse")).toContain(",differs,");
    stub(b.bin, "treehouse", 'echo "v3.1.8"');
    mkdirSync(join(root, ".treehouse"), { recursive: true, mode: 0o755 });
    chmodSync(join(root, ".treehouse"), 0o755);
    st = host(b, ["status"]);
    expect(row(st.out, "treehouse")).toContain(",ok,");
    expect(row(st.out, "worktree root")).toContain(",ok,");
    expect(row(st.out, "worktree pool dir")).toContain(",differs,");
    expect(row(st.out, "worktree filesystem")).toMatch(/free/);
    // treehouse would use the default: the setting is elsewhere
    expect(row(st.out, "treehouse resolves")).toContain(",differs,");
    expect(row(st.out, "treehouse resolves")).toContain("the default");
    // with TREEHOUSE_ROOT in the bot's shell it resolves to the setting
    writeFileSync(join(b.home, ".bashrc"), `export TREEHOUSE_ROOT=${root}\n`);
    st = host(b, ["status"]);
    expect(row(st.out, "treehouse resolves")).toContain(",ok,");
    // a checkout's treehouse.toml with its own root is named when it wins
    writeFileSync(join(b.home, ".bashrc"), "");
    writeFileSync(join(b.root, "treehouse.toml"), 'root = "/elsewhere"\n');
    st = host(b, ["status"]);
    expect(row(st.out, "treehouse resolves")).toContain("treehouse.toml");
    // host.docker false: no docker rows
    expect(row(st.out, "docker group")).toBe("");
  }, 120_000);

  test("docker: missing CLI, in the group database but not this session, docker info failing, then all ok", () => {
    const b = bot({ worktrees: { root: join(tmpdir(), "x") } });
    writeFileSync(join(b.root, "opsbot.json"), JSON.stringify({ name: "testbot", host: {} }));
    const user = spawnSync("id", ["-un"], { encoding: "utf8" }).stdout.trim();
    stub(b.bin, "id", `if [ -n "$2" ]; then echo "${user} docker"; else echo "${user}"; fi`);
    let st = host(b, ["status"]);
    // a machine with Docker installed system-wide has it on every PATH
    if (!existsSync("/usr/bin/docker") && !existsSync("/bin/docker")) expect(row(st.out, "docker")).toContain(",missing,");
    expect(row(st.out, "docker group")).toContain(",differs,");
    expect(st.out).toContain("systemctl restart user@");
    stub(b.bin, "docker", "exit 1");
    st = host(b, ["status"]);
    expect(row(st.out, "docker")).toContain(",ok,");
    expect(row(st.out, "docker access")).toContain(",missing,");
    stub(b.bin, "id", `echo "${user} docker"`);
    stub(b.bin, "docker", 'echo "27.0.1"');
    st = host(b, ["status"]);
    expect(row(st.out, "docker group")).toContain(",ok,");
    expect(row(st.out, "docker access")).toContain(",ok,");
    stub(b.bin, "id", `echo "${user}"`);
    st = host(b, ["status"]);
    expect(row(st.out, "docker group")).toContain(",missing,");
    expect(st.out).toContain(`sudo usermod -aG docker ${user}`);
    expect(st.out).toContain("root on the host");
  }, 120_000);
});
