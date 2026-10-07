# Release distribution and update notification plan

Goal: automate verified private GitHub releases and show version notifications/downloads in the existing local app. Desktop packaging and automatic installation remain deferred.

Architecture: standard-version Python constant; loopback update API invokes the locally authenticated GitHub CLI for the fixed personal repository. No credentials enter browser responses. A dedicated UI widget checks on startup/every four hours and supports manual checks, notes and verified ZIP downloads. Release files contain only allowlisted application files, never user data.

- [x] Test update version comparison, missing/auth-failed CLI, caching, malformed releases and checksum validation; test package contents and runnable entrypoint.
- [x] Implement version/update service and independent loopback routes; downloading does not modify app, DB or settings.
- [x] Implement sidebar notification, accessible details dialog, manual check/download, quiet offline behavior and fixture browser tests.
- [x] Add pinned official Actions CI and tag-triggered release workflow. Validate release branch ancestry, version/tag consistency, tests before publication, archive checksums and atomic draft publication.
- [ ] Verify locally, review, commit/push development branch; wait for remote CI. Publish release branch and initial version tag, then verify actual release assets and authenticated older-client notification/download.

Review focus: no arbitrary repo/URL/commands from the browser; semver ordering; no newer-version claim on network failure; no tokens in stderr/JSON; no archive symlinks or personal state; no mutation of development checkout by download; CI must run without credentials, real DB or live AI.

Local verification: 141 Python tests, Python compilation, all JS syntax checks, SQL completion and five browser regression suites passed. Browser fixture stubs release checks; no real DB or AI was contacted. Archive entrypoint and exclusions verified.

Independent final review: clean; no actionable correctness, security, privacy or distribution blockers. Reviewer independently passed 21 focused tests.
