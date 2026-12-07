---
status: done
done: 2026-12-07
depends: [wake-backstop]
specs:
  - specs/skills/opsbot-github.md
pr: 157
---

# Plan: opsbot-github

## Scope

The skill directory: the activity input (`heartbeat.d/20-github`), the watcher
(`monitor.d/30-github-activity`), the failed-runs input (`heartbeat.d/22-github-actions`), the
notifications input (`heartbeat.d/35-github-notifications`), the start-pack section
(`wake.d/50-github`), the merge script template (`merge-pr`), `scripts/opsbot-github` (`install`,
`install merge-pr`, `status`, `watch`) with its node helper, SKILL.md and README; the spec; the
repo's indexes (README, specs README, the architecture's channel row); tests against a stand-in
`gh` and a stand-in REST API. Extracted from four running bots' own GitHub scripts; only the
mechanisms came over, none of their names, repos, people, marks or tags.

## Validation

- [x] Every item kind with its key, fields and whole text; pending and empty reviews left out; a
      merge's close folded into it
- [x] Keys stable across runs; seen keys not printed again
- [x] Scope: `repos`, `org`, `involves`, the watch list (a repo and a single item); no scope said
- [x] Who is who: `automated`, `skip_authors`, `ignore_actors`, `operator`, `bot`; the mark is the
      default prefix
- [x] Cap and hold: the oldest `cap` items, exit 1 with the count, the rest on the next check
- [x] A failed read prints what it read and exits 1 with the reason (first query, second query,
      a repo not found, the watch list)
- [x] An idle check is one query; small pages read on to the same items
- [x] The watcher: 304s free; a person's comment, review comment, review, merge and new issue wake
      within a poll with the input's keys; bots, skipped, ignored and marked do not; debounce; a
      5xx, a rate limit, a 401 and a dead network survived and logged once; no token printed
- [x] Failed runs: attempt in the key, failed jobs named, default branch then deploy/release
      first, cancelled/success/in-progress/out-of-window left out, cap held, read failure said
- [x] Notifications: by reason, author threads only for a person's comment, state read, never a
      write, cap held
- [x] Start-pack section: the operator's open work and record links in tag form, a dozen lines,
      GitHub unreadable said with exit 0
- [x] `install` copies and prints, never writes `opsbot.json`; `status` all ok, and each problem a
      row with its fix; `watch add|list|remove` through the core's log state
- [x] `bin/merge-pr`: every refusal, `--dry-run`, record mode, the self-check, the scrubbed
      environment, the scope fixed at install, the guarded-path default the operator decided

## Notes

Built in PR 157. Tests: `tests/github.test.ts` (inputs, start-pack section, install, status, watch list),
`tests/github-monitor.test.ts` (the watcher against a `node:http` stand-in API),
`tests/github-merge.test.ts` (the merge script, rendered by `install merge-pr` into a throwaway
checkout). The stand-in `gh` is `tests/fixtures/github/gh`: it answers the scripts' GraphQL
aliases and REST paths from a world file and logs every call.

The input's GraphQL was also run read-only against public repositories while building it (every
item kind came back, and tiny pages read on to the same keys).

Choices within the brief:

- Keys are `github:`-prefixed (`github:comment:<id>`, `github:<repo>#<n>@<updatedAt>`, …) and the
  watcher's wake keys are the input's own, so the core's backstop stops as soon as the check has
  seen the comment it was woken for.
- `skip_authors` drops; `ignore_actors` records without showing (`report: false`).
- An update whose news is a comment or review shown as its own item is `report: false`.
- The watcher polls `repos` only; `org`, `involves` and the watch list are read at checks.
- The merge script's default guarded paths follow the operator's decision: `.github/` and
  `.claude/settings*` everywhere, `bin/` in the bot's own repo, plus release PRs. `--guard` and
  `--guard-self` widen it at install. With no check reported it passes only when the head tree
  has no workflow and the tree listing is whole.
- Two settings beyond the brief's list: `notification_reasons` (the notifications input) and
  `wake_records` (the start-pack section), and `wake_grace_seconds`, as the other listeners have.

## Follow-ups

- A first run on a bot: the GraphQL `search` with `involves:@me` and the review-comment
  `originalLine` fallback were confirmed against public data only.
- `org` and `involves` could wake through the notifications endpoint's `Last-Modified` polling.
