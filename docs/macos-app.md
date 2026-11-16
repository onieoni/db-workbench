# macOS 앱 패키징

기존 Python 실행기·HTTP 안전 경계·웹 화면을 Swift AppKit/WKWebView 창으로 감싼 개인용 앱이다. Python과 DB 드라이버를 PyInstaller onedir로 포함하며 Applications에 드래그하는 DMG를 만든다. 사내 DB나 참조 문서에 접근하지 않고 빌드할 수 있다.

## 설치와 실행

- DMG를 열고 `DB Workbench.app`을 Applications 폴더에 복사한다. 디스크 이미지를 추출한 뒤 복사한 앱을 실행한다.
- 2026-10-12 로컬 산출물은 Apple Silicon, macOS 26 이상이다. macOS 26.6.2에서 확인했다. `Info.plist`의 최소 버전은 내장 Mach-O 파일의 실제 배포 대상 중 가장 높은 값이다. 이전 macOS·Intel 지원은 호환 Python/라이브러리로 별도 빌드·검증해야 한다.
- 릴리스(0.4.0부터)는 고정된 **자체 서명 코드 서명 인증서** "DB Workbench Code Signing"으로 앱·백엔드(`Resources/backend/db-workbench-server`)·업데이트 도우미를 서명한다. 키체인을 읽는 프로세스는 백엔드라서 백엔드에도 고정 식별자 `com.onieoni.dbworkbench.backend`로 서명한다. 빌드마다 서명 요구 조건(식별자 + 인증서)은 같지만, 이 인증서에는 Apple Team ID가 없다. macOS는 Team ID가 없는 앱이 만든 키체인 항목을 빌드 해시(`cdhash`) 단위로 묶기 때문에, **업데이트할 때마다 저장된 DB 비밀번호를 처음 읽을 때 Mac 암호를 한 번 묻는다.** 입력하면 그 버전에서는 다시 묻지 않는다. 묻지 않게 하려면 Apple Developer ID 서명(Team ID)이 필요하며, 2026-10-19 이 방식(업데이트 후 한 번 입력)을 유지하기로 했다. `/usr/bin/security`로 바꾸면 묻지 않지만 같은 사용자의 다른 프로그램도 확인 없이 읽을 수 있어 쓰지 않는다.
  - 인증서 비밀 키(.p12)와 암호는 만든 사람의 `~/.db-workbench-signing/`(본인만 읽기)과 GitHub 저장소 비밀값 `DBW_CODESIGN_P12`, `DBW_CODESIGN_P12_PASSWORD`에만 있다. 저장소·앱 데이터에는 넣지 않는다. 비밀값이 없으면 릴리스 빌드는 이전처럼 ad-hoc 서명으로 진행한다.
  - 인증서를 바꾸면 서명 신원이 바뀌어 사용자에게 키체인 허용을 다시 묻는다. 만료(2036-10) 전에는 교체하지 않는다.
  - 로컬 빌드에서 같은 서명을 쓰려면 .p12를 임시 키체인에 가져와 검색 목록에 잠시 추가한 뒤 `DBW_CODESIGN_IDENTITY`(인증서 SHA-1 또는 이름)와 `DBW_CODESIGN_KEYCHAIN`을 지정해 `tools/build_macos.py`를 실행한다. 지정하지 않으면 ad-hoc 서명이다.
- 자체 서명 인증서는 Apple이 신뢰하는 인증서가 아니어서 Gatekeeper 경고는 ad-hoc과 같다. Apple 공증은 하지 않았다. 경고가 나오면 출처를 확인한 후 시스템 설정 → 개인정보 보호 및 보안 → 그래도 열기를 사용할 수 있다. 시스템 보안 정책을 전역으로 해제하지 않는다.
- 기본 데이터는 `~/.db-workbench`에 유지된다. `DB_WORKBENCH_HOME` 환경변수로 별도 위치를 사용할 수 있다. 기존 터미널 서버는 먼저 종료한다. 앱·CLI 모두 데이터 폴더별 파일 잠금을 사용한다. 이전 버전의 서버는 이 잠금을 모를 수 있으므로 반드시 수동 종료한다.
- 앱 메뉴의 ⌘Q 또는 창 닫기를 누르면 종료 여부를 확인한다. 실행 중인 HTTP 요청을 마친 뒤 서버를 닫는다. DB/AI 요청이 진행 중이면 잠시 기다릴 수 있다. 메모리 비밀번호는 재실행 후 다시 입력해야 한다. 강제 종료 중 DB 작업의 결과는 실제 상태를 확인하고 재시도한다.
- Codex/Claude CLI·로그인은 각 Mac에 필요하다. 기본 CLI 검색 위치는 `/opt/homebrew/bin`, `/usr/local/bin`, `~/.local/bin`, `~/.npm-global/bin`과 상속한 PATH다. 사용자 셸 시작 파일은 실행하지 않는다. Node 기반 CLI에는 로컬 Node 실행 환경도 필요하다.
- 파일 저장은 macOS 저장 창을 사용한다. 내보낸 SQL/Markdown은 사용자 선택 위치에 0600 권한으로 저장한다. 실패한 다운로드가 기존 파일을 덮어쓰지 않도록 임시 파일을 완성한 후 교체한다.

## 빌드

macOS 및 Xcode Command Line Tools가 필요하다. 앱과 같은 CPU용 Python 3.13 가상환경을 권장한다. Python 자체의 최소 macOS 버전이 배포 대상보다 높지 않은지 확인한다. 이 저장소의 개발용 `.venv`와 빌드 환경은 분리한다.

```sh
python3.13 -m venv .venv-macos
.venv-macos/bin/python -m pip install -r tools/macos/requirements-build.lock
npm ci --prefix frontend && npm run build --prefix frontend   # React UI → dbworkbench/static/ui/ (required asset)
.venv-macos/bin/python tools/build_macos.py --output dist/macos
```

출력은 `DB Workbench.app`, `DB-Workbench-<version>-macos-<arch>.dmg`, DMG SHA-256 파일과 네이티브 업데이트 ZIP·체크섬·빌드 메타데이터 JSON이다. 기존 출력 앱이 있으면 덮어쓰지 않으므로 다른 출력 폴더를 지정한다. `--app-only`는 DMG 없이 앱과 업데이트 ZIP·체크섬·메타데이터를 만든다. `build/`, `dist/`, `.venv-macos/`는 Git에서 제외한다.

앱 코드의 import 그래프와 명시한 정적 파일만 포함한다. 개인 데이터·문서 저장소·SSH 키·로그인 정보·설정 JSON을 복사하지 않는다. CA 인증서는 고정 버전 certifi에서 포함하며 frozen 런타임에만 적용한다. 명시적인 `SSL_CERT_FILE` 설정은 유지한다. 연결별 사설 CA 지정도 기존 동작을 유지한다. 앱 안의 `BUILD-INFO.txt`, `THIRD_PARTY_NOTICES.txt`, `INSTALL.txt`에서 빌드 요구사항·라이선스·안내를 확인할 수 있다.

## 실행 구조와 안전 경계

네이티브 호스트는 stdin 파이프로 내장 서버의 수명을 관리하고, stdout 준비 메시지의 `127.0.0.1` URL만 받아 표시한다. 호스트가 사라지면 stdin EOF로 서버를 정리한다. 서버는 사용 가능한 임의 포트를 바인딩하며 기존 Host/Origin·전용 API 헤더 검사를 유지한다. 개인 상태 잠금은 서버가 닫힐 때까지 유지한다. 데스크톱 HTTP 소켓의 유휴 읽기/쓰기 대기는 5초로 제한한다.

웹뷰는 비영구 저장소를 사용하며 자신의 로컬 origin과 그 origin의 Blob 다운로드만 허용한다. 외부 HTTP 링크의 직접 클릭은 기본 브라우저로 연다. 네이티브 SQL 실행 권한이나 JavaScript 파일 시스템 브리지는 추가하지 않는다. SQL 검증·변경 미리보기·일회용 토큰·명시적 적용 절차는 기존 서버가 계속 담당한다.

## 검증

```sh
.venv/bin/python -m unittest discover -s tests
PYTHONPYCACHEPREFIX=build/pycache .venv/bin/python -m compileall -q dbworkbench tests tools
node --check dbworkbench/static/app.js
node tests/sql_completion.cjs
DBW_DESKTOP_EXECUTABLE="$PWD/dist/macos/DB Workbench.app/Contents/Resources/backend/db-workbench-server" \
  .venv/bin/python -m unittest discover -s tests -p test_desktop.py -v
"dist/macos/DB Workbench.app/Contents/Resources/backend/db-workbench-server" --diagnose
codesign --verify --deep --strict "dist/macos/DB Workbench.app"
hdiutil verify dist/macos/DB-Workbench-0.1.0-macos-arm64.dmg
```

진단 명령은 DB에 접속하지 않고 드라이버·SQL 방언·Keychain 백엔드 import와 TLS 인증서 로딩을 확인한다. 실제 Keychain 읽기/쓰기는 하지 않는다. 패키지 회귀 테스트는 임시 빈 데이터·축소한 PATH·프로젝트 밖 작업 경로로 내장 서버를 실행하고 HTTP 경계, 부모 종료, SIGTERM, 중복 실행과 유휴 클라이언트 종료를 확인한다. 실제 DB/SSH/AI 서비스 통합 검증은 별도 대상 승인이 필요하다.

네이티브 저장 창 회귀 확인은 `tests/macos_smoke.swift`를 `tools/macos/App.swift`, `tools/macos/NativeUpdates.swift`, `tools/macos/UpdateCore.swift`와 함께 컴파일하고 **테스트용으로 복사한 앱**의 `Contents/MacOS/DBWorkbench`에 넣은 뒤 ad-hoc 재서명해서 실행한다. `DB_WORKBENCH_HOME`은 빈 임시 폴더, `DBW_SMOKE_OUTPUT`은 `$HOME/Downloads`로 지정한다. 저장 창에서 Save를 누르면 초기 화면·API 헤더 차단·한글 SQL Blob 저장·0600 권한을 검사하고 스크린샷을 만든다. UUID가 포함된 테스트 SQL/PNG는 검증 후 지운다. 배포 앱의 실행 파일을 이 테스트 실행 파일로 교체하지 않는다.

2026-10-12 검증: 단위 테스트 301개(설치본 전용 1개는 일반 실행에서 건너뜀), 실제 읽기 전용 DMG 내부 실행 파일의 7개 테스트, 네이티브 화면·저장 창 smoke, Python/JavaScript 정적 검사, 코드 서명·DMG 체크섬을 확인했다. 내장 런타임 진단은 psycopg binary와 121개 CA 인증서를 확인했다.

## 앱 내 업데이트

업데이트 버튼은 네이티브 호스트에 버전만 전달한다. 호스트는 번들 서버의 별도 준비 명령으로 다운로드·검증하며, 웹 API에는 설치 경로나 임의 명령을 받는 경로를 추가하지 않는다. 로컬 메인 프레임에서 보낸 메시지만 허용한다. 앱 번들 밖의 개인 임시 폴더에서 교체 도우미를 실행하고 기존 호스트·서버 종료를 확인한 뒤 같은 파일 시스템에서 앱을 교체한다. 새 서버 준비 확인 후 백업을 제거하며, 실패 시 안전한 복구를 시도한다.

`tests/macos_update.swift`는 임시 디렉터리에서 교체/복구/종료 거부를 확인한다. `tests/macos_update_host.swift`는 브리지 origin·프레임·버전을 검사한다. `tests/macos_update_integration.swift`는 **임시 복사본**의 실제 서명된 앱을 교체·실행하고 사용자 지정 데이터 경로와 정상 종료를 확인한다. 사용자 설치본을 테스트 대상으로 지정하지 않는다.

실제 릴리스 게시와 기존 설치본 업데이트는 별도 릴리스 범위에서 수행한다. 이 개발 작업에서는 설치된 사용자 앱을 교체하거나 태그를 게시하지 않는다. 업데이트 기능이 없는 기존 앱에는 한 번 수동 설치가 필요하다.
