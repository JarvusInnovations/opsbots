---
status: in-progress
depends: [opsbot-host]
specs:
  - specs/skills/opsbot-host.md
---

# `opsbot-host browser session`: one managed headed Chrome per bot

## Scope

A bot that drives signed-in sites needs one browser that a person signed in to over VNC and
that survives restarts. Until now the skill told bots to set the browser tool's headed and
user-data-dir variables in their settings `env` block, which leaves nothing to check whether
the bridge is attached to that Chrome, nothing to clear a stale profile lock, and no safe way
to stop it. One running bot grew its own script for this; this plan brings the mechanism into
the kit, without that bot's names, user, paths or ports.

- `browser session status | start [url] | stop | restart [url] | prune [--apply]` in the host
  CLI, with the settings `host.browser.profile_dir`, `cache_dir`, `start_url`, `prune_extra`.
- A refusal unless run as the owner of the bot's checkout.
- `chrome-devtools-axi` run with a scrubbed environment and the configured `DISPLAY`.
- A `status` row that says `differs` when the repo settings `env` block sets the session's
  own variables.
- SKILL.md: a section "The one browser" with the rules a bot follows, and the old advice to
  set the headed and user-data-dir variables replaced by the session command.

## Validation

- [ ] Every status row is covered by a test with a stubbed bridge, Chrome and display.
- [ ] `start` twice launches once; a stale lock on this host is cleared, one naming another
      host is refused; a bad url is refused; a failed first-page open with a usable session
      counts as started.
- [ ] `stop` leaves a Chrome a person opened on the profile running and says so; a Chrome the
      bridge launched gets SIGTERM.
- [ ] `prune` dry-runs by default, removes only the fixed list with `--apply`, skips a
      symlinked cache, refuses while Chrome runs, and refuses a `prune_extra` that names site
      data.
- [ ] The browser tool sees only the session's own variables and the configured `DISPLAY`.
- [ ] Every subcommand refuses for a user who does not own the checkout.
- [ ] `bun run type-check`, `bun run check` and the host tests pass.

## Notes
