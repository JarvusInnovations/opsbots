# Give an ops bot GitHub

This skill makes what people write on GitHub reach an ops bot the way chat messages do. When
someone comments on an issue, reviews a pull request or merges one in the bot's repos, the bot
wakes within a minute or two, reads the comment whole, and records and routes it in that cycle.
Every bot has it: with no settings at all, the bot hears its own repository, the one its
checkout's `origin` names.
It can also report failed GitHub Actions runs, read one person's GitHub notifications for a
personal assistant bot, list the operator's open pull requests when a session starts, and merge
the bot's own pull requests safely.

You need: the bot's repo with `opsbot-core` installed, its `origin` on GitHub; a shell as the
bot's Linux user; Node 22; the GitHub CLI (`gh`) 2.50.0 or later and `jq`; and a GitHub account
for the bot. `status` checks the `gh` version: an old system `gh` (`/usr/bin/gh`) first on `PATH`
has broken running bots, and its row prints the asdf commands that install a current one.

## 1. Sign gh in as the bot

```bash
gh auth login        # as the bot's own GitHub account, not yours
gh api user --jq .login
```

Everything in the skill reads with this login. Give the account read access to the repos it
watches.

**Why the bot needs an account of its own.** The bot drops what its own login did (its comments,
its pushes, its own merges), since it already knows. Signed in as a person, it cannot tell its
own actions from that person's. Set `streams.github.operator` to that person's login and the
kit treats the account as shared: nothing is dropped by login, so the person's merges and
comments still reach the bot, and only two things count as the bot's own on its repository: a
post starting with its mark (`automated_prefixes`), and a pull request whose head is a branch
in the bot's checkout at that commit. Everything else it did comes back to it as news: an
unmarked comment, a push from a branch it has since deleted. Without `operator`, a person's
account is taken for the bot's, and that person's own actions are dropped, unless the bot reads
that person's notifications (`--with notifications`), which marks the account shared too. `status`'s `account`
row says which the kit took it for.

## 2. Install the scripts

```bash
.agents/skills/opsbot-github/scripts/opsbot-github install
# or, with failed runs and notifications:
.agents/skills/opsbot-github/scripts/opsbot-github install --with actions,notifications
```

This copies the scripts into `opsbot.d/`, says which repository is the bot's own, and prints
the `wake.files` entry to add. It never edits `opsbot.json`. Nothing else is needed: the input
reads the bot's own repository, and the watcher polls it, with no `streams.github` at all.

For the bot's own repository it reports pull requests and issues opened, closed, merged and
reopened, comments, reviews, review requests and releases, each with who did it; its own open
pull requests and the default branch failing their checks. Its own actions are left out (step 1).
`streams.github.own_repo: false` turns the own repository off.

## 3. Settings

Add the printed `wake.files` entry under `wake`: with it, a wake from the watcher runs a fast
check of the GitHub input alone (without it, the core's backstop nudge still wakes the loop
within 20 seconds). Everything under `streams.github` is optional; add it when the bot follows
more than its own repository. For example:

```json
"streams": {
  "github": {
    "repos": ["example-org/app", "example-org/docs"],
    "operator": "example-operator",
    "skip_authors": ["example-ci-account"],
    "actions_repos": ["example-org/app"]
  }
},
"wake": { "files": [{ "file": "~/.cache/examplebot/github-wake.jsonl", "inputs": ["20-github"] }] },
"references": { "repos": { "APP": "example-org/app" } }
```

- **Scope**: the bot's own repository always, unless `own_repo` is `false`. `repos` are read
  directly and polled for quick wakes. `org` adds every repo of an
  owner, and `involves: true` adds anything the bot's account is involved in; both are read at
  each check, not polled. `watch_state` names a watch list the bot keeps itself (step 5).
- **Who is who**: `operator` is the operator's login (and marks a shared account, step 1). `skip_authors` drops a login entirely;
  `ignore_actors` (regular expressions) records a login's activity without showing it.
  `automated_prefixes` (default: the bot's mark) marks the bot's own posts.
- **Link tags** stay in `references.repos`, the core's setting.

Commit `opsbot.json`.

## 4. Start the watcher

```bash
.agents/skills/opsbot-core/scripts/opsbot-core infra install
.agents/skills/opsbot-github/scripts/opsbot-github status
```

`status` checks the `gh` version, the sign-in and whose account it is (`account`), the bot's
own repository (`own-repo`: found from `origin`, and readable), the rate limit left, the
settings, each script, the watcher's unit and the `wake.files` entry, and prints a fix for each
problem. An `origin` that is not a GitHub URL (another host, or an ssh host alias such as
`git@github-mybot:…`) is an `own-repo` row, not a failure of the input.

**The cost of the own repository.** The watcher polls it in the same poll as the rest, four
lists with ETags: GitHub does not count a 304 against the rate limit, so an idle repository
costs nothing, and the input reads it in the query it already makes.

Test it: comment on an issue in the bot's own repository. Within about a minute the watcher's journal
says `1 by people woke the loop`, and the bot's next cycle shows the comment.

## 5. A watch list (optional)

Set `"watch_state": "github-watch"` in `streams.github`. Then the bot, or you, can run:

```bash
.agents/skills/opsbot-github/scripts/opsbot-github watch add example-org/other-repo#42 "the fix we are waiting on"
.agents/skills/opsbot-github/scripts/opsbot-github watch list
.agents/skills/opsbot-github/scripts/opsbot-github watch remove example-org/other-repo#42
```

The list lives on the bot's log branch, so changing it needs no pull request.

## 6. The merge command (optional)

A bot that opens its own pull requests merges them with the skill's merge command, which checks
everything first and refuses what a person should merge. The guard is the kit's code, so every
bot runs the same one and a change to it arrives as a kit update.

```bash
.agents/skills/opsbot-github/scripts/opsbot-github merge 12 --dry-run          # every check, and the head to pass
.agents/skills/opsbot-github/scripts/opsbot-github merge 12 --head <that sha>  # merge, or refuse
```

Type it from the bot's checkout root, exactly as above: that is the form the allow rule
`Bash(.agents/skills/opsbot-github/scripts/opsbot-github merge *)` matches. Every command the
merge command prints (its usage, the next step after a `--dry-run`) uses the same form, so the
bot can copy it as printed.

It always refuses, with no setting to change it:

- `bin/`, `.github/`, and `.claude/settings.json` or `.claude/settings.local.json` at any depth, in
  any case. `.claude/CLAUDE.md` and `.claude/skills/` merge. `.github/` holds the checks the bot's
  own merge depends on, so a bot must not be able to rewrite its own test gate;
- the kit's installed scripts (`.agents/skills/opsbot-*/scripts/`) and `skills-lock.json`, unless
  the pull request is exactly a kit release (each changed kit skill's lock entry names
  `JarvusInnovations/opsbots` at a release tag, and its scripts are that release's, byte for
  byte, as GitHub has them). So kit updates go by pull request, and the bot lands them itself;
- a change to `merge` in `opsbot.json`, the command's own scope;
- a release pull request, a head other than `--head`, any check failing or pending, a check named
  in `merge.required_checks` that is missing or did not succeed, and anything GitHub will not
  merge cleanly.

Before it reads a pull request it checks itself: installed under `.agents/skills/` from a release
tag, identical to the default branch at origin, and the same bytes as that release. It merges with
a merge commit, never squash, and never deletes the branch.

**Settings**, optional, in `opsbot.json` (`.agents/skills/opsbot-core/scripts/opsbot-core settings validate` checks them):

```json
"merge": {
  "repos": ["example-org/app"],
  "authors": ["example-bot-account"],
  "ignore_checks": ["flaky-e2e"],
  "required_checks": { "*": ["test"], "example-org/app": ["build", "test"] }
}
```

`repos` adds repositories beside the bot's own; `authors` replaces the default, the login `gh` is
signed in as; `ignore_checks` names checks that need not pass. `required_checks` names checks
that must each be reported on the head and succeed, per repository: `"*"` covers every repository
in scope that has no key of its own, and a repository's own list replaces it (`[]` requires
nothing there). Names match exactly, case included, as GitHub reports the check run or status;
a skipped or neutral run does not count as passing. A name cannot be both required and ignored.
A change to `merge` is a person's merge, so a bot cannot drop a required check itself.

**Hooks**, optional: executables in `opsbot.d/merge.d/` run after the command's checks pass, with
the pull request as JSON on stdin; a non-zero exit refuses the merge with what the hook printed.
They are the bot's own files and can only refuse, so never rely on one as a safety gate. A
check the bot must never merge without goes in `required_checks`, which only a person changes.

**Moving a bot to it** (one pull request a person merges):

1. Install the kit by its release tag, so `skills-lock.json` records the tag:
   `npx skills add JarvusInnovations/opsbots#vX.Y.Z -s opsbot-core -s opsbot-github ... -y`.
2. On a branch: add `Bash(.agents/skills/opsbot-github/scripts/opsbot-github merge *)` to the allow
   rules in `.claude/settings.json`; set `merge` in `opsbot.json` if the defaults are not enough;
   delete `bin/merge-pr` (or the bot's own merge script) and its allow rule; change the rule card
   and `CLAUDE.md`'s *Routine operations* to name the command.
3. Open the pull request. It touches `bin/` and the settings, so a person merges it. A bot with no
   merge script yet has nothing to delete, and the same pull request still needs a person for the
   allow rule.

After that, a change to the guard is a kit release, and the bot lands the update itself.

`.agents/skills/opsbot-github/scripts/opsbot-github install merge-pr`, which wrote `bin/merge-pr`, still works and is deprecated; it
will be removed in a later release.

