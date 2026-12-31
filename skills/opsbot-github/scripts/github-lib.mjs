#!/usr/bin/env node
// The opsbot-github skill's helper, run by scripts/opsbot-github. Node 22, no dependencies.
//
//   github-lib.mjs settings-check            one problem per line on stdout, none when sane; exit 0
//   github-lib.mjs own-repo                  the bot's own repository from origin: one line,
//                                            "off", "repo <owner/name>" or "none <why>"; exit 0
//   github-lib.mjs gh-version <text>         exit 0 when `gh --version`'s text is MIN_GH or later
//   github-lib.mjs gh-min                    MIN_GH
//   github-lib.mjs render-merge <json>       bin/merge-pr from the template with the scope written in
//   github-lib.mjs same-merge <file>         exit 0 when <file> is the template apart from its scope
//   github-lib.mjs scope-of <file>           the scope block of an installed bin/merge-pr
//   github-lib.mjs watch list|add|remove …   the watch list (streams.github.watch_state)
//
// OPSBOT_ROOT and OPSBOT_CONFIG name the bot; OPSBOT_CORE the core (default the installed one).
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { homedir as __kitHomedir } from "node:os";
import { dirname as __kitDirname, resolve as __kitResolve } from "node:path";
import { fileURLToPath as __kitFileURLToPath } from "node:url";

// The kit's commands are not on PATH: a printed hint names one by its real path, found from this
// file's own place in the skills directory, with the home directory shown as ~.
const kitCmd = (tool) => {
  const p = __kitResolve(__kitDirname(__kitFileURLToPath(import.meta.url)), "..", "..", tool, "scripts", tool);
  const h = __kitHomedir();
  return h && p.startsWith(`${h}/`) ? `~${p.slice(h.length)}` : p;
};
const GITHUB_CMD = kitCmd("opsbot-github");

const SKILL = join(dirname(fileURLToPath(import.meta.url)), "..");
const TEMPLATE = join(SKILL, "templates", "merge-pr");
const root = process.env.OPSBOT_ROOT || process.cwd();
const configPath = process.env.OPSBOT_CONFIG || join(root, "opsbot.json");
const readConfig = () => JSON.parse(readFileSync(configPath, "utf8"));
const REPO_RE = /^[\w.-]+\/[\w.-]+$/;

// ------------------------------------------------------------------ settings

const KEYS = {
  own_repo: "true or false",
  repos: "a list of owner/repo",
  org: "an owner name",
  involves: "true or false",
  watch_state: "a log-branch baseline name",
  operator: "a GitHub login",
  skip_authors: "a list of logins",
  ignore_actors: "a list of regular expressions",
  automated_prefixes: "a list of strings",
  cap: "a whole number above 0",
  actions_repos: "a list of owner/repo",
  notification_reasons: "a list of notification reasons",
  wake_records: "a list of repo paths",
  poll_seconds: "a number above 0",
  debounce_seconds: "a number 0 or more",
  wake_grace_seconds: "a whole number 0 or more",
  wake_file: "a path",
};
const isStrList = (v) => Array.isArray(v) && v.every((x) => typeof x === "string" && x);

/** Problems with streams.github, one string each. Pure. */
export function settingsProblems(cfg) {
  const st = cfg && cfg.streams && cfg.streams.github;
  if (st === undefined) return []; // nothing set: the own repository is read
  if (!st || typeof st !== "object" || Array.isArray(st)) return ["streams.github is not an object"];
  const out = [];
  for (const k of Object.keys(st)) if (k !== "//" && !(k in KEYS)) out.push(`streams.github.${k} is not a setting of this skill`);
  const bad = (k) => out.push(`streams.github.${k} must be ${KEYS[k]}`);
  for (const k of ["repos", "actions_repos"]) if (st[k] !== undefined && !(isStrList(st[k]) && st[k].every((r) => REPO_RE.test(r)))) bad(k);
  for (const k of ["skip_authors", "automated_prefixes", "notification_reasons", "wake_records"]) if (st[k] !== undefined && !isStrList(st[k])) bad(k);
  if (st.ignore_actors !== undefined) {
    if (!isStrList(st.ignore_actors)) bad("ignore_actors");
    else for (const re of st.ignore_actors) { try { new RegExp(re); } catch { out.push(`streams.github.ignore_actors has ${JSON.stringify(re)}, not a regular expression`); } }
  }
  if (st.org !== undefined && !(typeof st.org === "string" && /^[\w.-]+$/.test(st.org))) bad("org");
  if (st.involves !== undefined && typeof st.involves !== "boolean") bad("involves");
  if (st.own_repo !== undefined && typeof st.own_repo !== "boolean") bad("own_repo");
  for (const k of ["watch_state", "operator", "wake_file"]) if (st[k] !== undefined && !(typeof st[k] === "string" && st[k])) bad(k);
  if (st.operator !== undefined && typeof st.operator === "string" && !/^[\w-]+$/.test(st.operator)) bad("operator");
  if (st.cap !== undefined && !(Number.isInteger(st.cap) && st.cap > 0)) bad("cap");
  if (st.poll_seconds !== undefined && !(typeof st.poll_seconds === "number" && st.poll_seconds > 0)) bad("poll_seconds");
  if (st.debounce_seconds !== undefined && !(typeof st.debounce_seconds === "number" && st.debounce_seconds >= 0)) bad("debounce_seconds");
  if (st.wake_grace_seconds !== undefined && !(Number.isInteger(st.wake_grace_seconds) && st.wake_grace_seconds >= 0)) bad("wake_grace_seconds");
  const hasScope = (Array.isArray(st.repos) && st.repos.length) || st.org || st.involves === true || st.watch_state;
  if (!hasScope && st.own_repo === false) out.push("streams.github sets no scope and own_repo is false: give repos, org, involves or watch_state, or turn own_repo back on");
  return out;
}

// ------------------------------------------------------------------ the bot's own repository

/**
 * The same rule as repoOfUrl in src/shared/github-repo.ts, which the merge command uses; the
 * tests run every copy on one table. Keep them in step.
 */
export function repoOfUrl(url) {
  const m = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(String(url).trim());
  return m ? m[1] : null;
}

/** "off", "repo <owner/name>", or "none <why>". */
export function ownRepoLine(cfg, rootDir) {
  const st = (cfg && cfg.streams && cfg.streams.github) || {};
  if (st.own_repo === false) return "off";
  const r = spawnSync("git", ["-C", rootDir, "config", "--get", "remote.origin.url"], { encoding: "utf8", timeout: 30000 });
  const url = String(r.stdout || "").trim();
  if (!url) return "none the checkout has no origin remote";
  const repo = repoOfUrl(url);
  return repo ? `repo ${repo}` : `none origin (${url}) is not a GitHub URL`;
}

// gh older than this has broken the kit on running hosts (issue 238): `gh auth token`, the JSON
// fields the merge command reads
export const MIN_GH = "2.50.0";
/** The version in `gh --version`'s first line, or null. */
export const ghVersionOf = (text) => { const m = /gh version (\d+)\.(\d+)\.(\d+)/.exec(String(text || "")); return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null; };
/** True when `gh --version`'s text names MIN_GH or later. */
export function ghVersionOk(text) {
  const v = ghVersionOf(text);
  if (!v) return false;
  const min = MIN_GH.split(".").map(Number);
  for (let i = 0; i < 3; i++) if (v[i] !== min[i]) return v[i] > min[i];
  return true;
}

// ------------------------------------------------------------------ bin/merge-pr

const START = "# --- pull request a person reviews and merges";
const END = "# --- end scope";
function split(text) {
  const a = text.indexOf(START);
  const b = text.indexOf(END);
  if (a < 0 || b < a) throw new Error("no scope block");
  const from = a + START.length + 1;
  return { head: text.slice(0, from), scope: text.slice(from, b), tail: text.slice(b) };
}
const q = (s) => {
  if (typeof s !== "string" || !s || /['\n\r\0]/.test(s)) throw new Error(`${JSON.stringify(s)} cannot be written into the script`);
  return `'${s}'`;
};
const list = (xs) => `(${xs.map(q).join(" ")})`;

/** The script with the scope written in. `s`: {gh, jq, git, self_repo, bot_login, repos, tags, guard, guard_self, record}. */
export function renderMerge(s) {
  for (const k of ["gh", "jq", "git"]) if (!/^\/[\w./+-]+$/.test(s[k] || "")) throw new Error(`the ${k} path must be absolute: ${s[k]}`);
  if (!REPO_RE.test(s.self_repo || "")) throw new Error(`the bot's repository is not owner/repo: ${s.self_repo}`);
  if (!/^[\w-]+(\[bot\])?$/.test(s.bot_login || "")) throw new Error(`--bot-login is not a GitHub login: ${s.bot_login}`);
  for (const r of s.repos) if (!REPO_RE.test(r)) throw new Error(`--repo is not owner/repo: ${r}`);
  for (const t of s.tags) if (!/^[A-Z][A-Z0-9]*=[\w.-]+\/[\w.-]+$/.test(t)) throw new Error(`a tag is not TAG=owner/repo: ${t}`);
  const scope = [
    `GH=${s.gh}`, `JQ=${s.jq}`, `GIT=${s.git}`,
    `SELF_REPO=${s.self_repo}`, `BOT_LOGIN=${s.bot_login}`,
    `REPOS=${list(s.repos)}`, `TAGS=${list(s.tags)}`,
    `GUARD=${list(s.guard)}`, `GUARD_SELF=${list(s.guard_self)}`, `RECORD=${list(s.record)}`,
  ].join("\n");
  const { head, tail } = split(readFileSync(TEMPLATE, "utf8"));
  return `${head}${scope}\n${tail}`;
}
/** True when `text` is the template apart from the scope block. */
export function sameMerge(text) {
  try {
    const a = split(text), b = split(readFileSync(TEMPLATE, "utf8"));
    return a.head === b.head && a.tail === b.tail;
  } catch { return false; }
}

// ------------------------------------------------------------------ the watch list

function parseRef(s) {
  const t = String(s || "").trim().replace(/^https?:\/\//, "").replace(/^(www\.)?github\.com\//, "");
  let m = t.match(/^([\w.-]+)\/([\w.-]+?)(?:\.git)?\/(?:pull|issues)\/(\d+)(?:[/?#].*)?$/) || t.match(/^([\w.-]+)\/([\w.-]+?)#(\d+)$/);
  if (m) return { repo: `${m[1]}/${m[2]}`, number: Number(m[3]) };
  m = t.match(/^([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/);
  return m ? { repo: `${m[1]}/${m[2]}` } : null;
}
const show = (r) => `${r.repo}${r.number ? `#${r.number}` : ""}`;

function watch(args) {
  const cfg = readConfig();
  const name = cfg.streams && cfg.streams.github && cfg.streams.github.watch_state;
  if (typeof name !== "string" || !name) { console.error("error: streams.github.watch_state is not set in opsbot.json; set it (for example \"github-watch\") to keep a watch list"); return 2; }
  const core = process.env.OPSBOT_CORE || join(root, ".agents/skills/opsbot-core/scripts/opsbot-core");
  const env = { ...process.env, OPSBOT_ROOT: root };
  const firstLine = (r) => String(r.stderr || r.stdout || r.error?.code || "").split("\n").find((l) => l.trim()) || `exit ${r.status}`;
  const read = () => {
    const dir = mkdtempSync(join(tmpdir(), "opsbot-github-watch-"));
    try {
      const out = join(dir, "v.json");
      const r = spawnSync(core, ["log", "state", "get", name, "--json-out", out], { cwd: root, env, encoding: "utf8", timeout: 60000 });
      if (r.status !== 0) throw new Error(firstLine(r));
      const v = JSON.parse(readFileSync(out, "utf8"));
      return v && Array.isArray(v.entries) ? v.entries : [];
    } finally { rmSync(dir, { recursive: true, force: true }); }
  };
  const write = (entries) => {
    const r = spawnSync(core, ["log", "state", "set", name], { cwd: root, env, input: JSON.stringify({ entries }), encoding: "utf8", timeout: 120000 });
    if (r.status !== 0) throw new Error(`the watch list was not saved (log state ${name}): ${firstLine(r)}`);
  };
  const [cmd, ...rest] = args;
  try {
    if (cmd === "list") {
      const entries = read();
      console.log(entries.length ? entries.map((e) => `${e.ref}${e.note ? `  ${e.note}` : ""}`).join("\n") : `(nothing on the watch list; log state ${name})`);
      return 0;
    }
    if (cmd === "add") {
      const noCheck = rest[0] === "--no-check";
      const a = noCheck ? rest.slice(1) : rest;
      const ref = parseRef(a[0]);
      if (!ref) { console.error(`error: not a GitHub repo, issue or PR: ${a[0] || "(none)"}; give a URL, owner/repo#123 or owner/repo`); return 2; }
      const entries = read();
      if (entries.some((e) => { const x = parseRef(e && e.ref); return x && show(x).toLowerCase() === show(ref).toLowerCase(); })) { console.log(`already watched: ${show(ref)}`); return 0; }
      let title = "";
      if (!noCheck) {
        const r = spawnSync(process.env.OPSBOT_GH || "gh", ["api", ref.number ? `repos/${ref.repo}/issues/${ref.number}` : `repos/${ref.repo}`], { encoding: "utf8", timeout: 30000 });
        if (r.status !== 0) { console.error(`error: cannot read ${show(ref)} on GitHub (${firstLine(r)}); the check would fail on it. --no-check adds it anyway`); return 1; }
        try { const o = JSON.parse(r.stdout); title = ref.number ? o.title || "" : ""; if (!ref.number && o.full_name) ref.repo = o.full_name; } catch { /* the name as given */ }
      }
      const note = a.slice(1).join(" ").replace(/\s+/g, " ").trim() || title;
      write([...entries, { ref: show(ref), ...(note ? { note } : {}) }]);
      console.log(`watching ${show(ref)} (log state ${name}; the next check reads it)`);
      return 0;
    }
    if (cmd === "remove") {
      const ref = parseRef(rest[0]);
      if (!ref) { console.error(`error: not a GitHub repo, issue or PR: ${rest[0] || "(none)"}`); return 2; }
      const entries = read();
      const kept = entries.filter((e) => { const x = parseRef(e && e.ref); return !(x && show(x).toLowerCase() === show(ref).toLowerCase()); });
      if (kept.length === entries.length) { console.error(`error: not on the watch list: ${show(ref)}`); return 1; }
      write(kept);
      console.log(`stopped watching ${show(ref)}`);
      return 0;
    }
  } catch (e) {
    console.error(`error: ${String(e.message).startsWith("the watch list") ? e.message : `cannot read the watch list (log state ${name}): ${e.message}`}`);
    return 1;
  }
  console.error(`usage: ${GITHUB_CMD} watch list | add [--no-check] <url|owner/repo#n|owner/repo> [note…] | remove <ref>`);
  return 2;
}

// ------------------------------------------------------------------ dispatch

export function main(argv) {
  const [cmd, ...rest] = argv;
  try {
    if (cmd === "settings-check") { for (const p of settingsProblems(readConfig())) console.log(p); return 0; }
    if (cmd === "own-repo") { console.log(ownRepoLine(readConfig(), root)); return 0; }
    if (cmd === "gh-version") return ghVersionOk(rest[0]) ? 0 : 1;
    if (cmd === "gh-min") { console.log(MIN_GH); return 0; }
    if (cmd === "render-merge") { process.stdout.write(renderMerge(JSON.parse(rest[0]))); return 0; }
    if (cmd === "same-merge") return sameMerge(readFileSync(rest[0], "utf8")) ? 0 : 1;
    if (cmd === "scope-of") { process.stdout.write(split(readFileSync(rest[0], "utf8")).scope); return 0; }
    if (cmd === "watch") return watch(rest);
  } catch (e) {
    console.error(`error: ${e.message}`);
    return cmd === "render-merge" ? 2 : 1;
  }
  console.error(`error: unknown command ${cmd}`);
  return 2;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exitCode = main(process.argv.slice(2));
