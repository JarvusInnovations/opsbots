---
status: done
done: 2026-12-16
pr: 227
depends: []
specs:
  - specs/skills/opsbot-slack.md
  - specs/skills/opsbot-discord.md
  - specs/skills/opsbot-core.md
---

# Plan: the gate word counts only from an operator, on every path

## Why

The Slack reader marked an item `gate_word_void: "not from an operator"` only on some paths: a
peer, another app, a person `listen_to` would not hear in a tagged thread, a `trusted` person, a
dropped mention. Under `listen_to: "anyone"`, the default, a DM or an @mention from a person who
is not an operator carried no mark, so a gate word a stranger typed was flagged `present` and
only the rule card stood between it and an action. A first-time setup from the public docs
found it. The Discord reader copied the same rule and has the same hole.

## Scope

In: with `gate_word` set, every Slack and Discord item whose sender is not an operator carries
`gate_word_void`, whatever kept it; the meaning of an unset operator list; a `status` row when
no Slack operator is set; specs, the two skills' SKILL.md, the Slack guide, governance, the
settings table and troubleshooting.

Out: WhatsApp (its reader already marks every non-operator's item, and `operators` is required);
Google Chat (the kit makes no message items for it, only health and ack items with no text; the
bot's own reader turns messages into items); Gmail inbox items (mail has no operator notion in
the kit; a separate question). Unifying WhatsApp's wording (`not an operator`) with the others.

## Implements

- `specs/skills/opsbot-slack.md`: *The gate word* (new), the reader's item paragraph, the
  `status` row, a rule.
- `specs/skills/opsbot-discord.md`: the reader's marks.
- `specs/skills/opsbot-core.md`: the `gate_word` settings row.

## Approach

1. `templates/heartbeat.d/20-slack-events`: after the path marks, with `gate_word` set, an item
   with no `gate_word_void` whose `from` is not in `operators` and whose `conv` is not
   `escalate_dm` gets `not from an operator`.
2. `templates/monitor.d/10-slack-listener` `checkRows`: `differs operators` when `gate_word` is
   set and neither `operators` nor `escalate_dm` is.
3. `src/opsbot-discord/check.ts`: `itemOf` takes the gate rule (`gate_word` set, the operator ids
   from `operator_user_id` and `operators`) and applies the same mark.
4. Tests, then docs.

## Validation

- [x] Slack: listen_to open, a non-operator's DM, @mention, reaction and watched message are void;
      the operator's DM, anyone's message in `escalate_dm`, and the operator's watched message
      are not.
- [x] Slack: a peer's item keeps `from a peer bot`.
- [x] Slack: no `operators` (unset or `[]`) and no `escalate_dm` makes every item void, and
      `status` shows `differs operators`; `escalate_dm` alone names its DM only.
- [x] Slack: without `gate_word`, no mark is added.
- [x] Slack: the core's check prints `present, does not count: not from an operator` for the
      stranger's DM and `present` for the operator's.
- [x] Discord: the same for a DM, a mention and a watched message; a listed operator counts.
- [x] Full suite, `bun run check`, `bun run type-check`.
