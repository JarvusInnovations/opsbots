---
status: done
done: 2026-12-08
pr: 173
depends: [console-and-record, start-hooks-env]
specs:
  - specs/skills/opsbot-core.md
---

# Plan: "record first, never ask in the terminal" as a Stop hook

## Scope

The pack's console section says a question for the operator goes in a record and a channel,
never only in the terminal. In prose alone it failed repeatedly on one bot, which then built a
Stop hook with tests. This generalizes it into the core.

In: `ask-check [--hook] [--transcript]`; `console.ask_check` (off by default, on with `sheet`;
`open`, `id_field`, `id_pattern`, `tells`, `operator` configurable); `start` passing the Stop
hook; `hook status` listing it; the kit ledger `console-asks`; the spec beside the console pack
section; SKILL.md; tests ported from the source's cases. Out: changing the pack's prose.

## Implements

`specs/skills/opsbot-core.md`: the `console` settings row and *The console, and the record*:
*The ask check*.

## Approach

1. `askcheck.ts` (pure): the source's paragraphs, plain text, sentences, cited ids (or the
   configured pattern's first capture group), tells, `flagged`, and `replies` over the raw
   transcript, which now also says whether a person typed in the last turn (the opening prompt
   or a mid-turn message that is not the loop prompt, a wake, a notification, a compaction
   summary or Claude Code's own entry).
2. `commands/askcheck.ts`: off without the setting; the open ids from one `gitsheets-axi query`
   of the sheet with the `open` filter; block once; let through and record on
   `stop_hook_active`, a repeat from the turn before, or no ask sheet; never in a typed turn;
   every error one line on stderr and exit 0.
3. `appendKitLedger` in `logbranch.ts`: a kit ledger needs no `log.ledgers` entry; staged in a
   cycle, else its own commit.
4. `start`: the Stop hook (`ask-check --hook`, 30 s) when `console.ask_check` is set and no
   settings file carries it. `hook status`: a `Stop (ask check)` row.

## Validation

- [x] `tests/ask-check.test.ts` (17): the source's cases (a bare question, an open ask named,
      a closed or missing ask, a PR number, another paragraph, a list item, code blocks, quotes,
      quoted words, inline code, every tell, a plain status, a URL with `?`); a configured id
      pattern; the last reply and the reply before; who typed (a person, mid-turn, the loop
      prompt, a wake, a notification, a meta entry, a non-human origin); settings problems; off
      without the setting; the command's exit; block once with the configured operator; no loop
      (`stop_hook_active`, a repeat) with both records on the log branch and a clean tree; a
      typed turn; no ask sheet; configured tells; bad input; `start` passing the hook only when
      set.
- [x] `start-hooks`, `cli`, `record` and `setup` tests pass.
- [x] `bun run type-check` and `bun run check` clean; bundle and SKILL.md rebuilt.

## Notes

- The source let a turn through only by its prose rule ("it may answer a question the operator
  typed in that turn"); the kit checks it from the transcript.
- A bot with its own check of this kind deletes the script, its library and tests, and its Stop
  hook entry; sets `console.ask_check` (`sheet` its asks sheet; `open` its open filter when not
  `status=open`; `id_pattern` when its ids are not numbers after `#` or "ask"); restarts with
  `start`. Its old let-through ledger stays readable; new records go to `console-asks` (the
  same name the source used, so a bot that declared it in `log.ledgers` can drop the entry).

## Follow-ups

None.
