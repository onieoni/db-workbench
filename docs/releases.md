# Release guide

Development branch pushes run CI; they do not create app releases. The private GitHub repository distributes source ZIPs and Apple Silicon native app ZIPs using GitHub Releases. The DB runtime, CLI logins, SSH keys and personal app data stay on each user’s PC. No public app server is provisioned.

## Prepare a release

1. Finish and test changes on the development branch. Increment `dbworkbench/version.py` with a strict `major.minor.patch` version. Update the README where behavior changed.
2. Commit and push the scoped changes. Wait for CI to pass.
3. Fast-forward the remote `release` branch to that verified commit (`git push origin HEAD:release`). Never force-push. If the branch diverged, reconcile it before releasing.
4. Create an annotated tag matching the version, for example `git tag -a v0.1.0 -m 'DB Workbench v0.1.0'`, then `git push origin v0.1.0`.
5. Wait for the Release workflow. It reruns offline tests/browser checks, verifies tag/version match and ancestry in `origin/release`, builds the allowlisted source archive and native app, runs packaged lifecycle/transaction/archive validation, creates a draft, uploads source ZIP/SHA256SUMS and native ZIP/checksum, then publishes it as latest. Repository visibility stays private.
6. Check the release files and a previous client version’s update status. Existing clients check at startup/every four hours or manually.

CI uses pinned official Actions and pinned Python/Playwright dependencies; it does not call company DBs or live AI CLIs. GitHub Actions private-repository usage is subject to the account’s included minutes/storage. No extra hosting subscription is configured.

## Failed publication

A failed build does not publish a release. Upload failures may leave a draft. Inspect the workflow first. If only an upload failed, remove that incomplete draft before retrying the run; do not change a published tag. If a code/workflow fix is needed, commit a new patch version and publish a new tag. Never rewrite a published version.

## Install and rollback

Installed macOS clients use **Update** to download, validate, stop gracefully, replace the app and restart with the same data directory. A standalone helper retains the old app until the new host/backend announces readiness. Failed replacement/startup triggers rollback. A server that has not stopped is never forcibly killed; if safe rollback is impossible, the backup is retained next to the installation as `.dbw-backup-<transaction>.app`. The helper displays a recovery notice. Stop remaining processes before manually restoring that backup.

An existing client without native update support needs one manual app installation first. Native updates require authenticated `gh`, a writable installation outside a mounted DMG, a compatible OS/architecture and a strictly newer version. Initial CI assets target arm64 only. The ZIP asset label must be `macOS >= <actual minimum>`; `tools/publish_native_assets.py` derives it from build metadata. Missing/incompatible native assets are not installable. Source-mode users can still obtain source ZIPs from the private release and run them manually in a new folder with the same `--data-dir`; the UI no longer offers a source download as if it installed the app.

Data, Keychain entries and custom DB_WORKBENCH_HOME are preserved. Memory-only passwords and unsaved result edits are not persisted by the updater. Review state-format compatibility before any future migration: rolling back the binary does not roll back user data.

## Native packaging and validation

See [macOS packaging](macos-app.md). A build emits the app, update ZIP, exact-name `.sha256` and build metadata `.json`; the default local build also emits a DMG. CI builds arm64 on `macos-15`, validates extraction with the production updater and uploads the native ZIP with its checksum only after tests pass. Metadata JSON is an intermediate CI artifact used to set the minimum-OS asset label. The native signature is ad-hoc, not Developer ID/notarized: publisher trust comes from the authenticated fixed private repository, not ad-hoc identity.

Runner architecture reference: [GitHub-hosted runners](https://docs.github.com/en/actions/reference/runners/github-hosted-runners). Official artifact actions are pinned to verified release commits. Development pushes do not advance `release`, create tags, publish binaries, or update an installed app.
