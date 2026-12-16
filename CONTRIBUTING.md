# Contributing, versions and where everything is

| Path | What |
| --- | --- |
| [skills/opsbot-core/](skills/opsbot-core/) | The loop: cycle, check, log branch, cold start, liveness, routines, memory, records, worktrees ([README](skills/opsbot-core/README.md), [SKILL.md](skills/opsbot-core/SKILL.md)) |
| [skills/opsbot-host/](skills/opsbot-host/) | The bot's Linux user: bootstrap, status, desktop, browser, worktree pool ([README](skills/opsbot-host/README.md), [SKILL.md](skills/opsbot-host/SKILL.md)) |
| [skills/opsbot-slack/](skills/opsbot-slack/) | Slack ([README](skills/opsbot-slack/README.md), [SKILL.md](skills/opsbot-slack/SKILL.md)) |
| [skills/opsbot-google/](skills/opsbot-google/) | Gmail, Meet and Chat push, the Gmail readers, and the guarded mail send ([README](skills/opsbot-google/README.md), [SKILL.md](skills/opsbot-google/SKILL.md)) |
| [skills/opsbot-github/](skills/opsbot-github/) | GitHub activity, the watch list, the merge command ([README](skills/opsbot-github/README.md), [SKILL.md](skills/opsbot-github/SKILL.md)) |
| [skills/opsbot-whatsapp/](skills/opsbot-whatsapp/) | WhatsApp ([README](skills/opsbot-whatsapp/README.md), [SKILL.md](skills/opsbot-whatsapp/SKILL.md)) |
| [skills/opsbot-discord/](skills/opsbot-discord/) | Discord ([README](skills/opsbot-discord/README.md), [SKILL.md](skills/opsbot-discord/SKILL.md)) |
| [skills/mothership/](skills/mothership/) | Fleet sheets for a mothership repo ([SKILL.md](skills/mothership/SKILL.md)) |
| [docs/](docs/) | [Getting started](docs/getting-started.md), [operations](docs/operations.md), [troubleshooting](docs/troubleshooting.md), and a setup guide per control surface: [Slack](docs/surfaces/slack.md), [WhatsApp](docs/surfaces/whatsapp.md), [Google Chat](docs/surfaces/google-chat.md), [Discord](docs/surfaces/discord.md) |
| [specs/](specs/) | What must be true of the kit: [principles](specs/principles.md), [architecture](specs/architecture.md), [permissions](specs/permissions.md), one spec per skill |
| [plans/](plans/) | Work in flight and done, including what each change left unverified |
| `src/<skill>/` | Source of the bundled CLIs; `bun run build` writes `skills/<skill>/scripts/` |

## Versions and releases

Releases are tagged `vX.Y.Z`, each with notes on the
[releases page](https://github.com/JarvusInnovations/opsbots/releases). `main` holds the latest
release and is what `npx skills add` installs by default. Only the release pull request from
`develop` merges into it. To take an unreleased fix early, name the branch:
`npx skills add JarvusInnovations/opsbots#develop -s opsbot-core -y`.

## Contributing

Work goes to `develop` by pull request. A pull request opened against `main` is moved to
`develop` by a workflow. The kit is spec-driven: change the spec in `specs/` first, then the
code, with a plan file in `plans/` ([CLAUDE.md](CLAUDE.md) says how). Before you push:

```bash
bun install
bun run build        # after changing src/: rebuilds the bundles and the SKILL.md command references
bun run type-check
bun run check        # fails when a bundle or a generated SKILL.md section is stale
bun test
```

Nothing in this repo names a client, a person, a host, a phone number or a running bot. Write
lessons generically ("a support-desk bot").

## License

MIT. The kit is public so that anyone, including volunteer and civic efforts, can use it on the
same terms.
