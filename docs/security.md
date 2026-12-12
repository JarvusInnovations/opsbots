# Security

- **Secrets live in files outside the repo, mode 600, owned by the bot's user:** the Slack
  app-level token (`~/.config/<bot>/slack-app-token`), the Google listener grant
  (`~/.config/<bot>/google-push-token.json`), the screen's API key, the VNC password. The Slack
  listener and the screen refuse a file others can read.
- **Never in the repo, `opsbot.json`, a chat, an issue or the log:** tokens, keys or passwords.
  The post logs keep a hash of each message, never its text.
- **Per-bot identities.** The bot has its own Linux user, Slack bot user, Google account, GitHub
  account and phone number. The post commands check whose token they would post with and refuse
  anyone but the bot. If the bot's Linux user also holds a person's Slack login, set
  `streams.slack.config_dir` to the bot's own slack-axi store.
- **The permissions file.** `.claude/settings.json` in the bot's repo holds its allow rules. Keep
  each rule narrow: one script, whose target is fixed inside it. A person reviews and merges every
  change to it and to `bin/`.
- **Sign-ins are a person's job.** No kit command types a password. A person signs the bot's
  browser in over VNC, and VNC listens on the Tailscale address only.
- **Public repo hygiene.** This kit is public. Keep instance data (names, ids, hosts, numbers) in
  the bot's private repo or a mothership, never in an issue or pull request here.

The full checklist is in [docs/operations.md](operations.md#security-checklist).
