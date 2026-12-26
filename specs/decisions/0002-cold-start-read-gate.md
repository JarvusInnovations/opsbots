---
status: accepted
date: 2026-10-21
supersedes: []
superseded_by:
governs:
  - specs/architecture.md#cold-start-and-compaction
  - specs/skills/opsbot-core.md
---

# 0002: Reground through a pack file behind a deny-until-read gate

## Question
After a start or a compaction, how does the session get the rule card, what is owed and the
recent log back into its context? This record was written after the fact from the cited
sources: the *Divergences resolved* table in `specs/architecture.md`, its *Cold start and
compaction* section, and the body of PR #2.

## Constraints
- The two bots the kit came from did this two ways.
- With one of them, truncated hook output went unread.

## Options

### A: Inline hook output under a size budget (the support-desk bot's way)
- **Buys:** not recorded in the sources.
- **Costs:** output past the hook's limit is truncated, and the truncated part went unread.

### B: A pack file plus a deny-until-read gate (the campaign bot's way)
- **Buys:** the session cannot use any other tool until it has read the whole pack.
- **Costs:** a PreToolUse gate and a pending flag to keep correct.

## Choice
B, kept together with A's size budget and a broad hook matcher. The architecture table gives the
reason: "the gate exists because truncated hook output went unread." PR #2 records it as "the
campaign bot's deny-until-read gate replaces inline hook output."

- A alone lost because truncated hook output went unread. Its size budget was kept. Why the
  matcher is broad is not recorded.

## Revisit if
- The runtime guarantees that hook output reaches the model whole at any size.
