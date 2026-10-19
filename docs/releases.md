# Release guide

Development branch pushes run CI; they do not create app releases. The private GitHub repository distributes source ZIPs and Apple Silicon native app ZIPs using GitHub Releases. The DB runtime, CLI logins, SSH keys and personal app data stay on each user’s PC. No public app server is provisioned.

## Prepare a release

1. Finish and test changes on the development branch. Increment `dbworkbench/version.py` with a strict `major.minor.patch` version. Update the README where behavior changed.
2. Commit and push the scoped changes. Wait for CI to pass.
3. Fast-forward the remote `release` branch to that verified commit (`git push origin HEAD:release`). Never force-push. If the branch diverged, reconcile it before releasing.
4. Create an annotated tag matching the version, for example `git tag -a v0.1.0 -m 'DB Workbench v0.1.0'`, then `git push origin v0.1.0`.
5. Wait for the Release workflow. It reruns offline tests/browser checks, verifies tag/version match and ancestry in `origin/release`, builds the allowlisted source archive and native app, runs packaged lifecycle/transaction/archive validation, creates a draft, uploads source ZIP/SHA256SUMS and native ZIP/checksum, then publishes it as latest. Repository visibility stays private.
6. Check the release files and a previous client version’s update status. Existing clients check at startup/every four hours or manually.

Native app signing: when the repository secrets `DBW_CODESIGN_P12` and `DBW_CODESIGN_P12_PASSWORD` exist, the Release workflow imports the fixed self-signed certificate "DB Workbench Code Signing" into a temporary keychain and signs the app, backend and update helper with it. The certificate has no Apple Team ID, so macOS still asks for the Mac password once after each update the first time a saved DB password is read (Keychain items are bound to the build hash); avoiding that needs Developer ID signing, which is not used. Without the secrets the build is ad-hoc. Keep the same certificate across releases; replacing it makes users approve Keychain access again. See [macOS packaging](macos-app.md).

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

## 한 번에 릴리스 (tools/release.sh)

변경을 모두 커밋하고 `docs/release-notes/<버전>.md`를 쓴 뒤 실행한다. 아래 수동 절차를 그대로 자동으로 진행한다: 버전 수정 → 단위 테스트 → 커밋·푸시 → CI 대기 → `release` 브랜치 fast-forward → 태그 → Release 워크플로 대기 → 노트 등록 → 앱 내려받아 체크섬·서명 확인. 강제 푸시하지 않으며 실패하면 그 자리에서 멈춘다.

```sh
tools/release.sh 0.7.4
```

전체 시간은 대부분 GitHub Actions 대기다(CI 약 3분, Release 약 4~5분: 태그 기준으로 테스트를 다시 돌리고 앱을 빌드·서명·검증). 명령 자체는 몇 초면 끝난다.

## 수동 릴리스 예시

프로젝트 폴더에서 Git 및 GitHub CLI(`gh`) 인증을 마친 뒤 진행한다. 아래 `0.2.2`는 예시이며 다음 릴리스에서는 **아직 게시하지 않은 새 버전**으로 바꾼다.

1. `dbworkbench/version.py`의 버전을 바꾸고 `docs/release-notes/<버전>.md`에 변경 내용을 작성한다. 관련 기능 테스트와 필수 검사를 실행한다.

   ```sh
   .venv/bin/python -m unittest discover -s tests
   .venv/bin/python -m compileall -q dbworkbench tests
   node --check dbworkbench/static/app.js
   node tests/browser_grid_height.cjs
   ```

2. 변경 파일만 커밋하고 개발 브랜치를 푸시한다. `git diff`로 다른 작업이 섞이지 않았는지 확인한다.

   ```sh
   git diff
   git add dbworkbench/version.py docs/release-notes/0.2.2.md
   git commit -m "release: prepare version 0.2.2"
   git push origin HEAD
   gh run list --workflow ci.yml --branch codex/initial-app --limit 5
   ```

3. 목록에서 **현재 커밋**의 CI 실행 ID를 찾아 `gh run watch <실행ID> --exit-status`로 성공을 확인한다. 실패하면 여기서 멈추고 원인을 수정한다. 성공 후에만 아래를 실행한다.

   ```sh
   git push origin HEAD:release
   git tag -a v0.2.2 -m "DB Workbench v0.2.2"
   git push origin v0.2.2
   gh run list --workflow release.yml --limit 5
   ```

4. 해당 태그의 Release 실행도 `gh run watch <실행ID> --exit-status`로 확인한다. 성공 후 변경 내역을 등록하고 첨부 파일을 확인한다.

   ```sh
   gh release edit v0.2.2 --notes-file docs/release-notes/0.2.2.md
   gh release view v0.2.2
   ```

   네이티브 앱 ZIP과 해당 `.sha256`, 소스 ZIP과 `SHA256SUMS`가 있어야 한다. 앱에서 **업데이트 확인**으로 새 버전을 확인한다. 릴리스만 게시하면 실행 중인 앱이 즉시 교체되지는 않는다. 실제 설치는 앱의 **업데이트** 버튼으로 진행한다.

`release` 푸시가 거부되면 강제 푸시하지 않는다. 이미 게시된 태그를 삭제하거나 덮어쓰지 않으며 수정은 다음 패치 버전으로 릴리스한다.
