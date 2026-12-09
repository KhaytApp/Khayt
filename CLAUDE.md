# CLAUDE.md

Notes for agents working in this repository. [CONTRIBUTING.md](./CONTRIBUTING.md) covers the
human workflow (setup, sign-off, code areas); this file covers what the repo *enforces*, which
is the part that silently wastes a session if you don't know it.

## `main` is protected — and it is a ruleset, not classic branch protection

`gh api repos/KhaytApp/Khayt/branches/main/protection` returns **404 Branch not protected**.
That is not the answer: protection lives in a **repository ruleset** named `Protect main`
(id `16949689`, enforcement `active`, targeting `~DEFAULT_BRANCH`). Read the rules that
actually apply with:

```bash
gh api repos/KhaytApp/Khayt/rules/branches/main
```

Rules in force:

| Rule | Effect |
|---|---|
| `deletion` | `main` cannot be deleted |
| `non_fast_forward` | no force-push to `main` |
| `required_status_checks` (**strict**) | the required checks must pass **and** the branch must be up to date |
| `merge_queue` (since Nov 26 2026) | a PR lands through the queue, which re-tests it on top of the latest `main`; `strict` is off |

Required checks — all come from [`.github/workflows/ci.yml`](.github/workflows/ci.yml):

- `Changelog entry`
- `Syntax check`
- `E2E smoke (Electron)`
- `DCO sign-off`
- `Mac app tests`

There are **five**, and this list said four for long enough to be worth a warning: `Mac app
tests` was required all along and simply went unrecorded here, so a session that trusted the
list read a red Swift check as advisory and went looking for why its PR would not merge.
Read the ruleset, not this file, when the two disagree — the command is three lines up.

`Mac app tests` is the one that surprises a JavaScript-only session, because it is **not**
path-filtered: a PR touching nothing but `lib/` still has to satisfy it. It runs `swift
build`, `swift test` and the guard that `mac/KhaytCore/Sources/KhaytCore/JS/` has not drifted
from `lib/`. **161** modules are copied into that bundle, and **24** of them are pinned
harder still — `KhaytCoreTests` loads the real file out of `lib/` and asserts the Swift agrees
with it, so the JavaScript is the fixture (see `Tests/KhaytCoreTests/Parity.swift`). Change
one of those and the check that blocks your merge is a Swift one. Run it before pushing:

```bash
bash mac/sync-js.sh && swift test --package-path mac/KhaytCore
```

`bypass_actors` is **empty**, so nobody is exempt. `gh pr merge --admin` is refused with
`Repository rule violations found` even for a repo admin — verified by attempting it, not
inferred from config. Rulesets have no "include administrators" toggle: exemption exists only
if a principal is explicitly listed, and none is.

### What this means in practice

- **Never `git checkout -b` from wherever HEAD happens to be.** Branch explicitly:
  ```bash
  git fetch origin main && git checkout -B <branch> origin/main
  ```
  Worktrees here sit on long-lived session branches that can be dozens of commits behind
  `main`. A PR opened from a stale base is `mergeStateStatus=BEHIND` and cannot merge under
  the strict rule, so the mistake surfaces only at merge time.
- **Direct pushes to `main` are effectively blocked** — required checks cannot have run on a
  commit that has not been pushed. Everything lands by PR. Release *tags* are unaffected, so
  the `vX.Y.Z` tagging flow in [VERSIONING.md](./VERSIONING.md) still works.
- **Since Nov 26 2026 `main` has a merge queue.** `gh pr merge` does **not** queue a PR here: with
  auto-merge off it fails (`enablePullRequestAutoMerge`). Queue a green PR with GraphQL
  `enqueuePullRequest(input:{pullRequestId, expectedHeadOid})`; the queue runs CI on it on top of the
  latest `main` (a `merge_group` event) and squash-merges it. A PR no longer has to be up to
  date to merge, so no rebase-and-wait just for BEHIND. Stacked children: the queue does
  not delete the parent's branch, so a child PR stays open; retarget it to `main` once the
  parent lands, then delete the parent's branch. The notes below about BEHIND describe the pre-queue rules.
- **`gh pr merge --auto` does not work here.** Auto-merge is switched off at the repository
  level, so the flag fails outright:

  ```
  GraphQL: Auto merge is not allowed for this repository (enablePullRequestAutoMerge)
  ```

  Confirmed with `gh api repos/KhaytApp/Khayt --jq .allow_auto_merge` → `false`, after the
  flag was tried and refused. Wait for green and merge yourself:

  ```bash
  gh pr checks <n> --watch && gh pr merge <n> --squash --delete-branch
  ```

  `--delete-branch` is worth passing every time: `delete_branch_on_merge` is also `false`, so
  nothing tidies up on its own.
- **When `main` moves under an open PR**, bring the branch up to date yourself and let CI
  rerun — the merge is refused until it is current. GitHub's **Update branch** button is not
  available either (`allow_update_branch` is `false`), so it is `git rebase origin/main` (or
  `git merge origin/main`) and a push. Expect this: with checks taking ~5 minutes and `main`
  moving several times an hour, a PR can go `BEHIND` *while its own checks are running*.

### Required: `LAN server and companion models` (the iPhone build and tests)

`.github/workflows/ios-contract.yml` builds KhaytCore for iOS, builds the iPhone app and runs its
unit tests. It used to be path-filtered and optional, because a required check that never reports
blocks a PR forever. Since Nov 2026 the workflow has **no path filter**. Its `ios-relevant` job
decides, like `mac-relevant` in ci.yml, and the iPhone job is SKIPPED by its own `if:` when a PR
touches nothing the phone builds from. A skipped job still reports, and a required check counts it
as passing. The relevant paths are `ios/`, `mac/KhaytCore/`, `lib/lan-server.js`,
`renderer/analytics.js` and `scripts/ios-contract-*`.

### PRs run the Mac and iPhone jobs only with `full-ci` or a risky path (since Dec 1 2026, #2857)

On a **pull request**, "Mac app tests" and the iPhone job run only when the PR has the `full-ci`
label or touches a risky path: KhaytCore sources (the synced `JS/` copies count too, since #3097),
`ios/`, the workflows, the Swift package files, or a `lib/` file whose synced Mac copy was not
updated. Otherwise both show *skipped*, which passes, and the **merge queue is the real gate**
(it always runs them). Run `swift test` before queueing anything under `mac/`, and add `full-ci`
when in doubt. The rule lives in `scripts/ci-full-gate.sh`. Push stacked branches only after
their parent merges: the 5 macOS runners are shared by the whole queue.

## Sign-off is enforced — commit with `-s`

Every non-merge commit in a PR must carry a `Signed-off-by` trailer whose email matches its own
author, or `DCO sign-off` fails. Use `git commit -s`; to fix a branch after the fact,
`git rebase --signoff origin/main`.

The email has to be the **author's**, because the DCO is the author certifying their own work.
The usual real-world failure is a commit made in the GitHub web UI, which authors as
`…@users.noreply.github.com` while local `git config` says something else — the guard prints
both addresses when they disagree, rather than just refusing.

Merge commits are exempt on purpose: `main` is strict, so a stale PR gets an "Update branch"
merge commit written by GitHub that nobody can sign. See [`scripts/check-dco.js`](scripts/check-dco.js).

## `KhaytCore` is shared with the phone now — it is not a Mac-only package

This is the one thing in this repo that is easy to break from the outside and
impossible to notice from inside a Mac session.

`mac/KhaytCore` builds for **macOS and iOS**. `ios/KhaytCompanion` links the
`KhaytCore` product and computes the shop's money with it, which is the whole
reason there is no second tax engine written in Swift. The path is not obvious
from the directory name: a package under `mac/` ships inside the iPhone app.

**Four things silently un-ship the phone.** None of them fails a Mac build, and
`swift build` in `mac/KhaytCore` will look perfectly green for all four:

| Change | What it does to the phone |
|---|---|
| `import AppKit` / `Cocoa` / any macOS-only framework in `Sources/KhaytCore/` | the iOS build stops compiling |
| dropping `.iOS("26.0")` from `platforms:` in `Package.swift` | the companion cannot resolve the package at all |
| moving a file **out** of `Sources/KhaytCore/` into `Sources/KhaytApp/` | the phone loses the type; `StoreWriter` is the live example — the phone writes its book through it |
| a macOS-only API inside an otherwise portable file | compiles here, fails against the iOS SDK |

`KhaytCoreIsPortableTests` in `KhaytCoreTests` catches the first two in the
ordinary Mac test run, so `swift test` is enough to be told. It cannot catch the
last one, because only a compiler with the iOS SDK can — for that, build it:

```bash
xcodebuild -scheme KhaytCore -destination 'generic/platform=iOS' \
  -derivedDataPath /tmp/kc-ios build          # from mac/KhaytCore
```

`.github/workflows/ios-contract.yml` runs that on CI for any PR touching
`mac/KhaytCore/`, so a Mac-side change that breaks the phone fails a required
check on the PR that made it.

**Moving logic out of JavaScript into Swift is the common case here, and it is
fine** — that is what the `Mac: work out X natively` commits do. Put the Swift in
`Sources/KhaytCore/`, not `Sources/KhaytApp/`, unless it genuinely needs AppKit.
A rule that lands in `KhaytApp` is a rule the phone has to ask the Mac for.

## Several parts of this repo are worked on in parallel — check who else owns what

This repo is not one app. Five products share it, and they are edited
concurrently, so a change that looks local often is not.

| Area | What it is |
|---|---|
| `main.js`, `preload.js`, `lib/`, `renderer/` | the Electron desktop |
| `mac/` | the native Mac app — **and `mac/KhaytCore` also ships inside the iPhone app**, see the section above |
| `ios/` | the companion |
| `renderer/bedready-*`, `lib/bedready-data.js`, `electron-builder.bedready.js` | **Bed Ready** — a separate product built from this same Electron codebase |
| `lib/makerrun-*.js` | the MakerRun integration |

`khayt-cloud/` and `khayt-website/` sit inside this folder but are **their own
git repositories** and are gitignored here. Changing them is a different repo
with different rules; nothing in this file applies to them.

**What this means in practice:**

- **Write your changelog entry in `changelog.d/<branch>.md`, not `CHANGELOG.md`.**
  Everyone appending to `[Unreleased]` conflicted on every merge; a file of your
  own never does. The cut folds them in (`npm run changelog:fold`, VERSIONING
  step 0), and a release PR is refused while any wait. `CHANGELOG.md` itself is
  still edited directly for a `### Before you update` item, and at the cut.
  Checks still take 8–12 minutes and a busy day moves `main` faster than that,
  so prefer one larger PR over several small ones.
- **Put new CSS in `renderer/css/<feature>.css`, not at the end of `renderer/styles.css`.**
  Every PR appended there, so any two in the queue collided and one was dropped as
  CONFLICTING. Link the file in the alphabetical `features css` block of `renderer/index.html`
  (and `bedready.html` if Bed Ready shows it); `test/css-folder.test.js` holds `styles.css` to
  a ceiling. See `renderer/css/README.md`.
- **`lib/` is shared by four of the five.** A change there reaches the desktop,
  Bed Ready, the LAN API and — through `/api/store` — the phone. `lib/store-secret-paths.js`
  is the sharpest example: it decides what is masked before a book is handed to
  any device, so removing a path from it leaks that secret to every paired phone.
- **The LAN API has two implementations that are not the same.** `lib/lan-server.js`
  serves the full surface; the native Mac's `LanServer.swift` serves `/api/status`,
  `/api/queue`, `/api/store`, the customer intake, quotes, tracking, the calendar
  the Salla/Zid order webhooks, the SMSA/Aramex/SPL carrier webhooks, and (since
  Nov 2026) the REST routes (`/api/orders`, `/api/inventory`, `/api/clients`,
  `/api/waiting-list`, `/api/waste`, `/api/machines`) and the printer webhook,
  whose rules are `lib/lan-rest.js` for both. Since #2385 it also serves
  `POST /api/quote` (the same `lib/lan-rest.js quotePart`) and `POST /api/expense`
  (a signed, enrolled phone only, where the desktop takes the owner PIN). It
  still does not run the public tunnel: that is the desktop's alone. Do not
  assume a route exists on both, or behaves the same on both. [`docs/LAN_API.md`](docs/LAN_API.md) marks which is which.
- **`scripts/ios-contract-capture.mjs` must be fixed against what the desktop
  actually writes, not what seems reasonable.** It built its fixture with
  `priority: 'high'` while `lib/order-new.js` writes `priority: false` on every
  order — so the guard certified a wire contract that held only inside the guard,
  and the phone's queue screen could not decode a single real shop's queue. If
  you change what a record holds in `lib/`, change the fixture with it.
