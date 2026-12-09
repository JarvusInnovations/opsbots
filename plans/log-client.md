---
status: done
done: 2026-12-08
pr: 170
depends: [log-branch-ledgers]
specs:
  - specs/skills/opsbot-core.md
  - specs/behaviors/log-branch.md
---

# Plan: a log client library and a test double

## Scope

Four bots each wrote a wrapper to call `opsbot-core log append|read|state` from their own
scripts (two in JavaScript, one in shell, one with a not-the-writer mode), and four different
fake cores for their tests. Each learned the same things: the log has no null, `at` needs
milliseconds to keep order within a second, a person's clone must not write the log branch.

In: `lib/opsbot-log.cjs` and `lib/opsbot-log.sh` in the opsbot-core skill; `log read --ndjson`;
`log writer` and the `opsbot.writer` git config that `start` and `infra install` set;
`testing/bin/opsbot-core`, the test double; tests; the spec and SKILL.md. Out: moving any bot's
scripts onto it (each bot's own change).

## Implements

`specs/skills/opsbot-core.md`: *Installs*, the files table (`.scratch/log/`, `opsbot.writer`),
the `log read` and `log writer` command rows, and *The log client library* (new).
`specs/behaviors/log-branch.md`: *Scripts never touch the branch themselves*.

## Approach

1. **`log read --ndjson`** returns the records as lines. The CLI's stdout drops an output that
   is only the SDK's closing newline, so no records prints nothing.
2. **`log writer`**: `git config opsbot.writer` when set; unset, yes when the loop's session file
   is in the checkout's git directory (own or common). `markWriter` sets `true` where unset;
   `start` (not `--dry-run`) and `infra install` call it.
3. **The library** is CommonJS so both kinds of module load it, finds the core beside itself
   unless `OPSBOT_CORE` is set, refuses a root without `opsbot.json`, drops nulls, stamps `at`
   with `toISOString()`, asks `log writer` once per process and treats any answer but `yes`/`no`
   as a failure. Reads use `--ndjson`; in a non-writer checkout they add `--repo <origin>` and
   the scratch records. It is also a command, which the shell file's functions run.
4. **The double** is an extensionless ES module (a bot's repo may be `"type": "module"`), keeps
   the log as JSONL files, records every call, and has a fail switch and a not-the-writer switch.

## Validation

- [x] `tests/log-client.test.ts` (14): `--ndjson` (lines, empty, refused with `--json-out`);
      `log writer` (unset, loop-session file, `false`, `true`) and `markWriter`; the library
      against the real core (nulls dropped, millisecond `at` and order, a kept `at`; reads with
      `since`, one and two filters, a bare ledger name, a core sheet, an empty ledger; state and
      seen; not the writer: scratch file, its message, a local read, `force`; a refusal's message;
      outside a bot's repo); the double (appends, fixtures, calls, state, seen, fail, not the
      writer, a non-writer read naming origin); the shell file under `sh` and `bash`.
- [x] `tests/log-ledgers.test.ts`, `tests/setup.test.ts` and `tests/cli.test.ts` pass unchanged.
- [x] `bun run type-check` and `bun run check` clean; bundle and SKILL.md rebuilt.

## Notes

- `at` keeps milliseconds only when the library stamps it; the core's own default stays at the
  second, so nothing the core writes changes.
- A bot adopting it: a bot with a JavaScript wrapper (`scripts/oplog.js`-style) or a
  persistent-checkout wrapper (`bin/lib/<bot>-log.js`-style) deletes it and requires the
  library; a bot with a sourced shell file deletes it and sources `opsbot-log.sh` (its
  `seen_keys` helper becomes `opsbot_log_read seen` piped through `jq -r .key`); each deletes
  its `tests/fake-core` and sets `OPSBOT_CORE` to `testing/bin/opsbot-core`, moving fixtures
  from its own layout to `.fake-log/`; a bot that marked its persistent checkout with its own git
  config key sets `git config opsbot.writer true` there instead (or lets `start` do it).

## Follow-ups

None.
