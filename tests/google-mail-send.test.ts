/**
 * opsbot-google mail-send and mail-login: the settings and the address rule, the MIME it reads
 * and writes, every refusal, the dry run, the gate word, the screen, the token check and the
 * ledger. The command runs as built (scripts/opsbot-google → opsbot-google-mail.mjs) against a
 * stand-in gws-axi (tests/fixtures/gmail-send/gws-axi), a stand-in Google (a local server, through
 * the test-only OPSBOT_GOOGLE_*_URL variables), a stand-in screen, and the core's test double for
 * the ledger. No test reads a real mailbox, calls Google or sends mail; every value is invented.
 */
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import * as S from "../src/opsbot-google/send-settings";
import * as MS from "../src/opsbot-google/mail-send";
import * as M from "../src/opsbot-google/mime";
import { validateSettings } from "../src/opsbot-core/settings";
import { sendScopeChanged } from "../src/shared/guard";

setDefaultTimeout(60000);

const SKILL = resolve(import.meta.dir, "..", "skills", "opsbot-google");
const CLI = join(SKILL, "scripts/opsbot-google");
const FAKE_CORE = resolve(import.meta.dir, "..", "skills", "opsbot-core", "testing", "bin", "opsbot-core");
const FIX = resolve(import.meta.dir, "fixtures", "gmail-send");
const NODE_DIR = dirname(spawnSync("node", ["-p", "process.execPath"], { encoding: "utf8" }).stdout.trim());

const ACCOUNT = "ops@example.org";
const SEND = {
  account: ACCOUNT, from_name: "Example Ops", aliases: ["team@example.org"],
  allow: ["pat@example.org", "lee@example.org", "sam+desk@example.net", "@example.com"],
  names: { "pat@example.org": "Pat Doe", "lee@example.org": "Lee Roe" },
  kinds: { forward: { unasked: true }, "copy-in": { unasked: false }, note: { unasked: false } },
  keep_labels: ["Held", "Finance"], keep_addresses: ["owner.home@example.net"],
};
const LEDGERS = { log: { ledgers: { "mail-sends": ["kind", "mode", "outcome"] } } };
const cfgOf = (send: unknown = SEND, extra: Record<string, unknown> = {}) => ({
  name: "mybot", display_name: "Mybot", mark: "🤖", gate_word: "GOAHEAD", timezone: "America/New_York",
  runtime: { agent: "mybot" }, streams: { gmail: { send } }, ...LEDGERS, ...extra,
});
const settings = (send: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) => {
  const cfg = cfgOf({ ...SEND, ...send }, extra);
  expect(S.sendProblems(cfg)).toEqual([]);
  return S.sendSettings(cfg as any);
};
const refusedWith = (fn: () => unknown, re: RegExp) => {
  let err: any = null;
  try { fn(); } catch (e) { err = e; }
  expect(err, `expected a refusal matching ${re}`).not.toBeNull();
  expect(err.constructor.name).toBe("Refused");
  expect(err.message).toMatch(re);
};

// ------------------------------------------------------------------ invented mail

const crlf = (lines: string[]) => lines.join("\r\n");
const THREAD = "19c4e2a07b3d5f61";
const MSG = "19c4e2a07b3d5f99";
const PLAIN = crlf([
  "From: Vendor Desk <desk@vendor.example>", "To: Example Ops <ops@example.org>", "Date: Fri, 13 Nov 2026 14:43:50 -0500",
  "Subject: Re: Quarterly report", "Message-ID: <r1.k7@vendor.example>", "MIME-Version: 1.0", "Content-Type: text/plain; charset=UTF-8", "",
  "The report is ready.", "Please review it.", "",
]);
const PDF = Buffer.from("%PDF-1.4 invented").toString("base64");
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]).toString("base64");
const RICH = crlf([
  "From: Vendor Desk <desk@vendor.example>", "To: ops@example.org", "Cc: Lee Roe <lee@example.org>", "Date: Fri, 13 Nov 2026 14:43:50 -0500",
  "Subject: Revised schedule", "Message-ID: <r2.k7@vendor.example>", "MIME-Version: 1.0", 'Content-Type: multipart/mixed; boundary="MIX"', "",
  "--MIX", 'Content-Type: multipart/related; boundary="REL"', "",
  "--REL", 'Content-Type: multipart/alternative; boundary="ALT"', "",
  "--ALT", "Content-Type: text/plain; charset=UTF-8", "", "See the new schedule.", "",
  "--ALT", "Content-Type: text/html; charset=UTF-8", "", '<html><head><title>x</title></head><body dir="ltr"><p>See the <b>new schedule</b>.</p><img src="cid:logo@vendor" alt="logo"></body></html>', "",
  "--ALT--", "",
  "--REL", 'Content-Type: image/png; name="logo.png"', "Content-Transfer-Encoding: base64", "Content-ID: <logo@vendor>", "Content-Disposition: inline", "", PNG, "",
  "--REL--", "",
  "--MIX", 'Content-Type: application/pdf; name="schedule.pdf"', 'Content-Disposition: attachment; filename="schedule.pdf"', "Content-Transfer-Encoding: base64", "", PDF, "",
  "--MIX--", "",
]);
const REPLY = crlf([
  "From: Vendor Desk <desk@vendor.example>", "Reply-To: Help <help@vendor.example>", "To: Example Ops <ops@example.org>, team@example.org",
  "Cc: Lee Roe <lee@example.org>", "Date: Sat, 14 Nov 2026 09:05:00 -0500", "Subject: Quarterly report", "Message-ID: <r3.k7@vendor.example>",
  "References: <r1.k7@vendor.example>", "MIME-Version: 1.0", "Content-Type: text/plain; charset=UTF-8", "", "Who should we talk to?", "", "> earlier", "",
]);

// ------------------------------------------------------------------ the stand-ins

interface Google { url: string; requests: Array<{ path: string; body: string; headers: Record<string, string> }>; tokenEmail: string; scope: string; sendStatus: number; stop: () => void }
function google(): Google {
  const g: Google = { url: "", requests: [], tokenEmail: ACCOUNT, scope: `${MS.SCOPE_SEND} ${MS.SCOPE_EMAIL}`, sendStatus: 200, stop: () => {} };
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const u = new URL(req.url);
      const body = Buffer.from(await req.arrayBuffer()).toString("latin1");
      g.requests.push({ path: u.pathname, body, headers: Object.fromEntries(req.headers) });
      if (u.pathname === "/token") {
        const f = new URLSearchParams(body);
        if (f.get("grant_type") === "authorization_code") return Response.json({ access_token: "AT-login-secret", refresh_token: "RT-login-secret", expires_in: 3600, scope: g.scope });
        return Response.json({ access_token: "AT-fresh-secret", expires_in: 3600, scope: g.scope });
      }
      if (u.pathname === "/tokeninfo") return Response.json({ email: g.tokenEmail, email_verified: "true", scope: g.scope });
      if (u.pathname === "/upload/gmail/v1/users/me/messages/send") {
        if (g.sendStatus !== 200) return new Response(JSON.stringify({ error: { status: "FAILED_PRECONDITION" } }), { status: g.sendStatus });
        const meta = body.match(/\r\n\r\n(\{[^\r\n]*\})\r\n/);
        return Response.json({ id: "19b0aa00ee00sent", threadId: meta && JSON.parse(meta[1]!).threadId ? JSON.parse(meta[1]!).threadId : "19b0aa00ee00new0" });
      }
      return new Response("not found", { status: 404 });
    },
  });
  g.url = `http://127.0.0.1:${server.port}`;
  g.stop = () => server.stop(true);
  return g;
}

let cleanups: Array<() => void> = [];
afterEach(() => { for (const c of cleanups.splice(0)) c(); });

interface Bot {
  root: string; stub: string; g: Google;
  run: (args: string[], env?: Record<string, string>, stdin?: string) => Promise<{ code: number; out: string; err: string }>;
  calls: () => string[][];
  ledger: () => any[];
  sent: () => Array<{ path: string; body: string }>;
  config: (send?: unknown, extra?: Record<string, unknown>) => void;
  mail: (m: unknown) => void;
  token: (t?: Record<string, unknown>, mode?: number) => string;
  screen: (verdict: unknown) => void;
}
function bot(send: unknown = SEND, extra: Record<string, unknown> = {}): Bot {
  const root = mkdtempSync(join(tmpdir(), "mail-send-"));
  const g = google();
  cleanups.push(() => { g.stop(); rmSync(root, { recursive: true, force: true }); });
  const stub = join(root, ".stub");
  mkdirSync(stub);
  mkdirSync(join(root, ".scratch"));
  writeFileSync(join(stub, "calls"), "");
  const b: Bot = {
    root, stub, g,
    config: (s = SEND, x = {}) => writeFileSync(join(root, "opsbot.json"), JSON.stringify(cfgOf(s, x), null, 2)),
    mail: (m) => writeFileSync(join(stub, "mail.json"), JSON.stringify(m)),
    calls: () => readFileSync(join(stub, "calls"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)),
    ledger: () => { const f = join(root, ".fake-log", "ledgers", "mail-sends.jsonl"); return existsSync(f) ? readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []; },
    sent: () => g.requests.filter((r) => r.path.endsWith("/messages/send")),
    token(t = {}, mode = 0o600) {
      const f = join(root, ".config", "mybot", "mail-send-token.json");
      mkdirSync(dirname(f), { recursive: true });
      writeFileSync(f, JSON.stringify({ client_id: "cid", client_secret: "cs", refresh_token: "RT-secret", access_token: "AT-stored-secret", expires_at: Date.now() + 3600e3, scope: g.scope, ...t }));
      chmodSync(f, mode);
      return f;
    },
    screen(verdict) {
      mkdirSync(join(root, "bin"), { recursive: true });
      mkdirSync(join(root, "policy"), { recursive: true });
      writeFileSync(join(root, "policy", "internal.md"), "internal policy");
      writeFileSync(join(root, "policy", "external.md"), "external policy");
      const f = join(root, "bin", "screen");
      writeFileSync(f, `#!/usr/bin/env node\nconst fs = require("fs");\nconst input = fs.readFileSync(0, "utf8");\nfs.appendFileSync(${JSON.stringify(join(stub, "screened"))}, input + "\\n");\nconst v = ${JSON.stringify(verdict)};\nif (v === "crash") process.exit(4);\nprocess.stdout.write(JSON.stringify(v));\n`);
      chmodSync(f, 0o755);
    },
    async run(args, env = {}, stdin) {
      const p = Bun.spawn([CLI, ...args], {
        cwd: root, stdin: stdin === undefined ? "ignore" : new Blob([stdin]), stdout: "pipe", stderr: "pipe",
        env: {
          PATH: `${FIX}:${NODE_DIR}:/usr/bin:/bin`, HOME: root, OPSBOT_ROOT: root, OPSBOT_CORE: FAKE_CORE, STUB_DIR: stub,
          OPSBOT_GOOGLE_AUTH_URL: `${g.url}/auth`, OPSBOT_GOOGLE_TOKEN_URL: `${g.url}/token`, OPSBOT_GOOGLE_TOKENINFO_URL: `${g.url}/tokeninfo`, OPSBOT_GOOGLE_GMAIL_URL: g.url,
          ...env,
        },
      });
      const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
      return { code, out, err };
    },
  };
  b.config(send, extra);
  b.mail({
    messages: { [MSG]: { id: MSG, thread: THREAD, raw: PLAIN }, [THREAD]: { id: MSG, thread: THREAD, raw: PLAIN } },
    threads: { "<r1.k7@vendor.example>": { thread: THREAD, labels: ["INBOX", "Suppliers"] } },
  });
  return b;
}
const withMessage = (b: Bot, raw: string, mid: string, labels: string[] = ["INBOX"], extra: Record<string, unknown> = {}) =>
  b.mail({ messages: { [MSG]: { id: MSG, thread: THREAD, raw }, [THREAD]: { id: MSG, thread: THREAD, raw } }, threads: { [mid]: { thread: THREAD, labels, ...extra } } });
/** The sent message, out of Gmail's upload body. */
function uploaded(b: Bot): { meta: any; raw: Buffer } {
  const s = b.sent();
  expect(s.length).toBe(1);
  const body = s[0]!.body;
  const meta = JSON.parse(body.match(/\r\n\r\n(\{[^\r\n]*\})\r\n/)![1]!);
  const start = body.indexOf("Content-Type: message/rfc822\r\n\r\n") + "Content-Type: message/rfc822\r\n\r\n".length;
  const end = body.lastIndexOf("\r\n--");
  return { meta, raw: Buffer.from(body.slice(start, end), "latin1") };
}

// ------------------------------------------------------------------ settings and addresses

describe("settings (streams.gmail.send)", () => {
  test("a sane block has no problems, and settings validate agrees", () => {
    expect(S.sendProblems(cfgOf())).toEqual([]);
    expect(validateSettings(cfgOf()).filter((p) => p.includes("gmail"))).toEqual([]);
  });

  test("every bad shape is named, by the command and by settings validate", () => {
    const bad = cfgOf({
      ...SEND, from: "x", allow: ["Pat <pat@example.org>", "@example", ACCOUNT, "pat@example.org", "pat@example.org"],
      names: { "nobody@else.example": "No One", "pat@example.org": "Pat <b>" },
      kinds: { forward: { unasked: "yes" }, reply: {} }, max_added: 99, screen: { command: "bin/screen", colour: 1 }, token_file: "rel/path",
    }, { log: {} });
    const p = S.sendProblems(bad);
    for (const re of [/send\.from is not a setting/, /allow holds "Pat <pat@example\.org>"/, /allow holds "@example"/, /allow holds ops@example\.org, the mailbox itself/,
      /names an entry twice/, /names: "nobody@else\.example" is not an address allow lets in/, /must be a plain name/, /kinds\.forward must be/, /kinds\.reply is not a kind/,
      /max_added must be a whole number from 1 to 50/, /screen\.colour is not a screen setting/, /token_file must be an absolute path/, /needs the mail-sends ledger declared/]) {
      expect(p.some((x) => re.test(x)), `${re} in ${p.join(" | ")}`).toBe(true);
    }
    const v = validateSettings(bad);
    expect(v.some((x) => /mail-sends ledger declared/.test(x))).toBe(true);
  });

  test("a kind that waits for the gate word needs a gate_word", () => {
    const cfg: any = cfgOf();
    delete cfg.gate_word;
    expect(S.sendProblems(cfg).join(" ")).toMatch(/kinds\.copy-in waits for the gate word, but opsbot\.json has no gate_word/);
    expect(S.sendProblems(cfg).join(" ")).not.toMatch(/kinds\.forward/);
  });

  test("defaults name no address; the attribution line comes from the bot's own name and mark", () => {
    const s = settings();
    expect(s.attribution).toBe("🤖 Written by Mybot (AI), an ops bot");
    expect(s.maxAdded).toBe(5);
    expect(s.tokenFile.endsWith("/.config/mybot/mail-send-token.json")).toBe(true);
    expect(s.screen).toBeNull();
  });
});

describe("recipients", () => {
  const s = settings();
  test("plain allowed addresses pass, lowercased, once each", () => {
    expect(MS.parseAdded("Pat@Example.org,pat@example.org", "--to", s)).toEqual(["pat@example.org"]);
    expect(MS.parseAdded("lee@example.org,ann@example.com", "--to", s)).toEqual(["lee@example.org", "ann@example.com"]);
    expect(MS.parseAdded("sam+desk@example.net", "--cc", s)).toEqual(["sam+desk@example.net"]);
  });
  test("anything else is refused, never cleaned", () => {
    for (const bad of [
      "Pat <pat@example.org>", "<pat@example.org>", '"pat@example.org"', "pat @example.org", " pat@example.org", "pat@example.org ",
      "pat@example.org\r\nBcc: outsider@elsewhere.example", "pat@example.org\n", "pat@exаmple.org", "pat@example.org.", "pat@sub.example.com",
      "pat@example.com.elsewhere.example", "pat+x@example.com", "sam+other@example.net", "sam@example.net", "pat..x@example.org", "pat@example",
      "outsider@elsewhere.example", "pat@example.org,outsider@elsewhere.example", "", "pat@example.org,",
    ]) refusedWith(() => MS.parseAdded(bad, "--to", s), /./);
    refusedWith(() => MS.parseAdded("ops@example.org", "--to", s), /the mailbox itself/);
    refusedWith(() => MS.parseAdded("ops+x@example.org", "--to", s), /the mailbox itself/);
    refusedWith(() => MS.parseAdded("team@example.org", "--to", s), /the mailbox itself/);
    refusedWith(() => MS.parseAdded("outsider@elsewhere.example", "--to", s), /not in streams\.gmail\.send\.allow/);
    refusedWith(() => MS.parseAdded("pat+x@example.com", "--to", s), /\+tag must be listed exactly/);
  });
  test("a domain entry matches that domain only", () => {
    expect(S.allowed("ann@example.com", ["@example.com"])).toBe(true);
    expect(S.allowed("ann@sub.example.com", ["@example.com"])).toBe(false);
    expect(S.allowed("ann@notexample.com", ["@example.com"])).toBe(false);
  });
});

describe("kept with the owner", () => {
  const s = settings();
  test("a keep label, one under it, a keep address (any +tag) and a sign-in code", () => {
    expect(MS.keptReason(s, ["INBOX", "Held"], [], "x")).toMatch(/label Held/);
    expect(MS.keptReason(s, ["Held/Board"], [], "x")).toMatch(/label Held\/Board/);
    expect(MS.keptReason(s, ["Heldover"], [], "x")).toBeNull();
    expect(MS.keptReason(s, [], ["owner.home+news@example.net"], "x")).toMatch(/keep_addresses/);
    expect(MS.keptReason(s, [], [], "Your verification code is 123456")).toMatch(/sign-in or verification code/);
    expect(MS.keptReason(s, ["INBOX"], ["desk@vendor.example"], "Quarterly report")).toBeNull();
  });
});

describe("the bot's own text", () => {
  const s = settings();
  const t = (v: string) => MS.parseText(v, "note", 1000, 20, s);
  test("normalised: line ends, trailing blanks and blank edges; nothing else", () => {
    expect(t("\r\n\nHello  \r\nthere\t\n\n")).toBe("Hello\nthere");
    expect(t("Visit https://example.org/a?b=1 now")).toBe("Visit https://example.org/a?b=1 now");
  });
  test("caps, emptiness, controls and direction characters refuse; nothing is cut", () => {
    expect(t("x".repeat(1000)).length).toBe(1000);
    refusedWith(() => t("x".repeat(1001)), /1001 characters; a note stops at 1000/);
    refusedWith(() => t(Array(21).fill("x").join("\n")), /21 lines/);
    refusedWith(() => t("   \n "), /empty/);
    for (const c of ["\u0007", "\u001b", "\u0085", "\u2028", "\u202e", "\u2067", "\ufeff"]) refusedWith(() => t(`a${c}b`), /control or direction character/);
  });
  test("a fake forwarded block or attribution line refuses", () => {
    refusedWith(() => t("hi\n---------- Forwarded message ---------"), /forwarded-message separator/);
    refusedWith(() => t("hi\n----- FORWARDED MESSAGE -----"), /forwarded-message separator/);
    for (const fake of ["🤖 Written by Mybot (AI), an ops bot", "  written   by mybot (ai), AN OPS BOT", "Written by Mybot", "-- 🤖", "> 🤖 Written by Mybot (AI), an ops bot"]) {
      refusedWith(() => t(`hi\n${fake}`), /reads as the attribution line/);
    }
    expect(t("this was written by hand")).toBe("this was written by hand");
  });
  test("the subject: one line, capped, plain", () => {
    expect(MS.parseSubject("  Lunch on Friday  ", s)).toBe("Lunch on Friday");
    refusedWith(() => MS.parseSubject("a\nBcc: outsider@elsewhere.example", s), /one line/);
    refusedWith(() => MS.parseSubject("x".repeat(121), s), /stops at 120/);
    refusedWith(() => MS.parseSubject("Written by Mybot", s), /attribution/);
  });
});

describe("gws-axi: only mail-send's reads", () => {
  test("the raw read into its own directory, and two searches for one Message-ID", () => {
    expect(MS.notAllowedGws(["gmail", "read", MSG, "--raw", "--out", "/t/d/message.eml", "--account", ACCOUNT], ACCOUNT, "/t/d")).toBe("");
    expect(MS.notAllowedGws(["gmail", "search", "--account", ACCOUNT, "--query", "rfc822msgid:<m@x>", "--limit", "1"], ACCOUNT, "")).toBe("");
    expect(MS.notAllowedGws(["gmail", "search", "--account", ACCOUNT, "--query", "in:drafts rfc822msgid:<m@x>", "--limit", "1"], ACCOUNT, "")).toBe("");
  });
  test("anything else is refused before it runs", () => {
    for (const a of [
      ["gmail", "send", "--to", "outsider@elsewhere.example"], ["gmail", "draft", "--to", "x"], ["gmail", "modify", MSG, "--remove-label", "INBOX"],
      ["gmail", "read", MSG, "--raw", "--out", "/home/x/.ssh/id", "--account", ACCOUNT], ["gmail", "read", MSG, "--raw", "--out", "/t/d/m", "--account", "other@example.org"],
      ["gmail", "search", "--account", ACCOUNT, "--query", "from:anyone", "--limit", "1"], ["gmail", "search", "--account", ACCOUNT, "--query", "rfc822msgid:<m@x>", "--limit", "50"],
      ["drive", "list"],
    ]) expect(MS.notAllowedGws(a, ACCOUNT, "/t/d"), a.join(" ")).not.toBe("");
  });
  test("the search table is read strictly", () => {
    expect(MS.firstThread('count: 1\nthreads[1]{id,from,labels}:\n  19c4e2a07b3d5f61,x,"INBOX,Held/Board"\n')).toEqual({ id: THREAD, labels: ["INBOX", "Held/Board"] });
    expect(MS.firstThread("count: 0\nthreads: no threads matched\n")).toBeNull();
    expect(() => MS.firstThread("something else entirely")).toThrow(/cannot read/);
  });
});

// ------------------------------------------------------------------ MIME, read and written

describe("MIME", () => {
  test("an original read whole: plain, HTML, the inline image and the attachment", () => {
    const o = M.readOriginal(Buffer.from(RICH));
    expect(o.text).toContain("See the new schedule.");
    expect(o.html).toContain('<div dir="ltr"><p>See the <b>new schedule</b>.</p>');
    expect(o.html).not.toContain("<title>");
    expect(o.inline.map((x) => [x.filename, x.cid])).toEqual([["logo.png", "logo@vendor"]]);
    expect(o.attachments.map((x) => [x.filename, x.type, x.data.toString()])).toEqual([["schedule.pdf", "application/pdf", "%PDF-1.4 invented"]]);
  });
  test("what cannot be carried faithfully is refused", () => {
    refusedWith(() => M.readOriginal(Buffer.from(crlf(["Content-Type: multipart/mixed", "", "x"]))), /no boundary/);
    refusedWith(() => M.readOriginal(Buffer.from(crlf(['Content-Type: multipart/mixed; boundary="B"', "", "--B", "", "x"]))), /no closing boundary/);
    refusedWith(() => M.readOriginal(Buffer.from(crlf(["Content-Type: text/plain; charset=x-nonsense", "", "x"]))), /charset/);
    refusedWith(() => M.readOriginal(Buffer.from(crlf(["Content-Type: text/plain", "Content-Transfer-Encoding: uuencode", "", "x"]))), /transfer encoding/);
    refusedWith(() => M.readOriginal(Buffer.from(crlf(['Content-Type: multipart/encrypted; boundary="B"', "", "--B", "", "x", "--B--"]))), /encrypted/);
  });
  test("Gmail's date and subject, and the quote", () => {
    expect(M.gmailDate("Fri, 13 Nov 2026 14:43:50 -0500", "America/New_York")).toBe("Fri, Nov 13, 2026 at 2:43\u202fPM");
    expect(M.gmailDate("Fri, 13 Nov 2026 14:43:50 -0500", "UTC")).toBe("Fri, Nov 13, 2026 at 7:43\u202fPM");
    expect(M.forwardSubject("Re: Fwd: RE: Report")).toBe("Fwd: Report");
    expect(M.forwardSubject("Fwd: Report")).toBe("Fwd: Report");
    expect(M.quoteText("a\n\n> b\n")).toBe("> a\n>\n>> b\n");
    expect(M.namesLine(["A", "B", "C"])).toBe("A, B and C");
  });
  test("reply-all drops the mailbox and its aliases, and keeps everyone else", () => {
    const hs = M.parseHeaders(Buffer.from(REPLY));
    const s = settings();
    const r = M.replyAll(hs, (a) => MS.isSelf(a, s));
    expect(r.to).toEqual(["Help <help@vendor.example>"]);
    expect(r.cc).toEqual(["Lee Roe <lee@example.org>"]);
    expect(r.seen.has("lee@example.org")).toBe(true);
    refusedWith(() => M.parseAddressList("Undisclosed <not an address>"), /cannot read a recipient/);
  });
});

// ------------------------------------------------------------------ the command, end to end

describe("mail-send", () => {
  test("with no streams.gmail.send it refuses and says what to set", async () => {
    const b = bot();
    writeFileSync(join(b.root, "opsbot.json"), JSON.stringify({ name: "mybot", mark: "x", runtime: { agent: "mybot" } }));
    const r = await b.run(["mail-send", "note", "--to", "pat@example.org", "--subject", "s", "--body", "b"]);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/^refused: no streams\.gmail\.send in opsbot\.json/);
    expect(r.out).toContain('"allow"');
    expect(b.calls()).toEqual([]);
  });

  test("usage: --check with --apply, --bcc, a flag where a value goes, a missing --to", async () => {
    const b = bot();
    for (const args of [
      ["forward", MSG, "--to", "pat@example.org", "--check", "--apply"], ["forward", MSG, "--to", "pat@example.org", "--bcc", "lee@example.org"],
      ["forward", MSG, "--to", "pat@example.org", "--note", "--apply"], ["forward", MSG], ["copy-in", THREAD, "--to", "pat@example.org"],
      ["note", "--to", "pat@example.org", "--subject", "s"], ["note", MSG, "--to", "pat@example.org", "--subject", "s", "--body", "b"],
      ["forward", MSG, "--to", "pat@example.org", "--subject", "x"], ["send", "--to", "pat@example.org"], ["forward", MSG, "--to", "pat@example.org", "--note-file", "-"],
    ]) {
      const r = await b.run(["mail-send", ...args]);
      expect(r.code, args.join(" ")).toBe(2);
      expect(r.err).toMatch(/^error: /);
    }
    expect(b.calls()).toEqual([]);
    expect(b.ledger()).toEqual([]);
  });

  test("a forward is a dry run by default: it reads, prints what would go out, logs, and sends nothing", async () => {
    const b = bot();
    const r = await b.run(["mail-send", "forward", THREAD, "--to", "pat@example.org"]);
    expect(r.code, r.out + r.err).toBe(0);
    expect(r.out).toContain("would send (forward; dry run, nothing sent; --apply sends):");
    expect(r.out).toContain('From: "Example Ops" <ops@example.org>');
    expect(r.out).toContain('To: "Pat Doe" <pat@example.org>');
    expect(r.out).toContain("Subject: Fwd: Quarterly report");
    expect(r.out).toContain("    ---------- Forwarded message ---------");
    expect(r.out).toContain("    Date: Fri, Nov 13, 2026 at 2:43\u202fPM");
    expect(r.out).toContain("Unasked: yes");
    expect(r.out).toContain("The bot's text: none (no attribution line)");
    expect(b.sent()).toEqual([]);
    expect(b.g.requests).toEqual([]);
    expect(b.calls().map((c) => c.slice(0, 2).join(" "))).toEqual(["gmail read", "gmail search", "gmail search"]);
    const l = b.ledger();
    expect(l).toHaveLength(1);
    expect(l[0]).toMatchObject({ kind: "forward", mode: "check", outcome: "checked", account: ACCOUNT, source: MSG, thread: THREAD, to: ["pat@example.org"], added: ["pat@example.org"], screen: "skipped", gate_word: false });
    expect(JSON.stringify(l[0])).not.toMatch(/Quarterly report|The report is ready/);
  });

  test("a forward with a note and attachments, sent: Gmail's shape, the note above, inline image kept, ledger without text", async () => {
    const b = bot();
    withMessage(b, RICH, "<r2.k7@vendor.example>");
    b.token();
    const note = "Can you take the <urgent> one?\nIt closes soon.";
    const r = await b.run(["mail-send", "forward", MSG, "--to", "pat@example.org", "--cc", "ann@example.com", "--note", note, "--apply"]);
    expect(r.code, r.out + r.err).toBe(0);
    expect(r.out).toMatch(/^sent: forward of 19c4e2a07b3d5f99 to pat@example\.org, ann@example\.com \(Gmail id 19b0aa00ee00sent, thread 19c4e2a07b3d5f61\)/);
    const { meta, raw } = uploaded(b);
    expect(meta).toEqual({ threadId: THREAD });
    const top = M.parseEntity(raw);
    expect(M.header(top.headers, "From")).toBe('"Example Ops" <ops@example.org>');
    expect(M.header(top.headers, "To")).toBe('"Pat Doe" <pat@example.org>');
    expect(M.header(top.headers, "Cc")).toBe("ann@example.com");
    expect(M.header(top.headers, "Bcc")).toBe("");
    expect(M.header(top.headers, "Subject")).toBe("Fwd: Revised schedule");
    expect(M.header(top.headers, "In-Reply-To")).toBe("<r2.k7@vendor.example>");
    expect(top.type).toBe("multipart/mixed");
    const [related, pdf] = top.parts!;
    expect(related!.type).toBe("multipart/related");
    expect(pdf!.type).toBe("application/pdf");
    expect(pdf!.disposition).toBe("attachment");
    expect(pdf!.dparams.filename).toBe("schedule.pdf");
    const [alt, img] = related!.parts!;
    expect(alt!.type).toBe("multipart/alternative");
    expect(img!.cid).toBe("logo@vendor");
    expect(img!.disposition).toBe("inline");
    const o = M.readOriginal(raw);
    expect(o.text.startsWith(`${note}\n\n🤖 Written by Mybot (AI), an ops bot\n\n---------- Forwarded message ---------\nFrom: Vendor Desk <desk@vendor.example>\n`)).toBe(true);
    expect(o.text).toContain("Cc: Lee Roe <lee@example.org>\n\n\nSee the new schedule.");
    expect(o.html).toContain('<div dir="ltr"><div>Can you take the &lt;urgent&gt; one?<br>It closes soon.</div><div><br></div><div>🤖 Written by Mybot (AI), an ops bot</div><br><br><div class="gmail_quote gmail_quote_container">');
    expect(o.html).toContain('<strong class="gmail_sendername" dir="auto">Vendor Desk</strong>');
    expect(o.html).toContain('src="cid:logo@vendor"');
    expect(o.inline.map((x) => x.cid)).toEqual(["logo@vendor"]);
    expect(o.attachments.map((x) => x.data.toString())).toEqual(["%PDF-1.4 invented"]);
    const l = b.ledger();
    expect(l).toHaveLength(1);
    expect(l[0]).toMatchObject({ kind: "forward", mode: "apply", outcome: "sent", sent_id: "19b0aa00ee00sent", sent_thread: THREAD, to: ["pat@example.org"], cc: ["ann@example.com"], attachments: 1, unasked: true, screen: "skipped" });
    expect(l[0].text_sha256).toBe(MS.sha256(note));
    expect(l[0].text_chars).toBe([...note].length);
    expect(JSON.stringify(l[0])).not.toMatch(/urgent|Revised|schedule\.pdf|See the/);
    expect(JSON.stringify(b.g.requests)).not.toContain("RT-secret");
    expect(r.out + r.err).not.toMatch(/AT-stored-secret|RT-secret/);
  });

  test("--no-attach leaves the attachment out and keeps the inline image", async () => {
    const b = bot();
    withMessage(b, RICH, "<r2.k7@vendor.example>");
    b.token();
    const dry = await b.run(["mail-send", "forward", MSG, "--to", "pat@example.org", "--no-attach"]);
    expect(dry.out).toContain("Inline images:\n    logo.png (image/png");
    expect(dry.out).not.toContain("schedule.pdf");
    const r = await b.run(["mail-send", "forward", MSG, "--to", "pat@example.org", "--no-attach", "--apply"]);
    expect(r.code, r.out).toBe(0);
    const top = M.parseEntity(uploaded(b).raw);
    expect(top.type).toBe("multipart/related");
  });

  test("a note file must sit under .scratch/; one there is read", async () => {
    const b = bot();
    writeFileSync(join(b.root, "outside.txt"), "secret");
    symlinkSync(join(b.root, "outside.txt"), join(b.root, ".scratch", "link.txt"));
    writeFileSync(join(b.root, ".scratch", "note.txt"), "\ufeffFrom the file.\n");
    for (const f of ["outside.txt", ".scratch/link.txt", "/etc/hostname"]) {
      const r = await b.run(["mail-send", "forward", MSG, "--to", "pat@example.org", "--note-file", f]);
      expect(r.code, f).toBe(1);
      expect(r.out).toMatch(/must be under \.scratch\/|cannot read/);
    }
    const ok = await b.run(["mail-send", "forward", MSG, "--to", "pat@example.org", "--note-file", ".scratch/note.txt"]);
    expect(ok.code, ok.out).toBe(0);
    expect(ok.out).toContain("    From the file.\n    \n    🤖 Written by Mybot (AI), an ops bot");
  });

  test("a kept thread, a draft, a message not in the mailbox: refused, nothing sent, even with the gate word", async () => {
    const b = bot();
    b.token();
    for (const [labels, extra, re] of [
      [["INBOX", "Held/Board"], {}, /label Held\/Board/], [["Finance"], {}, /label Finance/], [["INBOX"], { draft: true }, /not in ops@example\.org outside spam and trash/],
    ] as Array<[string[], Record<string, unknown>, RegExp]>) {
      withMessage(b, PLAIN, "<r1.k7@vendor.example>", labels, extra);
      const r = await b.run(["mail-send", "forward", MSG, "--to", "pat@example.org", "--gate-word", "GOAHEAD", "--apply"]);
      expect(r.code).toBe(1);
      expect(r.out).toMatch(re);
    }
    withMessage(b, PLAIN.replace("Subject: Re: Quarterly report", "Subject: Your sign-in code"), "<r1.k7@vendor.example>");
    expect((await b.run(["mail-send", "forward", MSG, "--to", "pat@example.org", "--apply"])).out).toMatch(/sign-in or verification code/);
    withMessage(b, PLAIN.replace("To: Example Ops <ops@example.org>", "To: Owner <owner.home@example.net>"), "<r1.k7@vendor.example>");
    expect((await b.run(["mail-send", "forward", MSG, "--to", "pat@example.org", "--apply"])).out).toMatch(/keep_addresses/);
    expect(b.sent()).toEqual([]);
    expect(b.ledger().every((l) => l.outcome === "refused")).toBe(true);
  });

  test("a recipient outside allow refuses before anything is read", async () => {
    const b = bot();
    const r = await b.run(["mail-send", "forward", MSG, "--to", "Pat Doe <pat@example.org>", "--apply"]);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/not a plain address/);
    expect(b.calls()).toEqual([]);
    const r2 = await b.run(["mail-send", "forward", MSG, "--to", "pat@example.org,lee@example.org,a@example.com,b@example.com,c@example.com,d@example.com"]);
    expect(r2.out).toMatch(/6 addresses; at most 5/);
  });

  test("copy-in waits for the gate word, then replies to all in the thread with the one line and the quote", async () => {
    const b = bot();
    withMessage(b, REPLY, "<r3.k7@vendor.example>");
    b.token();
    const dry = await b.run(["mail-send", "copy-in", THREAD, "--cc", "pat@example.org"]);
    expect(dry.code, dry.out).toBe(0);
    expect(dry.out).toContain("Unasked: no; --apply needs --gate-word");
    expect(dry.out).toContain("    Copying in Pat Doe\n    \n    On Sat, Nov 14, 2026 at 9:05\u202fAM Vendor Desk <desk@vendor.example> wrote:\n    \n    > Who should we talk to?\n    >\n    >> earlier");
    let r = await b.run(["mail-send", "copy-in", THREAD, "--cc", "pat@example.org", "--apply"]);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/waits for the operator's gate word \(kinds\.copy-in\.unasked is false\)/);
    r = await b.run(["mail-send", "copy-in", THREAD, "--cc", "pat@example.org", "--gate-word", "PLEASE", "--apply"]);
    expect(r.out).toMatch(/not this bot's gate word/);
    expect(b.sent()).toEqual([]);
    r = await b.run(["mail-send", "copy-in", THREAD, "--cc", "pat@example.org", "--gate-word", "GOAHEAD", "--apply"]);
    expect(r.code, r.out).toBe(0);
    const { meta, raw } = uploaded(b);
    expect(meta).toEqual({ threadId: THREAD });
    const hs = M.parseHeaders(raw);
    expect(M.header(hs, "To")).toBe("Help <help@vendor.example>");
    expect(M.header(hs, "Cc")).toBe('Lee Roe <lee@example.org>, "Pat Doe" <pat@example.org>');
    expect(M.header(hs, "Subject")).toBe("Re: Quarterly report");
    expect(M.header(hs, "In-Reply-To")).toBe("<r3.k7@vendor.example>");
    expect(M.header(hs, "References")).toBe("<r1.k7@vendor.example> <r3.k7@vendor.example>");
    expect(M.readOriginal(raw).text.startsWith("Copying in Pat Doe\n\nOn Sat, Nov 14, 2026")).toBe(true);
    expect(b.ledger().at(-1)).toMatchObject({ kind: "copy-in", outcome: "sent", gate_word: true, unasked: false });
    expect(b.ledger().at(-1).text_sha256).toBeUndefined();
  });

  test("copy-in refuses a message id, someone already on the thread, and an address with no name", async () => {
    const b = bot({ ...SEND, kinds: { "copy-in": { unasked: true } } });
    withMessage(b, REPLY, "<r3.k7@vendor.example>");
    expect((await b.run(["mail-send", "copy-in", MSG, "--cc", "pat@example.org"])).out).toMatch(/is not a thread id/);
    expect((await b.run(["mail-send", "copy-in", THREAD, "--cc", "lee@example.org"])).out).toMatch(/already on the thread/);
    expect((await b.run(["mail-send", "copy-in", THREAD, "--cc", "ann@example.com"])).out).toMatch(/no name for ann@example\.com/);
    expect((await b.run(["mail-send", "forward", MSG, "--to", "pat@example.org"])).out).toMatch(/kinds does not list forward/);
  });

  test("a note: a dry run shows it whole; sent, it is one plain part with the attribution under it, in no thread", async () => {
    const b = bot();
    b.token();
    const body = "Could you check the invoice?\n\nThanks.";
    const dry = await b.run(["mail-send", "note", "--to", "pat@example.org", "--subject", "Invoice question", "--body", body]);
    expect(dry.code, dry.out).toBe(0);
    expect(dry.out).toContain("    Could you check the invoice?\n    \n    Thanks.\n    \n    🤖 Written by Mybot (AI), an ops bot");
    expect(dry.out).toContain("Screen: skipped (streams.gmail.send.screen is unset");
    const r = await b.run(["mail-send", "note", "--to", "pat@example.org", "--subject", "Invoice question", "--body", body, "--gate-word", "GOAHEAD", "--apply"]);
    expect(r.code, r.out).toBe(0);
    const { meta, raw } = uploaded(b);
    expect(meta).toEqual({});
    const top = M.parseEntity(raw);
    expect(top.type).toBe("text/plain");
    expect(M.header(top.headers, "In-Reply-To")).toBe("");
    expect(M.readOriginal(raw).text).toBe(`${body}\n\n🤖 Written by Mybot (AI), an ops bot\n`);
    const l = b.ledger().at(-1);
    expect(l).toMatchObject({ kind: "note", outcome: "sent", text_sha256: MS.sha256(body), subject_sha256: MS.sha256("Invoice question") });
    expect(JSON.stringify(l)).not.toMatch(/invoice|Invoice/);
  });

  test("the screen: called with the bot's text and the class; a block or a failure refuses; a pass sends", async () => {
    const b = bot({ ...SEND, screen: { command: "bin/screen", policy: { internal: ["policy/internal.md"], external: ["policy/internal.md", "policy/external.md"] } } });
    b.token();
    b.screen({ verdict: "block", passage: "salary", reason: "private figures" });
    let r = await b.run(["mail-send", "note", "--to", "pat@example.org", "--subject", "Pay", "--body", "Your salary is 1.", "--gate-word", "GOAHEAD", "--apply"]);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/the screen blocked the bot's text: private figures \("salary"\)/);
    const screened = readFileSync(join(b.stub, "screened"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    expect(screened[0]).toEqual({ draft: "Subject: Pay\n\nYour salary is 1.", destination_class: "internal", policy: "internal policy" });
    b.screen("crash");
    r = await b.run(["mail-send", "forward", MSG, "--to", "ann@example.com", "--note", "fyi", "--apply"]);
    expect(r.out).toMatch(/the screen failed \(exit 4/);
    expect(b.sent()).toEqual([]);
    b.screen({ verdict: "pass" });
    r = await b.run(["mail-send", "forward", MSG, "--to", "ann@example.com", "--note", "fyi", "--apply"]);
    expect(r.code, r.out).toBe(0);
    const last = readFileSync(join(b.stub, "screened"), "utf8").trim().split("\n").map((l) => JSON.parse(l)).at(-1);
    expect(last).toEqual({ draft: "fyi", destination_class: "external", policy: "internal policy\n\nexternal policy" });
    expect(b.ledger().at(-1)).toMatchObject({ outcome: "sent", screen: "pass" });
    // a forward without a note has no text of the bot's: never screened
    const before = readFileSync(join(b.stub, "screened"), "utf8");
    await b.run(["mail-send", "forward", MSG, "--to", "pat@example.org"]);
    expect(readFileSync(join(b.stub, "screened"), "utf8")).toBe(before);
  });

  test("the token: missing, readable by others, another account's, or without gmail.send: refused, nothing sent", async () => {
    const b = bot();
    let r = await b.run(["mail-send", "forward", MSG, "--to", "pat@example.org", "--apply"]);
    expect(r.out).toMatch(/no send token at .*mail-send-token\.json; the operator's step: .*mail-login --client/);
    b.token({}, 0o644);
    r = await b.run(["mail-send", "forward", MSG, "--to", "pat@example.org", "--apply"]);
    expect(r.out).toMatch(/readable by others/);
    b.token();
    b.g.tokenEmail = "someone@example.org";
    r = await b.run(["mail-send", "forward", MSG, "--to", "pat@example.org", "--apply"]);
    expect(r.out).toMatch(/not ops@example\.org's \(it is someone@example\.org's\)/);
    b.g.tokenEmail = ACCOUNT;
    b.g.scope = MS.SCOPE_EMAIL;
    r = await b.run(["mail-send", "forward", MSG, "--to", "pat@example.org", "--apply"]);
    expect(r.out).toMatch(/lacks gmail\.send/);
    expect(b.sent()).toEqual([]);
    expect(r.out + r.err).not.toMatch(/AT-stored-secret|RT-secret/);
  });

  test("an expired access token is refreshed, written back 0600, and never printed", async () => {
    const b = bot();
    const f = b.token({ access_token: "", expires_at: 0 });
    const r = await b.run(["mail-send", "forward", MSG, "--to", "pat@example.org", "--apply"]);
    expect(r.code, r.out).toBe(0);
    expect(JSON.parse(readFileSync(f, "utf8")).access_token).toBe("AT-fresh-secret");
    expect(statSync(f).mode & 0o777).toBe(0o600);
    expect(r.out + r.err).not.toMatch(/secret/);
  });

  test("Gmail refusing the send is exit 1 and logged as failed", async () => {
    const b = bot();
    b.token();
    b.g.sendStatus = 400;
    const r = await b.run(["mail-send", "forward", MSG, "--to", "pat@example.org", "--apply"]);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/Gmail refused the send: HTTP 400 FAILED_PRECONDITION; nothing was sent/);
    expect(b.ledger().at(-1)).toMatchObject({ outcome: "failed" });
  });

  test("an unasked kind sent once waits for the gate word the second time", async () => {
    const b = bot();
    b.token();
    expect((await b.run(["mail-send", "forward", MSG, "--to", "pat@example.org", "--apply"])).code).toBe(0);
    const again = await b.run(["mail-send", "forward", MSG, "--to", "pat@example.org,lee@example.org", "--apply"]);
    expect(again.code).toBe(1);
    expect(again.out).toMatch(/already sent to pat@example\.org/);
    expect((await b.run(["mail-send", "forward", MSG, "--to", "lee@example.org", "--apply"])).code).toBe(0);
    expect((await b.run(["mail-send", "forward", MSG, "--to", "pat@example.org", "--gate-word", "GOAHEAD", "--apply"])).code).toBe(0);
    expect(b.sent()).toHaveLength(3);
  });

  test("a send from a checkout that does not write the log is refused before anything is read", async () => {
    const b = bot();
    b.token();
    const r = await b.run(["mail-send", "forward", MSG, "--to", "pat@example.org", "--apply"], { OPSBOT_FAKE_WRITER: "0" });
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/does not write the log/);
    expect(b.calls()).toEqual([]);
  });

  test("sent but not logged: exit 3, says it WAS sent, prints the record, never resends", async () => {
    const b = bot();
    b.token();
    mkdirSync(join(b.root, ".fake-log", "ledgers", "mail-sends.jsonl"), { recursive: true }); // a directory: every append fails
    const r = await b.run(["mail-send", "note", "--to", "pat@example.org", "--subject", "s", "--body", "b", "--gate-word", "GOAHEAD", "--apply"]);
    expect(r.code).toBe(3);
    expect(r.out).toMatch(/^SENT, NOT LOGGED: the mail WAS SENT \(note to pat@example\.org, Gmail id 19b0aa00ee00sent\)/);
    expect(r.out).toMatch(/Do not send it again\. Append this record by hand \(.*opsbot-core log append mail-sends\): \{/);
    expect(r.out).toContain('"outcome":"sent"');
    expect(b.sent()).toHaveLength(1);
  });
});

describe("mail-login", () => {
  test("another account's sign-in writes nothing; the mailbox's writes a 0600 file in a 0700 directory, never printing the token", async () => {
    const b = bot();
    writeFileSync(join(b.root, "client.json"), JSON.stringify({ installed: { client_id: "cid.apps.example", client_secret: "cs" } }));
    b.g.tokenEmail = "someone@example.org";
    let r = await b.run(["mail-login", "--client", "client.json", "--paste"], {}, "http://127.0.0.1:1/?code=CODE1\n");
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/that sign-in was someone@example\.org, not ops@example\.org; nothing written/);
    const f = join(b.root, ".config", "mybot", "mail-send-token.json");
    expect(existsSync(f)).toBe(false);
    b.g.tokenEmail = ACCOUNT;
    r = await b.run(["mail-login", "--client", "client.json", "--paste"], {}, "CODE2\n");
    expect(r.code, r.err).toBe(0);
    expect(r.out).toContain("login_hint=ops%40example.org");
    expect(r.out).toContain(`scope=${encodeURIComponent(`${MS.SCOPE_SEND} ${MS.SCOPE_EMAIL}`).replace(/%20/g, "+")}`);
    expect(statSync(f).mode & 0o777).toBe(0o600);
    expect(statSync(dirname(f)).mode & 0o777).toBe(0o700);
    expect(JSON.parse(readFileSync(f, "utf8"))).toMatchObject({ refresh_token: "RT-login-secret", client_id: "cid.apps.example" });
    expect(r.out + r.err).not.toMatch(/secret/);
    const ex = b.g.requests.find((x) => x.path === "/token")!;
    expect(new URLSearchParams(ex.body).get("code_verifier")).toMatch(/^[A-Za-z0-9_-]{43,}$/);
  });

  test("a state that does not match is refused", async () => {
    const b = bot();
    writeFileSync(join(b.root, "client.json"), JSON.stringify({ installed: { client_id: "cid", client_secret: "cs" } }));
    const r = await b.run(["mail-login", "--client", "client.json", "--paste"], {}, "http://127.0.0.1:1/?code=C&state=forged\n");
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/state does not match/);
  });
});

describe("the send scope is a person's merge", () => {
  test("a change to streams.gmail.send is a change; other keys are not", () => {
    const a = JSON.stringify(cfgOf());
    expect(sendScopeChanged(a, JSON.stringify({ ...cfgOf(), mark: "x" }))).toBe(false);
    expect(sendScopeChanged(a, JSON.stringify(cfgOf({ ...SEND, allow: [...SEND.allow, "@elsewhere.example"] })))).toBe(true);
    expect(sendScopeChanged(JSON.stringify({ name: "x" }), a)).toBe(true);
    expect(sendScopeChanged(a, "{not json")).toBe(true);
  });
});
