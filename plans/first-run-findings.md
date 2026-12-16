---
status: in-progress
depends: [readme-getting-started, first-run-init]
specs: []
---

# Plan: setup docs from a real first run

## Why

A fresh coding agent was given only the README's quick-start prompt and stood a bot up, with
its operator answering. It worked. Seventeen things the operator had to supply unasked, or the
agent had to work out, are written down here, and each lands in the page that should have said
it.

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
- The README quick start: the prompt clones the kit at its latest release first.
- `docs/manual-setup.md`: the skills installed by release tag, becoming the bot from a root
  session, the watchdog's first page, the exit codes, the herdr start from a real terminal.
- `docs/getting-started.md`, narrative parts only: the same points where its steps make them.
- `docs/capabilities.md`: a short "Not in the kit yet" list, and optional host rows.
- `skills/opsbot-core/templates/rule-card.md` and `templates/claude/routine-operations.md`: rule 2
  worded as the stage-one rule with a note to keep one send rule, and deleting gated outside the
  bot's own scratch space.
- `docs/troubleshooting.md`, one small commit: the expected noise rows.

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

- [ ] Every command and flag in the changed pages checked against the tool's `--help`, the
      skill's SKILL.md or the spec.
- [ ] `bun run check` and `bun run type-check` pass.
- [ ] `tests/init.test.ts` and `tests/skill-templates.test.ts` pass.
- [ ] `bun test --timeout 30000` passes.
- [ ] No client, person, bot, organization, workspace or channel names or ids in the diff.

## Notes
