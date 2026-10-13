# Native Update and Fixed Result Rows Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. The user selected direct Codex implementation; do not dispatch Claude.

**Goal:** Install a verified macOS update, restart with the same settings, recover on failure, and keep result rows at exactly 32px.

**Architecture:** Retain the authenticated GitHub release service and add native-asset selection and preparation. A constrained Swift host bridge starts a standalone Swift replacement helper outside the app bundle; the helper waits for shutdown, replaces the bundle, observes new-host readiness, and restores the backup on failure. Grid rendering uses fixed-height content wrappers and a separate full-value editor.

**Tech Stack:** Python unittest, Swift Foundation/AppKit/WebKit, existing PyInstaller build, vanilla JavaScript/CSS, Playwright, GitHub Actions.

**Spec:** `docs/superpowers/specs/2026-10-13-native-update-design.md`

## Global Constraints

- Header and data rows are each fixed at 32px (사용자 승인: 행 높이 32px).
- Keep DB writes behind the existing explicit preview/confirm workflow; update never saves drafts or executes SQL.
- Preserve ~/.db-workbench, DB_WORKBENCH_HOME, and Keychain; do not distribute data or credentials.
- Only installed macOS apps can self-update. Source mode and unsupported OS/CPU combinations display an explanation.
- Use the fixed private repository `onieoni/db-workbench` through existing gh authentication; never accept arbitrary repository, command, or install path from web requests.
- Do not force-stop an active old server, request administrator elevation, tag/publish releases, or replace the user's installed app during implementation.
- Direct Codex implementation, no Claude. Commit and push verified development changes to the existing branch.

## Review Focus

1. Custom data paths with spaces/non-ASCII characters and restricted PATH must survive restart without shell interpolation (Tasks 2–3).
2. A valid ZIP checksum does not make escaping entries, external symlinks, or a mismatched bundle safe (Task 1).
3. Old-server shutdown taking longer than expected must leave the installed app untouched; readiness timeout must not permit two writers during rollback (Tasks 2–3).
4. A user can begin editing while a download is running; check drafts again before shutdown, including the active editor value (Tasks 3–4).
5. Multiline content, long headers, zoom, and editor resizing must not increase the 32px table row height or truncate copied data (Task 5).

## File responsibilities

- `dbworkbench/updates.py`: existing release client, native target metadata, exact asset selection and checksum validation.
- `dbworkbench/native_update.py` (new): archive bounds/path validation, safe staging, bundle metadata validation; never replace a running app.
- `dbworkbench/server.py`, `dbworkbench/desktop.py`: native-only preparation route/context, readiness protocol; retain HTTP guards.
- `tools/macos/UpdateCore.swift` (new): reusable validation, process coordination, replacement/rollback state machine.
- `tools/macos/UpdateHelper.swift` (new): standalone helper entry point, fixed manifest input, sanitized error reporting.
- `tools/macos/App.swift`: local-main-frame bridge, update lifecycle UI/termination, readiness acknowledgment and custom data path preservation.
- `dbworkbench/static/updates.js`, `index.html`, `app.js`: native update UI and draft/busy-state guard.
- `dbworkbench/static/result-grid.js`, `style.css`: fixed-height rendering, editor lifecycle, full-value access.
- `tools/build_macos.py`, `.github/workflows/release.yml`: complete app asset allowlist, helper build, native ZIP/checksum production and release gating.
- Tests and documentation named under each task belong to that task; no unrelated refactoring.

## Task 1: Prepare compatible, verified native update bundles

**Files:** Modify `dbworkbench/updates.py`; create `dbworkbench/native_update.py`, `tests/test_native_update.py`; extend `tests/test_updates.py`.

**Interfaces:**
- `NativeTarget(arch: str, macos: tuple[int, ...])` is a frozen value owned by the desktop host, not request JSON.
- `Updates(current=__version__, native_target=None)` keeps source behavior internally and exposes `installable: bool` in status.
- Native asset: `DB-Workbench-{version}-macos-{arch}.zip`; checksum asset: that exact name plus `.sha256`.
- `prepare_native(updates: Updates, version: str, directory: Path) -> Path` returns the validated staged `DB Workbench.app`. Only a currently available higher version is accepted.
- `validate_archive(archive: Path) -> None` performs the full pre-extraction entry validation and raises ValueError on rejection.
- Native archives: maximum 512 MiB compressed, 2 GiB expanded, 50,000 entries, no duplicate normalized paths or entries outside the app. Support only relative links resolving inside the bundle; reject symlink-ancestor writes.

- [ ] Write failing fixtures for missing native assets, CPU/OS mismatch, stale version, download failure, bad digest, duplicate/path-traversing ZIP entries, oversized expanded content and external links. Preserve existing source-download tests.

```python
def test_external_archive_path_is_rejected(self):
    with tempfile.TemporaryDirectory() as temporary:
        root = Path(temporary)
        archive = root / 'update.zip'
        with zipfile.ZipFile(archive, 'w') as out:
            out.writestr('../outside', 'not allowed')
        with self.assertRaises(ValueError):
            validate_archive(archive)  # new native_update function
        self.assertFalse((root / 'outside').exists())
```

- [ ] Run `.venv/bin/python -m unittest discover -s tests -p 'test_*update*.py'`; confirm new behavior fails before implementing.
- [ ] Implement bounded authenticated download to a private staging directory. Validate all archive entries before extraction; use macOS ditto only after validation, then walk extracted links again. Read Info.plist and validate identity `com.onieoni.dbworkbench`, version, executable, architecture and minimum OS. Run `codesign --verify --deep --strict` via argument arrays. SHA256 verification and metadata validation must both pass.

```python
name = f'DB-Workbench-{version}-macos-{target.arch}.zip'
if version_tuple(version) <= version_tuple(self.current):
    raise ValueError('새 버전만 설치할 수 있습니다.')
# Manifest must contain exactly one digest for the exact selected filename.
# Do not interpolate archive paths into shell commands.
```

- [ ] Repeat focused tests; assert failure removes staging contents and cannot modify any installed app. Commit `feat: prepare verified native update bundles`.

## Task 2: Implement standalone replacement and rollback

**Files:** Create `tools/macos/UpdateCore.swift`, `tools/macos/UpdateHelper.swift`, `tests/macos_update.swift`; extend `tests/test_macos_package.py` for build wiring in Task 6.

**Interfaces:** A Codable `UpdateManifest` contains formatVersion=1, transactionID, oldPID, oldBackendPID, installedApp, stagedApp, expectedVersion, dataDirectory and transactionDirectory. Manifest and helper are created by the host in a private directory outside the installed bundle. The web page cannot supply these fields.

`UpdateTransaction.run(manifest: UpdateManifest) throws` drives `waiting → replacing → starting → complete` or `restoring → failed`. An injected `UpdateOperations` interface provides `isRunning(pid:)`, `launch(app:dataDirectory:transactionDirectory:)`, `waitForReady(...)`, and file operations for deterministic fixtures. Production operations use Foundation APIs and absolute executable paths without a shell.

- [ ] Write a Swift command-line fixture harness with temporary dummy app directories. Verify no replacement while either old PID is alive, backup restoration after launch failure, destination permission failure before shutdown, and preservation of a data path containing spaces and Korean characters.

```swift
// Fixture operations report the old backend alive throughout the bounded wait.
let before = try Data(contentsOf: installed.appendingPathComponent("sentinel"))
do { try transaction.run(manifest: manifest); fatalError("expected refusal") }
catch { precondition(try Data(contentsOf: installed.appendingPathComponent("sentinel")) == before) }
precondition(operations.launchedApps.isEmpty)
```

- [ ] Compile/run the harness with `xcrun swiftc tools/macos/UpdateCore.swift tests/macos_update.swift -o /private/tmp/dbw-update-tests && /private/tmp/dbw-update-tests`; establish a failing test before implementation.
- [ ] Implement strict manifest/path/ownership checks. Reject read-only/translocated/DMG installation paths, symlink destinations, changed installed identity and unexpected staging ownership. Stage the replacement beside the destination to keep final renames on the same file system. Preserve a uniquely named backup until new readiness succeeds.
- [ ] Bound the old process wait to 120 seconds without killing it. Use a direct `Process` launch of the new host with explicit environment including DB_WORKBENCH_HOME; preserve host termination handling. Require a transaction-specific acknowledgment after the new backend is ready. On a 60-second readiness failure, request normal shutdown of that candidate and confirm its host and backend have exited before restoring/relaunching the old app. If they do not exit, preserve backup and report recovery required without starting a second server.

```swift
guard !operations.isRunning(pid: manifest.oldPID),
      !operations.isRunning(pid: manifest.oldBackendPID) else {
    throw UpdateError.oldApplicationStillRunning
}
// Recheck target identity immediately before the first rename.
// Retain backup on every error until restoration or confirmed new readiness.
```

- [ ] Add tests for forged acknowledgment, PID still alive during recovery, interrupted replacement, failed restoration, and cleanup only after success. Run harness and commit `feat: replace and recover macOS app updates`.

## Task 3: Connect native host, preparation service and lifecycle

**Files:** Modify `tools/macos/App.swift`, `dbworkbench/desktop.py`, `dbworkbench/server.py`; extend `tests/test_desktop.py`; create `tests/macos_update_host.swift`.

**Interfaces:**
- Native host derives target and data path before launching backend. Source servers never receive native update context.
- `POST /api/updates/prepare` with `{version}` prepares a bundle; response is `{status:'prepared', transactionID}`. Internal staging paths are retrieved by the trusted host through its own context, never supplied by JS.
- A WK message handler accepts only `requestUpdate` and `cancelUpdate` from the current loopback origin's main frame. `requestUpdate` accepts a strict version string only.
- `window.DBWorkbenchUpdate` exposes native availability and receives sanitized phase/error events. A native user script installs this bridge before page scripts.
- Host ready acknowledgment includes transactionID and its owned backend PID; write atomically only after validated backend-ready output. No credentials in acknowledgment or manifest.

- [ ] Write HTTP tests that source mode rejects preparation, wrong origin/header rejects requests, arbitrary path fields cannot change targets, and duplicate preparation is rejected. Extend lifecycle tests to verify a custom temporary data path survives a stop/start cycle.

```python
request = urllib.request.Request(url + '/api/updates/prepare',
    data=b'{"version":"0.2.0"}',
    headers={'Content-Type': 'application/json', 'X-DB-Workbench': '1'})
with self.assertRaises(urllib.error.HTTPError):
    urllib.request.urlopen(request, timeout=5)  # source/non-native context
```

- [ ] Implement context and preparation route using existing request protections; serialize preparation. Host independently retrieves/verifies its prepared transaction before launching the copied helper. Wire normal termination through the existing lifetime pipe, retaining server request draining and instance lock.
- [ ] Add a native harness that rejects subframe/external-origin messages, validates ready URLs, refuses duplicate update starts and confirms no termination before preparation succeeds. Ensure helper launch failure leaves the app running.
- [ ] Run focused Python desktop/update tests and compile/run the native harness. Commit `feat: coordinate native update and restart lifecycle`.

## Task 4: Replace download UI with update progress and draft protection

**Files:** Modify `dbworkbench/static/updates.js`, `index.html`, `app.js`, `result-grid.js`; update `tests/browser_updates.cjs`.

**Interfaces:** `window.DBWorkbenchBeforeUpdate()` returns boolean after flushing the active editor, checking request/busy state and confirming all tabs' unsaved drafts. Busy DB work blocks new update initiation; the host still drains in-flight requests before exit. Re-run this guard immediately before shutdown, because edits can occur during download.

- [ ] Replace the download browser test with a fake native bridge. Assert the button label `업데이트`, compatible available-only enablement, source-mode explanation, sanitized release notes, duplicate click suppression, failure recovery and no DB execution.

```javascript
await page.click('#download-update');
assert.equal(await page.locator('#download-update').innerText(), '업데이트');
assert.equal(await page.evaluate(() => window.updateRequests.length), 1);
assert.deepEqual(queries, []);
```

- [ ] Add a test which starts editing during download; when the native bridge announces ready-to-restart, dismiss draft confirmation and verify no shutdown request. Cover an active textarea whose value has not blurred yet.
- [ ] Implement a single-flight UI state machine and native callbacks. Use textContent for release/error text. Preserve retries on failure and disable rechecking during preparation. Remove source-ZIP instructions from the update dialog; explain automatic restart and memory-only credentials.

```javascript
if (!window.DBWorkbenchBeforeUpdate()) return;
// Only version is sent; native host owns paths, target and process identity.
window.webkit.messageHandlers.dbWorkbenchUpdate.postMessage({action:'requestUpdate', version});
```

- [ ] Run `node tests/browser_updates.cjs`, `node tests/browser_cell_edit.cjs` and JS syntax checks. Commit `feat: add in-app update progress and restart guard`.

## Task 5: Fix all result table rows at 32px

**Files:** Modify `dbworkbench/static/result-grid.js`, `style.css`; extend `tests/browser_cell_edit.cjs` and `tests/grid_model.cjs` only for changed model interfaces.

**Interfaces:** Keep ResultGrid.render and Draft APIs. Add `root.gridFinish()` so update guards can commit the active editor into the local draft without DB writes. Render full values into clipped `.grid-cell-value` wrappers; keep the model as the source for copy/export. Put the full-value textarea in a separate editor panel inside the grid root, outside table flow; label it with row and column and provide read-only full-value inspection for noneditable cells.

- [ ] Add browser assertions for long headers, multiline cells and a textarea containing multiple lines. Measure every header/data row after render, editing and resize; require 32px within 0.5px. Copy the multiline value and assert it is unchanged.

```javascript
const heights = await page.locator('.result-grid tr').evaluateAll(rows =>
  rows.map(row => row.getBoundingClientRect().height));
assert(heights.every(height => Math.abs(height - 32) < 0.5), heights.join(','));
```

- [ ] Implement fixed layout, explicit column widths, zero vertical cell padding, border-box wrappers and one-line ellipsis. Header labels use the same clipped wrapper. Do not rely on `tr { height:32px }` alone, because table content can increase minimum row height.

```css
.result-grid { table-layout:fixed; border-spacing:0; }
.result-grid tr { height:32px; }
.result-grid td, .result-grid th { padding-top:0; padding-bottom:0; }
.grid-cell-value { display:block; box-sizing:border-box; height:31px;
  line-height:31px; overflow:hidden; white-space:nowrap; text-overflow:ellipsis; }
```

- [ ] Preserve F2/type/double-click, Esc cancel, Tab/Enter movement, Alt+Enter, undo/redo, NULL and clipboard semantics. Ensure rendering a new tab removes the old editor and does not leave global listeners.
- [ ] Run browser cell editing, cross-connection tabs and workspace tests, plus `node tests/grid_model.cjs`; inspect a screenshot with long/multiline content. Commit `fix: keep result rows at 32 pixels while editing`.

## Task 6: Package, release-gate and verify the complete flow

**Files:** Modify `tools/build_macos.py`, `.github/workflows/release.yml`, `.github/workflows/ci.yml`, `tests/test_macos_package.py`, `docs/macos-app.md`, `docs/releases.md`, `docs/development-notes.md`, `README.md`.

- [ ] Extend asset fixture to include result-grid.js and assert every local script referenced by index.html exists in the staged app. Add tests for native ZIP naming, exact checksum manifest, exclusion of data, and helper presence.

```python
self.assertTrue((output / 'result-grid.js').is_file())
for script in re.findall(r'src="/static/([^"]+)"', html):
    self.assertTrue((output / script).is_file(), script)
```

- [ ] Compile helper separately with UpdateCore.swift; compile host with shared protocol/core code. Include both executables before sealing the app signature. Emit native ZIP using ditto with resource forks/symlinks preserved, plus exact-name `.sha256`. Retain existing local DMG output.
- [ ] Add an Apple Silicon macOS release build job with pinned build requirements and archive validation, using the existing pinned checkout/setup-python actions. Initially publish arm64 only; x86_64 clients receive unsupported/missing-compatible-build state. Verify the chosen runner label and artifact-action commit against official GitHub documentation before editing the workflow. Pass artifacts to the release publishing job through pinned artifact actions. Publish only after source CI and native validation succeed; leave any failed release as draft.
- [ ] Build locally into a fresh output directory: `.venv-macos/bin/python tools/build_macos.py --output /private/tmp/dbw-update-build-<unique> --app-only`. Verify signature, backend `--diagnose`, packaged desktop tests with DBW_DESKTOP_EXECUTABLE, and native update harnesses using temporary copies, never `/Applications/DB Workbench.app`.
- [ ] Document the one-time installation needed for currently installed versions without an updater, gh authentication, architecture/OS compatibility, same-data-path behavior, rollback and manual recovery. Record commands actually run and limitations.
- [ ] Run final regression checks:

```sh
.venv/bin/python -m unittest discover -s tests
.venv/bin/python -m compileall -q dbworkbench tests tools
node --check dbworkbench/static/app.js
node --check dbworkbench/static/updates.js
node --check dbworkbench/static/result-grid.js
node tests/grid_model.cjs
node tests/browser_updates.cjs
node tests/browser_cell_edit.cjs
node tests/browser_cross_connection_tabs.cjs
node tests/browser_workspace.cjs
```

- [ ] Review the full diff against the spec and review-focus cases. Fix material findings, repeat affected checks, then commit scoped packaging/docs and push `codex/initial-app` to origin without force. Report commit, actual test outcomes, and that no production release or installed-app replacement was performed.

## Plan self-review

All spec areas map to Tasks 1–6: preparation/identity checks (1), replacement and restoration (2), native lifecycle and settings (3), user flow and draft guard (4), row height (5), distributions and complete verification (6). Review-focus cases have explicit tests in their owning tasks. Execution method is already selected: direct Codex in this session. Written-plan review remains the final prerequisite before implementation under the active writing-plans skill.

## Execution result — 2026-10-13

Implemented directly by Codex. Preparation uses a native-host-owned backend CLI instead of an HTTP route; the web cannot supply installation paths. Native asset minimum-OS labels gate compatibility. Explicit candidate process groups allow safe rollback even before a readiness receipt, and helper cancellation remains single-flight until exit. See `docs/development-notes.md` for final test evidence, review fixes and release limitations. All six tasks are implemented and locally verified; actual release publication remains outside this task.
