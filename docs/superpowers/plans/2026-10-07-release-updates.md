# Release distribution and update notification plan

Goal: automate verified private GitHub releases and show version notifications/downloads in the existing local app. Desktop packaging and automatic installation remain deferred.

Architecture: standard-version Python constant; loopback update API invokes the locally authenticated GitHub CLI for the fixed personal repository. No credentials enter browser responses. A dedicated UI widget checks on startup/every four hours and supports manual checks, notes and verified ZIP downloads. Release files contain only allowlisted application files, never user data.

- [x] Test update version comparison, missing/auth-failed CLI, caching, malformed releases and checksum validation; test package contents and runnable entrypoint.
- [x] Implement version/update service and independent loopback routes; downloading does not modify app, DB or settings.
- [x] Implement sidebar notification, accessible details dialog, manual check/download, quiet offline behavior and fixture browser tests.
- [x] Add pinned official Actions CI and tag-triggered release workflow. Validate release branch ancestry, version/tag consistency, tests before publication, archive checksums and atomic draft publication.
- [x] Verify locally, review, commit/push development branch; wait for remote CI. Publish release branch and initial version tag, then verify actual release assets and authenticated older-client notification/download.

Review focus: no arbitrary repo/URL/commands from the browser; semver ordering; no newer-version claim on network failure; no tokens in stderr/JSON; no archive symlinks or personal state; no mutation of development checkout by download; CI must run without credentials, real DB or live AI.

Local verification: 141 Python tests, Python compilation, all JS syntax checks, SQL completion and five browser regression suites passed. Browser fixture stubs release checks; no real DB or AI was contacted. Archive entrypoint and exclusions verified.

Independent final review: clean; no actionable correctness, security, privacy or distribution blockers. Reviewer independently passed 21 focused tests.

Release outcome: development CI 37590129350 and release-branch CI 37590375716 passed. Release workflow 37590380854 attempt 2 passed and published v0.1.0 at commit 6ead24e. Verified the private release from a temporary 0.0.0 client through the actual browser notification and checksum-checked download. Published ZIP contains 25 allowlisted files (93,568 bytes); archive integrity passed.

Follow-up limitation: the existing cell-edit browser test intermittently timed out at the post-commit refresh-error scenario (browser_cell_edit.cjs:65). Reproduced once locally with the connection detail GET pending and no page errors. The same test passed in two branch CI runs, the release retry and three additional HTTP-traced local runs. Root cause is not established; no speculative production-code change or test-gate bypass was made. Add failure-time browser/server tracing if this recurs.
