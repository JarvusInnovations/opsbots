# Specs

What must be true of the kit: the skills it ships, what each installs, and the rules a
bot or a mothership built on it must satisfy. Declarative; not how it is coded.

## Status

December 2026, on `develop` after v0.28.0. Written from the running bots the kit was extracted from, and
kept true as each skill was built: every spec below is implemented, except a part that a
`planned` plan in `plans/` names (today one: `permissions-render`). Unknowns are marked `TK`.

| File | Covers | State |
| --- | --- | --- |
| `principles.md` | The stance every bot and mothership inherits | in force |
| `architecture.md` | The operating model: composition, the loop, cold start, guards, gate word, deliver, escalation, the record, liveness, settings; divergences between the source bots resolved with reasons | in force |
| `permissions.md` | Scoped `bin/` scripts with narrow allow rules, the guarded merge command, the classifier's context, and why a bot can never widen its own reach | built, except `opsbot-core permissions render` (planned: `plans/permissions-render.md`) |
| `writing.md` | The house style for every bot's messages, on every surface | in force; rides the cold-start pack |
| `persona.md` | What a bot's personality file holds and the limits it works inside | in force |
| `behaviors/log-branch.md` | The loop's log on a branch of its own, never checked out, and the move to it | built |
| `skills/opsbot-core.md` | The loop: cycle, check, cold start, liveness, the `opsbot.d/` contracts, routines, memory, records, worktrees | built |
| `skills/opsbot-host.md` | The Linux user under a bot: bootstrap, status, desktop, browser, worktree pool | built |
| `skills/opsbot-slack.md` | Slack: the app manifest, listener, event reader, escalation DM, guarded post, screening, install and status | built |
| `skills/opsbot-whatsapp.md` | WhatsApp: the bot's own account through whatsapp-axi; waker, reader, escalation, guarded post, install and status | built; tested against a stand-in daemon |
| `skills/opsbot-google.md` | Google push: Gmail, Meet transcripts and Chat; the Gmail readers; the cloud objects | built; some details not yet confirmed against Google (its plans list them) |
| `skills/opsbot-discord.md` | Discord: the bot user, the Gateway listener, the reader, the escalation DM, the guarded post command, install and status | built; tested against a stand-in Discord API |
| `skills/opsbot-github.md` | GitHub: the activity input, the ETag watcher, failed runs, notifications, the start-pack section, the guarded merge command (`opsbot-github merge`) | built |
| `decisions/` | Decision records: the options weighed for a choice and why one won, frozen once accepted (protocol: `.agents/skills/specops/references/decisions-protocol.md`; list with `specops decisions`). Not specs: a spec still says what is true now | proposed, awaiting review |

The `mothership` skill has no spec of its own yet: its fleet sheets are described in its
`SKILL.md`, and the mechanic that examines bots from outside is not built.
