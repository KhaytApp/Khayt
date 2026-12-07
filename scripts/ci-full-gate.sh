#!/usr/bin/env bash
# Does this PULL REQUEST run the heavy Mac and iPhone jobs itself?
#
# Dec 1 2026: about twenty PRs' own Mac and iOS runs starved the merge queue
# (one queued Mac job waited 2.5 h for a runner). The merge queue runs both
# jobs on every relevant entry, on top of the latest main, and THAT is the gate
# that lands code. A PR runs them itself only when it is worth a macOS runner:
#
#   - the PR carries the label `full-ci` (FULL_LABEL=true), or
#   - it touches what most often breaks the Mac or the phone and is cheapest to
#     catch early: KhaytCore's own sources (the phone links them), INCLUDING the
#     synced lib/ copies under KhaytCore/JS/ (Dec 7, #3097: a changed shared rule
#     reaches the Mac only through them), ios/, the workflows, or the Swift
#     package manifest, or
#   - it changed a lib/*.js the Mac bundles WITHOUT the synced copy
#     (DRIFT=true, worked out by the caller with mac/sync-js.sh): the
#     "bundled logic is not a fork" check fails on it, in seconds.
#
# Otherwise the PR skips them. A required check that is SKIPPED by its job's
# own `if:` reports as passing, so the PR can still enter the queue.
#
# Input: the changed paths, one per line, on stdin. Output: `full=true|false`.
set -euo pipefail

files=$(cat)
full=false
reason="no risky path, no full-ci label"
risky='^(mac/KhaytCore/Sources/KhaytCore/|ios/|\.github/workflows/|mac/KhaytCore/Package\.(swift|resolved)$)'
# The synced copies of lib/ ARE risky now (Dev Hub, Dec 7, the #3097 money review):
# a lib rule change reaches the Mac only through its JS/ copy, and Mac tests that
# were skipped on such a PR let a Swift caller of a changed rule (clearPayment
# without the book) reach review untested. The Dec 1 exemption is withdrawn; the
# queue still runs them on every entry either way.
considered="$files"

if [ "${FULL_LABEL:-false}" = "true" ]; then
  full=true; reason="label full-ci"
elif [ "${DRIFT:-false}" = "true" ]; then
  full=true; reason="a bundled lib/ file changed without its synced copy"
# A here-string, not `printf | grep -q`: under pipefail grep's early exit can
# SIGPIPE printf on a long list and flip the answer.
elif grep -qE "$risky" <<< "$considered"; then
  full=true; reason="touches $(grep -E "$risky" <<< "$considered" | head -1)"
fi

echo "full-ci: $full ($reason)" >&2
echo "full=$full"
