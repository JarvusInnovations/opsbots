---
status: accepted
date: 2026-12-12
supersedes: []
superseded_by:
governs:
  - specs/architecture.md#the-composition
  - specs/skills/opsbot-github.md
---

# 0009: The merge command prints its commands repo-relative

## Question
Which kit commands print the command lines they give the bot relative to the checkout's root,
as an exception to the kit's rule that commands print real paths? This record was written after
the fact from the cited sources: the *Decisions* table in the body of PR #202 and the
exception paragraph in *The composition* in `specs/architecture.md`.

## Constraints
- The documented allow rule is repo-relative:
  `Bash(.agents/skills/opsbot-github/scripts/opsbot-github merge *)`. A bot that copied the
  printed `~/…` or absolute line missed it.
- The core also runs outside bot checkouts: on the host, from a mothership, by a person.
- Usage errors and `--help` print before the self-check runs.

## Options

### A: Every command that has an allow rule, the core included
- **Buys:** not recorded in the sources.
- **Costs:** outside a bot checkout, a repo-relative path is wrong.

### B: Only a command that runs only from a bot's installed checkout and has a documented narrow allow rule (today `opsbot-github merge`)
- **Buys:** the printed line always matches the rule where the command runs.
- **Costs:** not recorded in the sources.

For how the merge command finds the relative form:

### C: `relative(root, realpath)` after the self-check
- **Costs:** usage errors and `--help` print before the self-check runs, and the answer is always
  the same string anyway.

### D: The fixed install path `.agents/skills/<tool>/scripts/<tool>`
- **Buys:** right before and after the self-check, which guarantees that is where it runs.

## Choice
B, using D. The merge command also names the core repo-relative in its `settings validate` hint,
since leaving the core's real path there breaks the same copy-paste path.

- A lost because the core runs outside bot checkouts, where a relative path is wrong.
- C lost because it cannot cover output printed before the self-check.

## Revisit if
- Another command comes to run only from a bot's checkout under a documented narrow allow rule.
- Claude Code's rule matching turns out not to treat the trailing `*` as a prefix match.
