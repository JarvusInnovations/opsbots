---
status: done
depends: [opsbot-slack, slack-tagged-threads, live-wake]
specs:
  - specs/skills/opsbot-discord.md
  - specs/architecture.md
pr: 192
---

# opsbot-discord: the bot in Discord

## Scope

`skills/opsbot-discord/`: a channel skill with Slack's shapes on Discord. A Gateway listener
(`monitor.d/10-discord-listener`) with receipts, the read reaction, the tagged-thread rule,
peers, watch and the core's wake backstop; a reader (`heartbeat.d/20-discord-events`) printing
items in the Slack reader's shape; an escalation DM (`escalate.d/10-discord-dm`); `opsbot-discord
install`, `status`, `post`, `classify`, `read`. TypeScript under `src/opsbot-discord/`, bundled
by `scripts/build-cli.ts` into `skills/opsbot-discord/scripts/opsbot-discord.mjs`; its settings
validator is imported by the core, so `opsbot-core settings validate` checks `streams.discord`.
Docs: `docs/surfaces/discord.md`, the README's surface table, capability section, getting
started step 7, the docs map, and `specs/README.md`.

Not here, each a Slack feature with no Discord form yet: the intercept, saving files
(`files.save`), the `sender_lookup` hook, `team_join` (needs the privileged members intent),
`report_dropped`, typed `@name` resolution (the command refuses it instead), Slack's group-DM
rules (a bot cannot join a group DM), operator posts through an app (Discord has none). No live
Discord run: nobody has created an application for it.

## Approach

- `src/opsbot-discord/config.ts`: the settings, their defaults and `discordProblems`, pure, the
  one validator both bundles use.
- `rest.ts`: `fetch` with `Authorization: Bot`, a `DiscordBot` user agent, 429 `retry_after`,
  5xx retries; base URL overridable for tests only (`OPSBOT_DISCORD_API_URL`).
- `gateway.ts`: Hello, jittered heartbeat, zombie detection, identify, resume, invalid session,
  reconnect with backoff, park on fatal closes.
- `rules.ts`: who sent it, the keep rules, tags and own roots, watch lines, pure.
- `listener.ts`, `check.ts`, `post.ts` (with `markdown.ts` for conversion and splitting),
  `escalate.ts`, `install.ts`/`status.ts`, `cli.ts`.
- Tests: a Bun server that is both a fake REST API and a fake Gateway (WebSocket), driven by the
  test; the fake core from `opsbot-core/testing`. Nothing reaches Discord.

## Validation

- [x] `streams.discord` validation: every rule in the spec's Settings, through both `opsbot-core
      settings validate` and `opsbot-discord status`.
- [x] Listener against the fake gateway: DM heard; mention heard and tags its thread; every
      later message in a tagged thread heard, from a person, a peer, another bot, with the
      right marks; a thread started from a mention's message is heard; own top-level post and
      own threads are roots; untagged channel chatter dropped; another guild dropped; other
      bots dropped outside tagged threads; peer rules; watch lines and the watch wake; receipt
      and ack reactions (ack only after the key is seen); `from_operator: false` under
      `listen_to: "operators"`; DMs dropped under it.
- [x] Gateway: heartbeat with the last sequence; resume after a reconnect request and after a
      resumable close; re-identify after invalid session false; park on 4014 without
      re-identifying; a READY that is not the bot parks.
- [x] Reader: item shape, `reply`, permalink, notes and `gate_word_void`, watch items, seen
      watch keys skipped, exit 1 with no events file; the core's check drops seen keys and
      marks the gate word as not counting.
- [x] Post: refusals (bad usage, `@everyone`, a role, a typed `@name`, outside `guild_ids`,
      identity, loop guard turns and hourly), screen pass/block/error, splitting at 2,000 on
      paragraphs and inside code fences, tables to code blocks, a reply that starts a thread,
      files as multipart, 429 retry, the decision log, the token never in any output.
- [x] Install and status rows; the token never printed.
- [x] Full suite passes; `tsc --noEmit` clean; `bun run check` clean.

## Risks / unknowns

- **Never run against Discord.** Everything is written from Discord's documentation and tested
  against fakes; the first live install will find what the documents did not say.
- **Message Content intent** must be switched on by hand; without it a tagged thread is heard
  with empty text. The listener and `status` say so.

## Notes

- 2026-12-12: built from Discord's public developer documentation (gateway, opcodes and close
  codes, rate limits, message, channel, user, OAuth2, permissions, application flags) and tested
  against a stand-in REST API and Gateway in `tests/discord-helpers.ts`. Never run against a live
  server: no Discord application exists for it. The guide's *Tested state* lists what the first
  live run must confirm; record what it finds here.
- The fake core in `opsbot-core/testing` takes `--json-out PATH` as two arguments, not
  `--json-out=PATH`; the post log reader uses the two-argument form, which the real core takes too.
- A test HOME breaks a version manager's `node` shim, so the tests put the real node first on PATH.
- Discord's writing rules stay in the skill's SKILL.md, not in `specs/writing.md` and the
  cold-start pack, so bots without Discord do not carry them.

## Follow-ups

- The first install against a live server (the PR's *Try it* steps).
- Parity gaps left for later, each needing a privileged intent or a use case first: the
  intercept, `files.save`, `sender_lookup`, joins, `report_dropped`, typed-name resolution, and
  a `thread` summary on items.
