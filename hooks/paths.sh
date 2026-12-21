#!/bin/bash
# PreToolUse(Edit|Write) hook for the pipeline's subagents. Installed at
# ~/.claude/hooks/pipeline/paths.sh and referenced from the agents' frontmatter.
#
#   paths.sh tests-only     E2E Tester: test files, e2e configs and .pipeline/
#   paths.sh breaker-only   Verifier:   only *.breaker.* files and .pipeline/
#
# Exit 2 blocks the call; stderr is shown to the agent as the reason.
mode="$1"
path=$(python3 -c 'import json,sys; print(json.load(sys.stdin).get("tool_input",{}).get("file_path",""))' 2>/dev/null)
[ -z "$path" ] && exit 0

case "$path" in
  .pipeline/*|*/.pipeline/*) exit 0 ;;
esac

if [ "$mode" = breaker-only ]; then
  case "$path" in
    *.breaker.*) exit 0 ;;
    *)
      echo "pipeline: Verifier only creates/edits *.breaker.* files and .pipeline/ — $path stays untouched. Report issues in .pipeline/verify.md instead of editing existing tests or code." >&2
      exit 2 ;;
  esac
fi

is_test=0
case "$path" in
  *.spec.*|*.test.*|*.e2e-spec.*|*.breaker.*|*.cy.*|test/*|*/test/*|tests/*|*/tests/*|__tests__/*|*/__tests__/*|e2e/*|*/e2e/*|.maestro/*|*/.maestro/*|cypress/*|*/cypress/*|playwright/*|*/playwright/*|playwright.config.*|*/playwright.config.*) is_test=1 ;;
esac

if [ "$mode" = tests-only ] && [ "$is_test" = 0 ]; then
  echo "pipeline: this stage only edits test files and .pipeline/ — $path stays as it is. A failure is a finding for the report, not something to fix here." >&2
  exit 2
fi
exit 0
