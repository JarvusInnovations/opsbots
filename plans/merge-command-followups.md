---
status: done
done: 2026-12-12
pr: 202
depends:
  - merge-command
specs:
  - specs/architecture.md
  - specs/permissions.md
  - specs/skills/opsbot-core.md
  - specs/skills/opsbot-github.md
---

# Plan: merge command follow-ups (printed paths, required checks)

## Why

Two gaps found once the merge command shipped:

1. The command printed its own path as `~/…` or absolute (the kit's real-path helper), in its
   usage, `--help` examples and the `help` next step after a `--dry-run`. The documented allow
   rule is repo-relative, `Bash(.agents/skills/opsbot-github/scripts/opsbot-github merge *)`, so
   a bot that copied the printed line missed the rule.
2. A bot that must not merge without a named check (its test job) could hold that only in a
   hook under `opsbot.d/merge.d/`, which is the bot's own file and editable by it.

## Scope

In: the merge command's printed command lines (its own and the core's) in the repo-relative
form the allow rules match; the rule written into `specs/architecture.md` as the one exception
to the real-path rule; `merge.required_checks` in `opsbot.json` (per repository with a `"*"`
default), checked by the command and by `settings validate`; tests; the skill's SKILL.md and
README, the kit README and `docs/`; rebuilt bundles.

Out: every other kit command's printed paths (they keep the real path); the core's own help
and hints (the core runs outside bot checkouts too, so it cannot always print a repo-relative
form); any bot's repository.

## Steps

1. [x] **Spec.** The exception in `architecture.md`; *The commands it prints*, *Required
   checks* and the `required_checks` setting in `opsbot-github.md`; `permissions.md`;
   `opsbot-core.md`'s `merge` row.
2. [x] **Paths.** `installedCmd(tool)` beside `kitCmd` in `src/shared/kit-paths.ts`; the merge
   command uses it for every printed command line.
3. [x] **Required checks.** `required_checks` in `src/shared/guard.ts` (problems, defaults, the
   per-repo lookup, the check itself); a `required-checks` row in the command.
4. [x] **Docs.** SKILL.md, the skill README, the kit README, `docs/operations.md`,
   `docs/troubleshooting.md`.
5. [x] **Bundles.** `bun install --frozen-lockfile && bun run build`, as their own commit.

## Validation

- [x] Every command line the merge command prints (usage error, `--help`, the `--head`
  required hint, a bad-settings refusal, a `--dry-run` that would merge) matches the allow
  rules as the docs give them, read from the docs by the test; no output names a kit script by
  `~/` or an absolute path.
- [x] `required_checks`: missing, failing, pending, present and green, a name differing only
  in case (refused: exact match), `SKIPPED` refused, per-repo lists with the `"*"` default and
  a repo's `[]` overriding it, a head with no workflow and a required check refused.
- [x] A PR that changes `merge.required_checks` is refused by the command and held by the sync.
- [x] `settings validate` refuses a bad `required_checks` (not an object, bad key, bad value,
  a name also ignored) with the command's own words.
- [x] `bun run type-check` clean; `bun run check` up to date; the full suite passes.

## Risks / unknowns

- The allow rule match is checked against the kit's reading of Claude Code's rule syntax (a
  prefix up to the trailing `*`), not against Claude Code itself.
- Check names as a real GitHub rollup reports them (a matrix job's name carries its matrix
  values; a workflow's job name, not the workflow's) are what the bot must write; this is said
  in the docs, not checked.

## Notes

- The printed-path rule chosen: a command that runs only from a bot's installed checkout and
  is the subject of a documented narrow allow rule prints the form that rule matches (today
  `opsbot-github merge`); every other command keeps the real path, and a test pins the
  shim's own usage to it.
- `required_checks` is `{ "<owner/repo>" | "*": [names] }`; a repo's own key replaces `"*"`.
  Exact names; only `SUCCESS` passes a required check.
- `tests/github-merge-command.test.ts` is 86 tests (71 before). The full suite ran on a host
  under load average near 37; the failures were 5-second timeouts and stand-in server timing in
  files this change does not touch, and each was re-run once (see the PR).

## Follow-ups

- None in this repo. Each bot picks both up with a kit release; a bot that wants a required
  check adds `merge.required_checks` in a pull request a person merges.
