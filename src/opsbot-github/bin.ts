/**
 * The bundled half of the opsbot-github skill: `scripts/opsbot-github merge …` runs this.
 * The rest of the skill's commands are the bash script and github-lib.mjs beside it.
 */
import { VERSION } from "./version.js";

const argv = process.argv.slice(2);
if (argv.length === 1 && ["-v", "-V", "--version"].includes(argv[0]!)) {
  process.stdout.write(`${VERSION}\n`);
} else {
  const { mergeMain } = await import("./merge.js");
  process.exitCode = await mergeMain(argv);
}
