---
status: done
done: 2026-12-22
pr: 239
depends: [slack-files-write-default, slack-post-screen]
specs:
  - specs/skills/opsbot-slack.md
  - specs/skills/opsbot-core.md
---

# Plan: attach a file through the guarded Slack post, and deliver files where they were asked for

## Why

Issue #222. Bots attached files with `slack-axi draft --file` and `draft send`, which skips
`opsbot-slack post`: no audience classification, no screen, no post log. A newer bot kept the
rule that the guarded post is the only way to post, and so refused to attach a PDF its operator
asked for in a thread, because the post sent text only. The operator's decision: a Slack
attachment is the preferred way to share a Markdown, HTML, PDF or image file, unless they ask for
another place by name or the bot can reasonably infer they want it elsewhere.

## Scope

In:

- `opsbot-slack post --file <path>` and `--snippet <path>` (repeatable, at most 10), with the
  text as the message that carries them. The text post's guards in the same order, plus file
  rules before any Slack call: inside the checkout (links followed, not under `.git/`), a regular
  non-empty file, all files together under `attach.max_bytes` (25 MiB), and a small deny list by
  name and by content. Text files are screened as their own requests; a file the screen did not
  read goes to an `external` or `unknown` destination only with `screen.files_external: true`
  (WhatsApp's setting, same name and default). Files are snapshotted, so what is screened is what
  is sent. The dry run, the output and the post log carry each file's size, mime and kind; the
  log carries a hash of the name, never the name or contents. `missing_scope` names the
  troubleshooting row.
- Docs: the skill's SKILL.md and README, `docs/surfaces/slack.md`, the capabilities page (out of
  "Not in the kit yet"), troubleshooting.
- A kit pack section, *Deliver a file where it was asked for* (`11-deliver-files.md`), canonical
  in the core spec, and one sentence in each other chat skill's SKILL.md on how a file is
  attached there today.

Added in review: a token without `files:write` is caught from `auth.test`'s scopes before the
upload, with one `help` line, and `status` gets a `files-write` row; the pack section also says
HTML mocks go as files, diagrams as images or HTML, a rendering is looked at first, and a failed
attachment is said and asked about, never moved elsewhere unasked.

Out: `--retry-id` for Slack (the text post has none); a `--title` (slack-axi takes none); file
attachment for Google Chat (no guarded Chat post exists) or any change to Discord's or WhatsApp's
post commands; a `status` row for `attach`.

The rule card template gets no line: its own comment says a new rule retires an old one and keeps
it to one page, and the pack section rides every start already (as *Look before you ask* does).

## Validation

- [x] Tests: a file posts once with the text, through `draft --file`/`--snippet`; each file rule
      refuses with exit 2 and no Slack call; text files are screened with the destination class
      and a block names the file; a binary file to `external`/`unknown` is refused unless
      `files_external`; `internal` and `operator-dm` take it; the dry run prints the files; the
      log holds name hashes, never names; `missing_scope` names the troubleshooting row; the
      snapshot is what is uploaded.
- [x] Tests: `11-deliver-files.md` carries the spec's text verbatim, sorts between writing and
      console, and rides every pack.
- [x] `bun run check`, type-check and the test suite pass.
