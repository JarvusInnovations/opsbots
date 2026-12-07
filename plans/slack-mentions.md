---
status: done
done: 2026-12-07
pr: 153
depends: [opsbot-slack, slack-post-screen, pack-attention]
specs:
  - specs/skills/opsbot-slack.md
  - specs/writing.md
---

# Plan: Slack mentions that notify nobody

## Why

Bots posted "tags" that rendered as plain text and notified nobody. Two shapes were seen: a list
of people, each line starting `- @name: …`, posted through `opsbot-slack post`; and
`**Blocked on @name for …**`. The bot believed each person had been told.

## Findings (by experiment against slack-axi 1.6.0, `@jarvus/mack` 1.3.2, offline)

- A typed `@name` is plain text in every rendering, in a list, in bold or in a paragraph.
  Both production cases were typed names.
- A real `<@U…>` survives as a mention only where the renderer emits mrkdwn: a paragraph, bold,
  italics, a quote, `•` lines. In a list item it becomes a `rich_text` `text` element holding
  the literal token (Block Kit needs a `user` element there). In a heading it is `plain_text`,
  in a table `raw_text`, and in a link's label it breaks the link. A list inside a quote is
  dropped from the message whole.

## Scope

In: `opsbot-slack post` checks mentions before anything else (dry run too); a placement problem
refuses at once (exit 7); a typed `@name` resolves to `<@U…>` when exactly one member of the
destination matches (operator decision), else refuses (exit 7); the spec, SKILL.md, the writing
section; tests against the real renderer (slack-axi as a dev dependency).

Out: changing slack-axi's renderer (a public repo of its own; the defect is written up for an
issue); rewriting a list into `•` lines for the bot (it is refused with that advice instead).

## Implements

- `specs/skills/opsbot-slack.md`: *Mentions*, the post steps, exit 7.
- `specs/writing.md`: where a mention goes.

## Validation

- [x] Every placement rule matches the renderer: allowed mentions render live, refused ones do
      not (`tests/slack-mentions.test.ts`).
- [x] A typed name with one matching member posts as `<@U…>` and is listed under `resolved`;
      two, none, a non-member, unreadable members, and `@here` are refused with exit 7 and no
      send.
- [x] A resolved name inside a list item is still refused.
- [x] `--dry-run` reports the same.
- [x] An email address, `@scope/name`, a URL path and code are left alone.
- [x] `tests/slack-post.test.ts` and `tests/slack-mentions.test.ts` pass; `bun run type-check`
      and `bun run check` pass.

## Notes

- Refuse over rewrite for a mention in a list: turning `- ` items into `•` lines would flatten
  nesting and numbering; the bot rewrites better, with the refusal's help line.
- The pure rules live in `scripts/mentions.mjs`, so the tests can import them; `slack-post.mjs`
  runs its command on import.
- A resolved name is checked again for placement, so `- @name: …` is still refused, with what
  each name resolved to.
- 95 tests across `slack-post.test.ts` and `slack-mentions.test.ts` pass.

## Follow-ups

- File the renderer defect on slack-axi (list items, headings, tables and link labels turn
  mentions into text; a quoted list is dropped). When it is fixed, the renderer test fails and
  the rule can be relaxed.
