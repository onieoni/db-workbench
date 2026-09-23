# DB Workbench — 개인용 로컬 DB 작업실

## 승인된 목표
MariaDB와 PostgreSQL을 직접 접속 또는 SSH 키/agent 터널로 연결한다. Codex CLI 기본, Claude Code CLI 선택. 로컬 웹 화면에서 연결 선택 후 자연어 조회와 검토 후 데이터 변경을 지원한다. 회사·프로젝트·환경별 연결을 구분한다.

## 지식
`/Users/selee/dev/davinci-ragllm-documents/src_docs`는 읽기 전용 참조 원본이다. 연결마다 참조 경로와 하위 범위를 설정한다. DAVinCI 기본 범위는 `050_데이터 설계`, `040_시스템 아키텍처/040-090_Database`다. 다른 회사 DB에 이 문서를 자동 적용하지 않는다. 사용자 데이터 디렉터리의 knowledge/<connection-id>/에 별도 MD를 저장한다. 연결별 schema.json, 문서 경로/sha256/수집 시각을 저장한다. 갱신 때 추가 지식을 보존하고 원본 변경·삭제를 표시한다. 실제 구조와 문서 의미는 구분한다. 원본에 비밀번호가 있을 가능성을 고려하여 모델 문맥 생성 전에 흔한 자격 증명 패턴을 제거한다.

## 화면
한국어 로컬 웹 앱. 왼쪽 회사/프로젝트별 연결 목록, 상단 환경·DB·AI 선택, 대화 입력 및 결과 표, SQL 편집·실행. 연결 설정에서 엔진/host/port/database/user/password/TLS/SSH 설정. 문서 설정 및 개인 MD 편집, 스키마 갱신, 실행 기록. 텍스트는 DOM textContent로 표시한다.

## 실행 경계
모델은 JSON SQL 제안만 생성한다. DB 비밀번호와 SSH 키를 모델에 전달하지 않는다. SELECT는 AST 검증 + DB read-only 트랜잭션, 최대 500행, 15초 제한. 초기 쓰기는 단일 테이블 INSERT VALUES/UPDATE/DELETE만 허용하며 UPDATE/DELETE WHERE 필수. 연결별 쓰기 허용 기본 꺼짐. 미리보기에서 대상 최대 100행과 SQL을 보여주고, 적용 시 새 트랜잭션에서 재조회해 대상 스냅샷 일치 확인 후 실행한다. 트리거·비트랜잭션 테이블·cascade 관계 등 안전하게 영향 범위를 계산할 수 없는 쓰기는 거절한다. DDL/프로시저/다중 구문은 지원하지 않는다. 승인 토큰은 SQL·연결 버전에 묶고 5분 후 만료, 1회 사용. 모든 실행은 해당 연결 기록에 남긴다.

## 저장/보안
개인 데이터는 기본 `~/.db-workbench` (0700), 설정은 0600 atomic JSON. 비밀번호는 macOS Keychain 또는 현재 앱 메모리에만 보관한다. SSH는 시스템 OpenSSH subprocess argument 배열, BatchMode, StrictHostKeyChecking=yes, ExitOnForwardFailure=yes; 비밀번호 SSH는 첫 버전 제외. 사용자 known_hosts/ssh-agent 사용. DB TLS 검증 옵션 제공. 서버는 127.0.0.1만 bind, Host/Origin 검증 및 same-origin API header 필수. CLI는 별도 임시 작업 폴더에서 실행하고 임의 프로젝트의 hooks/MCP를 로드하지 않는다. 자연어 요청 시 문서/질문이 선택한 모델 서비스로 전송됨을 표시한다. 조회 결과 행은 자동으로 모델에 전송하지 않는다.

## 구현 선택 및 검증
Python 3.9+, 표준 라이브러리 HTTP 서버, PyMySQL, psycopg3, sqlglot, keyring. 빌드 없는 HTML/CSS/JS. SQL 정책/저장·참조 격리/SSH 인자/CLI 파싱/HTTP 경계를 unittest로 확인하고 브라우저 흐름 확인. 실제 서비스 DB의 자격 증명을 임의 탐색하거나 접속하지 않는다. 테스트 DB가 없으면 실제 DB 통합 검증 한계를 명시한다. API 직접 연동·팀 계정·공유 서버·SSH password/다단 jump·DDL은 이후 범위다.
