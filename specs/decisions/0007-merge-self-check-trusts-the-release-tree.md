---
status: accepted
date: 2026-12-12
supersedes: []
superseded_by:
governs:
  - specs/skills/opsbot-github.md#it-verifies-itself-first
---

# 0007: The merge command's self-check trusts the kit's tree at the release tag

## Question
When `opsbot-github merge` checks that the copy running is a published release, what does it
compare against? This record was written after the fact from the cited sources: the
*Decisions where the brief was silent* table in the body of PR #195 and the self-check section
of `specs/skills/opsbot-github.md`.

## Constraints
- The bot writes its own `skills-lock.json`.
- The `skills` CLI changed how it frames `computedHash` between versions 1.7.x and 1.10.x, and
  the lock does not say which version wrote it.

## Options

### A: The lock's `computedHash`, as a gate
- **Buys:** not recorded in the sources.
- **Costs:** the bot writes that file, so a match proves only that two of its own files agree. A
  future change to the hash framing would refuse every bot at once.

### B: The kit repository's tree at the lock's tag, read through `gh`, compared by git blob id
- **Buys:** a reference the bot cannot write.
- **Costs:** a GitHub read on every run, and no bot can adopt the command until a tagged release
  contains it.

## Choice
B, with the lock hash recomputed and reported but not a gate. The kit's tree at the tag is a
reference outside the bot.

- A lost because a hash the bot writes proves nothing about the release, and as a gate it would
  break every bot the next time the `skills` CLI changes its framing.

## Revisit if
- The lock records which hash framing wrote it and is signed or otherwise out of the bot's
  reach.
