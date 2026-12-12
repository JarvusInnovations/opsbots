// Leaf module. The literal is injected by scripts/build-cli.ts from `git describe`; unbundled
// (tests, `bun src/...`) it is "dev".
declare const __OPSBOT_DISCORD_VERSION__: string;
export const VERSION: string =
  typeof __OPSBOT_DISCORD_VERSION__ === "string" ? __OPSBOT_DISCORD_VERSION__ : "dev";
