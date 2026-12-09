---
status: done
done: 2026-12-08
pr: 174
depends: [repo-sync-push, opsbot-github, slack-tagged-threads, slack-post-screen]
specs:
  - specs/skills/opsbot-core.md
  - specs/skills/opsbot-github.md
  - specs/skills/opsbot-slack.md
---

# Plan: small kit gaps from the second fleet survey

## Scope

Four small gaps the survey found, each one a bot had filled by hand:

1. **`repo_sync: push`.** One bot's operator pulls for it by choice; it wrote a push-only hook.
2. **Failing checks on the PRs the bot owes.** One bot's GitHub input reported a failing check on
   an open PR; the kit's did not, and nothing marked the PRs the bot or its operator opened.
3. **Peers in tagged threads.** Since v0.21.0 two bots in the same channels need not list each
   other's channels for threads a person tagged them into; two bots made the same fix twice.
4. **The screen's API key.** The operator decided the screen calls the API with a key of the
   bot's own, never through an interactive Claude Code login (a Claude-CLI screen template was
   proposed and dropped). Where the key lives was unwritten.

Out: everything else the survey ranked.

## Implements

- `specs/skills/opsbot-core.md`: the `repo_sync` row; *The checkout and its remote*: *Push only*.
- `specs/skills/opsbot-github.md`: the `checks` setting, the `check_failed` item, `mine`, *The
  PRs the bot owes*.
- `specs/skills/opsbot-slack.md`: *Peer bots* (channels and tagged threads); *The screen*
  (`key_file`, where the key lives, no interactive login); the `status` row.

## Approach

1. `sync.ts`: `repoPushOnly`: nothing unpushed, nothing done (no fetch); else a plain push; a
   push git refuses as not a fast-forward fetches origin's branch into the remote-tracking ref
   only, to key one item `repo-sync:<origin head>` saying a person must pull; any other failure
   is the closing line. `cycle begin` and `cycle end` call it where `sync` calls
   `repoSyncPush`. Settings accept `push`.
2. `20-github`: `viewer { login }` and one search per author (`@me`, the operator) in the first
   query, scoped to `repos` and `org` (none with `involves`), each PR's head commit's check
   rollup; a `check_failed` item per failing head; `mine` on every item of such a PR; `checks:
   false` turns the searches off. The gh stand-in answers the new search and `viewer`.
3. Slack docs: the peers paragraph in the spec and SKILL.md.
4. Screen key: `screen.key_file`; the post command passes it as `ANTHROPIC_API_KEY_FILE`; the
   reference screen reads it (refusing a file others can read) before `ANTHROPIC_API_KEY`;
   `opsbot-slack status` gets a `screen-key` row (outside the repo, present, mode 600, `sk-an`,
   five characters read, none printed); spec, SKILL.md and README say where the key lives and
   that a bot never screens through its interactive login.

## Validation

- [x] `tests/repo-sync.test.ts`: five `push` tests (ahead pushes any commit; behind is never
      fast-forwarded; diverged is refused with one item per origin head, nothing rebased or
      merged, and pushed after the operator pulls; `cycle end` pushes a record made in the
      cycle; validate accepts it); the existing validate test updated for the new value. 28 pass.
- [x] `tests/github.test.ts`: two tests (the bot's and the operator's failing PRs as
      `check_failed` with the failing names, `mine` on the PR's update item, not again for the
      same head, again for a new head; `checks: false`; no operator). 25 pass.
- [x] `tests/slack-post.test.ts`: three tests (the post names the key file to the command;
      `status` for missing, inside the repo, mode 644, wrong prefix and ok, never printing the
      key; the reference screen reads the file, refuses mode 640, and says when there is no key).
- [x] `slack`, `cycle`, `log-migrate` and `github-merge` tests pass.
- [x] `bun run type-check` and `bun run check` clean; bundle and SKILL.md rebuilt.

## Notes

- A bot with a push-only hook deletes it and sets `"repo_sync": "push"`.
- A bot whose own GitHub input reports failing checks on its PRs drops that part and reads
  `check_failed` (and `mine`) from the kit's input.
- Two bots that added each other's channels only for tagged threads can remove them.
- A bot with its own Claude-CLI screen deletes the script and its test, copies
  `templates/screen/screen` to the path `screen.command` names, puts an API key of its own in
  `~/.config/<bot>/anthropic-api-key` (mode 600), sets `screen.key_file`, and checks
  `opsbot-slack status`.

## Follow-ups

None.
