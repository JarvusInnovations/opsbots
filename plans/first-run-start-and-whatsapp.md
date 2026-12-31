---
status: done
done: 2026-12-31
pr: 251
depends: [start-command, google-first-class-and-chat-choice]
specs:
  - specs/skills/opsbot-core.md
  - specs/skills/opsbot-whatsapp.md
---

# Plan: start confirms the loop began; the WhatsApp daemon is restarted after linking

## Why

Two code gaps from a first-time operator's setup on a fresh host, listed as follow-ups in the
setup-docs pull request (#246), each worked around by hand:

1. `start` launched the session with the loop prompt as its first message, and the session came
   up idle, the prompt typed and not sent. The setup agent sent it again with `herdr agent
   prompt`.
2. Right after the bot's WhatsApp account was linked, its daemon showed "reconnecting" and stayed
   there until the service was restarted.

## Scope

In:

- `start` marks the bot's checkout trusted in Claude Code's state file before the launch, the
  documented way, so the workspace trust dialog cannot hold the first prompt.
- `start` runs `claude` as a child and watches for up to two minutes: confirmed on a cycle begun
  or a turn taken; a dialog reported with what to press; an idle session resent once (Enter when
  the prompt sits typed, else the prompt through the nudge's path); never a second resend, never
  into a turn or a dialog. The outcome goes to `.git/opsbot-start`; `start --status` prints it;
  `start` exits 3 when `claude` exited 0 and the loop was never confirmed.
- The runtime adapter gains `read` and `keys`, each its own function, and the fake serves both.
- `opsbot-whatsapp status`: a daemon `connecting` for more than two minutes is a `differs` row
  whose fix is `whatsapp-axi daemon restart <account>`.
- `opsbot-whatsapp install` prints the restart among its next steps; the guide's linking step
  ends with it.
- The upstream bug written up for whatsapp-axi's maintainer in the pull request (not filed here).

Out:

- Patching whatsapp-axi (its own repo; the write-up goes to its maintainer).
- Other first-run screens (the renderer offer, a "what's new" note): `start` cannot tell them from
  a session at rest except as `blocked`, which it reports; nothing is pressed for them.
- The watchdog, the nudge and the runtime's pane classification, which another branch is
  changing: the new adapter calls are separate functions and the nudge is untouched.

## Implements

- `specs/skills/opsbot-core.md`: the `start` row, the `runtime` row, *Confirming the loop began*.
- `specs/skills/opsbot-whatsapp.md`: the `install` and `status` rows, *After linking*, Rules.

## Evidence

- Claude Code docs, permissions page, *What runs before you trust a folder*: "set
  `projects["<path>"].hasTrustDialogAccepted` to `true` in `~/.claude.json`, where `<path>` is the
  repository root". The security page: the trust dialog shows in an interactive session started
  in a folder not yet trusted; a `-p` session shows none. No flag or environment variable accepts
  trust.
- herdr 0.9.1 `--help`: `agent read <target> --source recent --lines <n>`, `agent send-keys
  <target> <key>…`, `agent prompt` (refuses a blocked agent before sending).
- whatsapp-axi at `main` (read-only clone): `daemon/internal/client/wa/wa.go` `Link` calls
  `wa.ConnectContext(ctx)` with the link's context; `daemon/internal/core/link.go` `RunLink`
  makes that context with `context.WithTimeout(ctx, LinkWindow)` over the request and cancels it
  on return. whatsmeow (the pinned version): the 515 restart after pairing reconnects with the
  same context (`connectionevents.go`, `handleStreamError`), the frame socket reads with it
  (`socket/framesocket.go`, `readPump`), and on its end `onDisconnect` dispatches `Disconnected`
  and runs `autoReconnect(ctx)`, which returns at once on a cancelled context (`client.go`).

## Validation

- [x] `start` with the fake runtime: the prompt taken (`working`) is confirmed with no resend.
- [x] Idle after launch: exactly one resend, by the prompt; then confirmed when it is taken.
- [x] The prompt sitting typed in the pane: one Enter, no second copy of the prompt.
- [x] The trust dialog in the pane: no resend, no keys; the record and stderr say what to press;
      exit 3.
- [x] A turn in progress: no resend.
- [x] Before the launch, an untrusted checkout is marked trusted in the state file, other keys
      kept; a missing or unreadable file is left alone; `--dry-run` writes nothing.
- [x] `start --status` prints the record.
- [x] `opsbot-whatsapp status`: `connecting` for over two minutes is a `differs` row with the
      restart as its fix; under two minutes it is not.
- [x] `opsbot-whatsapp install` prints the restart step.
- [x] `bun run check`, type-check and tests pass.
