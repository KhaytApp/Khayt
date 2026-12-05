# Release approval (desktop)

Pushing a `v*` tag runs **Build & Release** (`.github/workflows/release.yml`). Every installer is
built and uploaded into a **draft** release, then two jobs wait for the owner's approval:

| Job | What it does once approved |
|---|---|
| `publish` | uploads the Linux files and makes the release public (the update feed sees it from then on) |
| `submit-store` | submits the MSIX to the Microsoft Store (stable releases only) |

Both run in the `release` GitHub environment. The approval is given in the Actions run
("Review deployments" → Approve). Rejecting leaves the draft; cut a new tag rather than re-running
a completed release (see the comment above `submit-store`).

## Repository settings (Settings → Environments → `release`)

- **Required reviewers:** the owner. Nobody else can approve.
- **Prevent self-review:** off, so the owner can approve a release he tagged himself.
- **Deployment branches and tags:** "Selected branches and tags", with the tag rule `v*`, so only a
  release tag can run these jobs in this environment.
- **Wait timer:** none.
- **Environment secrets:** none needed. The jobs keep using the repository secrets they use today.

Until the environment exists and has a reviewer, GitHub creates it on first use **without**
protection, and releases publish as they did before. Configure it before relying on the gate.

Not covered here: the Mac lane's own workflows (`mac-release.yml`, `mac-publish.yml`) and the Bed
Ready jobs at the end of `release.yml`, which are dispatched by hand.
