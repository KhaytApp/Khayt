#!/usr/bin/env python3
"""Give every tracked file under the given paths a modification time taken
from its content (its git blob hash), so a restored DerivedData is reusable.

A fresh checkout stamps every file with the time of the checkout. Xcode's
incremental build compares modification times, so a DerivedData restored
from the cache would see every source as changed and recompile all of it:
the cache would cost its download and save nothing. Measured Dec 1 2026 on
the iPhone app: a re-clone with the same DerivedData recompiled ~415 files;
with these times, 0 — and a one-file change recompiled that file alone.

Identical content gets an identical time on every checkout; changed content
gets a different one. History is not needed (the checkout is shallow), and
no time is in the future. Symlinks are left alone.

Usage: scripts/ios-contract-mtimes.py <path>...   (from the repo root)
"""
import os
import subprocess
import sys

paths = sys.argv[1:] or ["."]
listing = subprocess.run(["git", "ls-files", "-s", "-z", "--", *paths],
                         capture_output=True, check=True).stdout
count = 0
for record in listing.split(b"\0"):
    if not record:
        continue
    meta, path = record.split(b"\t", 1)
    if os.path.islink(path) or not os.path.exists(path):
        continue
    blob = meta.split()[1].decode()
    stamp = 1_000_000_000 + int(blob[:7], 16)   # 2001-09-09 plus up to ~8.5 years
    os.utime(path, (stamp, stamp))
    count += 1
print(f"Content-derived times set on {count} files.")
