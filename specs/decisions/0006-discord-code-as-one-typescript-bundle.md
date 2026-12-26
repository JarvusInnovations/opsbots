---
status: accepted
date: 2026-12-12
supersedes: []
superseded_by:
governs:
  - specs/skills/opsbot-discord.md
---

# 0006: Discord's code is one TypeScript bundle run by thin templates

## Question
Where does `opsbot-discord`'s code live: in TypeScript built into one bundle that thin bash
templates run, or in self-contained script templates as Slack's were? This record was written
after the fact from the cited sources: the *Decisions* table in the body of PR #192 and the
layout section of `specs/skills/opsbot-discord.md`.

## Constraints
- `opsbot-core settings validate` was to check `streams.discord` whole, so a wrong id shows
  before run time.

## Options

### A: Self-contained `.mjs` templates, like Slack's
- **Buys:** not recorded in the sources.
- **Costs:** the settings validator could not be shared with `settings validate` without a
  second copy.

### B: TypeScript in `src/opsbot-discord/`, one bundle, thin bash templates
- **Buys:** one validator, imported by both the skill and the core bundle; a kit update changes
  what runs without a reinstall, since the templates run the installed bundle.
- **Costs:** not recorded in the sources.

## Choice
B, so the settings validator is one piece of code shared with `settings validate`.

- A lost because sharing the validator would have needed a second copy.

## Revisit if
- The core stops validating channel settings, so nothing needs to share the validator.
