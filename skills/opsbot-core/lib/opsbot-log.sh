# opsbot-log.sh: the bot's log branch, for the bot's own shell scripts. Sourced, never run.
# Installed with the opsbot-core skill at .agents/skills/opsbot-core/lib/opsbot-log.sh:
#
#   . "$ROOT/.agents/skills/opsbot-core/lib/opsbot-log.sh"
#
# POSIX sh. Each function runs opsbot-log.cjs beside this file (node, which the core needs
# anyway), so a shell script gets what a JavaScript one gets: null fields dropped, `at` stamped
# with milliseconds, a person's clone kept off the log branch, a clear error outside a bot's repo.
#
#   opsbot_log_append <ledger> [--force]      records on stdin (an object, an array, or one per line)
#   opsbot_log_read <sheet> [--since ISO] [--filter CLAUSE]... [--local]
#                                             one JSON record per line, oldest first; none prints nothing
#   opsbot_log_state_get <name>               the value as JSON, `null` when unset
#   opsbot_log_state_set <name> [--force]     the value (one JSON object) on stdin
#   opsbot_log_seen <key>                     status 0 when reported to the session, 1 when not
#   opsbot_log_writer                         status 0 when this checkout writes the log, 1 when not
#
# A failure prints one line on stderr and returns non-zero (2 bad usage, 3 anything else).
# Environment: OPSBOT_ROOT, OPSBOT_CORE (see opsbot-log.cjs); OPSBOT_LOG_LIB names the .cjs file
# when this file is sourced by a shell that cannot say where it is (bash can; dash and sh cannot,
# and then it is looked for under the bot's repo).

if [ -z "${OPSBOT_LOG_LIB:-}" ]; then
  if [ -n "${BASH_SOURCE:-}" ]; then
    OPSBOT_LOG_LIB="$(cd "$(dirname "${BASH_SOURCE}")" && pwd)/opsbot-log.cjs"
  else
    OPSBOT_LOG_LIB="${OPSBOT_ROOT:-$(git rev-parse --show-toplevel 2>/dev/null)}/.agents/skills/opsbot-core/lib/opsbot-log.cjs"
  fi
fi

opsbot_log_append() { node "$OPSBOT_LOG_LIB" append "$@"; }
opsbot_log_read() { node "$OPSBOT_LOG_LIB" read "$@"; }
opsbot_log_state_get() { node "$OPSBOT_LOG_LIB" state-get "$@"; }
opsbot_log_state_set() { node "$OPSBOT_LOG_LIB" state-set "$@"; }
opsbot_log_seen() { node "$OPSBOT_LOG_LIB" seen "$@"; }
opsbot_log_writer() { node "$OPSBOT_LOG_LIB" writer >/dev/null; }
