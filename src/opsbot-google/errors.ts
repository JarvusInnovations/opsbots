/** mail-send's outcomes that are not a send: each maps to one exit code. */

/** A rule refused the run: exit 1, nothing sent. */
export class Refused extends Error {}
/** Bad usage: exit 2, nothing read. */
export class Usage extends Error {}
/** The send's outcome is not known (a connection that failed mid-send): exit 1, and the command never says nothing was sent. */
export class SendUncertainError extends Error {}
/** The mail went out but its ledger record was not written: exit 3, never send again. */
export class SentNotLogged extends Error {}

export const refuse = (msg: string): never => {
  throw new Refused(msg);
};
