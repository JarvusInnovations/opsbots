---
status: done
done: 2026-12-12
pr: 197
depends: []
specs:
  - specs/architecture.md
  - specs/skills/opsbot-core.md
  - specs/skills/opsbot-host.md
  - specs/skills/opsbot-slack.md
  - specs/skills/opsbot-github.md
  - specs/skills/opsbot-google.md
  - specs/skills/opsbot-whatsapp.md
  - specs/skills/opsbot-discord.md
---

# Plan: first-run fixes for printed paths, the units' PATH, jq and a bot with no escalation

## Why

Walking the README from an empty repo (the review of #188) found four places where the kit
makes a first run harder: printed next steps that name a bare `opsbot-core` or
`opsbot-slack`, which is not on `PATH`; units that carry the `PATH` of whichever shell ran
`infra install`; no `jq` in the host's bootstrap or status, though `opsbot-github` needs it;
and no warning for a bot with nothing in `opsbot.d/escalate.d/`, whose watchdog then cannot
reach anyone.

## Scope

In: items 3, 4, 5 and 6 of that list. Every command the channel skills' scripts and readers
print, the core's and the host's hints, and the skill READMEs use the real path. `infra
install` reads the bot user's login `PATH`; `infra status` flags a unit whose `PATH` differs
and warns when `escalate.d/` is empty. `opsbot-host status` has a `jq` row and the bootstrap
names its root-only install.

Out: the root README's declared shorthand (it says once that `opsbot-core` is short for the
full path); `settings validate` (the escalation warning lives in `infra status`); a `jq`
install by the bootstrap, which never needs root.

## Implements

- `specs/architecture.md`, *The composition*: commands by their real path. *Staying alive*:
  the units' environment.
- `specs/skills/opsbot-core.md`: the `infra` row (login `PATH`, `path-differs`, the
  `escalate` field); the resolved-paths rule.
- `specs/skills/opsbot-host.md`: the `jq` row, the bootstrap's root row, the paths rule.
- The five channel specs (Discord's added once it landed on `develop`): one rule each on printed
  paths.

## Approach

1. Core: `loginPath()` runs `bash -lc` under `env -i` with the user's `HOME`, `USER`,
   `LOGNAME` and `SHELL` from the password database, sources `~/.bashrc` (which returns at its
   interactive guard, after the bootstrap's PATH block), prints `PATH` after a marker so a
   chatty profile cannot corrupt it, and drops duplicates. `OPSBOT_LOGIN_SHELL` replaces
   `bash` in tests. `renderUnits` uses it; `install` notes a fallback to its own `PATH`;
   `status` compares each service's `PATH` line with it.
2. Core: `infra status` prints `escalate` when `discover(root, "escalate")` finds no script.
3. Core and host: a `siblingInvocation(tool)` beside `cliInvocation`, used for the hints that
   name the other skill (`opsbot-host bootstrap`, `opsbot-host worktrees install`,
   `opsbot-core start --continue`).
4. Channel scripts: each computes `SELF_CMD` and `CORE_CMD` from its own location (home as
   `~`) and uses them in usage, `install`'s next steps and every `status` fix. The node
   libraries (`slack-post.mjs`, `whatsapp-post.mjs`, `google-push.mjs`, `gmail-read.mjs`,
   `github-lib.mjs`) do the same from `import.meta.url`; so does the Discord bundle
   (`src/opsbot-discord/paths.ts`).
5. Host: a `tool jq` row; bootstrap probes `jq` and prints a `root` row and the command.
6. READMEs: the skill READMEs name commands by `.agents/skills/<skill>/scripts/<skill>`.
7. A test runs each skill's `install --dry-run`, `status` and usage, and the core's and the
   host's hints, and fails on a bare kit command name at a command position.

## Validation

- [x] `tests/paths.test.ts`: each channel skill's usage, `install --dry-run` output and
      `status` rows, and the core's `infra status` help, name no bare kit command.
- [x] `tests/setup.test.ts`: `install` writes the login `PATH` from a stand-in login shell (a
      chatty profile, duplicates dropped); `status` says `path-differs` for a unit with
      another `PATH` and `current` after `install`; `escalate` is printed with no
      `escalate.d/` script and not with one.
- [x] `tests/host.test.ts`: a `tool jq` row; bootstrap prints a `root` row for `jq` when it is
      missing.
- [x] `bun run type-check`, `bun run check` and the full `bun test` pass; bundles and SKILL.md
      rebuilt.

## Notes

- `opsbot-discord` (#192) and `opsbot-github merge` (#195) landed on `develop` mid-work; both
  bundles now print commands by their path through `src/shared/kit-paths.ts`, and the paths test
  covers Discord's output and `merge --help`.
- The escalation warning lives in `infra status`, not `settings validate`, so the two first-run
  PRs touch different commands.
- Full suite on the rebased branch: 1105 pass, 2 skip, 0 fail.

## Follow-ups

- None.
