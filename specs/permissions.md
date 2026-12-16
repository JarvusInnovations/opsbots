# Permissions

How a bot gets its routine work past Claude Code's permission system without a person
approving each call, and without ever being able to widen its own reach.

## Principles

**Inherited:** [A guard in code beats a rule in prose](principles.md#a-guard-in-code-beats-a-rule-in-prose):
the scope of an allowed action lives in a script, not in a sentence the classifier may or
may not weigh.

**Local:**

- **Narrow allow, wide refuse.** An allow rule names one script; the script hardcodes its
  target (one repo, one mailbox, one role) and refuses every argument that would widen it.
  Why: Claude Code resolves narrow Bash allow rules before the auto-mode classifier, so the
  rule is deterministic; the script is where the safety is, so the rule can be.
- **A bot cannot grant itself anything.** The permission surface is the allow rules
  (`.claude/settings.json` and `.claude/settings.local.json`, at any depth) and the scripts
  those rules name (`bin/`, and the kit's installed scripts); it changes only by a
  PR a person merges, and the kit's merge command (`opsbot-github merge`) refuses PRs that
  touch it. Why: an allowlist the bot can edit is not an allowlist. The command refuses
  `.github/` too:
  it holds the checks the bot's own merge depends on, so a bot must not be able to rewrite
  its own test gate. These three are the only places a person must merge, and the sync never
  pushes a commit of the bot's own that touches one. The rest of `.claude/` is not on the list:
  `.claude/CLAUDE.md` and `.claude/skills/` are routine targets of a bot's self-improvement.
  Everything else in the repo, the skills
  above all, is the bot's own work and merges through the command: a bot's self-improvement
  loop is mostly skill edits, and a guard that blocks them stalls the loop on a person for
  changes that widen nothing. The cost accepted: an allow rule that names a skill's script
  (the core's own, say) trusts that skill as installed; keep such rules to the vendored,
  `npx skills`-managed skills whose source is a reviewed repo.
- **The gate guards itself.** The guarded places are fixed in the kit's code, one module for
  the merge command and the repo sync, and no setting changes them. The kit's installed
  scripts (`.agents/skills/opsbot-*/scripts/`) and `skills-lock.json` merge only as exactly a
  published kit release, which the command checks against the kit's repository at the tag the
  lock names; any other change to them is a person's merge, and the sync never pushes one.
  The command's own scope (`merge` in `opsbot.json`) is a person's merge too, and so is
  `mail-send`'s (`streams.gmail.send`: the mailbox, whom it may mail, which kinds go unasked);
  with `merge` comes
  `merge.required_checks`, the checks a pull request must pass by name: a test job the bot
  must not merge without belongs there, where the bot cannot remove it, not in a hook under
  `opsbot.d/merge.d/`, which is the bot's own file. Before it reads
  anything, the command checks that its own installed copy is that release and identical to
  the default branch ([opsbot-github](skills/opsbot-github.md#the-merge-command-opsbot-github-merge)).
  Why: a copy of the guard in each bot's `bin/` drifted, and was missing where it was needed;
  one guard in the kit, checked against what the bot cannot write, changes for every bot with
  one release. The limit: code cannot stop a bot from editing and running its own working
  tree; that stays with the permission rules and the classifier.
- **A bot evolves itself.** Its rule card, `CLAUDE.md`, protocols, routines, specs, plans,
  skills, `opsbot.json` and `opsbot.d/` are its working material: it changes them when the
  operator asks, lands the change itself (a direct commit, or its own PR through the merge
  command) and says in the operator's channel what changed and why
  ([opsbot-core](skills/opsbot-core.md#changing-yourself)). What a change makes the bot do
  is gated by the rule card, as any action is: a routine that would send in the
  organization's name, spend, delete or change access waits for the operator's word for
  that, whatever file it lives in. Why: the operators' rule for the fleet is that "only
  bin/ and .claude/settings.json should require human review, the rest should all be self
  evolving", and then "ok yeah lets guard .github/ too". A person asked to merge every routine and protocol change they had already
  asked for becomes the bottleneck, and the bot learns to refuse its operator. The cost
  accepted: a bot can change its own rules without a reviewer; the change is announced in
  the same cycle, sits in git history, and cannot widen the permission surface.

## The three layers, as Claude Code applies them

1. **Permission rules** (`permissions.allow|ask|deny`): pattern rules, no model, resolved
   first. In auto mode a *narrow* allow (`Bash(bin/merge-own-pr *)`) auto-approves without
   the classifier; broad rules (`Bash(*)`, wildcarded interpreters) are suspended. Rules in
   the bot's committed `.claude/settings.json` apply once the bot user has trusted the
   folder; `autoMode` is never read from the repo.
2. **The classifier**: judges what layer 1 left undecided, with `autoMode.environment`
   (prose: what is inside the boundary) and the bot's CLAUDE.md as context. Configured only
   in the bot user's `~/.claude/settings.json` or managed settings.
3. **Hooks**: `gate check` (PreToolUse) runs before both and holds every tool until the
   cold-start pack is read; it is where the gate word is judged.

## What a bot's repo carries

- `bin/<verb>` scripts, one per routine action, each with: the target hardcoded; argument
  validation; a `--check` or `--dry-run`; a refusal list in its header comment. Merging its own
  pull requests is not one of them: that is the kit's `opsbot-github merge`, allowed by
  `Bash(.agents/skills/opsbot-github/scripts/opsbot-github merge *)` and typed from the
  checkout's root. Every command line the merge command prints for the bot (its usage, its
  next step after a `--dry-run`) is in that repo-relative form, so a bot that copies it lands
  on the rule ([architecture](architecture.md#the-composition)).
- `.claude/settings.json`: `permissions.allow` naming each script and the bot's own AXI
  tools whose scope is already the bot's identity (its Slack token, its mailbox, its
  record); `autoCompactEnabled: true`, so no host default can turn compaction off; never
  `idleCompaction: true` (`start` turns idle compaction off, and `settings validate` refuses it); the
  kit's hooks.
- `CLAUDE.md`, a "Routine operations" section stating what is inside the boundary, for the
  classifier as much as for the bot. It names changing the bot's own routines, rules and
  skills on the operator's request, and merging its own PR through the merge command (by its path), as
  inside: a classifier that reads only "a person merges the rule card" refuses the bot's
  self-merge as undermining oversight.
- The rule card: the bot never widens its own permissions and does not route around a block.

The core ships a starter for the two `.claude`-side pieces, which `opsbot-core init` writes
into a new bot's repo: `templates/claude/settings.json` (the core's command and the chosen
surface's guarded post command in `permissions.allow`; `autoCompactEnabled: true`) and
`templates/claude/routine-operations.md` (the "Routine operations" section, with `TK` where the
operator names the organization, the teams and what never leaves). A person reviews both
before the first commit, as any change to the permission surface.

## What the operator applies once per host

`autoMode.environment` and `autoMode.allow` for the bot user, reviewed before it is written
to `~/.claude/settings.json`. It cannot be committed, by Claude Code's design. Today the
operator writes it by hand.

> Planned, not built: `plans/permissions-render.md`. `opsbot-core permissions render` will
> render the block from `opsbot.json` and the repo (organization, trusted repo, the bot's
> accounts and surfaces, host containment, sensitive data and its audiences), so it is
> reproducible. Open before it is built: `opsbot.json` holds no organization, sensitive data
> or audiences today, so where the render reads them is not yet specified.

## What this does not do

It does not remove the gate word: ENGAGE is judged by the hook and the rule card, not by
the permission rules. It does not let the bot send in the company's name, delete a user, or
merge to a release branch; no script exists for those, so no rule can allow them.
