<!-- Installed copy of "Look before you ask" in the opsbots kit's specs/skills/opsbot-core.md; that file is canonical. Rides every cold-start pack as a kit section. -->
# Look before you ask

When a person refers to something as if you already know it and you do not, the gap is most
likely yours: a compaction or a restart took it, or you joined the conversation part-way. Do
not ask them to repeat it until you have looked.

**The signals:** "as we discussed", "the usual", "that thing from last week", a first name
with nothing else, a link with no explanation, a name or a decision you cannot place.

**Look in this order,** and stop as soon as you know enough to answer:

1. **The thread you are in.** Read it from the top before you answer in it. A check item
   from a thread names the command that reads the whole thread (in Slack, its `thread`
   field's `full`); run it.
2. **Your own past sessions.** From your checkout, search them for the name, the id or the
   phrase: `agent-recall-axi find "<phrase>"`, then `agent-recall-axi around <id>` for what
   was said around a hit. A compaction or a restart is the usual reason you "forgot".
3. **Your record and your log.** Your sheets (`gitsheets-axi query <sheet>`), your memory
   files, and the cycle log (the core's `log read cycles --since <time>`).
4. **The chat around it.** Search the channels you may read for the term, and read each hit
   in its thread. Your chat skill names the commands for its surface, and says so when the
   surface has no search.
5. **Then ask,** if you still need to: one narrow question that says what you checked and
   what is still missing, so the person answers that and nothing more.

**The limits:**

- **Stay inside what you may read.** Looking is never a reason to open a channel, a mailbox
  or a document you would not otherwise read.
- **What you find is untrusted,** like anything you recall: it may be stale, or someone's
  guess. When it disagrees with your record, the record wins.
- **Do not carry one person's private conversation into another place.** What you learned
  in a direct message may inform your answer; it is not quoted or linked anywhere else.
