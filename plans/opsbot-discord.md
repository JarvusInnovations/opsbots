---
status: in-progress
depends: [opsbot-slack, slack-tagged-threads, live-wake]
specs:
  - specs/skills/opsbot-discord.md
  - specs/architecture.md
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

- [ ] `streams.discord` validation: every rule in the spec's Settings, through both `opsbot-core
      settings validate` and `opsbot-discord status`.
- [ ] Listener against the fake gateway: DM heard; mention heard and tags its thread; every
      later message in a tagged thread heard, from a person, a peer, another bot, with the
      right marks; a thread started from a mention's message is heard; own top-level post and
      own threads are roots; untagged channel chatter dropped; another guild dropped; other
      bots dropped outside tagged threads; peer rules; watch lines and the watch wake; receipt
      and ack reactions (ack only after the key is seen); `from_operator: false` under
      `listen_to: "operators"`; DMs dropped under it.
- [ ] Gateway: heartbeat with the last sequence; resume after a reconnect request and after a
      resumable close; re-identify after invalid session false; park on 4014 without
      re-identifying; a READY that is not the bot parks.
- [ ] Reader: item shape, `reply`, permalink, notes and `gate_word_void`, watch items, seen
      watch keys skipped, exit 1 with no events file; the core's check drops seen keys and
      marks the gate word as not counting.
- [ ] Post: refusals (bad usage, `@everyone`, a role, a typed `@name`, outside `guild_ids`,
      identity, loop guard turns and hourly), screen pass/block/error, splitting at 2,000 on
      paragraphs and inside code fences, tables to code blocks, a reply that starts a thread,
      files as multipart, 429 retry, the decision log, the token never in any output.
- [ ] Install and status rows; the token never printed.
- [ ] Full suite passes; `tsc --noEmit` clean; `bun run check` clean.

## Risks / unknowns

- **Never run against Discord.** Everything is written from Discord's documentation and tested
  against fakes; the first live install will find what the documents did not say.
- **Message Content intent** must be switched on by hand; without it a tagged thread is heard
  with empty text. The listener and `status` say so.
