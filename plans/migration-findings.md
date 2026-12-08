---
status: done
done: 2026-12-07
pr: 159
depends: [repo-sync-push]
specs:
  - specs/skills/opsbot-core.md
  - specs/skills/opsbot-google.md
---

# Small fixes found during migrations

## Scope

Five faults that bots met while moving to the log branch. Each is small and stands alone.

1. `infra install` failed with EISDIR when a systemd drop-in directory for the bot's units
   (`opsbot-<bot>-.service.d/`) sat in the user unit directory: the sweep of units no longer
   wanted took every `opsbot-<bot>-*` entry as a file it owned.
2. `log migrate` answered "nothing to migrate" when `log.branch` was already set, though the old
   log files were still tracked; a bot whose settings set the key early would start an empty log
   branch and lose its seen keys and watermark.
3. `opsbot-google`'s sent reader read `own_send_log` only as a JSONL file, so a bot whose send
   log is a ledger on the log branch could not use it.
4. The kit's fallback session-log reader skipped the first entry of a log with no compaction,
   so a session's very first message could be missed (noted in `standard-loop-prompt`).
5. `log migrate` was slow with thousands of seen keys: profiled here; the cause is upstream.

Out: any change to what `log migrate` writes.

## Implements

- `specs/skills/opsbot-core.md`: `infra` (the sweep), `cycle begin` and *Moving a bot to the log
  branch* (old log files decide, not the setting), and the cold-start session-log section.
- `specs/skills/opsbot-google.md`: `own_send_log` as `ledger:<name>`, `own_send_field`.

## Approach

1. `installed()` in `commands/infra.ts` lists only regular files named `opsbot-<bot>-*.service`
   or `*.timer`, the suffixes the kit renders; a directory or anything else is left alone by
   `install`, `uninstall` and `status`.
2. `oldSetup()` in `legacy.ts` no longer returns early on an explicit `log.branch`. The checkout
   is not migrated while `commit_paths` is set or any of the kit's old log files, or the default
   post logs, is tracked at `HEAD`. `logWriter()` and `log migrate` both use it, so `cycle begin`
   refuses and `log migrate` moves the files.
3. `own_send_log: "ledger:<name>"` reads that ledger with `opsbot-core log read ledgers/<name>
   --since <a day before the window> --json-out`. `own_send_field` names the id field (default
   `sent_id`) for both forms. A ledger that cannot be read is a warning, and every message is then
   confirmed with Gmail, never taken as the bot's own.
4. `sessionLogSection` starts at index 0 when the log has no compaction, and just after the
   compaction otherwise.
5. Profiled with a throwaway bot and synthetic keys (`log migrate`, real gitsheets-axi 2.15.0).
   The kit already sends every seen key in one `gitsheets-axi upsert seen` call, which is one
   transaction and one commit; the time is inside that call, so batching in the kit changes
   nothing. See Notes. No change to the migration's code in this plan.

## Validation

- [x] `tests/setup.test.ts`: a drop-in directory beside the units survives `install` and
      `uninstall`, and `status` does not list it.
- [x] `tests/log-migrate.test.ts`: with `log.branch` set and the old files tracked,
      `cycle begin` refuses naming `log migrate`, no log branch is made, and `log migrate`
      moves the seen keys and the watermark.
- [x] `tests/google-gmail.test.ts`: `own_send_log: "ledger:sent"` read through a stand-in
      core, with the default and a custom id field; an unreadable ledger confirms with Gmail.
- [x] `tests/loop-prompt.test.ts`: the first message of a log with no compaction is in the
      section.
- [x] `log migrate` profiled with 1 000, 2 000 and 6 000 synthetic seen keys and one 300-record
      CPU profile; timings and the cause are in Notes. The kit already writes one batch, so the
      speed-up is a follow-up in gitsheets-axi, not a change here.
- [x] `bun run type-check` and `bun run check` clean.

## Notes

- 2026-12-07, `log migrate` timings on a loaded host (load average about 45), one call of
  `gitsheets-axi --branch opsbot/log upsert seen` carrying every key:

  | Seen keys | Whole migrate | The seen upsert |
  | --- | --- | --- |
  | 1 000 | 86 s | 76 s |
  | 2 000 | 142 s | 136 s |
  | 6 000 | 481 s | (not timed alone) |

  Linear, about 70 ms a key. A CPU profile of one 300-record upsert (28 s) puts the time in
  gitsheets-axi's bulk pre-check: for every record, `batchUpsert` calls `sheet.willChange`
  outside the transaction, and each call spawns `git` (`readTxStart`) and opens and discards a
  whole core transaction. Splitting the kit's call into batches keeps the same per-record work,
  so it would not be faster. The fix belongs in gitsheets-axi: run the pre-check inside the one
  transaction the batch already opens. Until then a migration takes about a minute and a half
  per thousand seen keys on a busy host.

## Follow-ups

- gitsheets-axi: run `upsert`'s bulk pre-check (`willChange`) inside the batch's one
  transaction instead of opening a transaction and spawning `git` per record. That is what makes
  `log migrate` take about 70 ms a seen key.
