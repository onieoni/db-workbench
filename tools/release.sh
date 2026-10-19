#!/bin/zsh
# One-command release (docs/releases.md): tools/release.sh 0.7.4
# Before running: commit your changes, and write docs/release-notes/<version>.md.
# It bumps dbworkbench/version.py, runs the unit tests, pushes, waits for CI, fast-forwards `release`, tags,
# waits for the Release workflow, publishes the notes and verifies the app download (checksum + signature).
# Never force-pushes; stops at the first failure. Most of the time is GitHub Actions (CI ~3 min, Release ~5 min).
set -euo pipefail
cd "${0:A:h}/.."

version="${1:-}"
[[ "$version" =~ '^[0-9]+\.[0-9]+\.[0-9]+$' ]] || { echo "사용법: tools/release.sh <major.minor.patch>"; exit 2; }
notes="docs/release-notes/$version.md"
branch="$(git branch --show-current)"
step() { print -P "\n%F{cyan}▶ $1%f"; }

step "사전 확인 ($branch)"
[[ -f "$notes" ]] || { echo "릴리즈 노트가 없습니다: $notes"; exit 1; }
git diff --quiet && git diff --cached --quiet || { echo "커밋하지 않은 변경이 있습니다. 먼저 커밋하세요."; git status --short; exit 1; }
git rev-parse -q --verify "refs/tags/v$version" >/dev/null && { echo "태그 v$version이 이미 있습니다."; exit 1; }
gh auth status >/dev/null 2>&1 || { echo "gh 로그인이 필요합니다: gh auth login"; exit 1; }

step "버전 $version 커밋"
current="$(sed -n "s/^__version__ = '\(.*\)'$/\1/p" dbworkbench/version.py)"
if [[ "$current" != "$version" ]]; then
  sed -i '' "s/^__version__ = '.*'$/__version__ = '$version'/" dbworkbench/version.py
fi
.venv/bin/python -m unittest discover -s tests >/dev/null 2>&1 || { echo "단위 테스트 실패: .venv/bin/python -m unittest discover -s tests"; git checkout -- dbworkbench/version.py; exit 1; }
git add dbworkbench/version.py "$notes"
git diff --cached --quiet || git commit -qm "release: prepare version $version"
git push -q origin HEAD
sha="$(git rev-parse HEAD)"

step "CI 대기 (보통 3분)"
run=""
for _ in {1..30}; do run="$(gh run list --workflow ci.yml --commit "$sha" --limit 1 --json databaseId --jq '.[0].databaseId // empty')"; [[ -n "$run" ]] && break; sleep 4; done
[[ -n "$run" ]] || { echo "CI 실행을 찾지 못했습니다."; exit 1; }
gh run watch "$run" --exit-status >/dev/null || { echo "CI 실패: gh run view $run --log-failed"; exit 1; }

step "release 브랜치·태그 v$version"
git push origin HEAD:release
git tag -a "v$version" -m "DB Workbench v$version"
git push -q origin "v$version"

step "Release 워크플로 대기 (보통 4~5분)"
run=""
for _ in {1..30}; do run="$(gh run list --workflow release.yml --branch "v$version" --limit 1 --json databaseId --jq '.[0].databaseId // empty')"; [[ -n "$run" ]] && break; sleep 4; done
[[ -n "$run" ]] || { echo "Release 실행을 찾지 못했습니다."; exit 1; }
gh run watch "$run" --exit-status >/dev/null || { echo "Release 실패: gh run view $run --log-failed"; exit 1; }

step "릴리즈 노트·첨부 확인"
gh release edit "v$version" --notes-file "$notes" >/dev/null
gh release view "v$version" --json assets --jq '.assets[].name'

step "앱 내려받아 체크섬·서명 확인"
tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
gh release download "v$version" -p "DB-Workbench-$version-macos-arm64.zip*" -D "$tmp" >/dev/null
(cd "$tmp" && shasum -a 256 -c "DB-Workbench-$version-macos-arm64.zip.sha256" >/dev/null && ditto -x -k "DB-Workbench-$version-macos-arm64.zip" x)
app="$(find "$tmp/x" -maxdepth 2 -name '*.app' | head -1)"
codesign --verify --deep --strict "$app"
codesign -dr - "$app" 2>&1 | grep -o 'certificate leaf = H"[0-9a-f]\{8\}' || true

print -P "\n%F{green}✓ v$version 릴리즈 완료%f — 앱에서 업데이트 확인 → 업데이트"
