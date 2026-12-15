---
name: TK-skill-name
description: TK what this workflow does, then when to load it, in the words a request uses ("TK trigger", "TK trigger"). One or two sentences.
---

# TK workflow name

TK one paragraph: what this workflow is for, who it serves, and what done looks like.

**Not in it:** TK what a reader might expect here that belongs elsewhere (name where).

## The workflow

1. TK the first step.
2. TK a step that needs detail: load `references/criteria.md` now and apply it to TK.
3. TK a decision:
   - TK when this holds: TK what to do.
   - TK otherwise: TK what to do.
4. TK the step that closes it: what is recorded, and who is told.

Every reference is loaded at the step that names it, as step 2 does. A reference no step names
is never read: name it at its step or delete it.

## Gates

Every rule that decides whether or when something may be done stays here, never in a
reference.

- TK the action that waits, and the word or person it waits for.
- TK what is never done, whatever is asked.

## Not defined

TK the cases this skill does not decide. For anything not covered here, say "not defined"
rather than guess.

<!--
A skill template from opsbot-core (`templates/skill/`). Copy the folder to
`.claude/skills/<name>/`, set `name` to the folder's name, replace every TK, and delete this
comment. One recurring workflow, one skill: it is the only home of the workflow's steps. Keep it
concise, and let a core workflow with real nuance be as long as it needs. Detail needed only
while a step runs (criteria, formats, checklists) goes in `references/<topic>.md`. What stays
constant about the skill (its place, scope, gates, structure) goes in its spec,
`templates/specs/skill.md`, never its steps.
-->
