---
status: done
done: 2026-12-16
pr: 225
depends: [readme-getting-started, first-run-init]
specs: []
---

# Plan: setup docs from a real first run

## Why

A fresh coding agent was given only the README's quick-start prompt and stood a bot up, with
its operator answering. It worked. Seventeen things the operator had to supply unasked, or the
agent had to work out, are written down here, and each lands in the page that should have said
it. An eighteenth came from the maintainer: the README's quick start should prepare a person
before they paste the prompt.

No spec describes the bootstrap page or its interview, so no spec changes. The rule-card stub's
wording changes, but the spec names the template, not its lines.

## Scope

In:

- `docs/agent-bootstrap.md`: the interview reshaped (the loop's mode and its model, decided
  from the answers and confirmed; who else may direct the bot and who may give the gate word;
  which channels it follows untagged; other systems as later stages; where the repo lives; the
  bot's own GitHub account and Claude sign-in; what its records may hold; the host's
  neighbours, and whether the bot will move hosts); reading the kit from a clone at its latest
  release; how to act as the bot from a root or operator session; the known-gaps rule; starting
  the session as the operator's own step; the watchdog's first page; the noise to expect; the
  rule card's send rule; optional `opsbot-host status` rows.
- The README quick start, renamed "Quick start for humans": the two agents (the setup agent
  and the bot), where to paste the prompt, what to have ready, and what happens in order,
  around an unchanged pastable prompt that clones the kit at its latest release first. The
  bootstrap page has the agent say early that it is the setup agent, not the bot.
- `docs/manual-setup.md`: the skills installed by release tag, becoming the bot from a root
  session, the watchdog's first page, the exit codes, the herdr start from a real terminal.
- `docs/getting-started.md`, narrative parts only: the same points where its steps make them.
- `docs/capabilities.md`: a short "Not in the kit yet" list, and optional host rows.
- `skills/opsbot-core/templates/rule-card.md` and `templates/claude/routine-operations.md`: rule 2
  worded as the stage-one rule with a note to keep one send rule, and deleting gated outside the
  bot's own scratch space.
- `docs/troubleshooting.md` and `docs/surfaces/slack.md`, each one small commit: the expected
  noise rows; doctor's `search:read` warning and following a channel the bot was added to.
- `docs/operations.md`: a move works down the bot's list of what lives outside its repo.

Out: any code. The settings tables in `docs/getting-started.md`, the Slack guide's settings and
its troubleshooting rows (another branch is changing them).

## Code gaps found (not built here)

- `opsbot-host status` has no way to mark the desktop, the browser or the worktree pool as
  chosen off, so a bot without them reads "N to fix" for good. The docs say which rows are
  optional.
- `infra install` installs the watchdog with the listeners, so the watchdog can page "stopped"
  before the first start. There is no flag to hold the timers back. The docs say to expect it.
- The Slack listener is not told when the bot is added to a channel (no `member_joined_channel`
  event), and one bot cannot follow two Slack workspaces. Listed under "Not in the kit yet".
- Attaching a file through `opsbot-slack post` (issue #222). Listed under "Not in the kit yet".

## Validation

- [x] Every command and flag in the changed pages checked against the tool's `--help`, the
      skill's SKILL.md, the source or the spec: `slack-axi read` and `channels` (`--help`),
      `slack-axi doctor`'s scope warning (exit 0), `streams.slack.watch` and `operators`, the
      `infra status` runtime line, the watchdog's page with no cycle, the `opsbot-host status`
      rows and `host.docker`, `npx skills add ...#<tag>`.
- [x] `bun run check` and `bun run type-check` pass.
- [x] `tests/init.test.ts`, `tests/skill-templates.test.ts`, `tests/cli.test.ts` and
      `tests/setup.test.ts` pass (57 tests).
- [x] `bun test --timeout 30000` passes: 1211 pass, 2 skip, 0 fail, on the first run.
- [x] No client, person, bot, organization, workspace or channel names or ids in the diff.

## Notes
