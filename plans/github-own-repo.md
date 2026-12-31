---
status: done
done: 2026-12-31
depends:
  - opsbot-github
  - merge-command
specs:
  - specs/skills/opsbot-github.md
  - specs/skills/opsbot-core.md
---

# Plan: every bot hears its own repository

## Why

The maintainer: "every opsbot should know when PR/issues in their host repo get
created/merged/updated/commented on automatically without any user having to tell them", baked
into the kit as standard. A survey of six running bots: one had no GitHub input at all, two read
only a person's notifications, and only one of the three with `20-github` listed its own
repository. Bots open pull requests on themselves all the time (kit updates, rule changes); a
person merges or comments on some, and the bot learns of it only when told. Issue 238 adds the
other half: the watcher wakes a bot for its own builders' pushes and pull requests.

## Scope

In: the own repository from `origin` (the merge command's parse, moved to `src/shared/` and
copied into the plain-Node scripts with a parity test), read by `20-github`, polled by
`30-github-activity`, listed by `50-github`, with `own_repo: false` to turn it off; the default
branch's failing head as a `check_failed` item; review requests as items; the bot's own actions
dropped on its own account, and on a shared account only its marked posts and its own branches'
pull requests; `install` with zero settings; `status` rows for the `gh` version, the account,
the own repository and its readability; `settings validate` warning when the skill is installed
and its input is not; `init`'s next steps; the docs that list what a new bot gets; the update
notes.

Out: `opsbot-host status` checking the `gh` version (the issue asks for it too; another change);
the rest of issue 238 (the nudge's log word, per-repo mute, degraded-post quiet period, a kit
release check, the Monitor re-arm); adding the merge allow rule to `init`'s
`.claude/settings.json`.

## Steps

1. [x] **Spec.** `opsbot-github.md`: *The bot's own repository*, *Who is the bot*, the
   `own_repo` and `operator` rows, the input's new items, the watcher's cost, `22`'s reason,
   `50-github`, `install` and `status`. `opsbot-core.md`: the validate warning, `init`'s next
   steps.
2. [x] **Shared parse.** `repoOfUrl` to `src/shared/github-repo.ts`; the merge command imports
   it.
3. [x] **The input.** Own repo in the first query with its default branch's rollup; review
   requests; self-drop on its own account; shared-account rules; no-scope only with
   `own_repo: false`.
4. [x] **The watcher.** Own repo polled; `GET /user` for the login; self-drop; shared-account PR
   open check; idle without failing when nothing is to be polled.
5. [x] **The start pack's section.** The own repo's open work in the same query.
6. [x] **Commands.** `install` zero settings and its text; `status` rows; `settings-check` with
   no `streams.github`.
7. [x] **Core.** `settings validate` warning; `init` next step.
8. [x] **Bundles** rebuilt as their own commit.
9. [x] **Docs.** README, agent-bootstrap, manual-setup, getting-started, capabilities,
   operations (*Updating the kit*), troubleshooting, the skill's SKILL.md and README.
10. [x] **Tests.** Own repo from https and ssh remotes, a fork, no remote; nothing else
    configured works; own-login events dropped, others kept; merged by someone else kept;
    `own_repo: false`; shared account; old `gh` as a status row; the watcher polls the own repo
    and drops its own login; the validate warning; `init`'s step.

## Validation

- [x] `bun run type-check`: clean.
- [x] `bun run check`: every built file up to date.
- [x] `tests/github.test.ts`, `tests/github-monitor.test.ts`, `tests/github-merge*.test.ts`,
  `tests/init.test.ts`, `tests/setup.test.ts`, `tests/skill-templates.test.ts`: pass.
