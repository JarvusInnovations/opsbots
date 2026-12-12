import { main } from "./cli.js";

const code = await main();
// The listener keeps running on its own timers; every other command ends here.
if (code >= 0) {
  process.exitCode = code;
  // stdout may still be draining to a pipe: let it, then leave.
  setImmediate(() => process.exit(code));
}
