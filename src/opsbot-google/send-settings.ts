/**
 * `streams.gmail.send` in opsbot.json: the scope of `opsbot-google mail-send`, and the strict
 * address rule. Shared by the command and by `opsbot-core settings validate`, so the two can never
 * disagree. Pure functions; no I/O.
 *
 * specs/skills/opsbot-google.md#settings-streamsgmailsend
 */
import { homedir } from "node:os";
import { join } from "node:path";

export const KINDS = ["forward", "copy-in", "note"] as const;
export type Kind = (typeof KINDS)[number];
export const LEDGER = "mail-sends";

const KEYS = [
  "account", "from_name", "aliases", "allow", "names", "kinds", "keep_labels", "keep_addresses", "attribution",
  "max_added", "max_note_chars", "max_note_lines", "max_subject_chars", "max_body_chars", "max_body_lines",
  "max_megabytes", "token_file", "screen",
] as const;
const SCREEN_KEYS = ["command", "policy", "timeout_seconds", "cache_seconds", "key_file"];

/** Numeric caps: default, least, most. */
export const CAPS = {
  max_added: [5, 1, 50],
  max_note_chars: [1000, 1, 10000],
  max_note_lines: [20, 1, 200],
  max_subject_chars: [120, 1, 250],
  max_body_chars: [2000, 1, 20000],
  max_body_lines: [30, 1, 400],
  max_megabytes: [24, 1, 35],
} as const satisfies Record<string, readonly [number, number, number]>;
export const ATTRIBUTION_MAX = 200;

// ------------------------------------------------------------------ addresses

const LABEL = "[a-z0-9]+(?:-[a-z0-9]+)*";
const DOMAIN = `${LABEL}(?:\\.${LABEL})+`;
const LOCAL = "[a-z0-9]+(?:[._-][a-z0-9]+)*";
/** A plain address: lowercase ASCII, single . _ - between letters and digits, a dotted domain. */
export const PLAIN_RE = new RegExp(`^${LOCAL}@${DOMAIN}$`);
/** The same with one +tag, allowed only as an exact `allow` entry. */
export const TAGGED_RE = new RegExp(`^${LOCAL}\\+[a-z0-9]+(?:[._-][a-z0-9]+)*@${DOMAIN}$`);
/** An `allow` domain entry: `@` and a domain. */
export const DOMAIN_ENTRY_RE = new RegExp(`^@${DOMAIN}$`);
/** A plain display name: letters and marks, with spaces, apostrophes, dots and hyphens inside. */
export const NAME_RE = /^[\p{L}\p{M}](?:[\p{L}\p{M}' .-]{0,78}[\p{L}\p{M}.])?$/u;

const tooLong = (a: string) => a.length > 254 || a.split("@")[0]!.length > 64;
export const isPlain = (a: string) => PLAIN_RE.test(a) && !tooLong(a);
export const isTagged = (a: string) => TAGGED_RE.test(a) && !tooLong(a);
export const domainOf = (a: string) => a.slice(a.lastIndexOf("@") + 1);

/** Whether an address (already checked plain or tagged) is in `allow`. */
export function allowed(addr: string, allow: readonly string[]): boolean {
  if (allow.includes(addr)) return true;
  if (!isPlain(addr)) return false; // a +tag passes only as an exact entry
  return allow.includes(`@${domainOf(addr)}`);
}

// ------------------------------------------------------------------ settings

export interface SendSettings {
  account: string;
  fromName: string;
  aliases: string[];
  allow: string[];
  names: Record<string, string>;
  kinds: Partial<Record<Kind, { unasked: boolean }>>;
  keepLabels: string[];
  keepAddresses: string[];
  attribution: string;
  maxAdded: number;
  maxNoteChars: number;
  maxNoteLines: number;
  maxSubjectChars: number;
  maxBodyChars: number;
  maxBodyLines: number;
  maxBytes: number;
  tokenFile: string;
  screen: Record<string, unknown> | null;
  mark: string;
  timezone: string;
  gateWord: string;
}

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => !!v && typeof v === "object" && !Array.isArray(v);
const BAD_TEXT = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/u;

/** The `streams.gmail.send` object of a parsed opsbot.json, or undefined. */
export function rawSend(cfg: unknown): unknown {
  if (!isObj(cfg) || !isObj(cfg.streams) || !isObj(cfg.streams.gmail)) return undefined;
  return cfg.streams.gmail.send;
}

/**
 * Problems with `streams.gmail.send`, one string each; empty when sane or absent. `cfg` is the
 * whole opsbot.json, for the cross-checks (`gate_word`, `log.ledgers`).
 */
export function sendProblems(cfg: unknown): string[] {
  const v = rawSend(cfg);
  if (v === undefined) return [];
  const p = "streams.gmail.send";
  if (!isObj(v)) return [`${p} must be an object`];
  const out: string[] = [];
  for (const k of Object.keys(v)) if (k !== "//" && !(KEYS as readonly string[]).includes(k)) out.push(`${p}.${k} is not a setting (${KEYS.join(", ")})`);

  const account = v.account;
  if (typeof account !== "string" || !isPlain(account)) out.push(`${p}.account must be the mailbox's plain address (lowercase, no name or brackets)`);
  if (v.from_name !== undefined && (typeof v.from_name !== "string" || !v.from_name.trim() || v.from_name.length > 80 || BAD_TEXT.test(v.from_name) || /["\\<>]/.test(v.from_name))) {
    out.push(`${p}.from_name must be one line of plain text, at most 80 characters, without quotes, backslashes or angle brackets`);
  }
  const addrList = (k: string, plainOnly: boolean): string[] => {
    const x = v[k];
    if (x === undefined) return [];
    if (!Array.isArray(x)) { out.push(`${p}.${k} must be a list of addresses`); return []; }
    const ok: string[] = [];
    for (const a of x) {
      if (typeof a !== "string" || !(isPlain(a) || (!plainOnly && isTagged(a)))) out.push(`${p}.${k} holds ${JSON.stringify(a)}, which is not a plain lowercase address`);
      else ok.push(a);
    }
    return ok;
  };
  const aliases = addrList("aliases", false);
  const self = new Set([typeof account === "string" ? account : "", ...aliases]);

  const allow = v.allow;
  if (!Array.isArray(allow) || allow.length === 0) out.push(`${p}.allow must list at least one address or @domain`);
  else {
    for (const a of allow) {
      if (typeof a !== "string" || !(isPlain(a) || isTagged(a) || DOMAIN_ENTRY_RE.test(a))) out.push(`${p}.allow holds ${JSON.stringify(a)}, which is neither a plain lowercase address nor @domain`);
      else if (self.has(a)) out.push(`${p}.allow holds ${a}, the mailbox itself`);
    }
    if (new Set(allow).size !== allow.length) out.push(`${p}.allow names an entry twice`);
  }
  const allowStrs = Array.isArray(allow) ? allow.filter((a): a is string => typeof a === "string") : [];

  if (v.names !== undefined) {
    if (!isObj(v.names)) out.push(`${p}.names must be an object from address to name`);
    else for (const [a, n] of Object.entries(v.names)) {
      if (a === "//") continue;
      if (!(isPlain(a) || isTagged(a)) || !allowed(a, allowStrs)) out.push(`${p}.names: ${JSON.stringify(a)} is not an address allow lets in`);
      if (typeof n !== "string" || !NAME_RE.test(n.trim())) out.push(`${p}.names[${JSON.stringify(a)}] must be a plain name (letters, spaces, ' . -)`);
    }
  }

  if (!isObj(v.kinds) || Object.keys(v.kinds).filter((k) => k !== "//").length === 0) out.push(`${p}.kinds must name at least one of ${KINDS.join(", ")}, each {"unasked": true|false}`);
  else {
    const gate = isObj(cfg) && typeof cfg.gate_word === "string" && cfg.gate_word ? cfg.gate_word : "";
    for (const [k, o] of Object.entries(v.kinds)) {
      if (k === "//") continue;
      if (!(KINDS as readonly string[]).includes(k)) { out.push(`${p}.kinds.${k} is not a kind (${KINDS.join(", ")})`); continue; }
      if (!isObj(o) || Object.keys(o).some((x) => x !== "unasked" && x !== "//") || (o.unasked !== undefined && typeof o.unasked !== "boolean")) { out.push(`${p}.kinds.${k} must be {"unasked": true|false}`); continue; }
      if (o.unasked !== true && !gate) out.push(`${p}.kinds.${k} waits for the gate word, but opsbot.json has no gate_word: set one, or "unasked": true`);
    }
  }

  const strList = (k: string) => {
    const x = v[k];
    if (x === undefined) return;
    if (!Array.isArray(x) || !x.every((s) => typeof s === "string" && s.trim() !== "" && !BAD_TEXT.test(s))) out.push(`${p}.${k} must be a list of non-empty strings`);
  };
  strList("keep_labels");
  addrList("keep_addresses", false);

  if (v.attribution !== undefined && (typeof v.attribution !== "string" || !v.attribution.trim() || [...v.attribution].length > ATTRIBUTION_MAX || BAD_TEXT.test(v.attribution))) {
    out.push(`${p}.attribution must be one line of text, at most ${ATTRIBUTION_MAX} characters`);
  }
  for (const [k, [, lo, hi]] of Object.entries(CAPS)) {
    const x = v[k];
    if (x !== undefined && !(Number.isInteger(x) && (x as number) >= lo && (x as number) <= hi)) out.push(`${p}.${k} must be a whole number from ${lo} to ${hi}`);
  }
  if (v.token_file !== undefined && (typeof v.token_file !== "string" || !/^(\/|~\/)/.test(v.token_file))) out.push(`${p}.token_file must be an absolute path or one under ~/`);

  if (v.screen !== undefined) {
    const s = v.screen;
    if (!isObj(s)) out.push(`${p}.screen must be an object, as streams.slack.screen`);
    else {
      for (const k of Object.keys(s)) if (k !== "//" && !SCREEN_KEYS.includes(k)) out.push(`${p}.screen.${k} is not a screen setting`);
      if (typeof s.command !== "string" || !s.command.trim()) out.push(`${p}.screen.command must be a path inside the repo`);
      if (s.policy !== undefined) {
        if (!isObj(s.policy)) out.push(`${p}.screen.policy must be an object with internal and/or external lists`);
        else for (const [k, l] of Object.entries(s.policy)) {
          if (k === "//") continue;
          if (k !== "internal" && k !== "external") out.push(`${p}.screen.policy.${k} is not a class (internal, external)`);
          else if (!Array.isArray(l) || l.some((x) => typeof x !== "string" || !x)) out.push(`${p}.screen.policy.${k} must be a list of repo paths`);
        }
      }
      for (const k of ["timeout_seconds", "cache_seconds"]) if (s[k] !== undefined && !(Number.isInteger(s[k]) && (s[k] as number) >= (k === "timeout_seconds" ? 1 : 0))) out.push(`${p}.screen.${k} must be a whole number`);
      if (s.key_file !== undefined && (typeof s.key_file !== "string" || !/^(\/|~\/)/.test(s.key_file))) out.push(`${p}.screen.key_file must be an absolute path or one under ~/`);
    }
  }

  const ledgers = isObj(cfg) && isObj(cfg.log) && isObj(cfg.log.ledgers) ? cfg.log.ledgers : {};
  if (!(LEDGER in ledgers)) out.push(`${p} needs the ${LEDGER} ledger declared: add "${LEDGER}": ["kind", "mode", "outcome"] to log.ledgers`);
  return out;
}

const home = (p: string) => (p.startsWith("~/") ? join(homedir(), p.slice(2)) : p);

/** `streams.gmail.send` with defaults; call after `sendProblems` found none. */
export function sendSettings(cfg: Json): SendSettings {
  const v = rawSend(cfg) as Json;
  const arr = (k: string) => (Array.isArray(v[k]) ? (v[k] as string[]) : []);
  const cap = (k: keyof typeof CAPS) => (Number.isInteger(v[k]) ? (v[k] as number) : CAPS[k][0]);
  const kinds: SendSettings["kinds"] = {};
  for (const [k, o] of Object.entries(isObj(v.kinds) ? v.kinds : {})) if ((KINDS as readonly string[]).includes(k) && isObj(o)) kinds[k as Kind] = { unasked: o.unasked === true };
  const names: Record<string, string> = {};
  if (isObj(v.names)) for (const [a, n] of Object.entries(v.names)) if (a !== "//" && typeof n === "string") names[a] = n.trim();
  const mark = typeof cfg.mark === "string" ? cfg.mark.trim() : "";
  const display = (typeof cfg.display_name === "string" && cfg.display_name.trim()) || (typeof cfg.name === "string" && cfg.name) || "the ops bot";
  const name = typeof cfg.name === "string" && cfg.name ? cfg.name : "opsbot";
  return {
    account: v.account as string,
    fromName: typeof v.from_name === "string" ? v.from_name.trim() : "",
    aliases: arr("aliases"),
    allow: arr("allow"),
    names,
    kinds,
    keepLabels: arr("keep_labels"),
    keepAddresses: arr("keep_addresses"),
    attribution: typeof v.attribution === "string" ? v.attribution.trim() : `${mark ? `${mark} ` : ""}Written by ${display} (AI), an ops bot`,
    maxAdded: cap("max_added"),
    maxNoteChars: cap("max_note_chars"),
    maxNoteLines: cap("max_note_lines"),
    maxSubjectChars: cap("max_subject_chars"),
    maxBodyChars: cap("max_body_chars"),
    maxBodyLines: cap("max_body_lines"),
    maxBytes: cap("max_megabytes") * 1024 * 1024,
    tokenFile: home(typeof v.token_file === "string" ? v.token_file : `~/.config/${name}/mail-send-token.json`),
    screen: isObj(v.screen) ? v.screen : null,
    mark,
    timezone: typeof cfg.timezone === "string" && cfg.timezone ? cfg.timezone : "UTC",
    gateWord: typeof cfg.gate_word === "string" ? cfg.gate_word : "",
  };
}

/** The block `mail-send` asks for when there is none, for the refusal's text. */
export const EXAMPLE_BLOCK = `"streams": { "gmail": { "send": {
    "account": "ops@example.org", "from_name": "Example Ops",
    "allow": ["pat@example.org", "@example.org"], "names": { "pat@example.org": "Pat Doe" },
    "kinds": { "forward": { "unasked": false }, "copy-in": { "unasked": false }, "note": { "unasked": false } }
  } } },
  "log": { "ledgers": { "${LEDGER}": ["kind", "mode", "outcome"] } }`;
