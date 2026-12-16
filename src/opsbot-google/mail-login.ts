/**
 * `opsbot-google mail-login --client <client.json> [--paste]`: mint the send-only grant that
 * `mail-send` uses, `gmail.send` and `userinfo.email` for the mailbox in
 * `streams.gmail.send.account`. The operator runs it, signed in as that mailbox; the bot never
 * does. Google's installed-app flow with PKCE: it prints the consent URL and waits on a
 * 127.0.0.1 port for the redirect, or with --paste takes the redirect's address (or the bare
 * code). It asks Google's tokeninfo whose token it got, and writes the token file (0600, in
 * 0700 directories) only when it is the mailbox's. The token itself is never printed.
 *
 * specs/skills/opsbot-google.md#the-login-mail-login
 */
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname } from "node:path";
import { createInterface } from "node:readline";
import { kitCmd } from "../shared/kit-paths.js";
import { endpoints, loadCtx, SCOPE_EMAIL, SCOPE_SEND } from "./mail-send.js";
import { rawSend, sendProblems, sendSettings } from "./send-settings.js";

const b64url = (buf: Buffer) => buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const SCOPES = [SCOPE_SEND, SCOPE_EMAIL];
export const LOGIN_USAGE = `usage: ${kitCmd("opsbot-google")} mail-login --client <client.json> [--paste]
  the operator's step, signed in as streams.gmail.send.account: mint mail-send's own grant
  (gmail.send and userinfo.email only). --paste on a headless host: paste the address the
  browser fails to load (or the code). Writes streams.gmail.send.token_file, 0600.`;

function readClient(file: string): { client_id: string; client_secret: string } | { error: string } {
  let j: any;
  try { j = JSON.parse(readFileSync(file, "utf8")); } catch { return { error: `cannot read the client file ${file}` }; }
  const c = j && (j.installed || j.web || j);
  if (!c || typeof c.client_id !== "string") return { error: "the client file has no client_id (download the Desktop app client's JSON)" };
  return { client_id: c.client_id, client_secret: typeof c.client_secret === "string" ? c.client_secret : "" };
}

function privateDir(dir: string): void {
  const made: string[] = [];
  let d = dir;
  while (!existsSync(d)) { made.unshift(d); d = dirname(d); }
  for (const m of made) { mkdirSync(m, { mode: 0o700 }); chmodSync(m, 0o700); }
}

export async function mailLoginMain(args: string[]): Promise<number> {
  let client = "";
  let paste = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "-h" || a === "--help") { process.stdout.write(`${LOGIN_USAGE}\n`); return 0; }
    if (a === "--paste") paste = true;
    else if (a === "--client" && i + 1 < args.length) client = args[++i]!;
    else if (a.startsWith("--client=")) client = a.slice(9);
    else { process.stderr.write(`error: unknown or incomplete argument ${a}\n${LOGIN_USAGE}\n`); return 2; }
  }
  if (!client) { process.stderr.write(`error: --client <the OAuth client's JSON file> is required\n${LOGIN_USAGE}\n`); return 2; }
  let ctx;
  try { ctx = loadCtx(); } catch (e: any) { process.stderr.write(`error: ${e.message}\n`); return 2; }
  if (rawSend(ctx.cfg) === undefined) { process.stderr.write("error: no streams.gmail.send in opsbot.json: set its account first\n"); return 2; }
  const problems = sendProblems(ctx.cfg);
  if (problems.length) { process.stderr.write(`error: streams.gmail.send: ${problems.join("; ")}\n`); return 2; }
  const s = sendSettings(ctx.cfg);
  const c = readClient(client);
  if ("error" in c) { process.stderr.write(`error: ${c.error}\n`); return 1; }

  const ep = endpoints();
  const verifier = b64url(randomBytes(48));
  const challenge = b64url(createHash("sha256").update(verifier).digest());
  const state = randomBytes(16).toString("hex");
  let port: number;
  let server: ReturnType<typeof createServer> | null = null;
  let got: Promise<URL> | null = null;
  if (paste) port = 49152 + (randomBytes(2).readUInt16BE(0) % 16000);
  else {
    let resolveGot!: (u: URL) => void;
    got = new Promise((r) => (resolveGot = r));
    server = createServer((req, res) => {
      const u = new URL(req.url || "/", "http://127.0.0.1");
      if (!u.searchParams.has("code") && !u.searchParams.has("error")) { res.writeHead(404).end(); return; }
      res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" }).end("opsbot-google mail-login: signed in. You can close this tab.\n");
      resolveGot(u);
    });
    await new Promise<void>((r) => server!.listen(0, "127.0.0.1", () => r()));
    port = (server.address() as { port: number }).port;
  }
  const redirect = `http://127.0.0.1:${port}`;
  const q = new URLSearchParams({ client_id: c.client_id, redirect_uri: redirect, response_type: "code", scope: SCOPES.join(" "), code_challenge: challenge, code_challenge_method: "S256", state, access_type: "offline", prompt: "consent", login_hint: s.account });
  process.stdout.write(`Open this URL in a browser signed in as ${s.account}, and allow:\n  ${ep.auth}?${q}\n`);
  process.stdout.write("Scopes asked: gmail.send, userinfo.email (it can send as the mailbox and read its address; nothing else)\n");
  let code = "";
  let urlState: string | null = null;
  if (paste) {
    process.stdout.write("The browser then fails to load a 127.0.0.1 page. Paste that page's whole address (or the code) here:\n");
    const rl = createInterface({ input: process.stdin });
    const line = await new Promise<string>((r) => { rl.once("line", r); rl.once("close", () => r("")); });
    rl.close();
    const t = line.trim();
    if (/^https?:\/\//.test(t)) {
      let u: URL;
      try { u = new URL(t); } catch { process.stderr.write("error: that is not a URL\n"); return 1; }
      if (u.searchParams.get("error")) { process.stderr.write(`error: consent refused: ${u.searchParams.get("error")}\n`); return 1; }
      code = u.searchParams.get("code") || "";
      urlState = u.searchParams.get("state");
    } else code = t;
  } else {
    process.stdout.write(`Waiting for the redirect on ${redirect} …\n`);
    const u = await got!;
    server!.close();
    if (u.searchParams.get("error")) { process.stderr.write(`error: consent refused: ${u.searchParams.get("error")}\n`); return 1; }
    code = u.searchParams.get("code") || "";
    urlState = u.searchParams.get("state");
  }
  if (urlState !== null && urlState !== state) { process.stderr.write("error: the redirect's state does not match this sign-in; run mail-login again\n"); return 1; }
  if (!code) { process.stderr.write("error: no code\n"); return 1; }

  const form = new URLSearchParams({ code, client_id: c.client_id, redirect_uri: redirect, grant_type: "authorization_code", code_verifier: verifier });
  if (c.client_secret) form.set("client_secret", c.client_secret);
  let j: any;
  try {
    const r = await fetch(ep.token, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: form, signal: AbortSignal.timeout(30_000) });
    j = await r.json().catch(() => ({}));
    if (!r.ok) { process.stderr.write(`error: the token exchange was refused: ${j.error || `HTTP ${r.status}`}\n`); return 1; }
  } catch (e: any) { process.stderr.write(`error: the token exchange failed: ${e?.cause?.code || "network error"}\n`); return 1; }
  if (!j.refresh_token || !j.access_token) { process.stderr.write("error: Google sent no refresh token; remove the app's access in the account's security settings and run mail-login again\n"); return 1; }
  const granted = String(j.scope || "").split(/\s+/);
  const lack = SCOPES.filter((x) => !granted.includes(x));
  if (lack.length) { process.stderr.write(`error: the consent did not grant ${lack.map((x) => x.replace("https://www.googleapis.com/auth/", "")).join(", ")}; run mail-login again and allow every box\n`); return 1; }
  let info: any;
  try {
    const r = await fetch(`${ep.tokeninfo}?access_token=${encodeURIComponent(j.access_token)}`, { signal: AbortSignal.timeout(30_000) });
    info = await r.json().catch(() => null);
  } catch (e: any) { process.stderr.write(`error: cannot ask Google whose token this is (${e?.cause?.code || "network error"}); nothing written\n`); return 1; }
  const email = String(info?.email || "").toLowerCase();
  if (email !== s.account || String(info?.email_verified) !== "true") {
    process.stderr.write(`error: that sign-in was ${email || "an unknown account"}, not ${s.account}; nothing written. Sign in as ${s.account} and run mail-login again\n`);
    return 1;
  }
  const token = { client_id: c.client_id, client_secret: c.client_secret, refresh_token: j.refresh_token, access_token: j.access_token, expires_at: Date.now() + (Number(j.expires_in) || 3600) * 1000, scope: j.scope };
  try {
    privateDir(dirname(s.tokenFile));
    const tmp = `${s.tokenFile}.tmp`;
    writeFileSync(tmp, JSON.stringify(token, null, 2) + "\n", { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, s.tokenFile);
  } catch (e: any) { process.stderr.write(`error: cannot write ${s.tokenFile}: ${e?.code || "error"}\n`); return 1; }
  process.stdout.write(`signed in: ${s.tokenFile} (0600) holds ${s.account}'s grant for gmail.send and userinfo.email\n`);
  process.stdout.write("mail-send checks it again before every send; a dry run needs no token\n");
  return 0;
}
