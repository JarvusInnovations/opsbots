# Give an ops bot GitHub

This skill makes what people write on GitHub reach an ops bot the way chat messages do. When
someone comments on an issue, reviews a pull request or merges one in the bot's repos, the bot
wakes within a minute or two, reads the comment whole, and records and routes it in that cycle.
It can also report failed GitHub Actions runs, read one person's GitHub notifications for a
personal assistant bot, list the operator's open pull requests when a session starts, and merge
the bot's own pull requests safely.

You need: the bot's repo with `opsbot-core` installed; a shell as the bot's Linux user; Node 22;
the GitHub CLI (`gh`) and `jq`; and a GitHub account for the bot.

## 1. Sign gh in as the bot

```bash
gh auth login        # as the bot's own GitHub account, not yours
gh api user --jq .login
```

Everything in the skill reads with this login. Give the account read access to the repos it
watches. If the bot posts on GitHub as a person's account instead, set `automated_prefixes` so its
posts can be told apart (step 3).

## 2. Install the scripts

```bash
.agents/skills/opsbot-github/scripts/opsbot-github install
# or, with failed runs and notifications:
.agents/skills/opsbot-github/scripts/opsbot-github install --with actions,notifications
```

This copies the scripts into `opsbot.d/` and prints a settings block. It never edits
`opsbot.json`.

## 3. Settings

Merge the printed block into `opsbot.json` under `streams`, and the `wake.files` entry under
`wake`. For example:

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

- **Scope**: `repos` are read directly and polled for quick wakes. `org` adds every repo of an
  owner, and `involves: true` adds anything the bot's account is involved in; both are read at
  each check, not polled. `watch_state` names a watch list the bot keeps itself (step 5).
- **Who is who**: `operator` is the operator's login. `skip_authors` drops a login entirely;
  `ignore_actors` (regular expressions) records a login's activity without showing it.
  `automated_prefixes` (default: the bot's mark) marks the bot's own posts.
- **Link tags** stay in `references.repos`, the core's setting.

Commit `opsbot.json`.

## 4. Start the watcher

```bash
opsbot-core infra install
.agents/skills/opsbot-github/scripts/opsbot-github status
```

`status` checks the sign-in, the rate limit left, the settings, each script, the watcher's unit
and the `wake.files` entry, and prints a fix for each problem.

Test it: comment on an issue in one of the repos. Within about a minute the watcher's journal
says `1 by people woke the loop`, and the bot's next cycle shows the comment.

## 5. A watch list (optional)

Set `"watch_state": "github-watch"` in `streams.github`. Then the bot, or you, can run:

```bash
opsbot-github watch add example-org/other-repo#42 "the fix we are waiting on"
opsbot-github watch list
opsbot-github watch remove example-org/other-repo#42
```

The list lives on the bot's log branch, so changing it needs no pull request.

## 6. The merge script (optional)

A bot that opens its own pull requests can merge them through `bin/merge-pr`, which checks
everything first and refuses what a person should merge. You install it, and a person reviews it:

```bash
.agents/skills/opsbot-github/scripts/opsbot-github install merge-pr \
  --bot-login example-bot-account --repo example-org/app
```

It always refuses changes to `.github/`, `.claude/settings.json` and `.claude/settings.local.json`
(`.claude/CLAUDE.md` and `.claude/skills/` merge), changes to `bin/` in the bot's own repo, and
release pull requests: the operators' rule is that only those three paths need
a person's review. `.github/` holds the checks the bot's own merge depends on, so a bot must not be
able to rewrite its own test gate. Add more with `--guard <glob>` (every repo) or `--guard-self
<glob>` (the bot's repo). For pull requests that only add records, add `--record 'records/*'`.

Commit `bin/merge-pr` on a branch and merge it by pull request. It will not run until the copy on
the default branch matches. To let the bot run it without a prompt, add `Bash(bin/merge-pr:*)` to
the allow rules in `.claude/settings.json`.

To change its scope later, install it again with `--force` and merge that by pull request too.
