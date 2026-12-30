---
status: done
done: 2026-12-28
depends: [first-run-findings]
specs:
  - specs/principles.md
  - specs/skills/opsbot-google.md
---

# Plan: the operator's Google account, and the chat the operator picks

## Why

A second real first-time setup. A first-time operator chose WhatsApp and wanted the bot to help
with their own mail, calendar and documents. The setup agent, following
`docs/agent-bootstrap.md`, discouraged them at several points and had to be pushed: it read
"the bot never runs on a person's accounts" as a refusal of the operator's own Google account,
called WhatsApp untested, and steered toward Slack. Once pushed, everything worked: WhatsApp
paired and ran first try, and the running bot later walked the operator through their own
Google Cloud project, OAuth client and `gws-axi` sign-in over chat.

The maintainer's decisions:

1. `gws-axi` is first class: reading and acting on the operator's own Google account with the
   operator's grant is a supported, documented stage.
2. The setup agent embraces whichever chat the operator picks, with at most one caveat that
   changes what the person should do. No steering, no comparisons, no "not ready".
3. The setup agent never comments on the operator's Claude plan, pricing, licensing or usage
   tiers.

## Scope

In:

- A. The identity rule split in two (the bot's own identity; the operator's own data, with the
  operator's grant): `specs/principles.md`, `docs/agent-bootstrap.md`, the README,
  `docs/surfaces/google-chat.md`, `docs/security.md`, `docs/operations.md`'s checklist,
  `opsbot-core`'s `routine-operations.md` template.
- B. A new guide, `docs/surfaces/google-account.md`, linked from the bootstrap's interview and
  stage list, the README, capabilities, the `opsbot-google` SKILL.md and README, and
  `opsbot-host`'s notes on the sign-ins after bootstrap. `opsbot-google`'s README and
  capabilities state the cheap path (project and OAuth client only) before Pub/Sub.
- C. Chat choice: the bootstrap's chat question and its "tested state" instruction; each
  surface guide's tested state; capabilities.
- D. "Do not build what the kit lacks" no longer blocks the installed tools: check
  `<tool> --help` first; capabilities lists them under "Through the installed tools".
- E. No comment on the person's Claude plan or pricing.
- F. Root steps run by the agent when the host is the person's to administer; starting the
  session in a headless herdr server with the person's go-ahead; herdr after a reboot in
  `docs/operations.md`.
- G. Phone health data under "Not in the kit yet"; an optional later stage for private access
  to the host and a static web root, offered only if asked.
- I. The interview opens with the broad strokes and one character brainstorm (name, persona,
  gate word, emoji), written to the bot's `specs/persona.md`; the detail questions follow, the
  name and gate-word questions merged into the brainstorm. README "Have ready" follows.
- J. For a person with no team chat, the chat question suggests WhatsApp once; the WhatsApp
  guide says a second number is enough (a Google Voice number, a spare SIM or an eSIM).

Out: any code. H's two gaps are follow-ups. `bootstrap.sh`'s closing hint line is unchanged.

## Approach

Specs first: `principles.md` gets the second rule as a principle of its own, and
`opsbot-google.md` a section for the operator's account through `gws-axi`. Then the docs,
one commit per change above. Every `gws-axi` and `herdr` command written is checked against
the tool's own `--help` first; nothing is signed in or created.

## Validation

- [x] Every `gws-axi` command in the new guide checked against `gws-axi --help` and the
      `auth`, `gmail`, `calendar`, `docs`, `drive`, `sheets` and `slides` helps (version named
      in the PR).
- [x] Every `herdr` command written checked against `herdr --help` and its subcommand helps.
- [x] No page says the bot may not use the operator's own Google account; the GitHub and
      Claude Code borrowing guidance is unchanged.
- [x] No surface guide says "has not been run live" for WhatsApp; no page tells the agent to
      compare surfaces or call one "not ready".
- [x] `bun run check` and `bun run type-check` pass. `bun test --timeout 30000`: 1249 pass,
      2 skip, 1 fail (a `30-gmail-push` timing case in `tests/google.test.ts`, the known load
      flake of issue 229); that file rerun alone passes, 22 of 22.
- [x] No person, bot, organization, host or channel names or ids, and no real addresses, in the
      diff.

## Risks / unknowns

- The headless herdr path is from `herdr --help` and one first-run agent's report, not run here.

## Notes

- The guide lives at `docs/google-account.md`, not under `surfaces/`: it is not a control
  surface.
- The persona from the character brainstorm goes in the bot repo's `specs/persona.md`, the
  home the kit already names; no new template.
- `gws-axi gmail send` is not supported by the tool ("drafts mail for human review but never
  sends"), so the docs say mail from the operator's account stays a draft the operator sends.
- `tests/google-meet.test.ts` holds the `opsbot-google` README's first paragraph to the Meet
  organizer note; the new paragraph comes second.
- Not run here: the headless herdr start (from `herdr` 0.9.1's help and a first-run report).

## Follow-ups

- Issue: the first loop prompt is sometimes not submitted on `start` (seen on a first run);
  the docs tell the agent to check and resend with `nudge --now`.
- Issue: the WhatsApp daemon stays "reconnecting" right after pairing until restarted.
- Issue: a boot-time unit for herdr's server (listed under Not in the kit yet).
