/**
 * The bundled half of the opsbot-google skill: `scripts/opsbot-google mail-send …` and
 * `mail-login …` run this. The rest of the skill's commands are the bash script and the
 * hand-written libraries beside it.
 */
import { VERSION } from "./version.js";

const [cmd, ...rest] = process.argv.slice(2);
if (cmd && ["-v", "-V", "--version"].includes(cmd)) {
  process.stdout.write(`${VERSION}\n`);
} else if (cmd === "mail-send") {
  const { mailSendMain } = await import("./mail-send.js");
  process.exitCode = await mailSendMain(rest);
} else if (cmd === "mail-login") {
  const { mailLoginMain } = await import("./mail-login.js");
  process.exitCode = await mailLoginMain(rest);
} else {
  process.stderr.write(`error: unknown command ${cmd ?? ""} (mail-send, mail-login)\n`);
  process.exitCode = 2;
}
