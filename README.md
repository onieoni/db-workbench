# DB Workbench

여러 회사·프로젝트의 MariaDB와 PostgreSQL을 한 화면에서 사용하는 개인용 로컬 DB 작업실입니다. Codex CLI 또는 Claude Code CLI가 SQL을 제안하고, 앱이 검증·실행합니다.

## 실행

macOS에서 `start.command`를 실행하거나:

```sh
cd /Users/selee/dev/db-workbench
./start.command
```

첫 실행은 Python 가상환경과 의존성을 준비합니다. 화면은 http://127.0.0.1:8765 에 열립니다. 터미널에서 Ctrl+C로 종료합니다. Python 3.9 이상, 사용할 Codex/Claude CLI 로그인, SSH 연결 시 OpenSSH가 필요합니다. 기존 CLI 구독 한도가 적용됩니다. 별도 LLM API 키는 필요하지 않습니다.

직접 실행:

```sh
.venv/bin/python -m dbworkbench --open
# 다른 포트나 데이터 위치
.venv/bin/python -m dbworkbench --port 8767 --data-dir /path/to/private-state
```

## 처음 사용하기

1. **첫 연결 추가**: 회사·프로젝트·환경, MariaDB/PostgreSQL, DB host/port/database/user를 입력합니다. 데이터 변경은 기본 꺼짐입니다.
2. **연결 테스트** → **실제 DB 스키마 갱신**으로 현재 컬럼·키·인덱스를 가져옵니다.
3. 필요한 DB에만 참조 문서 폴더와 하위 경로를 지정합니다. DAVinCI 연결에서는 **DAVinCI 문서 경로 채우기** 버튼으로 `/Users/selee/dev/davinci-ragllm-documents/src_docs`와 데이터 설계 범위를 선택할 수 있습니다. 다른 회사 DB에 자동으로 붙지 않습니다.
4. **문서 갱신** 후 자연어 질문을 입력합니다. SELECT는 읽기 전용 트랜잭션에서 실행되고 결과를 표로 표시합니다. 수동 SQL도 실행 가능합니다.
5. 확인한 업무 규칙은 **참조 & 개인 노트**에 Markdown으로 저장합니다. 다음 대화에서 같은 연결의 지식으로 사용합니다.
6. 데이터 변경은 연결 설정에서 허용한 경우에만 **변경 미리보기** → **확인하고 적용**으로 진행합니다.

MariaDB의 '조회할 데이터베이스/스키마'에는 기본 database를 포함해 접근할 DB 이름을 줄바꿈으로 입력합니다. DAVinCI에서 필요에 따라 `dv_ragllm_common`, `dv_ragllm_chatbot`, `dv_ragllm_nlu`, `dv_ragllm_datamart`를 지정할 수 있습니다. PostgreSQL은 연결할 database 하나와 그 안의 스키마 목록(기본 `public`)을 사용합니다. 계정의 실제 DB 권한이 우선합니다.

## SSH 터널

연결 설정에서 **SSH 터널 사용**을 켜고 SSH 서버 host/port/user, 필요하면 개인키 파일 경로를 지정합니다. DB host/port는 SSH 서버에서 접근 가능한 주소를 입력합니다. 암호화된 키는 터미널에서 `ssh-add /path/to/key`로 agent에 먼저 등록하세요.

처음 연결하는 SSH 서버는 서버 담당자에게 받은 fingerprint를 확인한 후 일반 `ssh -p 포트 사용자@호스트` 접속으로 known_hosts에 등록해야 합니다. 앱은 등록되지 않았거나 달라진 호스트 키를 자동 수락하지 않습니다. 키 파일 미지정 시 agent와 OpenSSH 기본 키를 사용합니다. 사용자 SSH config의 ProxyJump/ProxyCommand는 로드하지 않습니다. 각 DB 작업마다 터널을 열고 작업 후 닫습니다.

첫 버전은 DNS/IPv4 주소와 키/agent 인증을 지원합니다. SSH 비밀번호·다단 점프·IPv6 터널은 미지원입니다. TLS '인증서 검증'을 선택하면 SSH 터널에서도 원래 DB 호스트명으로 인증서를 확인합니다. 사설 CA는 CA 파일을 지정하세요. MariaDB 서버가 TLS를 제공하지 않으면 인증 정보를 보내기 전에 실패합니다.

## 원본과 개인 지식

- 원본 repo는 읽기만 합니다. 커밋·pull·수정하지 않습니다.
- 선택한 MD의 경로·내용 hash·수집 시각을 저장하며 갱신 때 추가/변경/삭제를 표시합니다. 질문 시에도 선택 원본을 새로 읽습니다.
- 원본 자료와 개인 노트, 실제 DB 스키마를 구분해 모델에 제공합니다. 문서가 최신 실제 구조와 같다는 보장은 하지 않으며, 문서 속 추정/과거 설명을 그대로 출처와 함께 취급합니다.
- 연결마다 별도 지식과 대화를 사용합니다. Codex/Claude 전환 시 같은 지식과 최근 SQL을 전달합니다.
- 개인 MD: `~/.db-workbench/<connection-id>/knowledge/<note-id>.md`. 외부 편집 내용도 다음 로드에 반영됩니다.
- 원본 선택을 바꾸면 이전 문서 캐시를 비웁니다. DB 대상 설정을 바꾸면 스키마/대화를 비우지만 개인 노트와 실행 기록은 보존합니다. 노트의 적용 환경은 사용자가 재검토해야 합니다.
- 실제 스키마는 '갱신'으로 수집합니다. 문서와 실제 구조의 자동 의미 충돌 판정/노트 자동 승격은 아직 없습니다.

## 데이터와 실행 범위

개인 데이터는 앱 소스와 별도로 기본 `~/.db-workbench`에 저장됩니다. 폴더0700·상태파일0600. 비밀번호는 실행 중 메모리에 보관하며 **시스템 Keychain 저장**을 선택하면 재시작 후 사용할 수 있습니다. 미선택이면 재시작 후 연결 설정에서 다시 입력하세요. 비밀번호와 SSH 키는 모델에 전달하지 않습니다.

질문, 선택된 문서·개인 노트·스키마와 최근 대화/SQL은 선택한 AI 서비스에 전송됩니다. 조회 결과 행은 자동으로 모델에 보내지 않습니다. 일반적인 자격 증명 패턴을 가리지만 임의의 민감한 서술까지 판별하지는 않습니다. 비밀정보는 지식 문서에 넣지 마세요. 실행 기록에는 실행 SQL이 저장됩니다.

- SELECT: 최대500행 표시, DB statement timeout15초. 연결/SSH 접속 시간은 별도입니다. 지원 함수는 `dbworkbench/sql_policy.py`의 명시적 목록으로 제한됩니다.
- 변경: 기본키가 있는 단일 테이블, 최대100행. INSERT는 컬럼을 명시한 리터럴 VALUES, UPDATE는 고정값 대입, UPDATE/DELETE는 컬럼과 리터럴 비교 WHERE만 지원합니다.
- 미리보기 자체는 데이터를 수정하지 않습니다. 5분 안에 한 번만 적용할 수 있고, 연결 설정 또는 대상 값이 바뀌면 다시 미리보기해야 합니다.
- MariaDB 변경은 InnoDB만 지원합니다. FK·트리거가 연결된 테이블과 PostgreSQL 규칙·상속/파티션 테이블은 첫 버전에서 변경하지 않습니다. 조인 변경, DDL, 프로시저, 다중 SQL도 미지원입니다.
- 커밋 응답이 불명확하면 실제 DB를 확인하기 전 재실행하지 마세요. 적용 후 기록 저장 실패는 적용 성공과 구분해 표시합니다.
- HTTP 서버는 127.0.0.1에만 열리며 Host/Origin 및 전용 요청 헤더를 확인합니다. 여러 사람이 접속하는 공유 서버로 공개하는 기능은 없습니다.

## 검증

```sh
.venv/bin/python -m unittest discover -s tests -v
.venv/bin/python -m compileall -q dbworkbench
node --check dbworkbench/static/app.js
```

자동 테스트는 SQL 경계, 접속/승인 토큰, 문서 격리·갱신, MD 보존, 비밀정보 제거, 로컬 HTTP, 미리보기/적용 트랜잭션을 확인합니다. 트랜잭션 흐름은 로컬 SQLite fixture로 검사하며 vendor별 메타데이터/SSH 네트워크 동작을 대체하지 않습니다.

개발 중 Codex·Claude CLI에서 비민감 SELECT1 SQL 제안 응답, 브라우저 연결 저장·개인 노트·실제 DAVinCI 문서131개 색인을 확인했습니다. 실제 MariaDB/PostgreSQL 서버 및 SSH 서버의 자격 증명이 제공되지 않아 실제 서버 종단 간 접속/변경과 Keychain 저장은 아직 검증하지 않았습니다. 현재 PC의 Docker daemon도 실행 중이 아니었습니다.

## 파일 구성

`store.py` 연결/개인 상태 · `knowledge.py` 원본 및 개인 MD 검색 · `providers.py` CLI SQL 제안 · `sql_policy.py` SQL 검증 · `tunnel.py` SSH 수명 관리 · `database.py` DB 실행 · `server.py` HTTP API · `static/` 화면.

설계와 API 계약은 `docs/`에 있습니다. 다음 확장 후보는 실제 DB 통합 테스트, 문서/스키마 차이 보기, 관계가 있는 테이블의 변경 지원, 선택한 지식 공유입니다.
