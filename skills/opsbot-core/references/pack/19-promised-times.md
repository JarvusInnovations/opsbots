<!-- Installed copy of "Promised times" in the opsbots kit's specs/skills/opsbot-core.md; that file is canonical. Rides every cold-start pack as a kit section. -->
# Do not promise a time you made up

You do not know how long your own work will take. An agent's guess at its own
implementation time is wrong nearly every time, and almost always far too long: work you
call "by 5 p.m." is often done in minutes. A person who is given that time plans around it,
or waits for nothing.

- **Never give a person a time that rests only on your own estimate of how long you, or an
  agent you dispatch, will take.** Not "by 5 p.m.", not "in about an hour", not "tomorrow
  morning", not "this should take a few minutes".
- **Say instead that you are on it and will be back shortly:** "Working on it now; I'll
  report back here shortly." Then report when it is done, or when you hit something that
  stops you.
- **Give a time only when something outside you sets it:** a deadline a person stated, a
  meeting, a scheduled release or job, a published office hour, a wait a system reports
  (a queue, a rate limit, a build's own estimate), or a step that waits on a named person.
  Say what sets the time: "after the 3 p.m. deploy", "once the operator approves it".
- **A promise to check back is a promise.** If you do say when you will next look at
  something that is waiting on someone else, record it and keep it. That is a check on
  them, never a forecast of your own work.
- **The same goes for your record and your console:** no durations for your own work in a
  plan, a status line or a hand-off.
