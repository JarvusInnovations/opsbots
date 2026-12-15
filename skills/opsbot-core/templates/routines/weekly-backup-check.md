+++
active = true
cadence = "weekly"
hands_to = "the operator"
id = "weekly-backup-check"
owner = "the bot"
title = "Check that last week's backups ran"
+++

# Check that last week's backups ran

Load the `backup-check` skill (`.claude/skills/backup-check/SKILL.md`) and follow it for the
nights since the last run. The procedure, its criteria and its gates are the skill's; this file
says only when it runs and who gets the result. A change to how the check is done goes in the
skill, not here.

Record the run with
`routines done weekly-backup-check --notes "<nights checked, failures, who got them>"`.

<!--
An example routine. Copy it to `routines/<id>.md`, set `id` to the file's name, name the skill
the routine runs (write the skill first from `templates/skill/` if the work has none), and
change the schedule. A routine runs on an interval (`cadence = "daily"`, `"weekly"`,
`"monthly"`, `"quarterly"`, `"yearly"`, or `every = "10d"`) or at a preferred time
(`at = "08:30"` with `days = [1, 2, 3, 4, 5]`, ISO weekdays in the bot's timezone), never both.
It sets no `since`, so it counts from the commit that adds it and is first due one interval
later; add `since = "YYYY-MM-DD"` to start counting from another day. Check it with
`routines validate`, then land it as *Changing yourself* says. Delete this comment.
-->
