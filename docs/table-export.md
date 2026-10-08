# 테이블별 INSERT 추출

2026-10-08 구현. 모델은 목표·DB 문서·스키마에 근거해 테이블과 필터를 계획하고, 앱이 조회와 INSERT 변환을 맡는다. 특정 회사·도메인 ID·테이블명을 코드에 넣지 않는다.

## 처리 흐름

1. 대상 ID가 모호하면 기존 제한된 식별 정보 lookup으로 확인한다. 다중 후보·0건은 질문한다.
2. 모델은 `exportPlan`에 `{schema,table,sql}` 목록을 반환한다. 최대 16개, 테이블당 한 계획이며 가능한 경우 부모부터 순서를 잡는다. 필요한 구조가 없으면 기존 상세 스키마 요청을 사용한다.
3. 조회는 대상 테이블의 `SELECT *` 또는 `SELECT alias.*`로 제한한다. WHERE의 EXISTS/IN 서브쿼리로 관계를 표현할 수 있다. 바깥 JOIN/UNION/집계·부분 컬럼·LIMIT/OFFSET·별칭 컬럼 재지정은 거절한다. 읽는 모든 테이블은 허용 범위의 수집된 물리 테이블이어야 한다.
4. 모든 대상의 실제 컬럼 이름·자료형·생성/identity 속성을 확인한다. 저장된 구조와 다르면 갱신을 요청한다. 같은 읽기 전용 repeatable-read 세션에서 조회하며 실제 SQL 설정 호환성 검사도 거친다. 격리 수준의 실제 보장은 DB 엔진·스토리지에 따른다.
5. 앱이 컬럼명을 인용하고 값별로 INSERT 문장을 생성한다. 데이터를 합치는 UNION이나 SQL 안의 CONCAT/QUOTE 문장 조립을 사용하지 않으므로 그 조립 과정에서 발생하던 collation 혼합을 피한다. 관계 조건 자체의 타입·collation 문제까지 자동 해결하지는 않는다.
6. 테이블별 INSERT 결과와 행 수를 보여주고 브라우저에서 `.sql`을 다운로드한다. 0행인 테이블도 요약에 남긴다. 파일만 생성하며 INSERT/SET/시퀀스 갱신을 실행하지 않는다.

## 값과 대상 DB

- 문자열은 엔진별 이스케이프, NULL은 SQL NULL, 정수·Decimal은 JSON 숫자를 거치지 않고 텍스트로 보존한다. 유한하지 않은 숫자는 거절한다. 날짜·시각·UUID와 일반 숫자·불리언·텍스트·enum/set·binary/blob/bytea·bit·JSON을 지원한다.
- MariaDB 파일은 일반 역슬래시 해석을 요구한다. 적용 대상의 `NO_BACKSLASH_ESCAPES`를 자동 변경하지 않는다. PostgreSQL 문자열은 E 문자열이며 바이너리는 `decode(..., 'hex')`를 사용한다. [PostgreSQL 문자열 문법](https://www.postgresql.org/docs/current/sql-syntax-lexical.html).
- PostgreSQL JSON/JSONB는 서버에서 텍스트로 읽는다. JSON `null`과 SQL NULL을 구별하고 JSON 숫자를 Python float로 변환하지 않는다.
- 생성 컬럼은 제외한다. PostgreSQL ALWAYS identity에는 `OVERRIDING SYSTEM VALUE`를 출력한다. 시퀀스 값은 자동 보정하지 않는다. [PostgreSQL INSERT](https://www.postgresql.org/docs/17/sql-insert.html).
- MariaDB AUTO_INCREMENT에 저장된 0은 다른 ID로 바뀔 수 있어 추출을 거절한다. 서버 모드를 바꿔 해결하지 않는다. [MariaDB AUTO_INCREMENT](https://mariadb.com/docs/server/reference/data-types/auto_increment).
- 배열·공간형·사용자 정의형·interval 등 미지원 자료형은 손실 변환하지 않고 오류로 처리한다. 대상 DB의 문자셋·시간대·타입·제약, FK/자기참조 행 순서, 시퀀스 상태는 별도로 확인해야 한다. 이 기능은 같은 방언의 부분 데이터 추출이며 cross-engine 변환이나 전체 복원 기능이 아니다.

## 한도·저장·실패

최대 16개 테이블, 총 500행, 출력 SQL 2MiB이다. 추출 실행 단계는 60초를 기준으로 각 단계 전후 시간을 검사하며 진행 중인 DB 호출은 기존 statement/network timeout을 따른다. 모델 호출은 기존 최대 4회·각 180초 제한이다. 원래 질문과 필요한 중간 lookup을 유지하며 추출 행을 얻은 뒤 모델을 다시 부르지 않는다.

한도 초과·후반 테이블 오류·메타데이터 불일치·연결/구조 변경·변환 실패 때는 부분 파일을 반환하지 않는다. 생성 데이터는 현재 브라우저 결과 탭에만 보관하고, AI·대화·요청/감사 기록에 넣지 않는다. 기록에는 요청·대화, 검증된 테이블별 SELECT, 테이블별 행 수가 남는다. 새로고침·탭 닫기 전 다운로드해야 한다. 내보낸 데이터가 담긴 파일의 보관·공유는 사용자가 선택한다.

추출 결과에는 단일 조회 SQL이 없으므로 하단 질문창은 새 질문 기준을 유지한다. 결과의 '이 결과로 이어서 질문'은 원래 대화로 이어갈 수 있다. 실제 변경은 기존 미리보기·명시 승인 경로만 사용한다. 생성한 여러 문장 파일을 한 번에 자동 적용하는 기능은 없다.

## 검증 범위

합성 테이블 관계와 SQLite 읽기 전용 fixture로 조회 계획·행 범위·문자열 왕복을 검증한다. 엔진 메타데이터와 PostgreSQL 특수 자료형 응답은 경계 대체물이며 실제 vendor 통합 테스트가 아니다. 브라우저는 중간 대상 확인 → 앱 직렬화 → 파일 다운로드 → 메인 입력 복귀를 확인한다. 실제 사내 DB 오류 요청이나 외부 AI CLI는 자동 테스트에 사용하지 않는다.

검증 결과: Python 전체 270개, 자동완성 검사, 브라우저 5개(추출·작업 화면·셀 편집·대화 포커스·진행 표시), Python 컴파일·JS 문법 검사 통과. 독립 검토에서 발견한 별칭 컬럼 재지정과 AUTO_INCREMENT 값 0의 손실 가능성은 회귀 재현 후 차단했다.
