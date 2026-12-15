# Skill: TK-skill-name

The skill is [`.claude/skills/TK-skill-name/SKILL.md`](../../.claude/skills/TK-skill-name/SKILL.md).
It holds the procedure; this spec holds what stays constant while the skill changes, and never
repeats its steps.

## Place in the system

TK what the workflow is for, what calls it (a request, a routine, another skill), and what it
hands on.

## Scope

- **In:** TK.
- **Out:** TK, and where it lives instead.

## Constraints and gates

TK what must always hold, and which gates the skill must carry (the gates themselves are
written in `SKILL.md`).

## What it must cover

TK the cases the skill must decide. What it leaves undecided it names as not defined.

## How it is written

One `SKILL.md` that tells the workflow end to end; detail one step needs in
`references/<topic>.md`, loaded at that step; every gate in `SKILL.md`. TK anything this
skill adds.

## How it is used and updated

TK who loads it and when. A standing rule about this workflow goes into the skill, never into
memory, a routine definition or this spec. TK what change would also change this spec.

<!--
A spec template from opsbot-core (`templates/specs/skill.md`). Copy it to
`specs/skills/<name>.md`, replace every TK, and delete this comment.
-->
