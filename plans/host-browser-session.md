---
status: done
done: 2026-12-07
pr: 154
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

- [x] Every status row is covered by a test with a stubbed bridge, Chrome and display.
- [x] `start` twice launches once; a stale lock on this host is cleared, one naming another
      host is refused; a bad url is refused; a failed first-page open with a usable session
      counts as started.
- [x] `stop` leaves a Chrome a person opened on the profile running and says so; a Chrome the
      bridge launched gets SIGTERM.
- [x] `prune` dry-runs by default, removes only the fixed list with `--apply`, skips a
      symlinked cache, refuses while Chrome runs, and refuses a `prune_extra` that names site
      data.
- [x] The browser tool sees only the session's own variables and the configured `DISPLAY`.
- [x] Every subcommand refuses for a user who does not own the checkout.
- [x] `bun run type-check`, `bun run check` and the host tests pass.

## Notes

- 2026-12-07: 23 tests in `tests/host-browser.test.ts` drive the real CLI against stubs: a
  fake `chrome-devtools-axi`, a fake bridge process (pid file, `/health?deep=1`), a fake
  Chrome whose `argv[0]` is `chrome`, and a fake X socket, with real `/proc` and real
  signals. The stubs copy the bridge's pid file and health route from chrome-devtools-axi
  0.1.41. A real Xvfb, Chrome and bridge were not exercised here.
- Which user is the bot's: the owner of the checkout. The checkout is cloned as the bot's
  user, so its owner names that user without another setting.
- The source script read `DISPLAY` from the shell and only fell back to its own number. Here
  the inherited `DISPLAY` is always replaced by `host.display`.
- `CHROME_DEVTOOLS_AXI_SESSION` joins the three variables the status row checks: a session
  name moves the bridge's pid file and port, so plain calls would miss the one browser.
- A missing profile is refused, not created: a person creates it once, then starts the
  session and signs it in over VNC, so a wrong path never quietly starts a signed-out browser.
