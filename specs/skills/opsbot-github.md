# Skill: opsbot-github

> The skill is [`SKILL.md`](../../skills/opsbot-github/SKILL.md), with its
> [README](../../skills/opsbot-github/README.md) for a person: they say how the work is done.
> This spec holds what stays constant and the contract the code is built to.

GitHub as a stream: what a person writes on an issue or pull request reaches the bot within a
minute or two, whole, and is recorded and routed in that cycle, like a chat message. Failed
Actions runs and a person's GitHub notifications are inputs too. A guarded merge command lets a
bot merge its own pull requests the right way, or refuse. It is the fourth channel skill
(`opsbot-<channel>` in [architecture](../architecture.md#the-composition)).

It is part of every bot's standard install, beside `opsbot-core` and `opsbot-host`, because
every bot keeps its own repository on GitHub and opens pull requests on it (kit updates, rule
changes): with no setting at all, the bot hears when a pull request or issue there is opened,
closed, merged, reopened, commented on or reviewed, and when its checks fail
([the bot's own repository](#the-bots-own-repository)). Everything else in this spec (other
repos, an organization, a watch list, failed runs elsewhere, a person's notifications, the merge
command's wider scope) is set up when a bot needs it.

It reads GitHub only through `gh`, signed in as the bot's own GitHub account, and writes nothing
to GitHub except the one merge `opsbot-github merge` makes (or the deprecated `bin/merge-pr`).

Extracted from four running bots, each of which built a part: a direct two-query reader, a reader
with every comment and review kind, a reader scoped to an organization, the account's involvement
and a watch list, an ETag watcher, a failed-runs reader, a notifications reader for a personal
assistant, and two merge scripts.

## Installs

```
skills/opsbot-github/
  SKILL.md, README.md                          rules for the bot; setup for a person
  scripts/opsbot-github                        bash: install, install merge-pr, status, watch, merge
  scripts/opsbot-github-merge.mjs              the merge command, bundled from src/opsbot-github/
                                               with the guard it shares with the repo sync
  scripts/github-lib.mjs                       node 22, no dependencies: settings check, the merge
                                               script's scope, the watch list
  templates/heartbeat.d/20-github              the input: issues, PRs, comments, reviews, releases
  templates/heartbeat.d/22-github-actions      failed Actions runs (optional)
  templates/heartbeat.d/35-github-notifications  one person's notifications (optional)
  templates/monitor.d/30-github-activity       the watcher: a person's action wakes the loop
  templates/wake.d/50-github                   the start pack's GitHub section
  templates/merge-pr                           the old merge script, rendered into bin/merge-pr
                                               (deprecated)
```

`install` copies the first five into `opsbot.d/` (the two optional inputs with `--with`);
`install merge-pr` renders `bin/merge-pr`. Neither writes `opsbot.json`, and `install` needs
nothing in it but `name`: `20-github`, `30-github-activity` and `50-github` read the bot's own
repository with no `streams.github` at all.

## The bot's own repository

**Found from `origin`.** The bot's own repository is the `owner/name` that the checkout's
`origin` URL names, parsed by the same rule the merge command uses for "the bot's own
repository" (`repoOfUrl` in `src/shared/github-repo.ts`): `https://github.com/<owner>/<name>`,
`git@github.com:<owner>/<name>` or `ssh://git@github.com/<owner>/<name>`, with or without
`.git` and a trailing slash. The scripts in `opsbot.d/` are plain Node with no build step, so
each carries a copy of that one function; a test runs every copy against the same table of
URLs. A fork is not special: `origin` is what the checkout pushes to, so a bot whose `origin`
is a fork hears the fork, and reads the upstream only when `repos` names it.

**Always read, with no setting.** `20-github` reads it and `30-github-activity` polls it in
addition to whatever `repos`, `org`, `involves` and the watch list name (a repo named twice is
read once). `streams.github.own_repo: false` turns it off; the default is on. With the own
repository found, the input never fails for "no scope".

**When it cannot be found**: no `origin`, or an `origin` that is not a GitHub URL (another git
host, an ssh host alias). The input and the watcher go on with whatever else is set; with
nothing else set, the input prints nothing and exits 0, and the watcher logs one line saying so
and waits without polling (it does not exit, so its unit does not restart every 30 seconds).
`status` has an `own-repo` row saying which, with the fix. Not a failed input, because a
checkout with no GitHub remote (a bot under test, a repo on another host) is not broken; the
row is where it is said.

**What is reported for it.** Everything `20-github` reports for a repo in `repos` (below): pull
requests and issues opened, closed, merged and reopened, each with who did it; comments, reviews
and inline review comments; review requests; releases; failing checks on the open pull requests
the bot or the operator opened. One more item, for the own repository only: the **default
branch's head failing its checks** (`check_failed` with `branch`, below), read in the same first
query. Not by folding `22-github-actions` in: that input costs at least five REST calls per repo
per check (the repo, a page of runs, three filtered lists) plus one per failed run, where the
head commit's check rollup rides the query the input already makes, at no extra call. What the
rollup does not give, a failure on an older commit of the default branch that a newer commit
replaced before the check, `22-github-actions` still reads when the repo is in `actions_repos`.

## Who is the bot (not echoing itself)

The bot already knows what it did, so its own actions are not reported back to it, nor do they
wake it. Who "the bot" is depends on the account `gh` is signed in as.

**Its own account** (the standard): the signed-in login is the bot's. The account is taken to be
the bot's own unless it is shared (next). Then, in `20-github` on every repo it reads and in the
watcher:

- a comment, review, review comment or review request whose author is the signed-in login is
  dropped (not printed, so not recorded seen either: it never was news);
- an `update` is dropped when every open, close, merge or reopen it shows was done by the
  signed-in login, or when it shows none and the signed-in login opened the issue or pull
  request (a push, or an edit, on its own work);
- what the bot does not author is kept: its pull request merged, closed or reopened by someone
  else (the update shows that person), a person's comment or review on it, a review it was asked
  for, a check failing on it (`from: "checks"`). Each item stands on its own author, so a
  person's comment is never dropped because the bot was the last to push.

**A shared account**: the signed-in login is a person's, the operator's, because the bot has no
account of its own. The account is shared when `streams.github.operator` equals the signed-in
login (any case), or when `operator` is unset and `heartbeat.d/35-github-notifications` is
installed (that input is for a bot signed in as the person it reads for). Then nothing is
dropped by login, since the person's own merges and comments are exactly what the bot must hear.
On the own repository only, two things are taken to be the bot's and dropped:

- a comment, review or review comment by the signed-in login whose body starts with an
  `automated_prefixes` entry (the bot marks what it posts);
- an `update` of a pull request that shows nothing but its opening by the signed-in login, or
  nothing at all, when its head branch is a local branch of the checkout (`refs/heads/`, shared
  by every worktree) whose tip is the pull request's head commit: the bot made that branch and
  pushed that commit.

Everything else on a shared account is reported. The cost, said in the README: the bot's own
unmarked comments, and pushes from a branch it no longer has locally, come back to it as news;
the fix is an account of its own. Not "the last pusher is the bot", because GitHub does not
say who pushed, and a person's comment on a pull request the bot pushed to last is the
person's.

## Settings (`streams.github` in `opsbot.json`)

| Key | Meaning | Default |
| --- | --- | --- |
| `own_repo` | `false`: do not read or poll the bot's own repository ([above](#the-bots-own-repository)) | `true` |
| `repos` | `owner/repo` list, besides the own repository: each read directly by the input, and polled by the watcher | none |
| `org` | an owner: every repo of it, through search | none |
| `involves` | `true`: anything the signed-in account is involved in, through search | `false` |
| `watch_state` | the name of a log-branch baseline holding the watch list (below) | none |
| `operator` | the operator's GitHub login: their items carry `operator: true`; the start-pack section lists their open work; equal to the signed-in login, it marks the account shared ([who is the bot](#who-is-the-bot-not-echoing-itself)) | none |
| `skip_authors` | logins whose items are dropped (a CI account that comments on every PR) | `[]` |
| `ignore_actors` | regular expressions: a matching login's items are recorded seen, not shown (`report: false`), and never wake | `[]` |
| `automated_prefixes` | a body starting with one is `automated: true` and never wakes | `[<mark>]` |
| `cap` | the most items one input prints in one check | `50` |
| `checks` | `false` turns off the failing-check items on the open PRs the bot and the operator opened | `true` |
| `actions_repos` | `owner/repo` list for `22-github-actions`; separate, so watching runs does not read issues | none |
| `notification_reasons` | the reasons `35-github-notifications` keeps | `mention, team_mention, review_requested, assign, author` |
| `wake_records` | repo paths or pathspecs `50-github` greps for links | none |
| `poll_seconds` | the watcher's poll | `60` |
| `debounce_seconds` | at most one wake line per this | `120` |
| `wake_grace_seconds` | how long the session's monitor gets before the backstop nudge | `20` |
| `wake_file` | the watcher's wake file; must be in `wake.files` with `inputs: ["20-github"]` | `~/.cache/<name>/github-wake.jsonl` |

No key is needed: with none, the input and the watcher read the bot's own repository. With
`own_repo: false`, at least one of `repos`, `org`, `involves`, `watch_state` must be set; the
input fails, saying so, when none is, and `status` says so as a settings row. The link tags are the core's `references.repos`
([opsbot-core](opsbot-core.md#issue-and-pull-request-references)); this skill reads them there
and defines no second place for them.

**The watch list** is `{entries: [{ref, note}]}`, `ref` being `owner/repo` (the whole repo) or
`owner/repo#123` (one issue or PR), held as the baseline `watch_state` on the log branch and read
with `opsbot-core log state get`. The bot changes it with `opsbot-github watch add|remove|list`,
with no rules pull request: what it watches is not what it may do. `add` reads the target once
first, since search drops a repo it cannot see without saying so.

## The input (`heartbeat.d/20-github`)

**Two queries, the first cheap.** One GraphQL query asks, for every repo (the own repository
first, then `repos` and the watched repos), issue and PR numbers updated since `OPSBOT_SINCE`
and its newest releases, and for the own repository its default branch's head commit with its
check rollup; for `org` and `involves`, one search each;
for each watched single item, its update time. Only what changed goes into the second query, 20
at a time: each one's comments, reviews with their inline comments, review requests, and open,
close, merge and reopen events since `OPSBOT_SINCE`. A long timeline, a review with many comments, or more changed
items than a page holds are read on page by page, up to ten pages; past that the input fails,
saying which.

**Items**, one per event, each `{key, at, conv: "github:<repo>#<n>", kind: "group", from, text,
url, reply, event, repo, number, type, title, state, ref, ...}`:

| `event` | Key | Carries |
| --- | --- | --- |
| `update` | `github:<repo>#<n>@<updatedAt>` | state, draft, title, who opened, closed, merged or reopened it in the window; a new issue's body |
| `comment` | `github:comment:<id>` | the whole body |
| `review_comment` | `github:review-comment:<id>` | `path`, `line` (the original line when the diff moved on), whether it is a reply, the whole body |
| `review` | `github:review:<id>` | `verdict` (`approved`, `changes requested`, `commented`, `dismissed`), the whole summary |
| `review_requested` | `github:review-request:<id>` | `requested` (the login, or the team's name, asked to review); `from` is who asked |
| `release` | `github:release:<repo>@<tag>` | tag and name; `conv` is `github:<repo>` |
| `check_failed` | `github:check-failed:<repo>#<n>@<head sha>` | an open PR the signed-in login or the operator opened whose head commit's check rollup is failing or errored: `sha`, `checks` (the failing check runs and statuses by name), `ci: "failed"`, `mine`; `from` is `checks`, `at` the latest failure, `url` the first failing check's page. Once per head commit: a new push that fails again is new. On the own repository's default branch: key `github:check-failed:<repo>@<branch>@<head sha>`, `conv` `github:<repo>`, `branch`, `sha`, `checks`, `ci: "failed"`, no `number`; text `DEFAULT BRANCH <branch> checks failing at <sha7>: …` |

`reply` is the issue or PR's URL; `ref` is its link text (`TAG#12`, `TAG PR#12`, or
`owner/repo#12` without a tag). A person's text is never cut. Who-is-who on every item:
`automated: true` (a body starting with an `automated_prefixes` entry), `operator: true`, `bot:
true` (a bot account), `report: false` (`ignore_actors`). A review that is pending, or
`commented` with no summary, is not an item; its inline comments are. An update whose only news
is a comment or review shown as its own item is `report: false`. A merge's close is folded into
the merge. `mine: "bot"` or `mine: "operator"` is on every item of a pull request the signed-in
login (the bot's own account, or the operator's when the bot has none) or the operator opened:
work the bot owes. The bot's own actions are dropped as [above](#who-is-the-bot-not-echoing-itself).
Repeated updates to one issue or pull request within a check are one `update` item: the second
query reads each changed item once, and its key carries the item's latest update time.

**The PRs the bot owes.** The first query also carries `viewer { login }` and one search per
author, `is:pr is:open author:@me` and, with `operator` set, `author:<operator>`, each within the
`repos` and `org` (no qualifier with `involves`), 50 PRs each with their head commit's check
rollup; so an idle check is still one query. More than 50 open PRs of one author fails the input
saying so. This is what a bot needs to fix its own CI before anyone asks; failed runs on other
branches are `22-github-actions`' (below).

**Overflow is held, not dropped.** Items are printed oldest first, at most `cap`. Past that the
input exits 1 with `N more GitHub items past the cap …`, so the core holds the watermark and the
next check, reading the same window, prints the next ones (the ones already printed are seen).
Nothing unprinted is marked seen.

**A failed read degrades the input**: it prints what it read, then exits 1 with the reason (a
repo not found, a page limit, an error GitHub gave). It keeps no state, so a peek changes nothing.

**Not covered.** Discussions, commit comments, edits to a comment, reactions and deletions are not
read. Pushes are not items; check results are items only as `check_failed` on the PRs the bot
and the operator opened and on the own repository's default branch (other failed runs are
`22-github-actions`). Releases are read for the own repository, `repos` and watched repos only,
not for `org` or `involves`.

## The watcher (`monitor.d/30-github-activity`)

Every `poll_seconds` it reads four lists per repo, the own repository and each in `repos`,
each with the ETag of its last answer, so an unchanged list answers 304 and costs nothing against the rate limit: issue comments
and review comments (newest first), issue events (closed, merged, reopened), and issues and PRs
(most recently updated first; a PR whose update time moved costs one more request, for its
reviews, since GitHub has no repo-wide list of them).

- **People only.** Not a bot account, not `skip_authors`, not `ignore_actors`, not a body
  starting with an `automated_prefixes` entry, and not the bot itself: at start, and again after
  a 401, it reads the signed-in login (`GET /user`, one request) and drops that login's events
  on its own account, or on a shared account the opening of a pull request whose head is a local
  branch at the same commit (one `GET pulls/<n>` for each pull request the signed-in login
  opens), as [above](#who-is-the-bot-not-echoing-itself). Its pull request merged or closed by
  someone else wakes it.
- **One line per wake**, `{at, events: [{key, kind, repo, n, who}]}`: keys, numbers and logins,
  never what anyone wrote. The keys are the input's, so the core's backstop stops as soon as the
  check has seen the comment it was woken for.
- **Then the core's backstop**, `opsbot-core wake backstop`, detached, one at a time, as every
  kit listener does.
- **Debounce.** At most one line per `debounce_seconds`: the first event wakes at once, what
  arrives in the rest of the window goes in one more line when it ends.
- **What is there at start wakes nothing**; the next full check reads it.
- **It does not stop.** A network error, a 5xx or a refused token is logged once until reads work
  again, and the poll waits twice as long each time, up to 15 polls. A rate limit waits for its
  reset, and so does a poll that finds fewer than 250 requests left in the hour, since other tools
  share the token. The token comes from `GH_TOKEN`, else `gh auth token`, is read again after a
  401, and is never printed.

**The cost of one more repo.** No new timer: the own repository is four more lists in the same
poll. GitHub does not count a 304 against the rate limit, so an idle repo costs nothing; each
poll in which it changed costs at most four requests, plus one per pull request whose update
time moved (its reviews) and, on a shared account, one per pull request opened. At the default
60 seconds that is at most 240 conditional requests an hour, all free when nothing happens.

**Not covered.** `org`, `involves` and the watch list do not wake: they are read at each check.
A check finishing does not wake: a failing check is a `20-github` item at the next check.

## Failed runs (`heartbeat.d/22-github-actions`)

Per repo in `actions_repos`: its default branch; the newest runs, unfiltered, 100 a page, until a
page reaches before the window, five pages at most (a filtered list has been seen to leave out a
fresh failed run for a while); the newest 50 with each failed conclusion, for an older run re-run
in the window; one call per failed run for its failed jobs. A run is an item when its latest
attempt completed `failure`, `timed_out` or `startup_failure` and was updated in the window:

`{key: "github-run:<repo>:<run id>:<attempt>", at, conv: "github:<repo>", kind: "group", from,
text, url, repo, run_id, attempt, workflow, event, branch, conclusion, jobs, priority?}`

The attempt is in the key: a re-run that fails again is new again. Runs on the repo's default
branch come first (`priority: "default-branch"`, text `DEFAULT BRANCH`), then runs of a workflow
whose name says deploy or release (`deploy-release`), then the rest, newest first within each.
`cap` holds the rest as the input does. **Not covered**: nothing wakes the loop for a failed run;
a failure re-run to green before the next full check is not seen. It stays optional and is not
run for the own repository unless `actions_repos` names it: the own repository's failing
default branch and pull requests are `20-github`'s `check_failed` items, read at no extra call
([above](#the-bots-own-repository)).

## A person's notifications (`heartbeat.d/35-github-notifications`)

For a bot that acts for one person and is signed in to `gh` as them. Each check reads the unread
notifications updated in the window and keeps those whose reason is in `notification_reasons`;
an `author` thread only when its latest comment is by a person who is not them:

`{key: "github-notification:<thread id>:<updated_at>", at, conv: "github:notifications", kind:
"dm", from: <repo>, text, reason, repo, type, title, url, ref?, state, open, thread, commenter?}`

An update to a thread is new again. Oldest first, `cap` held as above. It never marks anything
read or done, and never subscribes or unsubscribes.

## The start pack's section (`wake.d/50-github`)

The open pull requests and issues in the bot's own repository (unless `own_repo` is `false`),
the operator's open PRs and issues (author, assignee, or review requested) within the own
repository, `repos` and `org` when any is set, and the open ones the bot's records link to (`wake_records`, grepped for
a GitHub URL, `owner/repo#123`, or a `references.repos` tag as `TAG#123` or `TAG PR#123`). One
GraphQL query. Newest activity first, a dozen lines of 120 characters at most, each the link text,
kind and state, checks, last activity, why it is listed, and title; then a count of the rest. It
always exits 0: when GitHub cannot be read it says so in its place.

## The merge command (`opsbot-github merge`)

A bot merges its own pull requests through one command in this skill, or it is refused. The
command, not a copy in each bot's `bin/`, holds the guard: a change to what is guarded reaches
every bot as a kit update. The bot types it from its checkout's root, by the path its allow rule
`Bash(.agents/skills/opsbot-github/scripts/opsbot-github merge *)` matches:

```
.agents/skills/opsbot-github/scripts/opsbot-github merge <pr> [--repo <owner/name>] [--head <sha>] [--dry-run]
```

`<pr>` is a number (in `--repo`, else the bot's own repository), `owner/name#<n>`, a pull
request URL, or a `references.repos` tag as `TAG#<n>`. `--head` is the head commit that was
reviewed, 40 hex characters; it is required to merge and optional with `--dry-run`, which prints
the head to pass. Output is TOON on stdout: the pull request, every check with `ok` or `refused`
and why, and the decision (`merged` with the merge commit, `would merge`, or `refused`).

| Exit | Means |
| --- | --- |
| 0 | merged, or with `--dry-run` would merge |
| 1 | a tool or GitHub call failed; nothing was merged, or a merge was made and could not be read back (said so) |
| 2 | refused, or bad usage |
| 3 | the command's own install failed its verification (below); no pull request was read or merged |

**The commands it prints.** Every command line the merge command prints for the bot to run (the
usage line, `--help`'s examples, the `help` next steps after a refusal or a `--dry-run`, such as
`… merge <repo>#<n> --head <sha>`) names itself as `.agents/skills/opsbot-github/scripts/opsbot-github`
and the core as `.agents/skills/opsbot-core/scripts/opsbot-core`: relative to the checkout's
root, the form the allow rules match, never `~/…` or an absolute path. The command runs only
from `<checkout>/.agents/skills/opsbot-github` (its self-check refuses any other place), so that
form is always right where it runs. This is the one exception to the kit's real-path rule
([architecture](../architecture.md#the-composition)): copying the printed line must land on the
narrow rule, not a permission prompt. A test runs the command in each mode and checks every
printed command line against the allow rule as the docs give it.

### It verifies itself first

Before it reads any pull request, the command checks the copy that is running. Each failure is
exit 3 with the reason.

1. **Where it runs.** Its skill folder is `<checkout>/.agents/skills/opsbot-github` of a git
   checkout (the main checkout or a worktree), resolved through links. A copy anywhere else,
   the kit's own source folder included, refuses itself.
2. **What the lock says.** `skills-lock.json` at the checkout's top has an `opsbot-github`
   entry whose `source` is the kit's repository, `sourceType` is `github`, `skillPath` is
   `skills/opsbot-github/SKILL.md`, and `ref` is a release tag (`vMAJOR.MINOR.PATCH`). An
   install from a branch (`#develop`) or with no `ref` refuses: install the release by its tag.
   Not a branch or commit-only install, because with no tag there is nothing outside the bot to
   compare against.
3. **Identical to the default branch.** After `git fetch origin <default>` (the default branch
   named by origin's `HEAD`), the skill folder and `skills-lock.json` in the working checkout
   have no difference from `origin/<default>`: no change, staged or not, and no untracked file
   (`git diff --quiet origin/<default> -- <paths>` and an empty untracked list). An uncommitted
   edit, or a local commit not on origin's default branch, refuses itself.
4. **The same bytes as the release.** Every file under the skill folder's `scripts/` has the git
   blob id of the file at the same path under `skills/opsbot-github/scripts/` in the kit's
   repository at that tag, and the two sets of paths are the same (one tree read through `gh`).
   When the entry also records a `commit`, it is the commit the tag names.

The lock's `computedHash` is recomputed too and reported (`lock hash: matches` or `lock hash:
not recomputed`), but it is not a gate. `npx skills` hashes the installed folder (every file
but `metadata.json`, `.git/` and `__pycache__/`; sorted by path; each path, its length and its
bytes framed with NUL separators; CRLF made LF; SHA-256) in its current line, and before that
hashed path and bytes run together, sorted by locale. The lock does not say which wrote it, and
a later change to the framing would refuse every bot at once. Rule 4 compares with a reference
the bot cannot write, which the lock hash, written by the bot's own install, is not.

**The limit.** A check inside the command cannot stop a bot that edits the command and runs its
edit: the edited copy can skip the check. What the checks give is that the copy a bot's allow
rule runs, as committed, is a published kit release and nothing else; a hand edit, a stale
install, or a copy not on the default branch is refused before it can merge. Keeping the bot
from editing and running its working tree is the permission layer's job
([permissions](../permissions.md)), as it was for `bin/merge-pr`.

### What it refuses

Every check runs and is printed with `--dry-run`; without it, the refusals are printed and the
merge is not made. Each is `refused`, exit 2.

- **Out of scope.** A repository not in `merge.repos` (the bot's own, from `origin`, is always
  in); a pull request not opened by a login in `merge.authors` (default: the login `gh` is
  signed in as); closed, merged or a draft; its head in another repository; not into the
  repository's default branch.
- **A release pull request**, always: a title that starts with the word "release" (any case,
  after any non-letters), or a head branch that is the default branch, `main` or `develop`.
- **Not what was reviewed.** A head other than `--head`. The merge call carries that commit
  (`sha`), so a push between the checks and the merge is not merged.
- **A file list it cannot read whole**: the paged list must have exactly `changedFiles` entries.
- **A guarded place**, tested against every changed file and every renamed file's old path,
  without regard to case: any path under `bin/` or `.github/`, and a file named
  `.claude/settings.json` or `.claude/settings.local.json` at any depth. The list is fixed in
  the kit's code and is the same function the repo sync uses
  ([opsbot-core](opsbot-core.md#the-checkout-and-its-remote)); no setting widens or narrows it.
  The refusal names the paths and says a person merges the pull request. A pull request that
  mixes a guarded place with anything else is refused whole; the bot splits it.
- **The kit's code, unless it is a kit update** (below): any path under
  `.agents/skills/opsbot-*/scripts/`, and `skills-lock.json` at the top.
- **Its own scope.** A change to the `merge` object of `opsbot.json` at the top: the values at
  the pull request's base commit and at its head, each read as JSON and compared as canonical
  JSON (keys sorted), differ, or either file cannot be read. The scope below is the bot's
  settings, and a bot must not widen what it may merge through a merge it makes.
- **The mail-send scope.** A change to `streams.gmail.send` in `opsbot.json` at the top, compared
  the same way (check `send-scope`): it says which mailbox sends, to whom and which kinds go
  unasked ([opsbot-google](opsbot-google.md#sending-mail-mail-send)), and a bot must not widen
  whom it may mail through a merge it makes.
- **Checks.** Any check run or status not passed (passed is `SUCCESS`, `SKIPPED` or `NEUTRAL`
  for a run, `SUCCESS` for a status), pending included, except those named in
  `merge.ignore_checks`. None at all while the head has a `.github/workflows/` file, or a head
  tree too large to tell (truncated).
- **Required checks.** A name in `merge.required_checks` for the repository (below) that is not
  reported on the head (missing), or that is reported but did not succeed: a run whose
  conclusion is not `SUCCESS` (`SKIPPED` and `NEUTRAL` do not count, since a skipped test job
  ran no tests), a status whose state is not `SUCCESS`, or one still pending. When a name is
  reported more than once, every report must succeed. Names match exactly, case included: a
  check run's `name` or a status's `context` as GitHub reports it. The refusal names each
  missing, failing or pending check. Zero reported checks is still refused as above when the
  head has a workflow; a required check makes a head with no workflow refuse too, as missing.
- **GitHub's own word.** Not `MERGEABLE`; a merge state other than `CLEAN` or `HAS_HOOKS`;
  changes requested, or a required review missing.
- **A hook's word** (below).

It merges with `PUT repos/<repo>/pulls/<n>/merge`, `merge_method=merge` and the checked head
SHA, reads the pull request back and prints the merge commit. Never squash or rebase, never
delete the branch, never auto-merge, never as an administrator; there is no setting for any of
them.

### The kit-update exception

Kit updates are routine and a bot lands them itself, so a pull request that changes the kit's
code is merged when, and only when, it is exactly a kit release. Let *touched* be the skills
named by a changed path under `.agents/skills/<skill>/scripts/` (the folder name as written),
together with every lock entry whose name starts with `opsbot-` and differs between the
`skills-lock.json` at the pull request's base commit and at its head (added, changed or
removed). The pull request is a kit update when every touched skill passes all of:

1. its lock entry exists at the head (a removed kit skill is a person's merge);
2. that entry's `source` is the kit's repository, `sourceType` is `github`, `skillPath` is
   `skills/<skill>/SKILL.md`, and `ref` is a release tag; a `commit`, when present, is the
   commit the tag names;
3. the files under `.agents/skills/<skill>/scripts/` in the head's tree are exactly the files
   under `skills/<skill>/scripts/` in the kit's repository at that tag: the same paths, each
   with the same git blob id.

A lock entry not named `opsbot-*` (another vendored skill) and the lock's other keys may change
freely. A head tree too large to read whole refuses. Anything else that touches the kit's code
is refused as an edit to the gate: a hand edit to a bundle, a lock edited by hand to match a
tampered bundle (its `ref` names a release whose files differ), a lock pointed at a fork, a
branch, or a commit no tag names.

### Settings (`merge` in `opsbot.json`)

Read from `opsbot.json` as it is on `origin/<default>`, so an uncommitted or unmerged widening
does not apply. Validated by `opsbot-core settings validate` with the same code the command uses.

| Key | Meaning | Default |
| --- | --- | --- |
| `repos` | `owner/repo` list the bot may merge in, besides its own | none: its own only |
| `authors` | logins whose pull requests it merges | the login `gh` is signed in as |
| `ignore_checks` | check run or status names that need not pass | none |
| `required_checks` | an object from repository to the check names that must each be present and succeed on the head: keys are `owner/repo` (matched without regard to case, like `repos`) or `"*"`, the default for any repository in scope with no key of its own; values are lists of names. A repository's own key replaces `"*"`, it does not add to it, so `[]` there requires nothing | none: no check is required by name |

```json
"merge": {
  "repos": ["example-org/app"],
  "required_checks": { "*": ["test"], "example-org/app": ["build", "test"] }
}
```

`settings validate` refuses a `required_checks` that is not an object, a key that is neither
`"*"` nor `owner/repo`, a value that is not a list of non-empty names, and a name that is in
both `required_checks` (any key) and `ignore_checks`: a check cannot be both required and
ignored. A key for a repository not in scope is allowed and never read (the bot's own
repository is not in `opsbot.json`, so the validator cannot tell it from a stray one).

No other key is accepted. A change to `merge` is a person's merge: the command refuses a pull
request that changes it (above) and the sync never pushes a commit that does. The merge method, the guarded places, the kit-update rule, the
release refusal and the checks are not settings. So `required_checks` is person-gated by
construction: it is part of `merge`, which a bot cannot change through its own merge or its own
direct commit. That is what a hook cannot give: a hook in `opsbot.d/merge.d/` is the bot's own
file and the bot can edit it, so a check a bot must not merge without belongs in
`required_checks`, not in a hook.

### Hooks (`opsbot.d/merge.d/`)

A bot with rules of its own (a release train for another repository, say) adds executables in
`opsbot.d/merge.d/`. After the command's own checks pass, it runs each executable file there in
name order, from the checkout's top, with the pull request as JSON on stdin (`{repo, number,
url, title, author, base, head, head_sha, files: [{path, status, previous_path?}], dry_run}`), a
60-second limit and the command's environment. A non-zero exit, a timeout or a hook that cannot
run refuses the merge with the hook's name and the first 300 characters of what it printed. A
hook can only refuse: none runs once the command has refused, and a hook's exit 0 adds nothing.

Hooks are the bot's own files, outside `bin/`, changed and merged by the bot like any of its
working material. They are never a safety gate: anything that must hold whatever the bot does
belongs in the command, by a kit change.

### The environment

The `scripts/opsbot-github` shim starts bash without `BASH_ENV` or `ENV`, and node without
`NODE_OPTIONS` or `NODE_PATH`. `gh` and `git` are found on `PATH` and run with an environment
of only `HOME`, `PATH`, `USER`, `LANG`, `LC_ALL`, `TMPDIR`, `XDG_CONFIG_HOME`, `GH_CONFIG_DIR`,
`GH_TOKEN` and `GITHUB_TOKEN`: no `GH_REPO`, `GH_HOST` or `GIT_*` variable picks the repository
it reads or writes. The account is whichever `gh` is signed in as.

### Adoption

Moving a bot to the command is one pull request a person merges (it adds the allow rule and
removes a `bin/` script); after it, a change to the guard is a kit release the bot lands itself.
The steps are in the README
([§ 6, *Moving a bot to it*](../../skills/opsbot-github/README.md#6-the-merge-command-optional)).

### The old merge script (`bin/merge-pr`), deprecated

`opsbot-github install merge-pr` still renders the template into `bin/merge-pr` with its scope
fixed inside, and `status` still checks an installed copy against the template; both say the
script is deprecated and name `opsbot-github merge`. The template's refusals are unchanged, so a
bot that runs it is no worse off until it moves. It is removed in a later release.

## Commands (`scripts/opsbot-github`)

| Command | Does | Exit |
| --- | --- | --- |
| `install [--with actions,notifications] [--dry-run] [--force]` | copies the pieces into `opsbot.d/` (a file that differs is left unless `--force`); says which repository is the bot's own (or that `origin` names none); prints the `wake.files` entry, which makes a wake a fast check (without it the core's backstop still nudges the loop within `wake_grace_seconds`), and the optional `streams.github` keys; never writes `opsbot.json`. Run again after a kit update, it adds what the update brought and leaves the rest | 0 · 2 |
| `install merge-pr …` | deprecated: renders `bin/merge-pr` (left unless `--force` when it differs); prints its scope, that a person reviews and merges it, and that `merge` replaces it | 0 · 1 · 2 |
| `status` | rows, `ok`, `missing` or `differs` with the fix: `gh` on `PATH` at version 2.50.0 or later (an older one is `differs`, with the asdf commands that install a current one and the note that asdf's shims must come before `/usr/bin` on `PATH`); `gh` signed in and as whom, and whether that account is the bot's own or shared ([who is the bot](#who-is-the-bot-not-echoing-itself)); the own repository found from `origin` (or `own_repo: false`), and readable with that login; the core and GraphQL rate limit left; the settings; each installed script against its template (`bin/merge-pr` outside its scope block), and an optional input missing while its setting is set; the watcher's unit; the `wake.files` entry and its inputs; the watch list readable | 0 · 1 |
| `watch list` / `watch add [--no-check] <ref> [note]` / `watch remove <ref>` | the watch list | 0 · 1 · 2 |
| `merge <pr> [--repo <owner/name>] [--head <sha>] [--dry-run]` | merges one of the bot's own pull requests, or refuses ([the merge command](#the-merge-command-opsbot-github-merge)) | 0 · 1 · 2 · 3 |

## Rules

- Every command the skill prints (`install`'s next steps, a `status` fix, a usage line, a reader's or listener's hint) and every command in its README names the kit's commands by their real path, computed from the script's own location, never the bare name ([architecture](../architecture.md#the-composition)). The exception is the merge command: every command line it prints names the kit's commands relative to the checkout's root, the form the allow rules match ([the commands it prints](#the-merge-command-opsbot-github-merge)).
- The bot's own rules for GitHub are the skill's
  ([SKILL.md § Rules for the bot](../../skills/opsbot-github/SKILL.md#rules-for-the-bot)), and
  must keep covering: a person's comment, review or review comment is an input; only the
  operator's words decide; no comment authorizes anything by itself; the bot marks what it posts;
  every issue and pull request is a linked tag; the bot merges only through `opsbot-github merge`
  and a refusal is final for it.

## Principles

**Inherited** from [principles](../principles.md): look before saying (the whole comment, never a
cut); a failed check is said out loud (a degraded input, a held overflow); a guard in code beats
a rule in prose (the merge command); the bot cannot widen its own reach (the guarded places
fixed in the kit's code, the `merge` scope a person's merge, the kit's own code merged only as a
published release).

**Local:**

- **A bot hears its own repository without being told.** Every bot opens pull requests on its
  own repository, and a person merges or comments on some; with the own repository read and
  watched by default, the bot learns of that in the next minute instead of when someone tells
  it. Why: across six running bots none had its own repository by default, one had no GitHub
  input at all, and the bots learned of merges to their own pull requests only when told. The
  cost accepted: an `origin` that is not a GitHub URL is a `status` row, not a setting to fill.

- **One guard, shipped with the kit.** The guard lives in the kit's code and every bot runs the
  same released copy, so the rule a person agreed to is the rule each bot runs, and a change to
  it is one kit release, not a pull request per bot. Why: copies of the old merge script drifted
  in every bot that had one, and bots without one were guarded by prose. The cost accepted: the
  per-bot scope moved into `opsbot.json`, so it is guarded as a value (a change to `merge`) and
  not as a path.
- **Verify against what the bot cannot write.** A check that compares the bot's files with
  something else the bot wrote (its own lock's hash) proves nothing; the command compares with
  the kit's published release. Why: the gate's job is to hold when the bot is wrong about
  itself.
