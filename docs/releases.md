# Release guide

Development branch pushes run CI; they do not create app releases. The private GitHub repository distributes source ZIPs using GitHub Releases. The DB runtime, CLI logins, SSH keys and personal app data stay on each user’s PC. No public app server is provisioned.

## Prepare a release

1. Finish and test changes on the development branch. Increment `dbworkbench/version.py` with a strict `major.minor.patch` version. Update the README where behavior changed.
2. Commit and push the scoped changes. Wait for CI to pass.
3. Fast-forward the remote `release` branch to that verified commit (`git push origin HEAD:release`). Never force-push. If the branch diverged, reconcile it before releasing.
4. Create an annotated tag matching the version, for example `git tag -a v0.1.0 -m 'DB Workbench v0.1.0'`, then `git push origin v0.1.0`.
5. Wait for the Release workflow. It reruns offline tests/browser checks, verifies tag/version match and ancestry in `origin/release`, builds the allowlisted archive, creates a draft, uploads the ZIP and SHA256SUMS, then publishes it as latest. Repository visibility stays private.
6. Check the release files and a previous client version’s update status. Existing clients check at startup/every four hours or manually.

CI uses pinned official Actions and pinned Python/Playwright dependencies; it does not call company DBs or live AI CLIs. GitHub Actions private-repository usage is subject to the account’s included minutes/storage. No extra hosting subscription is configured.

## Failed publication

A failed build does not publish a release. Upload failures may leave a draft. Inspect the workflow first. If only an upload failed, remove that incomplete draft before retrying the run; do not change a published tag. If a code/workflow fix is needed, commit a new patch version and publish a new tag. Never rewrite a published version.

## Install and rollback

Users need Python 3.9+, local DB/AI CLI prerequisites and authenticated GitHub CLI for private downloads. The app verifies the downloaded archive SHA-256, then offers a source ZIP. Extract into a new folder, stop the previous local server, and run `start.command` (or `zsh start.command`). Preserve the default app data directory, or pass the same custom `--data-dir`. Downloading does not install dependencies, mutate the old checkout, execute downloaded code, or restart a running process.

Keep the previous app folder for rollback. State format compatibility must be reviewed before future schema migrations; this release does not introduce a storage migration. Memory-only passwords need reentry after restart.

## Local macOS installer

The native app and DMG can be built locally using [macOS packaging](macos-app.md). This is separate from the source ZIP release workflow: a development push does not publish the DMG, create a tag, advance `release`, or install it. The current local build uses ad-hoc signing and is not notarized. Developer ID signing, notarization, binary release assets and automatic installation remain separate release work. Source ZIP updates do not replace an installed `.app`.
