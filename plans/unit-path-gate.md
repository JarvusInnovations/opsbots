---
status: done
done: 2026-12-15
pr: 213
depends: [first-run-paths-host]
specs:
  - specs/architecture.md
  - specs/skills/opsbot-core.md
  - specs/skills/opsbot-host.md
issues: [206, 139]
---

# Plan: the units' PATH is checked before it is written, with an override

## Why

Since v0.29.0 `infra install` renders each unit's `PATH` from the bot user's login shell
(`bash -l`, plus what `~/.bashrc` exports above its interactive guard). On a host set up by
hand, a version manager's installer appends its `PATH` line at the end of `~/.bashrc`, below
the guard, so the rendered `PATH` lacks it. `infra status` then calls every working unit
`path-differs` and recommends an install that would start the listeners under a system Node,
or without the bot's CLIs, at their next restart (#206). #139 item 8 asked for the same check
from the other side: verify the hooks' interpreter runs under the `PATH` about to be written.

## Scope

In: the rule for the units' `PATH` and its reasoning in the spec; `host.path_prepend`,
validated; a check of every command the units need (shebang interpreters, `requires:` lines,
the core's own) against the rendered `PATH`, compared with the installed units' and the
invoking shell's; `install` refusing a render that would lose one; `status` and `--dry-run`
naming the directories gained and lost and recommending `install` only when it is safe;
`requires:` lines in the kit's shipped hooks and the core's shim; the docs.

Out: `infra install --only <unit>` and a per-unit diff of the rest of a unit's content in
`--dry-run` (the other two suggestions of #206), which are not needed once the `PATH` is
checked; reading the interactive part of `.bashrc` (rejected in the spec).

## Implements

- `specs/skills/opsbot-core.md`: *The units' PATH* (the rule, why, needs, the check, what
  `status` says); the `infra` row; `host.path_prepend` in the settings table; the
  `requires:` line in *Lifecycle directories*.
- `specs/architecture.md`: *Unit environment*.
- `specs/skills/opsbot-host.md`: the `path_prepend` key.

## Approach

1. `src/opsbot-core/unitpath.ts`: `scriptNeeds(file)` (shebang interpreter, `requires:`
   lines), `resolveOn(name, path)`, `judgeNeeds(needs, rendered, refs)` returning one verdict
   per need (`ok`, `changed`, `lost`, `missing`), `pathDelta(from, to)`, and the fix lines.
2. `settings.ts`: validate `host.path_prepend`; carry it as `unitPath.prepend`.
3. `infra.ts`: the rendered `PATH` is the prepend then the login `PATH`; `unitNeeds` gathers
   the needs from the rendered services and `monitor.d/`, `escalate.d/`, `due.d/`,
   `heartbeat.d/`; `install` throws `PATH_LOSS` (exit 1) before writing on a `lost` verdict and
   reports `changed` and `missing` in its steps; `--dry-run` prints the check; `status` adds the
   `+`/`-` column to `path-differs` rows, a `commands` field, and withholds the install advice
   when it would refuse.
4. `requires:` lines in the core's shim and every hook template the kit ships.
5. Tests: the failing layout (a fake home whose `.bashrc` puts shims below the guard, run
   through a real `bash -l`), shown failing under the old rule (status recommends the
   install, the dry run drops the shims) and passing under the new; the bootstrapped layout;
   the override; an upgrade over existing units; settings validation; the unit helpers.
6. Docs: `docs/troubleshooting.md`, `docs/getting-started.md`, the core's SKILL.md text and
   command reference.

## Validation

- [x] `tests/unit-path.test.ts`: the hand-set layout refuses and `status` withholds the advice;
      the bootstrapped layout installs; `host.path_prepend` fixes the hand-set layout; an
      upgrade over units written by an older kit; a gained directory that shadows a command
      is `changed` and allowed; a command found nowhere is `missing` and reported.
- [x] `tests/setup.test.ts`: the existing PATH tests pass with the new wording.
- [x] `settings validate` refuses a bad `host.path_prepend`.
- [x] `bun run check`, `bun run type-check`, full `bun test`.
- [x] The rebuilt bundles and SKILL.md are their own commit, from `bun install --frozen-lockfile`.
