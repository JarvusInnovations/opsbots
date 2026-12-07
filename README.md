# opsbots

A kit for standing up and running **ops bots**: long-running agents that sit inside a
group's chat, keep the record of what was asked, promised, decided and delivered, draft
the work, and act only when a named human says the word. Built from running several of
them; every rule here was earned by one of them failing.

Two kinds of skill, installed with the [`skills`](https://skills.sh/) CLI:

- **`opsbot-*`** — what a bot needs: its loop, its record, its persona, its channel
  guards. The first is **`opsbot-core`**, the loop; the rest come as each is extracted
  from a running bot.
- **`mothership`** — what an operator needs to run a fleet of them: the fleet sheets
  (bots, hosts, incidents, lessons) and, later, the mechanic that examines bots from the
  outside and feeds what it learns back into the kit.

- **`opsbot-host`** — the Linux user under a bot: a bootstrap that takes a fresh user or VM
  to a session that can start, the virtual desktop with VNC on the tailnet, the headless
  browser bridge, and a status check for all of it.

- **`opsbot-slack`**: puts the bot in Slack as its own bot user. It ships the app manifest, a
  listener that reacts the moment a DM or @mention lands and wakes the loop, a reader that
  turns those events into check items with the exact reply address, a DM to the operator for
  escalations, and an install and status command.

- **`opsbot-whatsapp`**: puts the bot in WhatsApp as its own account, held by a
  [whatsapp-axi](https://github.com/JarvusInnovations/whatsapp-axi) daemon that does the
  listening. It ships a waker that nudges the loop and sends the blue ticks once the bot has
  read a message, a reader that turns kept messages into check items with the exact reply
  address, a message to the operator for escalations, a guarded post command, and an install
  and status command.

- **`opsbot-google`**: push from Google into the loop. A Gmail listener hears within seconds
  that mail reached the bot's inbox, through a Gmail watch and a Pub/Sub pull subscription, and
  writes a line that says only how much arrived; the bot's own inbox reader fetches it. A Meet
  listener hears that a transcript was written for a meeting the bot's account organized,
  through a Workspace Events subscription, and its reader turns each into an item with the
  meeting's times, code and document, never the text. It ships the listeners with their own
  narrow sign-in, health heartbeats, OpenTofu modules for the cloud objects, and an install,
  login, ensure and status command. It only listens.

- **`opsbot-github`**: GitHub as a stream. A check input turns issue and pull request activity
  into items (comments, inline review comments with path and line, reviews with their verdict,
  updates, releases), each person's text whole, scoped to repos, a whole org, what the bot's
  account is involved in, or a watch list the bot keeps. A watcher polls with ETags, so an idle
  poll costs nothing, and wakes the loop within a minute when a person comments, reviews, opens,
  closes or merges. Optional inputs read failed Actions runs and one person's notifications; a
  start-pack section lists the operator's open work. A scoped merge script merges the bot's own
  pull requests pinned to the reviewed head, or refuses; its scope is fixed inside it at install.

Setting up a fresh machine for agent work, bot or not, is one line with no root:

```bash
curl -fsSL https://raw.githubusercontent.com/JarvusInnovations/opsbots/main/skills/opsbot-host/scripts/bootstrap.sh | bash
```

It installs asdf, node, the GitHub CLI, the AXI tools, Claude Code and herdr, each only when
missing, and lists the sign-ins left for you. Add `-s -- --dry-run` to look first.

```bash
npx skills add JarvusInnovations/opsbots --skill opsbot-core   # in a bot's repo
npx skills add JarvusInnovations/opsbots --skill opsbot-host   # in a bot's repo
npx skills add JarvusInnovations/opsbots --skill opsbot-slack  # in a bot's repo
npx skills add JarvusInnovations/opsbots --skill opsbot-whatsapp  # in a bot's repo
npx skills add JarvusInnovations/opsbots --skill opsbot-google  # in a bot's repo
npx skills add JarvusInnovations/opsbots --skill opsbot-github  # in a bot's repo
npx skills add JarvusInnovations/opsbots --skill mothership    # in a mothership
```

Both commands install the latest release: `main` is the default branch and only the
release PR from `develop` merges into it. `npx skills update <skill> -p -y` in a bot's repo
moves it to the next release, on purpose. To take an unreleased fix early, name the branch:
`npx skills add JarvusInnovations/opsbots#develop --skill opsbot-core`.

Contributions go to `develop`. A pull request opened against `main` is moved to `develop`
by a workflow, and a check on `main` refuses any head but `develop` or `hotfix/*`.

A repo becomes a mothership by installing that one skill. There can be many motherships;
each tracks its own fleet. This kit is the product; a mothership is an instance.

## Layout

| Path | What |
| --- | --- |
| `skills/<name>/` | Installable skills. Each has its own README. |
| `specs/` | What must be true of the kit (spec-driven; see `CLAUDE.md`) |
| `plans/` | Work in flight |
| `src/<skill>/` | Source of a skill's bundled CLI; `bun run build` writes `skills/<skill>/scripts/` |

## Principles, in one breath

The record beats the session. A guard in code beats a rule in prose. Look before saying.
Not-yet-known is an answer. Answer fast, finish later. The bot speaks as itself and says
it is AI. A failed check is said out loud. The bot asks before it changes itself.

Full statements with their reasons: [`specs/principles.md`](specs/principles.md).

## License

MIT. This kit is public so that anyone, including volunteer and civic efforts, can use
it on the same terms.
