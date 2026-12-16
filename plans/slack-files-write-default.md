---
status: done
done: 2026-12-16
pr: 221
depends: []
specs:
  - specs/skills/opsbot-slack.md
---

# Plan: `files:write` in the Slack manifest by default

## Why

A bot is asked for a chart, an export or a long listing often enough that every operator ended up
adding `files:write` to the app by hand, then reinstalling it and logging the reader in again.
The scope was listed as an option in a comment.

## Scope

In: the manifest template (`files:write` under the bot scopes, with its reason; the option's
comment line removed), the spec's list of default and optional scopes, the Slack guide's step 1,
and a troubleshooting row for an app made from an older manifest.

Out: a file argument on `opsbot-slack post`. A bot attaches a file with `slack-axi draft --file`
today; bringing attachments under the guarded post is its own change.

## Validation

- [x] The manifest parses and lists `files:write` once, under `oauth_config.scopes.bot`.
- [x] `bun run check`, type-check and the tests that read the manifest pass.
