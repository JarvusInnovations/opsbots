// opsbot-log: the bot's log branch, for the bot's own scripts, through `opsbot-core log`.
// Installed with the opsbot-core skill at .agents/skills/opsbot-core/lib/opsbot-log.cjs.
// A script finds it from the repo root:
//
//   const log = require(path.join(ROOT, ".agents/skills/opsbot-core/lib/opsbot-log.cjs"));
//   import log from "<root>/.agents/skills/opsbot-core/lib/opsbot-log.cjs";   // ES module
//
//   log.append(ledger, record | [records], {force})  -> {where: "log" | "scratch", said}
//   log.read(sheet, {since, filter, local})          -> records, oldest first
//   log.stateGet(name)                               -> the value, or null
//   log.stateSet(name, value, {force})               -> {where, said}
//   log.seen(key)                                    -> true when reported to the session
//   log.writer()                                     -> {writer, why}
//   log.root()                                       -> the bot's repo
//
// What it does for every caller:
//   - fields that are null or undefined are dropped: the log keeps a record as TOML, which has
//     no null;
//   - `at` defaults to now in UTC with milliseconds, so records of one second read back in the
//     order they were written; a record's own `at` is kept;
//   - outside the checkout that writes the log (`opsbot-core log writer`; a person's clone of
//     the bot's repo), an append is kept in <root>/.scratch/log/<ledger>.jsonl and never reaches
//     the log branch, and `said` says so; {force: true} writes the log anyway. A read there reads
//     origin's log branch (when the checkout has an origin, unless {local: true}) plus those
//     scratch records;
//   - a read with no records is []; a sheet name without a slash that is not one of the core's
//     own sheets means ledgers/<name>.
//
// Environment: OPSBOT_ROOT (the bot's repo; default the git top level of the working directory),
// OPSBOT_CORE (the core to run; default the one installed beside this file; the kit's units set
// it, and tests point it at testing/bin/opsbot-core). Any failure throws an Error whose message
// says what failed. Node 20 or later, no dependencies.
"use strict";
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const CORE_SHEETS = new Set(["cycles", "seen", "outages", "routines", "posts", "ledgers"]);
const firstLine = (s) => String(s || "").split("\n").map((l) => l.trim()).find(Boolean) || "";

class OpsbotLogError extends Error {}

function core() {
  return process.env.OPSBOT_CORE || path.join(__dirname, "..", "scripts", "opsbot-core");
}

let rootCache = null;
function root() {
  const want = process.env.OPSBOT_ROOT || process.cwd();
  if (rootCache && rootCache.want === want) return rootCache.root;
  let top = process.env.OPSBOT_ROOT ? path.resolve(want) : null;
  if (!top) {
    const r = spawnSync("git", ["rev-parse", "--show-toplevel"], { cwd: want, encoding: "utf8" });
    top = r.status === 0 ? r.stdout.trim() : null;
  }
  if (!top || !fs.existsSync(path.join(top, "opsbot.json"))) {
    throw new OpsbotLogError(`not inside a bot's repo: no opsbot.json at ${top || want}; run it from the bot's checkout, or set OPSBOT_ROOT to it`);
  }
  rootCache = { want, root: top };
  return top;
}

function runCore(args, input) {
  const r = spawnSync(core(), args, {
    cwd: root(), input, encoding: "utf8", maxBuffer: 64 << 20, timeout: 180000,
    env: { ...process.env, OPSBOT_ROOT: root() },
  });
  if (r.error) throw new OpsbotLogError(`opsbot-core could not run (${core()}): ${r.error.code || r.error.message}`);
  return r;
}

function mustCore(args, input) {
  const r = runCore(args, input);
  if (r.status !== 0) {
    throw new OpsbotLogError(`opsbot-core ${args.slice(0, 3).join(" ")} failed (exit ${r.status}): ${firstLine(r.stdout) || firstLine(r.stderr)}`);
  }
  return r.stdout;
}

/** A copy of the value with every null or undefined field (at any depth) left out. */
function clean(v) {
  if (Array.isArray(v)) return v.filter((x) => x !== null && x !== undefined).map(clean);
  if (v && typeof v === "object") {
    const o = {};
    for (const [k, x] of Object.entries(v)) if (x !== null && x !== undefined) o[k] = clean(x);
    return o;
  }
  return v;
}

/** Now in UTC with milliseconds: 2026-12-08T15:04:05.123Z. */
const nowAt = () => new Date().toISOString();

let writerCache = null;
function writer() {
  const r0 = root();
  if (writerCache && writerCache.root === r0) return writerCache.value;
  const r = runCore(["log", "writer"]);
  // an answer is exit 0 with `writer: yes` or exit 1 with `writer: no`; anything else is a failure,
  // never read as "not the writer"
  const said = (String(r.stdout).match(/^writer:\s*"?(yes|no)"?\s*$/m) || [])[1];
  if (!((r.status === 0 && said === "yes") || (r.status === 1 && said === "no"))) {
    throw new OpsbotLogError(`opsbot-core log writer failed (exit ${r.status}): ${firstLine(r.stdout) || firstLine(r.stderr)}`);
  }
  const why = (String(r.stdout).match(/^why:\s*"?(.*?)"?\s*$/m) || [])[1] || "";
  writerCache = { root: r0, value: { writer: said === "yes", why } };
  return writerCache.value;
}

const ledgerName = (ledger) => {
  const name = String(ledger || "").replace(/^ledgers\//, "");
  if (!/^(posts\/)?[a-z0-9][a-z0-9_-]*$/.test(name)) throw new OpsbotLogError(`${JSON.stringify(ledger)} is not a ledger name (lower-case letters, digits, - and _; or posts/<channel>)`);
  return name;
};

function scratchFile(name) {
  return path.join(root(), ".scratch", "log", `${name.replace("/", "-")}.jsonl`);
}

function keepLocally(name, lines, w) {
  const f = scratchFile(name);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.appendFileSync(f, lines);
  return `kept in ${path.relative(root(), f)}, not on the log branch: this checkout does not write the log (${w.why}); pass {force: true} to write it anyway`;
}

function append(ledger, records, opts = {}) {
  const name = ledgerName(ledger);
  const list = (Array.isArray(records) ? records : [records]).map((r, i) => {
    if (!r || typeof r !== "object" || Array.isArray(r)) throw new OpsbotLogError(`record ${i + 1} is not an object`);
    const c = clean(r);
    return { at: nowAt(), ...c };
  });
  if (!list.length) return { where: "none", said: "nothing to append" };
  const lines = `${list.map((r) => JSON.stringify(r)).join("\n")}\n`;
  if (!opts.force) {
    const w = writer();
    if (!w.writer) return { where: "scratch", said: keepLocally(name, lines, w) };
  }
  return { where: "log", said: firstLine(mustCore(["log", "append", name], lines)) };
}

function readScratch(name, since, filters) {
  const f = scratchFile(name);
  if (!fs.existsSync(f)) return [];
  return fs.readFileSync(f, "utf8").split("\n").filter((l) => l.trim())
    .map((l) => { try { return JSON.parse(l); } catch { return null; } })
    .filter((r) => r && (!since || String(r.at || "") >= since) && filters.every((c) => simpleClause(r, c)));
}

/** The plain `key=value` and `key!=value` clauses, for the scratch records; others keep the record. */
function simpleClause(r, clause) {
  const m = String(clause).match(/^([^:=<>!~\s]+)(!=|=)(.*)$/);
  if (!m) return true;
  const have = r[m[1]] === undefined || r[m[1]] === null ? "" : typeof r[m[1]] === "object" ? JSON.stringify(r[m[1]]) : String(r[m[1]]);
  return m[2] === "=" ? r[m[1]] !== undefined && have === m[3] : have !== m[3];
}

function read(sheet, opts = {}) {
  const name = String(sheet || "");
  if (!name) throw new OpsbotLogError("read needs a sheet");
  const full = name.includes("/") || CORE_SHEETS.has(name) ? name : `ledgers/${name}`;
  const filters = opts.filter === undefined ? [] : Array.isArray(opts.filter) ? opts.filter : [opts.filter];
  const args = ["log", "read", full];
  if (opts.since) args.push("--since", String(opts.since));
  for (const f of filters) args.push("--filter", String(f));
  const w = writer();
  if (!w.writer && !opts.local) {
    const url = spawnSync("git", ["-C", root(), "remote", "get-url", "origin"], { encoding: "utf8" });
    if (url.status === 0 && url.stdout.trim()) args.push("--repo", url.stdout.trim());
  }
  args.push("--ndjson");
  const recs = mustCore(args).split("\n").filter((l) => l.trim()).map((l, i) => {
    try { return JSON.parse(l); } catch { throw new OpsbotLogError(`opsbot-core log read ${full}: line ${i + 1} is not JSON`); }
  });
  const m = full.match(/^(ledgers|posts)\/(.+)$/);
  const local = !w.writer && m ? readScratch(m[1] === "posts" ? `posts/${m[2]}` : m[2], opts.since, filters) : [];
  return [...recs, ...local].sort((a, b) => String(a.at || "").localeCompare(String(b.at || "")));
}

function stateGet(name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "opsbot-log-"));
  const out = path.join(dir, "state.json");
  try {
    mustCore(["log", "state", "get", String(name), "--json-out", out]);
    return fs.existsSync(out) ? JSON.parse(fs.readFileSync(out, "utf8")) : null;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function stateSet(name, value, opts = {}) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new OpsbotLogError("a state value is a JSON object");
  if (!opts.force) {
    const w = writer();
    if (!w.writer) return { where: "none", said: `left as it is: this checkout does not write the log (${w.why}); pass {force: true} to write it anyway` };
  }
  return { where: "log", said: firstLine(mustCore(["log", "state", "set", String(name)], JSON.stringify(clean(value)))) };
}

function seen(key) {
  const r = runCore(["log", "seen", String(key)]);
  if (r.status === 0) return true;
  if (r.status === 1) return false;
  throw new OpsbotLogError(`opsbot-core log seen failed (exit ${r.status}): ${firstLine(r.stdout) || firstLine(r.stderr)}`);
}

module.exports = { append, read, stateGet, stateSet, seen, writer, root, clean, OpsbotLogError };

// As a command, for shell scripts (opsbot-log.sh wraps it):
//   opsbot-log.cjs append <ledger> [--force]      records on stdin: an object, an array, or one per line
//   opsbot-log.cjs read <sheet> [--since ISO] [--filter CLAUSE]... [--local]   one JSON record per line
//   opsbot-log.cjs state-get <name>               the value as JSON (null when unset)
//   opsbot-log.cjs state-set <name> [--force]     the value on stdin
//   opsbot-log.cjs seen <key>                     exit 0 seen, 1 not
//   opsbot-log.cjs writer                         exit 0 this checkout writes the log, 1 not
// Exit 2 on bad usage, 3 on any other failure, with one line on stderr.
if (require.main === module) {
  const [cmd, name, ...rest] = process.argv.slice(2);
  const die = (m, code) => { process.stderr.write(`opsbot-log: ${m}\n`); process.exit(code); };
  const stdinRecords = () => {
    const text = fs.readFileSync(0, "utf8").trim();
    if (!text) die("nothing on stdin", 2);
    try { const v = JSON.parse(text); return Array.isArray(v) ? v : [v]; } catch {}
    try { return text.split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l)); } catch { return die("stdin is not JSON (an object, an array, or one object per line)", 2); }
  };
  try {
    if (cmd === "writer") {
      const w = writer();
      process.stdout.write(`${w.writer ? "yes" : "no"}: ${w.why}\n`);
      process.exit(w.writer ? 0 : 1);
    }
    if (!name) die("usage: opsbot-log.cjs append|read|state-get|state-set|seen <name> ... | writer", 2);
    const force = rest.includes("--force");
    if (cmd === "append") {
      if (rest.some((a) => a !== "--force")) die(`unknown flag ${rest.find((a) => a !== "--force")}`, 2);
      process.stdout.write(`${append(name, stdinRecords(), { force }).said}\n`);
    } else if (cmd === "read") {
      const opts = { filter: [] };
      for (let i = 0; i < rest.length; i++) {
        if (rest[i] === "--since") opts.since = rest[++i];
        else if (rest[i] === "--filter") opts.filter.push(rest[++i]);
        else if (rest[i] === "--local") opts.local = true;
        else die(`unknown flag ${rest[i]}`, 2);
      }
      const recs = read(name, opts);
      if (recs.length) process.stdout.write(`${recs.map((r) => JSON.stringify(r)).join("\n")}\n`);
    } else if (cmd === "state-get") {
      process.stdout.write(`${JSON.stringify(stateGet(name))}\n`);
    } else if (cmd === "state-set") {
      const vals = stdinRecords();
      if (vals.length !== 1) die("state-set takes one JSON object", 2);
      process.stdout.write(`${stateSet(name, vals[0], { force }).said}\n`);
    } else if (cmd === "seen") {
      process.exit(seen(name) ? 0 : 1);
    } else die(`unknown command ${cmd}`, 2);
  } catch (e) {
    die(e.message, 3);
  }
}
