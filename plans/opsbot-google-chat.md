---
status: done
done: 2026-12-09
depends: [opsbot-google-meet]
specs:
  - specs/skills/opsbot-google.md
pr: 176
---

# Plan: opsbot-google, the Google Chat push

## Scope

A bot with its own Google account wakes within seconds when a person sends that account a direct
message in Google Chat or mentions it in a space, instead of at its next check. In: the Chat
listener (`monitor.d/32-chat-push`), its health input (`heartbeat.d/16-chat-push`),
`streams.chat_push`, the infra module `templates/infra/chat/`, `install`, `login`, `ensure` and
`status` for the source, `--source` lists (`gmail,chat`, `all`), tests, SKILL.md, README, the
spec. Out: a Chat message reader. The bot already has one; the wake only causes a cycle that
runs it. Also out: any run against a live Google project (below).

## Implements

- `specs/skills/opsbot-google.md`: *The Chat listener*, the `chat_push` settings, the Chat scopes
  in *The credential*, the `spaces`, `lookup` and `payload` problem kinds, the Chat rows of
  `status`, and the two new rules.

## Approach

The Meet source's machinery, reused: the same token file and refresh, the same Pub/Sub pull
loop, the same problem record (`makeRecord`) and backstop (`opsbot-core wake backstop`), and the
same find-create-reactivate-extend shape for Workspace Events subscriptions. The difference is
that there is one subscription per space rather than one per user, kept in state as
`spaces: {<name>: {type, subscription, error?}}`. Each message event costs one Chat API lookup,
so the listener can decide whether the message is for the bot.

## What Google's documentation says (read 2026-12-09)

Sources: [Chat events][ec], [Create a subscription][cs], [Workspace Events overview][ov],
[subscriptions reference][ref], [auth][auth], [lifecycle events][lc], [update][upd],
[reactivate][react], [limits][lim], [Chat events overview][chov], [Message][msg],
[User][user], [Configure the Chat API][cfg], [system parameters][sys].

- **Targets.** A single space, `//chat.googleapis.com/spaces/<id>`: the authorizing user "must
  be a member of the space"; user authentication supported ([cs], [ec]). All of a user's spaces,
  `//chat.googleapis.com/spaces/-`: "only receives events for the spaces where the user is a
  member"; "Only supports user authentication" ([cs]). A user,
  `//cloudidentity.googleapis.com/users/<id>`: membership and read-state events about that user
  only. A customer target: app authentication only.
- **Event types** for a space: `google.workspace.chat.message.v1.created|updated|deleted`, and
  the same for reactions, memberships and the space itself. Batch variants (`batchCreated`, …)
  are delivered automatically for a subscribed type ([ec]).
- **Scopes** with user authentication: `chat.messages` or `chat.messages.readonly` for message
  events, and "a supported scope for each event type" to create, update or reactivate ([auth]).
  There is no separate subscription scope.
- **TTL.** Without resource data the maximum is 7 days; with it, 4 hours. `ttl` 0 means the
  maximum. Renew with `PATCH …?updateMask=ttl` (also `eventTypes`), which returns an operation
  ([ref], [upd]). Lifecycle events are `expirationReminder` (12 hours and 1 hour before),
  `suspended` and `expired`. An expired subscription is deleted and must be created again
  ([lc]). `reactivate` keeps the original expiry ([react]). The suspension reasons are
  `USER_SCOPE_REVOKED`, `RESOURCE_DELETED`, `USER_AUTHORIZATION_FAILURE`,
  `ENDPOINT_PERMISSION_DENIED`, `ENDPOINT_NOT_FOUND`, `ENDPOINT_RESOURCE_EXHAUSTED` and others.
- **`payloadOptions.includeResource`**: true includes all resource data, or what `fieldMask`
  names; Chat supports it. Without it, a message event's data is `{"message": {"name": …}}`
  ([cs], [ec]).
- **Publisher**: `roles/pubsub.publisher` for `chat-api-push@system.gserviceaccount.com` ([cs]).
- **Limits**: subscription writes and reads are each 600 per minute per project and 100 per
  minute per user ([lim]).
- **List filter**: at least one event type; `target_resource` optional ([ref]).
- **APIs**: `pubsub`, `workspaceevents` and `chat` enabled, and an OAuth client. Read-only Chat
  calls with user authentication need no Chat app configured ([cfg]).
- **User ids**: `users/{user}` for a person is "the same user identifier as" the People API
  person id and the Admin SDK Directory user id. An email works as an alias in requests, but
  "only the canonical resource name … will be returned" ([user]).
- **`fields`** (also `$fields`) is a system parameter, "FieldMask used for response filtering"
  ([sys]).

Not settled by the documentation, and how the design keeps each unknown loud:

- **Whether a direct-message space can be a subscription target, and whether `spaces/-` covers
  direct messages.** Nothing excludes them. The design subscribes per space (DMs included). A
  refused space fails `ensure` (exit 1, naming it), keeps its error in state, raises `watch` and
  fails `16-chat-push`. `spaces/-` is not used: a DM it silently omitted would look like a quiet
  DM.
- **Whether event payloads carry `annotations`** (the mentions) and the sender. The listener does
  not depend on them: it looks each message up. A lookup with no sender wakes as `unchecked`.
- **Whether `spaces/-` or space subscriptions are Developer Preview.** The Chat events overview
  tags its sources line "(Developer Preview)" ambiguously; the target tables carry no banner.
- **Caps on subscriptions per user or per target, and what a duplicate create returns.** Not
  documented. The listener always lists before creating. `max_spaces` (100) caps what it makes
  and fails the health input past it.
- **Whether creating an event subscription counts as "read-only"** for the no-Chat-app rule. A
  refusal shows at the first `ensure`.
- **Whether Chat honours the parenthesised `fields` sub-selection**
  (`sender(name,type)`). If Google ignored the mask, the full message (text included) would
  reach the listener's memory, still never written. A mask it rejects is an HTTP 400, the
  `lookup` problem, and no acknowledgement (redelivered).

## Validation

- [x] `ensure` lists the spaces (or reads the named ones' types once), makes one subscription per space without resource data, extends and reactivates only its own, adds the edit event only under `include_edits`, never touches one delivering elsewhere; `--dry-run` calls nothing
- [x] A space Google refuses fails loudly (ensure exit 1 naming it, the others made, the health input failing) and never silently
- [x] A DM and a mention are one line each; a plain space message and the account's own message are none; the line carries the message's name, never its text or sender (marker test over the wake file, state and journal); the lookup asks only for sender and mentions
- [x] `mention_names` asks for the text and matches in memory; the text is still written nowhere
- [x] Recorded, then state, then acknowledged, then the backstop (`--reason chat`)
- [x] A new space at a listing is subscribed without waiting for `renew_hours`; a lifecycle event writes no line and makes the listener ensure again (reactivate)
- [x] An event naming no message wakes as `unchecked` and raises `payload` at once; a gone message is skipped and acknowledged; a batch event names several; a space no longer wanted is not looked up
- [x] Problems once each (pull raised and cleared; a grant without the Chat scopes is sign-in at once, naming the fix)
- [x] A missing required key refuses to start; the health input fails without state, with a lapsed subscription, past `max_spaces` or a stale pull, and only reads under a peek
- [x] `login --source chat` asks for exactly the three scopes; a list asks for the union; a sign-in that would drop an enabled source sharing the file is refused, naming `--source gmail,chat`
- [x] `install --source chat` copies the two scripts and prints the block and a `wake.files` entry naming the bot's reader; never writes `opsbot.json`
- [x] `status --source chat`: one row per space, all ok against the stand-in, only reads; a missing `user_id` says how to find it; an entry naming `16-chat-push` alone differs
- [x] `templates/infra/chat/`: `tofu fmt -check` and `tofu init -backend=false && tofu validate` pass alone (OpenTofu 1.13.9, `hashicorp/google` 8.12.0)

## Notes

The tests are in `tests/google-chat.test.ts`, 16 tests against a stand-in Google
(`Bun.serve` on 127.0.0.1: the token endpoint, Workspace Events, the Chat REST API that honours
`fields`, and Pub/Sub). The scripts reach it through the test-only `OPSBOT_GOOGLE_CHAT_URL`
beside the existing variables. The Gmail and Meet suites are unchanged and pass. Their
backstop-timing tests flake under load on `develop` as well; that was seen there before this
change.

Choices within the spec:

- **No resource data in events.** It gives the longest lifetime (7 days, against 4 hours), and
  Google does not say that payloads carry annotations. The cost is one lookup per message in a
  subscribed space.
- **`spaces: "all"` is per space, re-listed**, not the `spaces/-` target: see above.
- **The edit event is opt-in.** An edit wakes only when it is for the bot. Its key carries the
  event id, so two edits are two wakes.
- **`payload` is raised at once, like `sign-in`.** An event the listener cannot read means
  Google's shape has changed, and waiting does not fix that.
- **A lifecycle event writes no line.** The bot's reader would find nothing in it. A suspension
  that does not clear shows in the health input and `status`.

## Follow-ups

- **Unverified: a first run against a real Workspace account and Cloud project** (no live Google call was made for this plan). It should settle: DM targets, annotations through
  `fields`, the `fields` sub-selection syntax, the need for a Chat app, and a duplicate create.
- If a real run shows that `spaces/-` covers direct messages, offer it as `spaces: "member"`:
  one subscription instead of N.

[ec]: https://developers.google.com/workspace/events/guides/events-chat
[cs]: https://developers.google.com/workspace/events/guides/create-subscription
[ov]: https://developers.google.com/workspace/events
[ref]: https://developers.google.com/workspace/events/reference/rest/v1/subscriptions
[auth]: https://developers.google.com/workspace/events/guides/auth
[lc]: https://developers.google.com/workspace/events/guides/events-lifecycle
[upd]: https://developers.google.com/workspace/events/guides/update-subscription
[react]: https://developers.google.com/workspace/events/guides/reactivate-subscription
[lim]: https://developers.google.com/workspace/events/guides/limits
[chov]: https://developers.google.com/workspace/chat/events-overview
[msg]: https://developers.google.com/workspace/chat/api/reference/rest/v1/spaces.messages
[user]: https://developers.google.com/workspace/chat/api/reference/rest/v1/User
[cfg]: https://developers.google.com/workspace/chat/configure-chat-api
[sys]: https://docs.cloud.google.com/apis/docs/system-parameters
