---
status: done
done: 2026-12-08
pr: 172
depends: [worktree-lockdown, log-client]
specs:
  - specs/skills/opsbot-core.md
  - specs/skills/opsbot-slack.md
---

# Plan: `start` carries every kit hook and the bot's environment

## Scope

`start` already passed the worktree hooks and some environment in its one `--settings` object.
Two bots still put the cold-start hooks (`SessionStart` → `cold-start --write`, `PreToolUse` →
`gate check`) into a settings file by hand, because a bot that runs as a person's Unix user, or
shares its repo with people's sessions, cannot put them in the project's `.claude/settings.json`:
one merges them into an untracked `settings.local.json` from its own start wrapper. Two bots
also point slack-axi at their own store with a hand-made systemd drop-in and an `export` in the
wrapper.

In: `start` passes both cold-start hooks unless a settings file the session loads carries one;
`hook status` and session drift understand both places; `streams.slack.config_dir`, exported by
`start`, rendered into every unit by `infra install`, used by `opsbot-slack` and checked by its
`status`; `start` refuses a checkout marked `opsbot.writer false`; spec, SKILL.md, README; tests.
Out: removing `hook install` (kept for bots that want the hooks in a file).

## Implements

`specs/skills/opsbot-core.md`: the `streams.slack.config_dir` settings row, *Session drift*,
the `start` and `hook` command rows. `specs/skills/opsbot-slack.md`: the settings table, the
token store row and the `status` row.

## Approach

1. `hook.ts`: `KIT_HOOKS` (event, command, matcher, timeout), `hookFiles` (project, local,
   user), `kitHooksInFiles`; `status` says `installed`, `differs`, `in <file>` or `start`, and
   whether the session has `OPSBOT_KIT_HOOKS=on`.
2. `start.ts`: `kitHooks` less what the files carry, merged event by event with the worktree
   hooks into the one `--settings`; the mark and the stream environment in `env` and the process
   environment; `markWriter`; the refusal when `opsbot.writer` is explicitly false.
3. `settings.ts`: `STREAM_ENV` (today one row: `slack.config_dir` → `SLACK_AXI_CONFIG_DIR`),
   validated as an absolute or `~/` path; `streamEnvOf` expands `~`.
4. `infra.ts`: an `Environment=` line after each service's own; unset, the units are byte for
   byte as before, so `infra status` does not call them stale.
5. `drift.ts`: a line when neither the mark nor both hooks in a file are there.
6. `opsbot-slack`: `use_bot_store` exports `config_dir` in `need_bot_repo`; a `config_dir`
   status row; the identity fix line names the store.

## Validation

- [x] A real `claude -p` (Claude Code 2.1.340, `--setting-sources ""`, so no settings file):
      a `SessionStart` and a `PreToolUse` hook given only in `--settings` both ran (each appended
      to a log), and a `--settings` `PreToolUse` hook exiting 2 refused the Bash call.
- [x] `tests/start-hooks.test.ts` (8): both hooks with the mark beside the worktree hooks; a hook
      in the project file or in `settings.local.json` left to it; `hook status` states; drift;
      the `opsbot.writer false` refusal; `config_dir` in `--settings` and in every service; unset
      changes nothing; a relative path refused.
- [x] `tests/slack-post.test.ts`: `config_dir` wins over a caller's `SLACK_AXI_CONFIG_DIR` (the
      post authenticates with the bot store's token), and `status` reports the store missing,
      then `ok` with the identity row `ok`.
- [x] `setup`, `worktree-pool`, `loop-prompt`, `drift`, `memory`, `cycle`, `slack-post` and
      `slack` tests pass.
- [x] `bun run type-check` and `bun run check` clean; bundle and SKILL.md rebuilt.

## Notes

- A bot with a start wrapper that merges the hooks into `settings.local.json` and exports
  `SLACK_AXI_CONFIG_DIR`: removes the kit hook entries from its local file (or leaves them:
  `start` then does not pass them twice), deletes the versioned hooks file, sets
  `streams.slack.config_dir`, runs `infra install`, deletes its systemd drop-in, and cuts
  `bin/start` to the two-line shim. Its "only in the persistent checkout" check becomes
  `git config opsbot.writer false` in the other checkouts, which `start` refuses.
- A bot with the hooks in its tracked `.claude/settings.json` changes nothing.

## Follow-ups

None.
