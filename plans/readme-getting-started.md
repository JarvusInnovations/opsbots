---
status: done
done: 2026-12-11
depends: []
specs: []
pr: 188
---

# Plan: a README and getting-started path a newcomer can follow alone

## Scope

The README described the kit to people who already ran a bot. A capable developer with Claude
Code and a Linux host could not get from it to a running bot without asking someone. In: the
root `README.md`, rewritten (what it is, what you need, a quick start to a bot that runs cycles
and answers in Slack, one short section per capability, how the bot is governed, day two,
security, the map); and three new pages, `docs/getting-started.md` (the full walk with real
output), `docs/operations.md` (updating, the log, stopped loops, locks, disk, compaction, moving
hosts, a security checklist) and `docs/troubleshooting.md` (failures with their fixes). Out: any
change to a skill, a spec or the code. The skills' own READMEs stay the reference for every
option.

After review, also in: why the bot gets its own Linux user (and what running it as a person's
user gives up); the operator as the one person the bot works for, with its own taggable identity
in each chat; routines in the README's list; and a choice of **control surface** in getting
started, with one setup guide per surface the kit has: `docs/surfaces/slack.md`, `whatsapp.md`
and `google-chat.md`. Discord is listed as not built: the kit has no Discord skill.

## Validation

- [x] Walked from an empty git repo with the released kit (v0.27.0, `npx skills add`): `settings
      validate` (working tree and `--head`), `start --dry-run`, `cycle begin` with no input
      (degraded, exit 20) and `cycle end --degraded`, `hook status`, `hooks list`, `infra install
      --dry-run`, `infra status`, `opsbot-slack install` and `status`, the Slack reader degraded
      without its listener, a quiet cycle (exit 0), a node heartbeat script (exit 10, then not
      reported again), `cold-start --write` and the read gate, `record status` with the `work`
      sheet and its recall, `routines validate` and `due`, `nudge --dry-run`, `watchdog
      --dry-run`, `opsbot-host status`, `bootstrap --dry-run`, `worktrees install --dry-run`,
      and `install --dry-run` plus `status` for opsbot-github, opsbot-google and opsbot-whatsapp.
      The output quoted in the docs is from that run.
- [x] `npx skills add JarvusInnovations/opsbots#v0.27.0 -s opsbot-core -y` pins `ref` in
      `skills-lock.json`.
- [x] Every other command in the pages matches its skill's `--help` or SKILL.md.
- [x] The Mermaid diagram parses and renders with mermaid 11.4.1 (and a broken copy is refused).
- [x] Nothing is claimed that a plan marks unverified; each channel's tested state is stated.
- [x] `bun run type-check` and `bun run check` pass; `tests/cli.test.ts`, `setup.test.ts`,
      `loop-prompt.test.ts` and `start-hooks.test.ts` pass.

- [x] Review round: in a scratch repo with the skills at `develop` HEAD, `opsbot-whatsapp
      install --dry-run` and `opsbot-google install --source chat --dry-run` (the blocks quoted in
      the guides); the Chat guide's reader run through `cycle begin` against sample wake lines
      (exit 10 with one item per message line, then not reported again); `--help` for
      `opsbot-slack`, `opsbot-whatsapp`, `opsbot-google`, `slack-axi auth`, `whatsapp-axi`
      (`account add`, `daemon install`, `auth link`, `operators add`, `scope set`, `scope
      dm-from`, `scope show`, `settings set`, `doctor`) and `gws-axi` (`auth`, `chat spaces`,
      `messages`, `send`, `react`, `watch`, `wait`).
- [x] Each surface's tested state is taken from its plans.

## Notes

- Not walked, because they need real credentials or would act as a person: a real `start` in
  herdr, a real `infra install`, any Slack, Google, GitHub or WhatsApp sign-in, and a DM to a
  live bot.
- The governance section states v0.27.0 and marks what `develop` changes for the next release:
  pull request 187 (a bot evolves its own repo; only `bin/` and `.claude/settings*.json` wait for
  a person) is merged to `develop`, and pull request 190 (`.github/` guarded again) is open.
  Update those sentences when they ship.
- Not run for the surface guides: any live Slack, WhatsApp or Google sign-in or message, the
  Chat app configuration in the Cloud console, `gws-axi chat send`, and the guide's
  `escalate.d/` script for Chat.
- Places where the kit itself makes a first run harder were reported with the pull request, not
  fixed here.
