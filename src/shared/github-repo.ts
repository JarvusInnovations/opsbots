/**
 * The bot's own repository: the owner/name its checkout's `origin` URL names
 * (specs/skills/opsbot-github.md, The bot's own repository). The merge command imports this; the
 * plain-Node scripts under skills/opsbot-github/templates/ carry a copy of `repoOfUrl`, and
 * tests/github-own-repo.test.ts runs every copy against the same table.
 */

/** The repository a git remote URL names, as owner/name; null when it is not a GitHub URL. */
export function repoOfUrl(url: string): string | null {
  const m = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(url.trim());
  return m ? m[1]! : null;
}
