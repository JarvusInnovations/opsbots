---
status: accepted
date: 2026-12-12
supersedes: []
superseded_by:
governs:
  - specs/skills/opsbot-discord.md
---

# 0005: Talk to Discord's API directly, with no client library

## Question
Should `opsbot-discord` use a Discord client library, or call Discord's HTTP API and Gateway
directly? This record was written after the fact from the cited sources: the *Decisions* table
in the body of PR #192 and the rules section of `specs/skills/opsbot-discord.md`.

## Constraints
- The kit's other channel scripts carry no runtime dependencies.
- A bundle must run under plain `node`.
- A bot uses a small part of Discord.

## Options

### A: discord.js
- **Buys:** not recorded in the sources.
- **Costs:** a large dependency tree to bundle and track, for the small part of Discord a bot
  uses.

### B: Discord's HTTP API and Gateway directly
- **Buys:** no runtime dependency; Node 22's `fetch` and `WebSocket`, bundled with esbuild into
  one committed file.
- **Costs:** heartbeat, resume, reconnect, rate limits and multipart uploads are the kit's own
  code, written from Discord's documentation and tested only against a stand-in API until a
  real server runs it.

## Choice
B. The kit's channel skills carry no runtime dependencies, a bundle must run under plain `node`,
and the part of Discord a bot uses is small.

- A lost because its dependency tree is large for that small part, and the other channel skills
  carry none.

## Revisit if
- The part of Discord a bot uses grows enough that the kit's own client becomes the larger
  burden.
- Running against a real Discord server shows protocol handling the kit's client gets wrong.
