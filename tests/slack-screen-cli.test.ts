/**
 * `templates/screen/screen-cli`, the reference screen command that calls a model through the
 * Claude CLI: the contract with `opsbot-slack post` (stdin -> one verdict on stdout, exit 0; any
 * failure -> non-zero exit and empty stdout), run as the executable against a stub CLI that
 * records its argv, cwd and stdin. No model is called.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const SCREEN = resolve(import.meta.dir, "..", "skills", "opsbot-slack", "templates", "screen", "screen-cli");
const tmp = mkdtempSync(join(tmpdir(), "screen-cli-test-"));
const STUB = join(tmp, "claude");
const SEEN = join(tmp, "seen.json");
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

writeFileSync(
  STUB,
  `#!/usr/bin/env node
const fs = require('node:fs');
const input = fs.readFileSync(0, 'utf8');
fs.writeFileSync(${JSON.stringify(SEEN)}, JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd(), input, files: fs.readdirSync('.') }));
const ok = (structured_output) => console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: JSON.stringify(structured_output), structured_output }));
switch (process.env.STUB_MODE) {
  case 'pass': ok({ verdict: 'pass', passage: '', reason: '' }); break;
  case 'block': ok({ verdict: 'block', passage: 'our rate on that contract is capped', reason: 'Rates and pricing.' }); break;
  case 'result-only': console.log(JSON.stringify({ subtype: 'success', is_error: false, result: '{"verdict":"pass","passage":"","reason":""}' })); break;
  case 'fail': console.error('API Error: 529 overloaded'); process.exit(1);
  case 'is-error': console.log(JSON.stringify({ subtype: 'error_max_budget_usd', is_error: true, result: 'budget' })); break;
  case 'not-json': console.log('Sure! The verdict is pass.'); break;
  case 'bad-verdict': ok({ verdict: 'maybe', passage: '', reason: '' }); break;
  case 'block-no-passage': console.log(JSON.stringify({ subtype: 'success', is_error: false, structured_output: { verdict: 'block' } })); break;
  case 'sleep': setTimeout(() => ok({ verdict: 'pass', passage: '', reason: '' }), 5000); break;
  default: process.exit(9);
}
`,
  { mode: 0o755 },
);

const REQ = { draft: "Our rate on that contract is capped.", destination_class: "external", policy: "No rates." };

function runScreen(mode: string, input = JSON.stringify(REQ), extra: Record<string, string> = {}) {
  rmSync(SEEN, { force: true });
  return spawnSync(SCREEN, [], {
    input,
    encoding: "utf8",
    env: { ...process.env, OPSBOT_SCREEN_CLAUDE: STUB, STUB_MODE: mode, ...extra },
  });
}
const seen = () => JSON.parse(readFileSync(SEEN, "utf8"));

test("node --check passes", () => {
  expect(spawnSync("node", ["--check", SCREEN]).status).toBe(0);
});

describe("verdicts", () => {
  test("pass: one verdict object on stdout, exit 0", () => {
    const r = runScreen("pass");
    expect(r.status).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual({ verdict: "pass" });
  });

  test("block: the passage and reason pass through, exit 0", () => {
    const r = runScreen("block");
    expect(r.status).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual({ verdict: "block", passage: "our rate on that contract is capped", reason: "Rates and pricing." });
  });

  test("an answer only in result (no structured_output) is still read", () => {
    const r = runScreen("result-only");
    expect(r.status).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual({ verdict: "pass" });
  });
});

describe("failures: non-zero, empty stdout, one line on stderr", () => {
  for (const [mode, re] of [
    ["fail", /exited 1: API Error: 529/],
    ["is-error", /model call failed: error_max_budget_usd/],
    ["not-json", /not JSON/],
    ["bad-verdict", /unknown verdict: "maybe"/],
    ["block-no-passage", /block without passage/],
  ] as const) {
    test(`model failure or malformed output (${mode})`, () => {
      const r = runScreen(mode);
      expect(r.status).toBe(1);
      expect(r.stdout).toBe("");
      expect(r.stderr).toMatch(re);
    });
  }

  test("timeout: the CLI is killed before it answers", () => {
    const t0 = Date.now();
    const r = runScreen("sleep", undefined, { OPSBOT_SCREEN_TIMEOUT_MS: "500" });
    expect(r.status).toBe(1);
    expect(r.stdout).toBe("");
    expect(r.stderr).toMatch(/timed out after 0.5 s/);
    expect(Date.now() - t0).toBeLessThan(4000);
  });

  test("no CLI: exit 2", () => {
    const r = runScreen("pass", undefined, { OPSBOT_SCREEN_CLAUDE: join(tmp, "nope") });
    expect(r.status).toBe(2);
    expect(r.stdout).toBe("");
    expect(r.stderr).toMatch(/not found/);
  });

  for (const [name, input] of [
    ["not JSON", "hello"],
    ["an array", "[]"],
    ["a missing key", JSON.stringify({ draft: "x", policy: "y" })],
    ["an empty draft", JSON.stringify({ ...REQ, draft: "  " })],
  ] as const) {
    test(`bad stdin (${name}): exit 2 and the CLI never runs`, () => {
      const r = runScreen("pass", input);
      expect(r.status).toBe(2);
      expect(r.stdout).toBe("");
      expect(existsSync(SEEN)).toBe(false);
    });
  }
});

describe("isolation", () => {
  test("empty cwd, no tools, no settings or MCP, small model, draft on stdin only", () => {
    const r = runScreen("pass");
    expect(r.status).toBe(0);
    const s = seen();
    expect(s.files).toEqual([]);
    expect(existsSync(s.cwd)).toBe(false);
    const a: string[] = s.argv;
    const val = (flag: string) => a[a.indexOf(flag) + 1] ?? "";
    expect(a).toContain("-p");
    expect(val("--tools")).toBe("");
    expect(val("--setting-sources")).toBe("");
    expect(val("--model")).toBe("haiku");
    for (const f of ["--strict-mcp-config", "--disable-slash-commands", "--no-session-persistence"]) expect(a).toContain(f);
    expect(val("--output-format")).toBe("json");
    expect(JSON.parse(val("--json-schema")).required).toEqual(["verdict", "passage", "reason"]);
    expect(val("--system-prompt")).toMatch(/^You screen one chat message/);
    expect(a.some((x) => x.includes(REQ.draft))).toBe(false);
    expect(s.input).toContain(REQ.draft);
    expect(s.input).toContain(REQ.policy);
    expect(s.input).toContain("<destination_class>external</destination_class>");
  });

  test("OPSBOT_SCREEN_MODEL overrides the model", () => {
    runScreen("pass", undefined, { OPSBOT_SCREEN_MODEL: "sonnet" });
    const a: string[] = seen().argv;
    expect(a[a.indexOf("--model") + 1]).toBe("sonnet");
  });
});
