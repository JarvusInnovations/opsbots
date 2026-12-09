---
status: done
done: 2026-12-09
depends: [opsbot-google-chat]
specs:
  - specs/skills/opsbot-google.md
pr: 180
---

# Plan: opsbot-google Chat push, a first DM, refused spaces, and reactions

## Scope

Three findings from the first run of the Chat push against a real Workspace account, and one
feature the Slack listener already has:

1. **A first DM never woke the bot.** A person who had never written to the bot opened a DM; the
   new space had no subscription until the next listing (`relist_minutes`, 10), so its first
   message made no event and no wake.
2. **Google refused a space.** A subscription for a DM between the bot's account and a person in
   another Workspace organization was refused with HTTP 403 `PERMISSION_DENIED`, reason
   `TARGET_RESOURCE_ACCESS_DENIED`, while the account is a member and can list and read the space
   with the same token. Named spaces and DMs with apps in the same account subscribed fine.
3. **Reactions**, as `opsbot-slack` gives them: `receipt_emoji` on arrival, `ack_emoji` once the
   check has reported the item.

In: the listener (`monitor.d/32-chat-push`), the health input (`heartbeat.d/16-chat-push`),
settings, `login`, `ensure`, `status`, tests, SKILL.md, README, the spec. Out: any run against a
live Google project, and any change to the core or to `opsbot-slack`.

## Implements

- `specs/skills/opsbot-google.md`: the new `chat_push` settings; the two optional scopes in *The
  credential*; *The Chat listener* (a refusal is polled; new spaces; the floor; reactions); the
  `16-chat-push` contract (quiet ack items, polled spaces, the new-space subscription); the
  `members`, `poll` and `reaction` problem kinds; the `ensure` and `status` rows; two new rules.

## What Google's documentation says (read 2026-12-09)

Sources: [events-chat][ec], [create-subscription][cs], [auth][auth], [overview][ov],
[subscriptions reference][ref], [Events limits][elim], [Chat events overview][chov],
[spaceEvents payloads][spe], [members][mem], [create reactions][cr], [reactions.create][rc],
[Emoji][emo], [messages.list][ml], [Chat limits][lim], [reactivate][react].

**The user-scoped target.**

- `//cloudidentity.googleapis.com/users/<id>`: "The subscription only receives events about the
  user that authorized the subscription"; user authentication only. Its event types are
  `google.workspace.chat.membership.v1.created|updated|deleted` and the space and thread
  read-state updates ([ec], [cs]). `<id>` is the id in the Chat user's resource name
  (`users/<id>`); neither `me` nor an email is shown for this target.
- `membership.v1.created` is "The user becomes a member of a space." Limitation, verbatim: "For
  subscriptions to users, events about new members in direct messages or unnamed group chats …
  only trigger after the first message is posted." That suits the case: a first DM always has a
  message. It also means that message predates any subscription to the space ([ec]).
- "To receive membership events, the user or Chat app must be a direct member of the space"; a
  membership through a Google Group sends nothing ([ec]).
- Scope: `chat.memberships` or `chat.memberships.readonly` for membership events; "Scopes must be
  configured for each event type in the subscription" ([auth]).
- Payload: `MembershipCreatedEventData` is `{"membership": Membership}`; without resource data
  only the resource's name ([spe], [ov]). A membership's name is `spaces/{space}/members/{member}`
  ([mem]), so the space and the member are read from the name. That the name-only payload has
  exactly this shape is an inference, not a documented example.
- TTL: without resource data up to seven days, `ttl` 0 the maximum ([ov], [ref]); the same as the
  per-space subscriptions.
- `//chat.googleapis.com/spaces/-`: "only receives events for the spaces where the user is a
  member"; user auth only. The pages do not say which event types it delivers ([cs]). Still not
  used.
- Developer Preview: none on the user-auth Chat targets in [ec] and [cs]; [chov] labels the row
  for space, user and organization subscription sources as Developer Preview. Unsettled.

**Refused spaces.** No page names `TARGET_RESOURCE_ACCESS_DENIED` or "Permission denied on target
resource". The space target needs the authorizing user to be "a member of the space through their
Google Workspace or Google Account" ([ec]), which the account is. Nothing is said about external
members, DMs between two people, or delay after a space is created (the only delays named are
Pub/Sub's, "a few minutes", [cs]). The closest documented reasons are suspension reasons
(`USER_AUTHORIZATION_FAILURE`: the user lost access to the target) ([react]). So the cause stays
unknown, and the design does not depend on it: any 403 on a create that does not name a scope is
a refusal, polled, and retried.

**Polling.** `GET /v1/spaces/<id>/messages`: `pageSize` default 25, maximum 1000; `orderBy`
`ASC` or `DESC`, default `createTime ASC`; `filter` `createTime > "<RFC 3339>"`; user auth with
`chat.messages.readonly`, which the grant already holds ([ml]). `fields` is not documented on that
page; it is the standard system parameter the lookup already uses.

**Quotas** ([lim]): per project, 3,000 message reads and 3,000 space reads a minute; per space,
15 reads a second; no per-user quota on either. Polling `max_polled` 5 spaces every 20 seconds is
15 reads a minute, 0.5% of a project's budget, shared by every bot on that client. A listing every
2 minutes is one call per page. Workspace Events allows 100 subscription reads and 100 writes a
minute per user ([elim]); a listing ensures only new or unhealthy spaces, and a refused space is
retried hourly, so neither approaches it.

**Reactions** ([cr], [rc], [emo]): `POST https://chat.googleapis.com/v1/{parent=spaces/*/messages/*}/reactions`
with `{"emoji": {"unicode": "😀"}}`. With user auth: "Specify the
`chat.messages.reactions.create`, `chat.messages.reactions`, or `chat.messages` authorization
scope"; the narrowest, `chat.messages.reactions.create`, is asked. The space must be one "where
the authenticated user … is a member"; "Private messages don't support reactions"; a Business or
Enterprise Workspace account is required. Limits: 600 reaction writes a minute per project, 5
creates a second per space ([lim]). A duplicate is not documented; a 409 is treated as done.

## Approach

- **New spaces.** One user-scoped subscription for `membership.v1.created`, kept by the Meet
  subscription's find-create-reactivate-extend code (now shared). On an event naming the
  account, the listener subscribes the space at once and writes a `new-space` line. A floor in
  the listing writes the same line for a DM it had not listed before, so the gap is at most
  `relist_minutes`, now 2.
- **Refused spaces** are kept in state as `polled` and read by a timer beside the pull loop.
- **Acks.** Decision: the listener reacts, and `16-chat-push` hands it the signal. The heartbeat
  prints a `report: false` item keyed as the wake line; the core records that key as seen when
  the check ends, after every input it ran. A fast check runs exactly the inputs the wake file's
  entry names (so the bot's reader), and a full check runs them all, so a seen key means the
  reader ran in that check, whatever the inputs' lexical order. Reacting from inside the
  heartbeat was rejected: it runs before a reader that sorts after `16-`, it would slow the fast
  check the wake exists for, it would have to hold the write grant in a second process, and it
  could not stay call-free under a peek. The listener's wait is the Slack listener's (`log seen`,
  `ack_timeout_minutes`), with the queue kept in the state file.

## Validation

- [x] Settings: the new keys, defaults (`relist_minutes` 2, `new_space_events` on with `"all"`, `poll_seconds` 20, `max_polled` 5, `retry_refused_minutes` 60, reactions off), a named emoji refused; `scopesFor` adds each optional scope only when its setting is on
- [x] A first DM: `ensure` makes the user-scoped subscription (`//cloudidentity.googleapis.com/users/<id>`, the membership event, no resource data); a membership event about the account subscribes the space at once and writes one `new-space` line and a backstop; one about another member writes nothing and names no one
- [x] Without `chat.memberships.readonly`: the `members` problem at once naming the sign-in, the listener still wakes on messages, the health input fails, `status` says `differs` with the `login` command
- [x] The floor: the first listing wakes nothing; a DM new at a later listing wakes once; a named space new at a listing wakes nothing
- [x] A 403 refusal: `ensure` exits 0 and says polled (Google's codes, never its message); the listener polls with `createTime >` and a mask without text; a person's message wakes as `dm-polled` once; the bot's own does not; no error logged for a space that stays refused; `status` row `ok … polled`; the health input passes; a later retry that succeeds turns the poll into a subscription
- [x] Past `max_polled`: `ensure` exits 1 naming the space, the health input fails
- [x] Reactions: the receipt lands on a DM and not on a message not for the bot; `16-chat-push` prints the quiet item (none under a peek); the ack lands only after the key is seen, once; an entry with no reader gets no quiet item and a reason
- [x] A failing reaction never holds the wake; three in a row raise `reaction`; without the scope it is raised at once, no call is made, `status` says `differs` with the `login` command
- [x] `login --source chat` asks for the memberships scope by default, the reaction scope only with a reaction set, and only the three read-only scopes with both off
- [x] The Gmail and Meet suites still pass (the Meet subscription code is now shared); `type-check` and `check` pass

## Notes

The tests are in `tests/google-chat.test.ts`: 24 tests (8 new), against the stand-in Google, which
now also serves `messages.list` with a `createTime` filter, `reactions.create`, a 403 with an
`ErrorInfo` reason, and membership events. The test core answers `log seen` from a file. The
Gmail, Meet and shared Google suites pass unchanged.

## Follow-ups

- **Unverified against Google** (no live call was made): the user-scoped target with a numeric
  id, the name-only membership payload's shape, whether Chat's publisher delivers user events to
  the same topic, `createTime >` with a millisecond time from the host's clock (host-to-Google
  clock skew could hide a message from a poll; the bot's reader still finds it at its check),
  `fields` on `messages.list`, and a duplicate reaction's status.
- Whether the refusal is about external members, DMs between people, or a new space's
  propagation: the polled row and the quiet retry hold either way. If a retry upgrades such a
  space soon after its creation, the journal will show `subscription created` for it.

[ec]: https://developers.google.com/workspace/events/guides/events-chat
[cs]: https://developers.google.com/workspace/events/guides/create-subscription
[auth]: https://developers.google.com/workspace/events/guides/auth
[ov]: https://developers.google.com/workspace/events
[ref]: https://developers.google.com/workspace/events/reference/rest/v1/subscriptions
[elim]: https://developers.google.com/workspace/events/guides/limits
[chov]: https://developers.google.com/workspace/chat/events-overview
[spe]: https://developers.google.com/workspace/chat/api/reference/rest/v1/spaces.spaceEvents
[mem]: https://developers.google.com/workspace/chat/api/reference/rest/v1/spaces.members
[cr]: https://developers.google.com/workspace/chat/create-reactions
[rc]: https://developers.google.com/workspace/chat/api/reference/rest/v1/spaces.messages.reactions/create
[emo]: https://developers.google.com/workspace/chat/api/reference/rest/v1/Emoji
[ml]: https://developers.google.com/workspace/chat/api/reference/rest/v1/spaces.messages/list
[lim]: https://developers.google.com/workspace/chat/limits
[react]: https://developers.google.com/workspace/events/guides/reactivate-subscription
