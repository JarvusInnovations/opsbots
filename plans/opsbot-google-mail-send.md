---
status: done
done: 2026-12-16
pr: 219
depends: [opsbot-google-gmail-readers]
specs:
  - specs/skills/opsbot-google.md
  - specs/permissions.md
  - specs/principles.md
  - specs/skills/opsbot-github.md
  - specs/skills/opsbot-core.md
issues: [215]
---

# Plan: opsbot-google, a guarded mail send

## Why

Two running bots each built the same tool: a guarded way to send a narrow kind of mail from a
mailbox the bot may use. One sends three kinds (forward, copy-in, note) and has the proven MIME
reading and composing; the other forwards only, but reads its allow list from settings, refuses
threads kept with their owner by label, screens the bot's note, and makes anything not routine
wait for the operator's gate word. A new bot's setup agent, asked for the same thing, found only
Gmail readers in the kit and planned to build a third from nothing (#215). The kit gets one
command with the best of both, and every value either bot hard-coded becomes a setting.

## Scope

In:

- `src/opsbot-google/` (new, bundled to `skills/opsbot-google/scripts/opsbot-google-mail.mjs`):
  `send-settings.ts` (the settings and the strict address rule, shared with the core's
  `settings validate`), `mime.ts` (reading the original, composing the three kinds), `mail-send.ts`
  (arguments, planning, the dry run, the screen, the gate word, the token check, the upload, the
  ledger), `mail-login.ts` (the send-only grant), `bin.ts`, `version.ts`.
- `scripts/opsbot-google`: `mail-send` and `mail-login` dispatch to the bundle.
- The core: `settings validate` checks `streams.gmail.send` with the same code; the guard
  (`src/shared/guard.ts`) treats `streams.gmail.send` as a person's merge, like `merge`, in the
  merge command (`send-scope` check) and the repo sync.
- `scripts/build-cli.ts`: the new bundle target.
- Tests with a stand-in `gws-axi`, a stand-in Google, a stand-in screen and the core's test
  double for the ledger.
- Docs: the skill's SKILL.md (its own section), README, `docs/surfaces/google-chat.md`,
  `docs/capabilities.md`, `docs/getting-started.md`, `docs/troubleshooting.md`.

Out:

- A directory lookup of each recipient (one source bot checked an active Workspace user through
  the Admin SDK): it needs an admin grant; the allow list a person merges does the job.
- Rules about which sender's mail goes unasked to which alias (the other source bot's
  sheet of senders and where their mail goes): instance knowledge; `kinds.<kind>.unasked` is the kit's form.
- Telling the operator once per screen outage through `escalate.d/`, as the Slack post does: a
  screen failure refuses the send and says so to the bot, which is mid-conversation.
- A `status` row for the send token.

## Implements

`specs/skills/opsbot-google.md` *Sending mail (`mail-send`)*, its rules and commands rows;
`specs/permissions.md` and `specs/skills/opsbot-github.md` (the send scope is a person's merge);
`specs/principles.md` (*The bot speaks for itself*, the one exception);
`specs/skills/opsbot-core.md` (`settings validate`, the sync's guard).

## Approach

1. Port the MIME reader and composer from the richer source to TypeScript unchanged in
   behaviour; replace each hard-coded value with a setting.
2. Settings and the address rule in one module the core imports.
3. The command: usage, then settings, then the reads through `gws-axi` (a raw read into a private
   temporary directory; searches for the thread's labels and for a draft), every rule, the
   screen, then either the dry run or the gate, the ledger checks, the token check and the send.
4. The login: PKCE installed-app flow for `gmail.send` and `userinfo.email`, `tokeninfo` checked
   against `account` before anything is written.
5. The guard, the core's validator, the bundle target; rebuild the bundles as their own commit.
6. Tests, then docs.

## Validation

- [x] Address rules: display names, brackets, quotes, spaces, control characters, line breaks,
      lookalike and non-ASCII domains, trailing dots, subdomains of an allowed domain, `+tag`
      allowed only when exactly listed, the mailbox and its aliases, To and Cc together, the cap.
- [x] Settings: unknown keys, bad `allow` entries, a name for an address not allowed, a gated kind
      without `gate_word`, no `mail-sends` ledger declared; `settings validate` reports them.
- [x] Keep labels (and a label under one), keep addresses, a sign-in code subject; a draft; a
      message not in the mailbox; a copy-in on a message id.
- [x] The bot's text: caps, controls, bidi, a fake forwarded separator, a fake attribution line,
      the note file confined to `.scratch/`, a flag in a value's place.
- [x] MIME: a forward of a plain message, of HTML with an inline image and an attachment (shape
      and nesting, the image inline with its Content-ID, the attachment re-attached), with a note
      in both parts; `--no-attach`; a copy-in's quote and recipients; a note's single plain part.
- [x] Dry run is the default and sends nothing; `--check` with `--apply` is usage.
- [x] The gate word: a gated kind refused without it and with a wrong one; a repeat send gated.
- [x] The screen: called with the text and the class; a block or a failure refuses; unset is
      `skipped`.
- [x] The token: not 0600, another account's, without `gmail.send`: refused, nothing sent.
- [x] The ledger: the record's shape holds no text; a failed record after a send is exit 3.
- [x] `mail-login` writes nothing for another account and a 0600 file for the right one.
- [x] The merge command and the sync refuse a change to `streams.gmail.send`.
- [x] `bun run check`, `bun run type-check`, full `bun test`.
- [x] The rebuilt bundles are their own commit, from `bun install --frozen-lockfile`.

## Left unverified

- Tested only against stand-ins (a stand-in `gws-axi`, a stand-in Google, the core's test
  double): no mail sent, `mail-login` not run against Google.
- The shape of `gws-axi gmail read --raw --out`'s output and its search table's `labels` column
  come from the source bots, not re-checked against a live `gws-axi`.
- `--gate-word` cannot prove who typed the word; the rule card and the check's flag judge that.
