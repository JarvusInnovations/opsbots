---
status: done
done: 2026-12-12
pr: 196
depends: [readme-getting-started]
specs:
  - specs/skills/opsbot-core.md
  - specs/permissions.md
---

# Plan: `opsbot-core init`, its templates, and a rule card that must exist

## Scope

Walking the README from an empty repo (PR #188) found that nothing creates a bot's first
files, that `settings validate` passed a `rule_card` naming a file nobody wrote, and that the
kit had no template for a bot's `CLAUDE.md` "Routine operations" section or its
`.claude/settings.json` allow rules (items 1, 2 and 10 of that list).

In: `opsbot-core init [--name] [--surface] [--dry-run]`, which writes `opsbot.json`, the rule
card stub, `bin/start`, `CLAUDE.md` with the "Routine operations" section and the starter
`.claude/settings.json`, never overwriting, and prints the next steps by full path; the four
templates it writes from; `settings validate` refusing a rule card missing at `HEAD`; the
"no opsbot.json" hints naming `init`; README quick start and `docs/getting-started.md` using
`init`, the manual path kept.

Out: a sheet config (the core needs none; see the spec); a channel skill's own settings blocks
(its `install` prints them); `permissions render` (its own plan).

## Implements

- `specs/skills/opsbot-core.md`: *Installs* (the templates), *Settings* (`rule_card` and the
  `settings validate` paragraph), *Commands* (`settings validate`, `init`), *Scaffolding a bot*.
- `specs/permissions.md`: *What a bot's repo carries* (the starter templates).

## Approach

1. Templates under `skills/opsbot-core/templates/`: `rule-card.md`, `bin/start`,
   `claude/routine-operations.md`, `claude/settings.json`.
2. `src/opsbot-core/commands/init.ts`: name and surface from flags or the directory; plan the
   files (an existing `opsbot.json` keeps its `rule_card`); write those missing (or print the
   plan with `--dry-run`); the next steps with absolute paths and the core's invocation.
3. `settings validate`: the rule card at `HEAD`, or (without `--head`) in the working tree
   with a note.
4. `reference.ts`: the `init` entry, so help and SKILL.md carry it.
5. Docs: README quick start, `docs/getting-started.md` (with a *By hand* section for the
   manual path), the core's SKILL.md settings paragraph.

## Validation

- [x] `tests/init.test.ts`: in an empty repo `init` writes the five files, `bin/start` is
      executable, a second `init` writes nothing and lists five skips, `--dry-run` writes
      nothing, an existing `opsbot.json` keeps its rule card path, a bad `--name` or
      `--surface` exits 2, the directory name becomes the bot's name, every `next` line
      names the core by its path; after commit, `settings validate --head` passes and
      `start --dry-run` prints `would run`.
- [x] `settings validate` refuses a missing rule card (with and without `--head`) naming
      `init`, and notes one that is only in the working tree.
- [x] A scratch empty repo walked with the built bundle: `init`, commit, `settings validate
      --head`, `start --dry-run`; transcript in the PR.
- [x] `bun run check`, `bun run type-check` and the full `bun test` pass.

## Notes

- `--surface discord` was added once `opsbot-discord` (#192) landed on `develop` mid-work.
- The "Routine operations" template names the kit's merge command (`opsbot-github merge`, #195)
  for self-merges and lists the kit's installed scripts among what a person merges.
- `init` never writes a rule card outside the repo (an existing `opsbot.json` naming one there
  is listed under `skipped`).
- No sheet config: the core needs none, so `init` writes none; getting started says how to add
  `work.toml` and its recall.
- Full suite on the rebased branch: 1101 pass, 2 skip, 1 fail (a meet-transcripts EPIPE timing
  failure in a file this change does not touch; 16/16 on rerun).

## Follow-ups

- None.
