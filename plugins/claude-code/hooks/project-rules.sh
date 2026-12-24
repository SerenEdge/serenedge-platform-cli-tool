#!/usr/bin/env bash
# SerenEdge project rules (A-356). Prints the mapped project's standing
# instructions as session context: at the start of a session and again after
# resume, clear and compaction. Its own hook entry, because Claude Code caps
# each hook's output at 10,000 characters and runs the hooks side by side.
# Prints nothing in an unmapped repo, with no CLI or with one that is too old
# to know `rules`. Never exits non-zero. The CLI gives up after 4 seconds and
# falls back to its saved copy.
set -u

command -v serenedge >/dev/null 2>&1 || exit 0
RULES="$(serenedge rules --hook 2>/dev/null </dev/null)" || exit 0
[ -n "$RULES" ] || exit 0
printf '%s\n' "$RULES"
exit 0
