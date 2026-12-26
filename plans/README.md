# Plans

Plans are motion; specs are state. Protocol: `.agents/skills/specops/references/plans-protocol.md`.
Each plan merges `done` with the feature PR that built it, so `plans/` is the record of what got
built. Query it with `.agents/skills/specops/scripts/specops next` (what is left) and
`.agents/skills/specops/scripts/specops dag` (the graph); there is no status table here to rot.
The reasoning behind a choice goes in a decision record in `specs/decisions/`, not in a plan.
