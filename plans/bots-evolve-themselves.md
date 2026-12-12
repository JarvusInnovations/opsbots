---
status: done
done: 2026-12-11
pr: 187
depends: []
specs:
  - specs/permissions.md
  - specs/skills/opsbot-core.md
  - specs/skills/opsbot-github.md
  - specs/architecture.md
---

# Plan: A bot evolves itself; only `bin/` and its settings wait for a person

## Why

Bots in the fleet refused changes their operator asked for. One opened a pull request for a
routine change and would not merge it even with the gate word; another, asked to add a monthly
reminder, said its routines only change by a pull request a person merges, and its attempt to
merge on the operator's word was refused by the auto-mode classifier as undermining oversight,
because its rules still said a person merges routine and rule changes. The kit taught them that:
`permissions.md` said the rule card and `routines/` change only by a person's merge, and the
routines pack section said never to edit a definition. The operators' rule for the fleet: "only
bin/ and .claude/settings.json should require human review, the rest should all be self
evolving".

## Scope

In: the principle in `permissions.md`; a *Changing yourself* section in `opsbot-core.md` with
the pack file `references/pack/24-changing-yourself.md` verbatim, riding every pack; the
routines section of the spec, the pack's `45-routines.md`, SKILL.md and the `opsbot.json`
template's comment; the `routines` command's help text; `bin/merge-pr`'s default guard narrowed
to `.claude/settings*.json` everywhere and `bin/` in the bot's own repo (`.github/` dropped),
with its spec, SKILL.md, README and the installer.

Out: a rule-card template: the kit ships none, and the pack section is the rule every bot
reads at every start. Bots' own repos, each changed in its own mothership.

## Steps

1. [x] **Spec.** `permissions.md`: *A bot evolves itself* replaces *A bot does not reprogram
   itself either*; the CLAUDE.md "Routine operations" note on the classifier.
   `opsbot-core.md`: *Changing yourself*, *Definitions are working material*.
   `opsbot-github.md`: the default guard. `architecture.md`: the routines line.
2. [x] **Pack.** `24-changing-yourself.md`, verbatim from the spec, sorts after `22-worktrees.md`;
   `45-routines.md`'s last bullet.
3. [x] **merge-pr.** Template scope block and `install merge-pr` default
   `GUARD=('.claude/settings*.json' '*/.claude/settings*.json')`, `GUARD_SELF=('bin/*')`.
4. [x] **Tests.** The pack section verbatim and in order; the merge tests: a PR with the rule
   card, routines, skills and a workflow merges, settings (and a rename out of them) refused.

## Validation

- [x] `bun run type-check`: clean.
- [x] `bun run check`: every built file up to date.
- [x] Affected suites: `tests/github-merge.test.ts` 35 pass; `tests/record.test.ts` 29 pass;
  `tests/routines.test.ts` and `tests/coldstart.test.ts` 30 pass; 0 fail. The whole `bun test`
  ran past 45 minutes on the dev host without finishing and was stopped; CI runs it.

## Notes

- **`.github/` is no longer refused by default.** The operators named exactly two paths. A
  workflow change still waits for its checks to pass, and `--guard '.github/*'` puts it back
  at install for a bot whose operator wants it.
- **An installed `bin/merge-pr` keeps its old scope** until a person reinstalls it; that is a
  `bin/` change by design.
