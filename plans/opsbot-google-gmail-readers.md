---
status: done
done: 2026-12-07
pr: 156
depends: [opsbot-google-gmail]
specs:
  - specs/skills/opsbot-google.md
---

# Plan: opsbot-google, the Gmail readers

## Why

The Gmail push says that mail arrived and never what; every bot that took it wrote its own
reader to turn mail into items, over the same `gws-axi` CLI, and four of them diverged: one
read several mailboxes with privacy and class hints, one capped a burst and held the watermark,
one confirmed that a sent message was really sent, one marked the bot's own sends. The kit
gets one reader for new mail and one for sent mail, built from the best of each, so a bot
deletes its copy and sets `streams.gmail`.

The skill's rule changes from "only listens" to "listens and reads; never sends".

## Scope

- `scripts/gmail-read.mjs`: the one library: the read-only `gws-axi` wrapper, the parsers of
  its TOON output (search table, thread render, header list), senders and privacy, class hints,
  the window, cap-and-hold, both readers, the status rows.
- `templates/heartbeat.d/10-gmail-inbox` (several mailboxes, privacy `domain` by default, class
  hints, one item per thread with a count, stable keys, cap-and-hold) and
  `templates/heartbeat.d/11-gmail-sent` (confirmed sent only: the own send log or the
  Message-ID found under `in:sent rfc822msgid:` in the same thread; plus-addresses; `own`; a
  fixed `gate_word_void`; quoted history cut; `exclude_query`).
- Mailbox admin, optional (`install --admin`): `templates/bin/gmail-apply` and
  `templates/bin/gmail-unsubscribe`, dry run unless `--apply`, on the operator's word.
- `opsbot-google install` copies the readers (`--source gmail`, or `gmail-read` alone), prints
  `streams.gmail` and names `10-gmail-inbox` in the push's `wake.files` entry; `status` gains the
  readers' rows.
- Tests with a stand-in `gws-axi` and recorded output; spec, SKILL.md, README.

Out of scope, a follow-up: `inbox-backfill` (replaying filters over existing mail). The source
version carries resumable progress, concurrency and a per-chunk back-out log; bringing that in
cleanly is its own plan.

## Validation

- [x] Every `gws-axi` call a reader makes is `gmail search` or `gmail read` with read flags; a
      write subcommand, `read --out` and `read --raw` are refused before anything runs
- [x] Inbox: one item per thread, oldest first, with its message count; keys stable across runs,
      new with a new message; seen keys dropped
- [x] Privacy `domain`: no address but the mailbox's own in any item, no snippet; `full`: the
      address and the snippet
- [x] A sender cut by gws-axi gets one header read (up to `max_lookups`); the mailbox's own
      newest message is `report: false`; several mailboxes and the spam folder
- [x] Cap-and-hold: the oldest `cap`, exit 1 with one `hold:` line, and the following checks
      read on until every thread was printed once; past `max_threads` the window's oldest part
      is read first
- [x] Sent: drafts (live, trashed, no Message-ID) are never items and are counted; a
      Message-ID under `in:sent` in another thread does not confirm; a failed confirming call
      fails the input; `own` from the log with no confirming call; plus-addresses; quoted
      history cut under `full`; `exclude_query`; off without `sent: true`
- [x] The parsers on recorded gws-axi output (search, empty, thread, headers, error)
- [x] `install` prints `streams.gmail` and the wake entry with `10-gmail-inbox`, and never writes
      `opsbot.json`; `--admin` adds the admin scripts; `status` checks each account and script
- [x] `gmail-apply` applies only when committed and wired, never `--remove-labels`;
      `gmail-unsubscribe` posts only RFC 8058 one-click, to the header's address
- [x] `bun run type-check`, `bun run check` and the google tests pass
