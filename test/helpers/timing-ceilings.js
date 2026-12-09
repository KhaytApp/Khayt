'use strict';
/**
 * Ceilings for the "stays linear" adversarial tests: WHAT IS PINNED IS THE SHAPE, NOT THE SPEED.
 *
 * Each of these tests exists for a scan that was quadratic: seconds on 200 KB, minutes on 10 MB.
 * Where a test has a ratio (8 MB under 4× linear from 1 MB), that is what catches it, on any
 * machine. The absolute ceilings only catch a catastrophe, even when 1 MB is slow too. They were
 * 50 ms, 1–2 s, which a loaded machine (a Swift build alongside, a busy CI runner, a load average
 * over 200 on Dec 2) crossed with nothing wrong. The same treatment as #2898 (mf-mesh).
 */
const FIFTY_KB_CEILING_MS = 500;
const EIGHT_MB_CEILING_MS = 10_000;
/**
 * The slack on the ratio (8 MB < k × 1 MB × 8 + slack). Where 8 MB takes ~25 ms, a slack of 20–50 ms
 * is smaller than one scheduler stall on a loaded machine (92 ms seen on correct code, Dec 2); the
 * quadratic scans these guard took SECONDS at 8 MB, so 250 ms still catches every one of them.
 */
const RATIO_SLACK_MS = 250;

/**
 * A single run with no ratio beside it: `nominalMs` is what it takes on a quiet machine (kept in
 * the call as the documentation it was); the test fails only at ten times that, still far under
 * what the quadratic bug it guards took.
 */
function ceiling(nominalMs) { return nominalMs * 10; }

module.exports = { FIFTY_KB_CEILING_MS, EIGHT_MB_CEILING_MS, RATIO_SLACK_MS, ceiling };
