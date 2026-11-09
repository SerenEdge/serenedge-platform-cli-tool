#!/bin/sh
# PreToolUse hook (Bash): refuse a hand-typed upload to the CI report endpoint.
# The CLI's own upload is an HTTP call from the serenedge process, not a Bash
# tool call, so it never reaches this hook. No jq: plain sh + grep.
input=$(cat)
if printf '%s' "$input" | tr '\n' ' ' | grep -q '"command"[[:space:]]*:[[:space:]]*.*/ci-report'; then
  printf '%s\n' '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"Upload CI reports only with serenedge ci."}}'
fi
exit 0
