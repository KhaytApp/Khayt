#!/usr/bin/env bash
# Run KhaytCore's tests as three processes at once, from one build.
#
#   bash mac/test-shards.sh            # after: swift build --package-path mac/KhaytCore --build-tests
#   bash mac/test-shards.sh --skip X   # any further arguments go to every shard
#
# ── WHY THREE PROCESSES ─────────────────────────────────────────────────────
#
# Nearly every app test is `@MainActor`, and a process has ONE main thread. In
# one `swift test` the whole suite queued on it: on CI (Oct 2026) every
# main-actor test finished ~1,560 s in, whatever its own cost, while the
# runner's other cores sat mostly idle — and only THEN did the serialised
# `LibraryEditPerfTests` (10,000-model books, a 9,800-model drive scan) get the
# main thread to itself, for another ~300 s that nothing ran beside. Three
# processes are three main threads:
#
#   perf  LibraryEditPerfTests alone. Its budgets time how long the MAIN THREAD
#         stalls, so a main thread that is not also a queue of 3,000 other
#         tests is a better measurement, not only a faster one. It is also the
#         one suite that points the whole process at a temp support folder
#         (`StoreReader.Build.supportFolderForTests`) — alone in its process,
#         no other test can read the book through that seam meanwhile.
#   a     KhaytAppTests suites A–N.
#   b     everything else: KhaytAppTests O–Z, KhaytCoreTests, KhaytMcpTests,
#         KhaytPreviewTests.
#
# NOTHING CAN FALL BETWEEN THEM: `a` is `--filter SPLIT`, `b` is `--skip SPLIT`
# — the same expression, so every test is in exactly one — and both skip PERF,
# which is the only thing `perf` runs. A new suite lands in `a` or `b` by its
# name; nothing here has to be told about it. The split point only balances
# the two halves (serial time on an M-series Mac, Oct 2026: ~270 s of app
# suites in `a`; ~265 s in `b`, plus KhaytCoreTests' ~95 s).
#
# `--ignore-lock`: three `swift test`s on one `.build` would otherwise wait for
# each other's lock on it, and run one after another. `--skip-build` means
# none of them writes there.
#
# `a` and `b` run under `nice`. Three processes keep CI's three cores busy,
# and `perf` is the one whose assertions are about time: a main-thread stall
# budget measured while two other processes take the CPU from it measures
# them. The first CI run without this took the 9,800-model scan from 197 s
# alone to 799 s beside the other two, and `perf` finished last by 216 s.
set -uo pipefail
cd "$(dirname "$0")/.."

PKG="mac/KhaytCore"
# The perf shard also takes the few tests that MEASURE TIME and flaked in the
# niced shards (CI audit of Dec 1, 72 h of runs): a wait under 100 ms measured
# 140-314 ms beside two niced processes, a timeout that a starved process
# overran. Here they run un-niced, one process, as their budgets assume.
# `a` and `b` skip this same pattern, so nothing falls between the shards.
PERF='LibraryEditPerfTests|SyncEngineTests/syncHasItsOwnEngine|BoundedProcessDrainTests/stderrKeptWithoutGrace|LanKeepAliveTests/idleGivesWay|LibraryTenThousandTests/facetRecount|SpotlightLedgerTests/firstLaunch'
SPLIT='^KhaytAppTests\.[A-N]'
OUT="${RUNNER_TEMP:-${TMPDIR:-/tmp}}/khayt-test-shards"
rm -rf "$OUT" && mkdir -p "$OUT"
# Crash reports written after this moment are this run's (see mac/crash-reports.py).
touch "$OUT/started"

shard() {
  local name=$1 niceness=$2; shift 2
  local start=$SECONDS
  nice -n "$niceness" swift test --package-path "$PKG" --skip-build --ignore-lock "$@" >"$OUT/$name.log" 2>&1
  echo $? >"$OUT/$name.status"
  echo "$((SECONDS - start))" >"$OUT/$name.seconds"
}

shard perf 0 --filter "$PERF" "$@" &
shard a 10 --filter "$SPLIT" --skip "$PERF" "$@" &
shard b 10 --skip "$SPLIT" --skip "$PERF" "$@" &
wait

failed=0
for name in perf a b; do
  status=$(cat "$OUT/$name.status" 2>/dev/null || echo 1)
  [ "$status" = 0 ] || failed=1
  if [ -n "${GITHUB_ACTIONS:-}" ]; then echo "::group::shard $name — exit $status, $(cat "$OUT/$name.seconds")s"; fi
  # The whole log only for a shard that FAILED: three passing logs were ~80 MB
  # a job (CI audit, Dec 1). A passing shard prints its last lines — the
  # count and the time; a failing one prints everything, as before.
  if [ "$status" = 0 ]; then tail -n 5 "$OUT/$name.log"; else cat "$OUT/$name.log"; fi
  if [ -n "${GITHUB_ACTIONS:-}" ]; then echo "::endgroup::"; fi
done

# The summary, outside the folded logs: each shard's count and time, and every
# failure, so a red run says what failed without opening a group.
echo
for name in perf a b; do
  echo "shard $name: exit $(cat "$OUT/$name.status"), $(cat "$OUT/$name.seconds") s"
  grep -E "Test run with [0-9]+ tests" "$OUT/$name.log" | sed 's/^/  /'
done
if [ "$failed" != 0 ]; then
  echo
  echo "FAILED:"
  grep -hE "✘|error:|fatal|Fatal|crashed|signal" "$OUT"/*.log | grep -v "^$" | head -200
  # A shard that died of a signal stops mid-line and rarely says why; macOS's
  # crash report does, to the file and line.
  if grep -q "exited with unexpected signal" "$OUT"/*.log; then
    echo
    echo "CRASH REPORTS:"
    sleep 10   # ReportCrash writes the report a moment after the process dies
    python3 mac/crash-reports.py "$OUT/started"
  fi
  exit 1
fi
