# DBeaver 대비 기능 정리와 구현 계획

2026-10-16 작성. DBeaver Community(`github.com/dbeaver/dbeaver`, master shallow clone)의 `plugins/*/plugin.xml`과 메뉴 문구(`OSGI-INF/l10n/bundle.properties`)에서 자주 쓰는 기능만 골랐다. 대상은 쿼리 실행, 결과 확인·편집, 테이블 조작, export/import다. DB 벤더 전용 도구, 프로젝트·리소스 관리, 에디터 세부 단축키는 제외했다.

상태 표기: ✅ 구현 · 🟡 일부 구현 · ❌ 미구현 · ⛔ 정책 결정 필요([개발 원칙](product-principles.md), AGENTS.md의 쓰기·확인 규칙과 충돌할 수 있음)

참고한 DBeaver 플러그인: `ui.navigator`(탐색기·우클릭), `ui.editors.sql`(SQL 편집기), `ui.editors.data`(결과 그리드), `ui.editors.entity`(테이블 편집기), `data.transfer(.ui)`(export/import), `ext.*` 도구(dump·restore·truncate·analyze).

## 1. 연결 관리

| DBeaver 기능 | 상태 | 현재 앱 |
|---|---|---|
| 연결 생성·편집·테스트 | ✅ | 연결 설정 모달, 저장 전 연결 테스트 |
| SSH 터널, TLS | ✅ | 키/agent 인증만 가능. SSH 비밀번호·점프 호스트는 미지원 |
| 읽기 전용 연결, 운영 DB 표시 | ✅ | 데이터 변경은 기본 꺼짐. 운영 DB는 연결 이름을 입력해야 적용 |
| 연결 폴더·그룹, 순서 변경 | ✅ | 회사·프로젝트 그룹, 드래그와 Alt+↑/↓로 순서 변경 |
| 기본 DB·스키마 선택 | ✅ | DB 선택 / 스키마 선택 |
| 연결 복제, 연결 끊기·재연결 | ❌ | 연결 복제는 우선순위 낮음 |

## 2. 탐색기와 우클릭 메뉴

| DBeaver 기능 | 상태 | 현재 앱 |
|---|---|---|
| 트리(연결 → DB/스키마 → Tables → 테이블), 검색 | ✅ | 컬럼 펼치기 포함 |
| 새로고침 | ✅ | 테이블 갱신(↻), 변경된 테이블 수 표시 |
| View Data(테이블 열기) | ✅ | 클릭 또는 우클릭 → 100행 조회 |
| DDL 보기·복사(Generate SQL → DDL) | ✅ | 우클릭 → DDL 보기 · 복사 |
| 테이블 속성(컬럼·키·인덱스·FK 탭) | ✅ | 우클릭 → 속성 보기: 컬럼·인덱스·FK·참조됨 탭(수집 스냅샷, DB 조회 없음) |
| Generate SQL → SELECT / INSERT / UPDATE / DELETE 템플릿 | ✅ | 우클릭 → ○○ 문 만들기. 입력창에 채우기만 함. `?` 자리가 남은 변경 문은 검증에서 거절 |
| 이름 복사(Copy, Advanced Copy: 정규화 이름) | ✅ | 이름 복사 / 전체 이름 복사(인용된 `스키마.테이블`) |
| Read data in SQL console(조회 SQL을 편집기로) | 🟡 | 테이블을 열면 입력창에 안내 텍스트로 표시 |
| 뷰·프로시저·시퀀스 등 Tables 외 객체 | ❌ | Tables만 표시 |
| 객체 생성·삭제·이름 변경(Create/Delete Object) | 🟡 | DDL을 입력하면 구조 변경 미리보기 → 한 번 확인 후 실행. 전용 편집기는 없음 |
| 우클릭 → Export Data / Import Data | 🟡 | Import는 우클릭 가져오기. Export는 결과 탭 다운로드(테이블 우클릭 직접 내보내기는 없음) |

## 3. SQL 편집기

| DBeaver 기능 | 상태 | 현재 앱 |
|---|---|---|
| 현재 문장 실행(Ctrl+Enter) | ✅ | ⌘/Ctrl+Enter, SQL과 자연어를 같은 입력창에서 처리 |
| 스크립트 실행(여러 문장), 문장별 결과 탭 | ✅ | 조회는 문장마다 탭. 변경은 한 번의 미리보기 |
| .sql 파일 열기(Import SQL script) | ✅ | 최대 2MB |
| .sql 파일 저장(Export SQL script) | ✅ | 입력창 저장 버튼(브라우저 다운로드) |
| 자동완성 | ✅ | 테이블·컬럼·키워드·함수, 스키마와 별칭으로 범위 좁히기 |
| SQL 포맷 | ✅ | 입력창 정렬 버튼·⌘/Ctrl+Shift+F, 실행하지 않음, 한 번에 되돌리기 |
| 주석 토글, 괄호 이동 | ❌ | 우선순위 낮음 |
| 실행 계획(Explain Execution Plan) | ✅ | 입력창 실행 계획 버튼, `EXPLAIN`(ANALYZE 없음) 결과를 새 탭으로 |
| 실행 중 쿼리 취소(Cancel active query) | ✅ | 처리 중 조회 취소 버튼(MariaDB `KILL QUERY`, PostgreSQL cancel). AI 단계는 취소하지 않음 |
| Select row count(행 수 조회) | ✅ | 탐색기 우클릭 → 행 수 조회(`COUNT(*)`, 읽기 전용 경로) |
| 실행 기록 | ✅ | 요청 히스토리 500건과 감사 기록 |
| SQL 변수·파라미터(`:name`, `${var}`) | ❌ | 우선순위 낮음 |
| 서버 출력·실행 로그 패널 | 🟡 | 처리 기록·진단에 일부 표시 |

## 4. 결과 그리드

| DBeaver 기능 | 상태 | 현재 앱 |
|---|---|---|
| 페이지 조회(Fetch next page) | 🟡 | 다음/이전 500행. 전체 가져오기(Fetch all)는 없음 |
| 전체 행 수(Row Count) | ✅ | 500행 초과 결과의 전체 행 수 버튼(필터 포함 COUNT) |
| 컬럼 정렬(헤더 클릭, Toggle sort order) | ✅ | 서버 정렬(결과 컬럼 위치로 ORDER BY 교체), 오름→내림→원래 순서, 페이지 이동에도 유지 |
| 필터(WHERE 입력창, Filter by value) | ✅ | 결과 위 WHERE 칸, 셀 우클릭 = / ≠ / IS NULL. 조건식 파싱 후 전체 재검증 |
| 셀·범위 복사 | ✅ | Shift 선택, 복사·붙여넣기 |
| 고급 복사(헤더 포함, CSV/TSV/Markdown/JSON으로 복사) | ✅ | 셀 우클릭 → 헤더 포함(TSV)·CSV·Markdown 복사, ⌘/Ctrl+Shift+C. JSON 복사는 없음(다운로드 사용) |
| 컬럼 너비 조절 | ✅ | 드래그와 키보드 |
| 컬럼 숨기기·이동, 빈 컬럼 숨기기 | ❌ | |
| Grid/Record 보기 전환, 값 뷰어 패널 | ✅ | 셀 우클릭 → 레코드로 보기(이전/다음 행), 더블클릭/F2 전체 값 |
| 셀 편집, NULL로 설정 | ✅ | PK가 있는 단일 테이블 `SELECT *` 결과만 |
| 행 추가·삭제, 삭제 취소 | ✅ | 우클릭과 도구 모음 |
| 행 복제(Duplicate row) | ✅ | 셀 우클릭 → 행 복제(기본키 제외), 미리보기 후 적용 |
| Apply / Reject changes, 저장 전 확인 | ✅ | 변경 미리보기 후 확인하고 적용, 1회용 토큰 |
| Generate script(변경을 SQL로 보기) | 🟡 | 미리보기에 SQL을 표시 |
| FK 참조 따라가기(References, Navigate link) | ✅ | 단일 테이블 결과 셀 우클릭 → 참조 행 / 이 행을 참조하는 행 새 탭 |

## 5. 테이블 조작(DDL)

DBeaver는 엔티티 편집기에서 컬럼·제약·인덱스를 고친 뒤 생성된 DDL을 보여 주고 실행한다. 현재 앱은 DDL을 실행하지 않는다(README "DDL, 프로시저 미지원").

| DBeaver 기능 | 상태 | 비고 |
|---|---|---|
| CREATE TABLE | ⛔ | |
| 컬럼 추가·수정·삭제(ALTER) | ⛔ | |
| 테이블 이름 변경 / DROP | ⛔ | 되돌릴 수 없는 작업 |
| TRUNCATE | ⛔ | 되돌릴 수 없는 작업 |
| 인덱스·제약 생성(New Index from Selection) | ⛔ | |
| ER 다이어그램 | ✅ | 테이블 우클릭(주변 1·2단계)·스키마 우클릭(전체), 수집 FK 기반, SVG 저장. 읽기 전용 |

추가한다면 현재 변경 경로와 같은 조건을 그대로 적용한다. DDL은 앱이 생성하고 엔진별 AST로 검증한다. 데이터 변경 허용 연결에서만 미리보기 → 확인 문구 입력 → 1회용 토큰으로 적용한다. DROP과 TRUNCATE는 대상 이름을 다시 입력받는다. AI는 DDL을 제안만 하고 자동 적용하지 않는다. 범위와 순서는 사용자가 결정해야 한다.

## 6. Export / Import / 데이터 이동

DBeaver는 테이블이나 쿼리 결과를 CSV, Excel(XLSX), JSON, SQL INSERT, Markdown, HTML, XML, TXT로 내보낸다. Import는 CSV/XLSX를 컬럼 매핑으로 테이블에 넣고, Database → Database 전송과 벤더 dump/restore 작업도 지원한다.

| DBeaver 기능 | 상태 | 현재 앱 |
|---|---|---|
| 테이블·쿼리 → SQL INSERT 파일 | ✅ | 자연어 요청 기반 테이블별 INSERT 추출, 마이그레이션 DDL+INSERT ([table-export.md](table-export.md)). 최대 16테이블·500행 |
| 결과 탭 → INSERT .sql 저장 | ✅ | 결과 도구 모음 |
| 결과 → CSV / XLSX / JSON | ✅ | 결과 제목 옆 다운로드, 불러온 페이지(최대 500행)만 저장 |
| 결과 → Markdown, 테이블 우클릭 → 바로 내보내기 | ❌ | |
| 대용량 export(전체 행 스트리밍) | ✅ | 전체 CSV/JSON 스트리밍(5분·1,000,000행 한도, 전체 XLSX 미지원) |
| CSV/XLSX → 테이블 Import | ✅ | 탐색기 우클릭 → 가져오기. 헤더=컬럼 이름 매핑, 기존 변경 한도(단일 테이블·100행·미리보기 후 적용) |
| Database → Database 전송 | ⛔ | 현재는 SQL 파일 생성까지만. 다른 DB 적용은 사용자가 직접 실행 |
| 백업·복원(mysqldump, pg_dump/restore) | ✅ | DB·스키마 우클릭 → 덤프 백업/복원. 이 PC의 도구 사용, 비밀번호는 창에서 입력 |

## 7. 유지보수 도구

Analyze, Vacuum, Optimize, Check/Repair table, 세션 관리자, 스키마 비교가 있다. 모두 ❌이다. 스키마 비교(연결 간 또는 수집 시점 간 DDL diff)만 읽기 전용이라 원칙과 맞고, 나머지는 범위 밖으로 둔다.

## 구현 우선순위 제안

**P1: 읽기 전용, 사용 빈도 높음, 기존 경로 재사용**
1. ~~결과 그리드 컬럼 정렬~~ (2026-10-16 완료)
2. ~~결과 → CSV / XLSX / JSON 다운로드, 헤더 포함 복사~~ (2026-10-16 완료)
3. ~~탐색기 우클릭 메뉴 확장: 이름 복사, SQL 템플릿, 행 수 조회~~ (2026-10-16 완료)
4. ~~실행 중 쿼리 취소~~ (2026-10-16 완료)
5. ~~실행 계획(`EXPLAIN`) 결과 탭~~ (2026-10-16 완료)

**P2: 읽기 전용 확장, 쓰기는 기존 승인 경로 안에서**
6. ~~결과 필터: WHERE 입력, 값으로 필터~~ (2026-10-16 완료)
7. ~~테이블 속성 보기: 컬럼·인덱스·FK 탭~~ (2026-10-16 완료)
8. ~~행 수 / 전체 export(500행 한도 밖, 스트리밍 다운로드)~~ (2026-10-16 완료)
9. ~~FK 참조 따라가기, 행 복제, 레코드 보기~~ (2026-10-16 완료)
10. ~~입력창 SQL 포맷, .sql 저장~~ (2026-10-16 완료)
11. ~~CSV/XLSX import~~ (2026-10-16 완료, 기존 변경 한도 적용)

**P3 / 정책 결정 후**
12. ~~DDL 실행(CREATE / ALTER / DROP / TRUNCATE)~~ (2026-10-16 완료, 입력 SQL + 1회 확인). 전용 편집기·RENAME은 남음.
13. ~~ER 다이어그램~~ (2026-10-16 완료). 스키마 비교는 남음.
14. ~~백업·복원~~ (2026-10-16 완료, 덤프 도구). DB 간 직접 전송은 남음.

## 실DB 확인

P1·P2 기능은 SQLite fixture와 브라우저 테스트로 검증했습니다. 실제 MariaDB/PostgreSQL에서 확인할 항목은 [manual-checks-2026-10-16.md](manual-checks-2026-10-16.md)에 있습니다.

## 결정된 사항 (2026-10-16)

- **가져오기 한도:** CSV/XLSX 가져오기는 기존 변경 한도(단일 테이블·최대 100행·미리보기 후 적용)를 그대로 적용한다. 전용 한도는 두지 않는다.
- **내보내기 한도:** 화면 결과는 500행 페이지를 유지하고, 다운로드 전용 경로(전체 CSV/JSON)만 스트리밍으로 최대 1,000,000행·5분까지 허용한다.
- **운영 연결:** 운영 환경에서는 스크립트뿐 아니라 모든 변경 미리보기(셀 편집·행 추가/삭제/복제·입력 SQL·가져오기)에 연결 이름 입력을 요구한다.

- **DDL 실행:** 앱에서 실행하되 한 번 되묻는다. 테이블·인덱스·뷰의 CREATE/ALTER/DROP, TRUNCATE, COMMENT만 허용하고 DB·스키마·함수·트리거·RENAME은 거절한다. DROP/TRUNCATE는 미리보기에 현재 행 수를 보여 준다.
- **백업·복원:** 각 DB의 덤프 도구(mariadb-dump/mariadb, pg_dump/pg_restore)를 쓴다. DB 비밀번호는 창에서 묻고 명령줄에 넣지 않는다. 복원은 변경과 같은 미리보기·확인을 거친다.

## 정책 결정이 필요한 질문

- DB 간 직접 전송(Database → Database)을 할지. 현재는 마이그레이션 SQL 파일 생성과 덤프 백업·복원까지만 지원한다.
