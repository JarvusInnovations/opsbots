---
status: accepted
date: 2026-12-12
supersedes: []
superseded_by:
governs:
  - specs/skills/opsbot-github.md#it-verifies-itself-first
---

# 0008: The merge command runs only from a kit installed by release tag

## Question
Should `opsbot-github merge` accept an install from a branch, or one whose lock entry has no
`ref`? This record was written after the fact from the cited sources: the *Decisions where the
brief was silent* table in the body of PR #195 and the self-check section of
`specs/skills/opsbot-github.md`.

## Constraints
- The self-check compares the installed `scripts/` with the kit repository's files at a fixed
  point ([0007](0007-merge-self-check-trusts-the-release-tree.md)).

## Options

### A: Accept a commit-only or default-branch install
- **Buys:** an operator can run an unreleased fix (`#develop`) through the merge command.
- **Costs:** with no tag there is nothing outside the bot to compare against.

### B: Refuse it (exit 3): install the release by its tag
- **Buys:** the self-check always has a published release to compare with.
- **Costs:** a bot on an unreleased kit cannot use the merge command until a release ships.

## Choice
B. A tag is the reference outside the bot that the self-check needs.

- A lost because with no tag there is nothing outside the bot to compare against.

## Revisit if
- The self-check gains another reference the bot cannot write, such as a signed commit.
