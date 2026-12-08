/**
 * opsbot-google: the Gmail readers (heartbeat.d/10-gmail-inbox, 11-gmail-sent), their library
 * (scripts/gmail-read.mjs) and the mailbox-admin scripts, against a stand-in gws-axi
 * (tests/fixtures/gmail/gws-axi) that serves invented mail and logs every call. No test reads or
 * writes a real mailbox or calls Google.
 *
 * tests/fixtures/gmail/*.toon are recorded gws-axi 0.38.0 output: rendered by gws-axi's own output
 * functions from invented messages, so the shape and the quoting are the CLI's.
 */
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

setDefaultTimeout(60000);

const SKILL = resolve(import.meta.dir, "..", "skills", "opsbot-google");
const LIB = join(SKILL, "scripts/gmail-read.mjs");
const CLI = join(SKILL, "scripts/opsbot-google");
const INBOX = join(SKILL, "templates/heartbeat.d/10-gmail-inbox");
const SENT = join(SKILL, "templates/heartbeat.d/11-gmail-sent");
const APPLY = join(SKILL, "templates/bin/gmail-apply");
const UNSUB = join(SKILL, "templates/bin/gmail-unsubscribe");
const FIX = resolve(import.meta.dir, "fixtures", "gmail");
const fixture = (f: string) => readFileSync(join(FIX, f), "utf8");
// node's own directory first: HOME is a temp dir in these runs, and a version manager's shim needs the real one
const NODE_DIR = dirname(spawnSync("node", ["-p", "process.execPath"], { encoding: "utf8" }).stdout.trim());
const PATHS = `${FIX}:${NODE_DIR}:${process.env.PATH}`;

const L = await import(LIB);

const ACCT = "bot@example.org";
const T0 = Date.parse("2026-11-14T12:00:00Z");
const iso = (min: number) => new Date(T0 + min * 60000).toISOString();
const hex = (n: number) => `19a0c1d2e3f4${String(n).padStart(4, "0")}`;

let dirs: string[] = [];
afterEach(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); dirs = []; });

interface Bot { root: string; stub: string; run: (script: string, env?: Record<string, string>, args?: string[]) => { code: number; out: string; err: string; items: any[] }; calls: () => string[][]; mail: (m: any) => void; config: (gmail: any) => void }

function bot(gmail: any = {}): Bot {
  const root = mkdtempSync(join(tmpdir(), "gmail-read-"));
  dirs.push(root);
  const stub = join(root, ".stub");
  mkdirSync(stub);
  writeFileSync(join(stub, "calls"), "");
  const b: Bot = {
    root, stub,
    config: (g) => writeFileSync(join(root, "opsbot.json"), JSON.stringify({ name: "examplebot", streams: { gmail: { enabled: true, accounts: [{ account: ACCT, sent: true }], ...g } } })),
    mail: (m) => writeFileSync(join(stub, "mail.json"), JSON.stringify(m)),
    calls: () => readFileSync(join(stub, "calls"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)),
    run(script, env = {}, args = []) {
      const r = spawnSync(script, args, {
        cwd: root, encoding: "utf8",
        env: { PATH: PATHS, HOME: root, OPSBOT_ROOT: root, OPSBOT_CONFIG: join(root, "opsbot.json"), OPSBOT_GMAIL_READ: LIB, STUB_DIR: stub, OPSBOT_GMAIL_BACKOFF_MS: "0", ...env },
      });
      const out = r.stdout || "";
      const items = out.split("\n").filter((l) => l.startsWith("{")).map((l) => JSON.parse(l));
      return { code: r.status ?? -1, out, err: r.stderr || "", items };
    },
  };
  b.config(gmail);
  b.mail({ threads: {} });
  return b;
}
const msg = (n: number, min: number, from: string, extra: any = {}) => ({ id: hex(n), from, to: `Operator <${ACCT}>`, sent: iso(min), subject: `subject ${n}`, body: `body ${n}`, ...extra });

// ------------------------------------------------------------------ the library on recorded output

describe("gmail-read.mjs parsers on recorded gws-axi output", () => {
  test("a search table: rows unquoted, escapes decoded, the cut sender kept with its ellipsis, the next page and estimate", () => {
    const t = L.searchTable(fixture("search.toon"));
    expect(t.rows.map((r: any) => r.id)).toEqual(["19a0c1d2e3f40001", "19a0c1d2e3f40002", "19a0c1d2e3f40003"]);
    expect(t.rows[0].subject).toBe('Question about the event, "quoted"');
    expect(t.rows[0].unread).toBe("✓");
    expect(t.rows[1].labels).toBe("Newsletters,Follow up");
    expect(t.rows[1].from.endsWith("…")).toBe(true);
    expect(t.rows[2].snippet).toBe("We noticed a new sign-in\nfrom a device");
    expect(t.next).toBe("08123456789012345678");
    expect(t.estimate).toBe(7);
  });

  test("the empty form is no rows; an error or an unknown shape throws, never nothing", () => {
    expect(L.searchTable(fixture("empty.toon")).rows).toEqual([]);
    expect(() => L.searchTable(fixture("error.toon"))).toThrow(/no threads table/);
    expect(() => L.searchTable("threads[2]{id,from}:\n  abcdef01,x\n")).toThrow(/has 1 rows/);
    expect(() => L.searchTable("threads[1]{id,from}:\n  not-an-id,x\n")).toThrow(/thread id/);
  });

  test("a thread render: every message with its fields, the body's escapes decoded, attachments counted", () => {
    const t = L.threadMessages(fixture("thread.toon"));
    expect(t.subject).toBe('Report: Q4, "final"');
    expect(t.message_count).toBe(3);
    expect(t.messages.map((m: any) => m.id)).toEqual(["19a0c1d2e3f40010", "19a0c1d2e3f40011", "19a0c1d2e3f40012"]);
    expect(t.messages[1].cc).toBe("Sam <sam@example.org>, lee@example.org");
    expect(t.messages[1].sent).toBe("2026-11-14T08:10:00-05:00");
    expect(t.messages[1].attachments).toBe(1);
    expect(t.messages[1].body.startsWith("Sent it this morning, see attached.\r\n\r\n-- \r\n")).toBe(true);
    expect(L.cutQuoted(t.messages[1].body)).toBe("Sent it this morning, see attached.");
    expect(() => L.threadMessages(fixture("error.toon"))).toThrow(/no messages/);
  });

  test("a headers render: the list in order, a value with commas whole", () => {
    const h = L.headerRows(fixture("headers.toon"));
    expect(L.header(h, "message-id")).toBe("<CAB+abc123@mail.example.org>");
    expect(L.header(h, "List-Unsubscribe")).toBe("<https://u.example.com/x?a=1>, <mailto:u@example.com>");
    expect(L.header(h, "subject")).toBe("Re: a, b");
  });

  test("senders: a cut From is marked cut; plus-addresses are the account; privacy shapes the label", () => {
    expect(L.parseFrom("Very Long Organization Name Newsletter …").cut).toBe(true);
    const p = L.parseFrom('"Pat Doe" <Pat@Example.org>');
    expect([p.name, p.address, p.domain, p.cut]).toEqual(["Pat Doe", "pat@example.org", "example.org", false]);
    expect(L.senderLabel(p, "domain")).toBe("Pat Doe (example.org)");
    expect(L.senderLabel(p, "full")).toBe("Pat Doe <pat@example.org>");
    expect(L.fromAccount("Ops <bot+alerts@example.org>", ACCT)).toBe(true);
    expect(L.fromAccount("bot@example.org.evil.test", ACCT)).toBe(false);
    expect(L.recipients("A <a@one.example>, b@two.example", "domain")).toBe("one.example, two.example");
    expect(L.scrub("write to pat@example.org")).toBe("write to …@example.org");
  });

  test("class hints are generic", () => {
    expect(L.classify(L.parseFrom("Pat Doe <pat@example.org>"), "lunch?", [])).toBe("person");
    expect(L.classify(L.parseFrom("Service <no-reply@service.example>"), "Your report", [])).toBe("service");
    expect(L.classify(L.parseFrom("Shop <news@shop.example>"), "Weekly digest", [])).toBe("bulk");
    expect(L.classify(L.parseFrom("x <x@y.example>"), "Security alert: new sign-in", [])).toBe("security");
    expect(L.classify(L.parseFrom("Billing <billing@y.example>"), "Your payment failed", [])).toBe("payment-failed");
  });

  test("the read-only guard: search and read with read flags pass; every other subcommand or flag is refused before anything runs", () => {
    expect(L.notARead(["gmail", "search", "--query", "in:inbox", "--limit", "5", "--account", ACCT])).toBe("");
    expect(L.notARead(["gmail", "read", hex(1), "--message-only", "--headers", "--account", ACCT])).toBe("");
    for (const w of [["gmail", "modify", hex(1), "--add", "STARRED"], ["gmail", "send", "--to", "x@y.z"], ["gmail", "draft"], ["gmail", "batch-modify"], ["gmail", "labels"], ["calendar", "list"], ["gmail", "read", hex(1), "--out", "/tmp/x"], ["gmail", "read", hex(1), "--raw"], ["gmail", "search", "--archive"]]) {
      expect(L.notARead(w)).not.toBe("");
    }
    const b = bot();
    const r = spawnSync("node", ["-e", `import(${JSON.stringify(LIB)}).then((L) => { try { L.gws(["gmail", "modify", "${hex(1)}", "--remove", "INBOX"]); } catch (e) { console.log(e.message); } })`], { encoding: "utf8", env: { ...process.env, PATH: PATHS, STUB_DIR: b.stub } });
    expect(r.stdout).toContain("refused: gws-axi gmail modify is not a read");
    expect(b.calls()).toEqual([]);
  });
});

// ------------------------------------------------------------------ the inbox reader

describe("heartbeat.d/10-gmail-inbox", () => {
  const inboxMail = () => ({ threads: {
    [hex(1)]: { unread: true, messages: [msg(1, -50, "Pat Doe <pat@example.org>", { subject: "Lunch with pat.doe@example.org?" })], snippet: "Are you free, pat.doe@example.org" },
    [hex(2)]: { messages: [msg(2, -45, "Sam Roe <sam@example.net>"), msg(3, -40, "Lee <lee@example.net>")] },
    [hex(4)]: { messages: [msg(4, -30, "A Very Long Display Name Of Some Organization <alerts@service.example>")] },
    [hex(5)]: { messages: [msg(5, -20, "Pat Doe <pat@example.org>"), msg(6, -10, `Operator <${ACCT}>`)] },
    [hex(7)]: { messages: [msg(7, -500, "Old <old@example.org>")] },
  } });

  test("not enabled: nothing, exit 0, no call", () => {
    const b = bot({ enabled: false });
    const r = b.run(INBOX);
    expect([r.code, r.out, b.calls()]).toEqual([0, "", []]);
  });

  test("one item per thread in the window, oldest first, with a count; privacy domain cuts every address and gives no snippet", () => {
    const b = bot();
    b.mail(inboxMail());
    const r = b.run(INBOX, { OPSBOT_SINCE: iso(-90) });
    expect(r.code).toBe(0);
    expect(r.items.map((i) => i.thread)).toEqual([hex(1), hex(2), hex(4), hex(5)]);
    const [a, two, cut, own] = r.items;
    expect(a.key).toBe(`gmail:bot:${hex(1)}:${Math.floor(Date.parse(iso(-50)) / 1000)}`);
    expect(a).toMatchObject({ conv: `gmail:${ACCT}`, kind: "dm", from: "Pat Doe (example.org)", subject: "Lunch with …@example.org?", messages: 1, unread: true, class: "person" });
    expect(a.snippet).toBeUndefined();
    expect(JSON.stringify(r.items).replaceAll(ACCT, "")).not.toMatch(/[a-z.]+@example\.(org|net)/); // only the mailbox's own address
    expect(two.messages).toBe(2);
    expect(two.text).toContain("reply (2 messages) from Lee (example.net)");
    // a cut sender gets one header read and its real domain
    expect(cut.from).toBe("A Very Long Display Name Of Some Organization (service.example)");
    expect(cut.class).toBe("service");
    expect(b.calls().filter((c) => c[1] === "read")).toEqual([["gmail", "read", hex(4), "--headers", "--account", ACCT]]);
    // the mailbox's own message is newest: recorded, not shown
    expect(own.report).toBe(false);
    // the window: OPSBOT_SINCE less lookback_minutes
    expect(b.calls()[0]).toContain(`in:inbox after:${Math.floor(Date.parse(iso(-120)) / 1000)}`);
  });

  test("privacy full: the address and the snippet", () => {
    const b = bot({ privacy: "full" });
    b.mail(inboxMail());
    const a = b.run(INBOX, { OPSBOT_SINCE: iso(-90) }).items[0];
    expect(a.from).toBe("Pat Doe <pat@example.org>");
    expect(a.subject).toBe("Lunch with pat.doe@example.org?");
    expect(a.snippet).toBe("Are you free, pat.doe@example.org");
  });

  test("keys are stable across runs; a new message makes a new key; seen keys are dropped", () => {
    const b = bot();
    b.mail(inboxMail());
    const one = b.run(INBOX, { OPSBOT_SINCE: iso(-90) }).items.map((i) => i.key);
    const two = b.run(INBOX, { OPSBOT_SINCE: iso(-90) }).items.map((i) => i.key);
    expect(two).toEqual(one);
    const m = inboxMail();
    (m.threads as any)[hex(1)].messages.push(msg(9, -5, "Pat Doe <pat@example.org>"));
    b.mail(m);
    writeFileSync(join(b.root, "seen"), one.join("\n") + "\n");
    const r = b.run(INBOX, { OPSBOT_SINCE: iso(-90), OPSBOT_SEEN: join(b.root, "seen") });
    expect(r.items.map((i) => i.thread)).toEqual([hex(1)]);
    expect(r.items[0].messages).toBe(2);
  });

  test("cap-and-hold: the oldest cap items, exit 1 with one line; the next check (seen keys) reads on; none lost, none marked seen unshown", () => {
    const b = bot({ cap: 2 });
    b.mail(inboxMail());
    const seenFile = join(b.root, "seen");
    writeFileSync(seenFile, "");
    const got: string[] = [];
    let r = b.run(INBOX, { OPSBOT_SINCE: iso(-90), OPSBOT_SEEN: seenFile });
    expect(r.code).toBe(1);
    expect(r.items.map((i) => i.thread)).toEqual([hex(1), hex(2)]);
    expect(r.err.trim().split("\n")).toHaveLength(1);
    expect(r.err).toMatch(/^hold: 2 more past the cap of 2; printed the oldest 2 threads, the watermark holds/);
    for (let i = 0; i < 3 && r.items.length; i++) {
      got.push(...r.items.map((x) => x.thread));
      writeFileSync(seenFile, readFileSync(seenFile, "utf8") + r.items.map((x) => x.key).join("\n") + "\n");
      r = b.run(INBOX, { OPSBOT_SINCE: iso(-90), OPSBOT_SEEN: seenFile });
    }
    expect(got).toEqual([hex(1), hex(2), hex(4), hex(5)]);
    expect(r.code).toBe(0);
  });

  test("more threads than max_threads: the window's oldest part is read and the check holds", () => {
    const threads: any = {};
    for (let n = 1; n <= 8; n++) threads[hex(n)] = { messages: [msg(n, -80 + n * 5, `P${n} <p${n}@example.org>`)] };
    const b = bot({ max_threads: 3, cap: 10 });
    b.mail({ threads });
    const r = b.run(INBOX, { OPSBOT_SINCE: iso(-60) });
    expect(r.code).toBe(1);
    expect(r.err).toContain("has more than 3 threads since");
    const ids = r.items.map((i) => i.thread);
    expect(ids.length).toBeGreaterThan(0);
    expect(ids.length).toBeLessThanOrEqual(3);
    expect(ids[0]).toBe(hex(1)); // the oldest, not the newest page
    expect(b.calls().some((c) => c.join(" ").includes("before:"))).toBe(true);
  });

  test("several mailboxes, the spam folder when asked, each with its own slug; a failing mailbox fails the input after the others print", () => {
    const b = bot({ accounts: [{ account: ACCT, spam: true }, { account: "desk@example.org", slug: "desk" }] });
    b.mail({ threads: { [hex(1)]: { messages: [msg(1, -10, "P <p@example.org>")] }, [hex(2)]: { spam: true, messages: [msg(2, -5, "S <s@example.org>")] } } });
    const r = b.run(INBOX, { OPSBOT_SINCE: iso(-30) });
    expect(r.code).toBe(0);
    expect(r.items.map((i) => i.key.split(":").slice(0, 3).join(":"))).toEqual([`gmail:bot:${hex(1)}`, `gmail:desk:${hex(1)}`, `gmail:bot:${hex(2)}`]);
    expect(r.items[2]).toMatchObject({ spam: true, labels: ["SPAM"] });
    expect(b.calls().some((c) => c.includes("--include-spam-trash"))).toBe(true);
    b.mail({ threads: { [hex(1)]: { messages: [msg(1, -10, "P <p@example.org>")] } }, fail: { search: "Account is not authenticated" } });
    const f = b.run(INBOX, { OPSBOT_SINCE: iso(-30) });
    expect(f.code).toBe(1);
    expect(f.err).toContain(`gmail ${ACCT}: Account is not authenticated`);
  });

  test("a rate limit is waited out once; peek is the same read and writes nothing; every call is a read", () => {
    const b = bot();
    b.mail({ ...inboxMail(), rate_limit_once: true });
    const before = new Set(spawnSync("find", [b.root, "-type", "f"], { encoding: "utf8" }).stdout.split("\n"));
    const r = b.run(INBOX, { OPSBOT_SINCE: iso(-90), OPSBOT_PEEK: "1" });
    expect(r.code).toBe(0);
    expect(r.items).toHaveLength(4);
    const after = spawnSync("find", [b.root, "-type", "f", "-not", "-path", `${b.stub}/*`], { encoding: "utf8" }).stdout.split("\n");
    for (const f of after) expect(before.has(f)).toBe(true);
    for (const c of b.calls()) expect(["search", "read"]).toContain(c[1] ?? "");
  });

  test("bad settings fail the input with the reason; no default names an address", () => {
    const b = bot({ accounts: [{ account: "not-an-address" }], privacy: "loud" });
    const r = b.run(INBOX);
    expect(r.code).toBe(1);
    expect(r.err).toContain("accounts[0].account is not an address");
    expect(r.err).toContain('privacy is "domain" or "full"');
    expect(JSON.stringify(L.DEFAULTS)).not.toContain("@");
  });
});

// ------------------------------------------------------------------ the sent reader

describe("heartbeat.d/11-gmail-sent", () => {
  const me = `Operator Name <${ACCT}>`;
  const sentMail = () => ({ threads: {
    [hex(1)]: { messages: [
      msg(1, -60, "Pat Doe <pat@example.org>", { subject: "Report", message_id: "<in1@example.org>" }),
      msg(2, -50, me, { to: "Pat Doe <pat@example.org>", cc: "Sam <sam@example.net>", message_id: "<s2@example.org>", attachments: ["r.pdf"], body: "Sent it this morning.\r\n\r\nOn Fri, Pat Doe <pat@example.org> wrote:\r\n> Where is it?" }),
      msg(3, -40, me, { message_id: "<d3@example.org>", draft: true, body: "a reply draft" }),
      msg(4, -35, me, { draft: true, body: "an API draft with no Message-ID" }),
    ] },
    [hex(5)]: { messages: [
      msg(5, -300, me, { message_id: "<old5@example.org>" }),
      msg(6, -30, `Ops <bot+alerts@example.org>`, { message_id: "<p6@example.org>" }),
      msg(7, -20, me, { message_id: "<own7@example.org>" }),
    ] },
    [hex(8)]: { messages: [msg(8, -15, me, { message_id: "<t8@example.org>", trashed: true, draft: true })] },
  } });

  test("only messages confirmed sent; drafts (live, trashed, no Message-ID) skipped and counted; a plus-address is the account; the window holds", () => {
    const b = bot();
    b.mail(sentMail());
    const r = b.run(SENT, { OPSBOT_SINCE: iso(-90) });
    expect(r.code).toBe(0);
    expect(r.items.map((i) => i.message)).toEqual([hex(2), hex(6), hex(7)]);
    expect(r.err).toContain("skipped 3 messages not confirmed sent");
    const a = r.items[0];
    expect(a).toMatchObject({ key: `gmail-sent:bot:${hex(2)}`, conv: `gmail:${ACCT}`, kind: "dm", sent: true, own: false, thread: hex(1), messages: 4, attachments: 1, from: "Operator Name (example.org)", to: "example.org", cc: "example.net" });
    expect(a.gate_word_void).toBe(L.SENT_NOTE);
    expect(a.text).not.toContain("Sent it this morning");
    // each confirmation: a --message-only --headers read, then an in:sent rfc822msgid search
    expect(b.calls().some((c) => c.join(" ") === `gmail search --account ${ACCT} --query in:sent rfc822msgid:<s2@example.org> --limit 5`)).toBe(true);
    expect(b.calls().some((c) => c.join(" ") === `gmail read ${hex(2)} --message-only --headers --account ${ACCT}`)).toBe(true);
  });

  test("privacy full: the addresses and what was written, quoted history cut", () => {
    const b = bot({ privacy: "full" });
    b.mail(sentMail());
    const a = b.run(SENT, { OPSBOT_SINCE: iso(-90) }).items[0];
    expect(a.to).toBe("Pat Doe <pat@example.org>");
    expect(a.text).toBe(`Sent from ${ACCT}: "Report" — Sent it this morning.`);
  });

  test("own: a message in the bot's own send log is marked own and needs no confirming call", () => {
    const b = bot({ own_send_log: "logs/sends.jsonl" });
    mkdirSync(join(b.root, "logs"));
    writeFileSync(join(b.root, "logs/sends.jsonl"), JSON.stringify({ sent_id: hex(7), at: iso(-20) }) + "\nnot json\n");
    b.mail(sentMail());
    const r = b.run(SENT, { OPSBOT_SINCE: iso(-90) });
    expect(r.items.map((i) => [i.message, i.own])).toEqual([[hex(2), false], [hex(6), false], [hex(7), true]]);
    expect(r.items[2].text).toContain("(the bot's own send)");
    expect(b.calls().some((c) => c[2] === hex(7) && c.includes("--headers"))).toBe(false);
  });

  /** A stand-in core that answers `log read ledgers/<name> --json-out=<f>` from $CORE_ROWS and logs its argv. */
  function standInCore(b: Bot, rows: unknown[] | null): { env: Record<string, string>; calls: () => string[][] } {
    const bin = join(b.stub, "opsbot-core");
    const log = join(b.stub, "core-calls");
    writeFileSync(join(b.stub, "core-rows.json"), JSON.stringify(rows));
    writeFileSync(bin, `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + "\\n");
const rows = JSON.parse(fs.readFileSync(${JSON.stringify(join(b.stub, "core-rows.json"))}, "utf8"));
if (rows === null) { console.log("error: the log branch opsbot/log cannot be read"); process.exit(1); }
const out = args.find((a) => a.startsWith("--json-out="));
fs.writeFileSync(out.slice(11), JSON.stringify(rows));
`);
    chmodSync(bin, 0o755);
    return { env: { OPSBOT_CORE: bin }, calls: () => (existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []) };
  }

  test("own: a ledger on the log branch as the send log, read through the core, with the default and a named id field", () => {
    const b = bot({ own_send_log: "ledger:sent" });
    b.mail(sentMail());
    const core = standInCore(b, [{ ledger: "sent", at: iso(-20), sent_id: hex(7) }, { ledger: "sent", at: iso(-30), other: hex(6) }]);
    const r = b.run(SENT, { OPSBOT_SINCE: iso(-90), ...core.env });
    expect(r.code).toBe(0);
    expect(r.items.map((i) => [i.message, i.own])).toEqual([[hex(2), false], [hex(6), false], [hex(7), true]]);
    expect(b.calls().some((c) => c[2] === hex(7) && c.includes("--headers"))).toBe(false);
    const call = core.calls()[0]!;
    expect(call.slice(0, 4)).toEqual(["log", "read", "ledgers/sent", "--since"]);
    // a day before the window (OPSBOT_SINCE less the 30-minute lookback)
    expect(call[4]).toBe(new Date(T0 - 120 * 60000 - 24 * 3600e3).toISOString().replace(/\.\d{3}Z$/, "Z"));

    const named = bot({ own_send_log: "ledger:sent", own_send_field: "other" });
    named.mail(sentMail());
    const core2 = standInCore(named, [{ ledger: "sent", at: iso(-30), other: hex(6) }]);
    expect(named.run(SENT, { OPSBOT_SINCE: iso(-90), ...core2.env }).items.map((i) => [i.message, i.own])).toEqual([[hex(2), false], [hex(6), true], [hex(7), false]]);
  });

  test("a send-log ledger that cannot be read is a warning, and every message is confirmed with Gmail", () => {
    const b = bot({ own_send_log: "ledger:sent" });
    b.mail(sentMail());
    const core = standInCore(b, null);
    const r = b.run(SENT, { OPSBOT_SINCE: iso(-90), ...core.env });
    expect(r.code).toBe(0);
    expect(r.err).toContain("the send log ledger sent cannot be read (the log branch opsbot/log cannot be read)");
    expect(r.items.map((i) => [i.message, i.own])).toEqual([[hex(2), false], [hex(6), false], [hex(7), false]]);
    expect(b.calls().some((c) => c[2] === hex(7) && c.includes("--headers"))).toBe(true);
  });

  test("own_send_log and own_send_field are checked", () => {
    expect(L.settings({ streams: { gmail: { enabled: true, accounts: [{ account: ACCT }], own_send_log: "ledger:Bad Name" } } }).problems.join(" ")).toContain("a ledger name is lower-case");
    expect(L.settings({ streams: { gmail: { enabled: true, accounts: [{ account: ACCT }], own_send_field: "two words" } } }).problems.join(" ")).toContain("own_send_field is a field name");
    expect(L.settings({ streams: { gmail: { enabled: true, accounts: [{ account: ACCT }], own_send_log: "ledger:sent" } } }).problems).toEqual([]);
  });

  test("a Message-ID found under in:sent in another thread does not confirm", () => {
    const b = bot();
    const m = sentMail();
    (m.threads as any)[hex(9)] = { messages: [msg(9, -10, me, { message_id: "<s2@example.org>", draft: true })] };
    b.mail(m);
    expect(b.run(SENT, { OPSBOT_SINCE: iso(-90) }).items.map((i) => i.message)).not.toContain(hex(9));
  });

  test("a failed confirming call fails the input; it is never read as not sent", () => {
    const b = bot();
    b.mail({ ...sentMail(), fail: { confirm: "Gmail API error (503)" } });
    const r = b.run(SENT, { OPSBOT_SINCE: iso(-90) });
    expect(r.code).toBe(1);
    expect(r.err).toContain("Gmail API error (503)");
  });

  test("cap-and-hold, exclude_query, sent off by default, seen keys dropped", () => {
    const b = bot({ cap: 1, accounts: [{ account: ACCT, sent: true, exclude_query: "from:bot+alerts@example.org" }] });
    b.mail(sentMail());
    const r = b.run(SENT, { OPSBOT_SINCE: iso(-90) });
    expect(r.code).toBe(1);
    expect(r.items.map((i) => i.message)).toEqual([hex(2)]);
    expect(r.err).toMatch(/^hold: .*the watermark holds/);
    expect(b.calls()[0]).toContain(`in:sent -(from:bot+alerts@example.org) after:${Math.floor(Date.parse(iso(-120)) / 1000)}`);
    writeFileSync(join(b.root, "seen"), `gmail-sent:bot:${hex(2)}\n`);
    const r2 = b.run(SENT, { OPSBOT_SINCE: iso(-90), OPSBOT_SEEN: join(b.root, "seen") });
    expect(r2.items.map((i) => i.message)).toEqual([hex(6)]);
    const off = bot({ accounts: [{ account: ACCT }] });
    off.mail(sentMail());
    expect(off.run(SENT).out).toBe("");
    expect(off.calls()).toEqual([]);
  });
});

// ------------------------------------------------------------------ install and status

describe("scripts/opsbot-google install and status for the readers", () => {
  test("install copies the readers, prints streams.gmail and names 10-gmail-inbox in the wake entry; --admin adds the admin scripts; opsbot.json untouched", () => {
    const b = bot();
    const before = readFileSync(join(b.root, "opsbot.json"), "utf8");
    const r = b.run("bash", { OPSBOT_ROOT: b.root }, [CLI, "install"]);
    expect(r.code).toBe(0);
    for (const p of ["heartbeat.d/10-gmail-inbox", "heartbeat.d/11-gmail-sent", "monitor.d/30-gmail-push", "heartbeat.d/15-gmail-push"]) {
      expect(readFileSync(join(b.root, "opsbot.d", p), "utf8")).toBe(readFileSync(join(SKILL, "templates", p), "utf8"));
    }
    expect(existsSync(join(b.root, "bin"))).toBe(false);
    expect(r.out).toContain('"gmail": {');
    expect(r.out).toContain(`"accounts": [{ "account": "${ACCT}", "sent": true }]`);
    expect(r.out).toContain('"inputs": ["15-gmail-push", "10-gmail-inbox"]');
    const ro = b.run("bash", { OPSBOT_ROOT: b.root }, [CLI, "install", "--source", "gmail-read", "--admin", "--dry-run"]);
    expect(ro.out).toContain("would write  bin/gmail-apply");
    expect(ro.out).toContain("would write  bin/gmail-unsubscribe");
    expect(ro.out).not.toContain("gmail-push");
    expect(ro.out).not.toContain('"wake"');
    expect(readFileSync(join(b.root, "opsbot.json"), "utf8")).toBe(before);
  });

  test("status --source gmail-read: settings, each account readable, scripts against templates; a failing account is a row with its fix", () => {
    const b = bot({ accounts: [{ account: ACCT }, { account: "desk@example.org", slug: "desk" }] });
    b.run("bash", { OPSBOT_ROOT: b.root }, [CLI, "install", "--source", "gmail-read"]);
    const r = b.run("bash", { OPSBOT_ROOT: b.root }, [CLI, "status", "--source", "gmail-read"]);
    const pieces = r.out.split("\n").filter((l) => /^(ok|missing|differs) /.test(l)).map((l) => l.split(/\s{2,}/)[1]);
    expect(pieces).toEqual(["streams.gmail", "gmail bot", "gmail desk", "heartbeat.d/10-gmail-inbox", "heartbeat.d/11-gmail-sent"]);
    expect(r.code).toBe(0);
    for (const c of b.calls()) expect(c[1]).toBe("search");
    b.mail({ threads: {}, fail: { search: "Account is not authenticated" } });
    writeFileSync(join(b.root, "opsbot.d/heartbeat.d/11-gmail-sent"), "changed\n");
    const f = b.run("bash", { OPSBOT_ROOT: b.root }, [CLI, "status", "--source", "gmail-read"]);
    expect(f.code).toBe(1);
    expect(f.out).toMatch(/^missing +gmail bot +.*not authenticated/m);
    expect(f.out).toContain("fix: gws-axi auth");
    expect(f.out).toMatch(/^differs +heartbeat\.d\/11-gmail-sent/m);
  });
});

// ------------------------------------------------------------------ the mailbox-admin scripts

describe("mailbox admin: bin/gmail-apply and bin/gmail-unsubscribe", () => {
  function gmailctlStub(b: Bot) {
    const f = join(b.stub, "gmailctl");
    writeFileSync(f, `#!/bin/sh\necho "$@" >> "${b.stub}/gmailctl-calls"\ncase "$*" in *" diff") echo "+ filter";; esac\nexit 0\n`);
    chmodSync(f, 0o755);
    return f;
  }
  function repo(b: Bot) {
    mkdirSync(join(b.root, "gmailctl"));
    writeFileSync(join(b.root, "gmailctl/config.jsonnet"), "{ version: 'v1alpha3', rules: [] }\n");
    const home = join(b.root, ".config/gm");
    mkdirSync(home, { recursive: true });
    symlinkSync(join(b.root, "gmailctl/config.jsonnet"), join(home, "config.jsonnet"));
    const cfg = JSON.parse(readFileSync(join(b.root, "opsbot.json"), "utf8"));
    cfg.streams.gmail.admin = { gmailctl_home: home, log: "logs/gmail-admin.jsonl" };
    writeFileSync(join(b.root, "opsbot.json"), JSON.stringify(cfg));
    const git = (...a: string[]) => spawnSync("git", ["-C", b.root, ...a], { encoding: "utf8" });
    git("init", "-q", "-b", "main");
    git("-c", "user.name=t", "-c", "user.email=t@example.invalid", "add", "gmailctl", "opsbot.json");
    git("-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", "seed");
    return git;
  }

  test("gmail-apply: check by default (a diff, no apply); --apply only when committed and wired, never --remove-labels, logged", () => {
    const b = bot();
    const gm = gmailctlStub(b);
    repo(b);
    const env = { GMAILCTL: gm, OPSBOT_CONFIG: join(b.root, "opsbot.json") };
    const c = b.run(APPLY, env);
    expect(c.code).toBe(0);
    expect(c.out).toContain("+ filter");
    expect(c.out).toContain("check only: nothing was applied");
    const calls = () => readFileSync(join(b.stub, "gmailctl-calls"), "utf8");
    expect(calls()).not.toContain("apply");
    writeFileSync(join(b.root, "gmailctl/config.jsonnet"), "{ version: 'v1alpha3', rules: [{}] }\n");
    const dirty = b.run(APPLY, env, ["--apply"]);
    expect(dirty.code).toBe(1);
    expect(dirty.err).toContain("uncommitted changes");
    expect(calls()).not.toContain("apply");
    spawnSync("git", ["-C", b.root, "checkout", "--", "gmailctl"]);
    const ok = b.run(APPLY, env, ["--apply"]);
    expect(ok.code).toBe(0);
    expect(calls()).toContain("apply --yes");
    expect(calls()).not.toContain("remove-labels");
    expect(JSON.parse(readFileSync(join(b.root, "logs/gmail-admin.jsonl"), "utf8")).kind).toBe("filters");
    expect(b.run(APPLY, env, ["--now"]).code).toBe(2);
  });

  test("gmail-unsubscribe: dry run by default; --apply POSTs only RFC 8058 one-click, to the URL from the header, never an argument", async () => {
    const posts: Array<{ path: string; body: string; type: string | null }> = [];
    const server = Bun.serve({ port: 0, hostname: "127.0.0.1", async fetch(req) { posts.push({ path: new URL(req.url).pathname, body: await req.text(), type: req.headers.get("content-type") }); return new Response("ok"); } });
    try {
      const base = `http://127.0.0.1:${server.port}`;
      const b = bot();
      b.mail({ threads: {
        [hex(1)]: { messages: [msg(1, -10, "News <news@one.example>", { headers: { "List-Unsubscribe": `<${base}/u/one>, <mailto:u@one.example>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" } })] },
        [hex(2)]: { messages: [msg(2, -10, "Promo <promo@two.example>", { headers: { "List-Unsubscribe": `<${base}/u/two>` } })] },
        [hex(3)]: { messages: [msg(3, -10, "Mail <m@three.example>", { headers: { "List-Unsubscribe": "<mailto:u@three.example>" } })] },
      } });
      const args = ["--account", ACCT, "--sender", "news@one.example", "--sender", "promo@two.example", "--sender", "m@three.example", "--sender", "none@four.example"];
      const env = { OPSBOT_GMAIL_UNSUB_ALLOW_HTTP: "1" };
      const run = (extra: string[]) => new Promise<{ code: number; out: string }>((res) => {
        const p = Bun.spawn([UNSUB, ...args, ...extra], { cwd: b.root, env: { PATH: PATHS, HOME: b.root, OPSBOT_ROOT: b.root, OPSBOT_CONFIG: join(b.root, "opsbot.json"), OPSBOT_GMAIL_READ: LIB, STUB_DIR: b.stub, OPSBOT_GMAIL_BACKOFF_MS: "0", ...env }, stdout: "pipe" });
        p.exited.then(async (code) => res({ code, out: await new Response(p.stdout).text() }));
      });
      const dry = await run([]);
      expect(dry.code).toBe(0);
      expect(dry.out).toMatch(/^one-click +news@one\.example$/m);
      expect(dry.out).toMatch(/^link-only +promo@two\.example$/m);
      expect(dry.out).toMatch(/^mailto-only +m@three\.example$/m);
      expect(dry.out).toMatch(/^no-mail +none@four\.example$/m);
      expect(dry.out).toContain("dry run: nothing was requested");
      expect(posts).toEqual([]);
      const done = await run(["--apply"]);
      expect(done.code).toBe(0);
      expect(posts).toEqual([{ path: "/u/one", body: "List-Unsubscribe=One-Click", type: "application/x-www-form-urlencoded" }]);
      expect(done.out).toContain("unsubscribed: news@one.example (HTTP 200)");
      for (const c of b.calls()) expect(["search", "read"]).toContain(c[1] ?? "");
      const noHttp = await new Promise<string>((res) => {
        const p = Bun.spawn([UNSUB, ...args], { cwd: b.root, env: { PATH: PATHS, HOME: b.root, OPSBOT_ROOT: b.root, OPSBOT_GMAIL_READ: LIB, STUB_DIR: b.stub }, stdout: "pipe" });
        p.exited.then(async () => res(await new Response(p.stdout).text()));
      });
      expect(noHttp).toMatch(/^mailto-only +news@one\.example$/m); // an http address is never taken
    } finally { server.stop(true); }
  });
});

test("every node script of the readers passes node --check, and the templates are executable", () => {
  for (const f of [LIB, INBOX, SENT, UNSUB, join(FIX, "gws-axi")]) expect(spawnSync("node", ["--check", f]).status).toBe(0);
  for (const f of [INBOX, SENT, APPLY, UNSUB]) expect(statSync(f).mode & 0o111).not.toBe(0);
});
