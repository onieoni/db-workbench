# 2026-10-16 추가 기능 실DB 수동 점검 목록

2026-10-16에 추가한 기능은 모두 SQLite fixture와 브라우저 테스트로 검증했습니다(Python 386개, 브라우저 25개). 이 목록은 그 테스트가 **대신할 수 없는 부분**만 실제 MariaDB와 PostgreSQL에서 확인합니다. 예를 들어 드라이버 취소, 스트리밍 커서, `EXPLAIN` 출력, DECIMAL 자릿수, 정렬 규칙, 실제 FK·인덱스 메타데이터, 방언별 문법이 그렇습니다.

대상 커밋: `cc71ca2` ~ `779f81d` (정렬·다운로드 → CSV/XLSX 가져오기)

## 자동 점검 결과 (2026-10-16)

Docker 임시 컨테이너 **MariaDB 10.11.19**(utf8mb4_unicode_ci)와 **PostgreSQL 16**(en_US.utf8)에 아래 설치 SQL을 그대로 실행했습니다. 그 뒤 [tests/live_engines.py](../tests/live_engines.py)로 서버 쪽 동작과 브라우저 도우미(`sql-completion.js`)를 실제 DB에 대고 점검했습니다. 결과는 **56개 중 56개 통과**입니다.

처음 실행에서 실DB에서만 드러나는 문제가 두 개 나와 고쳤습니다.

- **MariaDB 가져오기**: MariaDB의 `BOOLEAN`은 `tinyint`라서 CSV·Excel의 `TRUE/FALSE`를 정수가 아니라고 거절했습니다. 이제 정수 컬럼에서는 `true/false`를 1/0으로 받습니다. DB 자체도 같은 규칙입니다.
- **PostgreSQL 전체 내보내기 취소**: 서버 측 커서로 행을 가져오는 사이에 들어온 취소는 드라이버가 무시했습니다. 그래서 100만 행 한도까지 계속 진행했고, 그 실패 이유도 "사용자 취소"로 잘못 표시됐습니다. 이제 행을 가져올 때마다 취소 여부를 확인하고, 앱이 직접 낸 오류(행 한도 등)는 원래 문구를 유지합니다.

| 항목 | MariaDB | PostgreSQL | 기록 |
|---|---|---|---|
| 1-1 NULL 정렬 | ✅ | ✅ | 오름차순 맨 앞, 내림차순 맨 뒤 |
| 1-2 문자 정렬 | 기록 | 기록 | MariaDB `apple, Zed, 김철수, 박민수, 이영희` / PostgreSQL `김철수, 박민수, 이영희, apple, Zed`(DB collation 차이, 오류 없음) |
| 1-3·1-4·1-5 | ✅ | ✅ | 정렬이 다음 500행까지 이어짐, UNION 정렬, 정렬 후 편집 유지 |
| 3-1~3-7 | ✅ | ✅ | 30만 행 수, 특수 이름 인용, `?` 템플릿 거절(문구: "WHERE 조건 필요"), 값을 채우면 적용, 인덱스·FK·참조됨 메타데이터 |
| 4-1~4-3 조회 취소 | ✅ | ✅ | 0.01초 만에 중단, 서버에 남은 쿼리 없음, 감사 오류 기록, 다음 조회 정상 |
| 5-1~5-3 실행 계획 | ✅ | ✅ | 느린 쿼리도 0.05초 안에 계획만 반환, DELETE 거절 |
| 6-1~6-5·6-7 필터 | ✅ | ✅ | 백슬래시·따옴표 값 필터 1행, NULL, 한글 LIKE, 별칭 컬럼, 허용 외 스키마 거절 |
| 6-6 중복 컬럼 | 기록 | 기록 | MariaDB `Duplicate column name 'id'` 오류 문구 표시(알려진 한계) / PostgreSQL 동작 |
| 7-1~7-6 행 수·전체 내보내기 | ✅ | ✅ | 30만 행 CSV 1.2초/0.7초(6.3MB), 앱 프로세스 최대 메모리 증가 2MB 미만, 정렬된 JSON, 취소 시 잘린 파일 없음, DECIMAL `"12.50"`, 불리언은 MariaDB `1` / PostgreSQL `true` |
| 8-1·8-2·8-4·8-5 | ✅ | ✅ | FK 이동 SQL(정수 키에 문자열 리터럴 비교 정상), 복제 행 id 자동 부여, FK 테이블 변경 거절 |
| 9-1·9-2 SQL 정렬 | ✅ | ✅ | 정렬 전후 실행 결과 동일 |
| 10-1~10-7 가져오기 | ✅ | ✅ | DECIMAL 자릿수 유지, 빈 칸 NULL, 백슬래시, CP949, XLSX 날짜·불리언·숫자, 100행 초과·NOT NULL·FK 테이블 거절 |
| 10-8 운영 연결 | ✅ | ✅ | 처음 점검 당시 단일 변경 미리보기는 이름 확인이 없었음(스크립트만). 같은 날 모든 변경 미리보기에 연결 이름 확인을 적용했고, 재점검에서 `requiresConfirmName=True` 확인 |

**아직 사람이 확인할 항목**: 2-1~2-3(Excel·Numbers에서 열기), 1-6·9-3·9-4·8-3·8-6(브라우저 화면 조작), 4-4·4-5(SSH 터널, 계정 권한), 6-8(AI 이어서 질문), 7-7(5분 제한), 10-2·10-3을 실제 Excel이 저장한 파일로 확인.

다시 실행하는 방법(일회용 서버에서만, 설치 SQL로 데이터를 초기화한 뒤):

```bash
DBW_LIVE_PASSWORD=... DBW_LIVE_MARIADB_PORT=33061 DBW_LIVE_POSTGRES_PORT=54331 .venv/bin/python tests/live_engines.py
```

MariaDB 계정 `dbw`에는 `dbw_check.*` 권한이 필요하고, 점검용 직접 조회에는 `root`를 씁니다(컨테이너 환경 변수의 같은 비밀번호).

## 0. 준비

- **회사 운영·공유 DB에서 하지 마세요.** 개인 로컬 서버나 점검 전용 DB를 쓰세요. 예: `docker run` MariaDB 10.11 이상, PostgreSQL 15 이상.
- 연결을 두 개 만듭니다. 환경은 `개발`, **데이터 변경 허용**을 켜고, 범위는 `dbw_check` DB(MariaDB) 또는 `dbw_check` 스키마(PostgreSQL)만 선택합니다.
- 아래 설치 SQL은 앱 밖의 DB 클라이언트(`mariadb --default-character-set=utf8mb4`, `psql`)로 실행합니다. 0.5.0부터 앱도 DDL을 실행할 수 있지만, 점검 데이터는 앱과 무관하게 준비합니다. 실행 뒤 앱 탐색기에서 **↻ 테이블 갱신**을 누르세요.
- 11~15장(0.5.0 이후 기능)의 덤프 항목은 이 PC에 `brew install mariadb libpq`가 필요합니다.
- 일부 항목(조회 취소 확인)은 DB 클라이언트 창이 하나 더 필요합니다.
- 결과 칸 표기: ☐ 미확인, ✅ 통과, ❌ 실패. 실패하면 메모에 화면 문구와 감사 기록 내용을 남겨 주세요.

### MariaDB 설치 SQL

```sql
CREATE DATABASE IF NOT EXISTS dbw_check CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
USE dbw_check;
CREATE TABLE orders (
  id INT AUTO_INCREMENT PRIMARY KEY,
  customer VARCHAR(50) NOT NULL,
  amount DECIMAL(12,2) NULL,
  note TEXT NULL,
  created_at DATETIME NULL,
  flag BOOLEAN NULL,
  KEY ix_orders_customer (customer)
) ENGINE=InnoDB;
CREATE TABLE order_lines (
  id INT AUTO_INCREMENT PRIMARY KEY,
  order_id INT NULL,
  item VARCHAR(50) NOT NULL,
  qty INT NOT NULL DEFAULT 1,
  UNIQUE KEY ux_lines_order_item (order_id, item),
  CONSTRAINT fk_lines_order FOREIGN KEY (order_id) REFERENCES orders(id)
) ENGINE=InnoDB;
CREATE TABLE memo (
  id INT AUTO_INCREMENT PRIMARY KEY,
  title VARCHAR(100) NOT NULL,
  price DECIMAL(10,2) NULL,
  done BOOLEAN NULL,
  due DATE NULL,
  body TEXT NULL
) ENGINE=InnoDB;
CREATE TABLE `MixedCase Table` (`Id` INT PRIMARY KEY, `Odd``Name` VARCHAR(20)) ENGINE=InnoDB;
CREATE TABLE big_rows (id INT PRIMARY KEY, grp INT NOT NULL, payload VARCHAR(40) NOT NULL) ENGINE=InnoDB;

INSERT INTO orders (customer, amount, note, created_at, flag) VALUES
  ('김철수', 12.50, '일반 주문', '2026-10-01 09:30:00', TRUE),
  ('이영희', NULL, 'C:\\temp\\''quoted''', '2026-10-02 18:00:00', FALSE),
  ('박민수', 1000.00, NULL, NULL, NULL),
  ('Zed', 3.10, '줄1\n줄2 😀', '2026-10-03 00:00:00', TRUE),
  ('apple', 99999999.99, REPEAT('긴 값 ', 400), '2026-10-04 12:00:00', FALSE);
INSERT INTO order_lines (order_id, item, qty) VALUES (1,'펜',2),(1,'노트',1),(2,'가방',1),(NULL,'샘플',5);
INSERT INTO memo (title, price, done, due, body) VALUES ('첫 메모', 10.00, FALSE, '2026-10-20', '본문');
INSERT INTO `MixedCase Table` VALUES (1, 'x');
INSERT INTO big_rows SELECT seq, seq % 100, CONCAT('row-', seq) FROM seq_1_to_300000;
```

`seq_1_to_300000`은 MariaDB 기본 Sequence 엔진 테이블입니다. 없으면 숫자 테이블을 직접 만들어 30만 행을 넣으세요.

### PostgreSQL 설치 SQL

```sql
CREATE SCHEMA IF NOT EXISTS dbw_check;
SET search_path TO dbw_check;
CREATE TABLE orders (
  id integer GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
  customer varchar(50) NOT NULL,
  amount numeric(12,2),
  note text,
  created_at timestamp,
  flag boolean
);
CREATE INDEX ix_orders_customer ON orders (customer);
CREATE TABLE order_lines (
  id integer GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
  order_id integer REFERENCES orders(id),
  item varchar(50) NOT NULL,
  qty integer NOT NULL DEFAULT 1,
  CONSTRAINT ux_lines_order_item UNIQUE (order_id, item)
);
CREATE TABLE memo (
  id bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
  title varchar(100) NOT NULL,
  price numeric(10,2),
  done boolean,
  due date,
  body text
);
CREATE TABLE "MixedCase Table" ("Id" integer PRIMARY KEY, "Odd""Name" varchar(20));
CREATE TABLE big_rows (id integer PRIMARY KEY, grp integer NOT NULL, payload varchar(40) NOT NULL);

INSERT INTO orders (customer, amount, note, created_at, flag) VALUES
  ('김철수', 12.50, '일반 주문', '2026-10-01 09:30:00', true),
  ('이영희', NULL, 'C:\temp\''quoted''', '2026-10-02 18:00:00', false),
  ('박민수', 1000.00, NULL, NULL, NULL),
  ('Zed', 3.10, E'줄1\n줄2 😀', '2026-10-03 00:00:00', true),
  ('apple', 99999999.99, repeat('긴 값 ', 400), '2026-10-04 12:00:00', false);
INSERT INTO order_lines (order_id, item, qty) VALUES (1,'펜',2),(1,'노트',1),(2,'가방',1),(NULL,'샘플',5);
INSERT INTO memo (title, price, done, due, body) VALUES ('첫 메모', 10.00, false, '2026-10-20', '본문');
INSERT INTO "MixedCase Table" VALUES (1, 'x');
INSERT INTO big_rows SELECT g, g % 100, 'row-' || g FROM generate_series(1, 300000) g;
ANALYZE;
```

두 DB 모두 `orders.note` 2번 행의 실제 값은 `C:\temp\'quoted'`입니다. 백슬래시와 따옴표가 섞인 값입니다.

> 앱의 데이터 변경은 **FK·트리거가 연결된 테이블을 막습니다**. `orders`와 `order_lines`는 조회·탐색용이고, 쓰기 점검(복제·가져오기)은 FK가 없는 `memo`로 합니다.

## 1. 결과 정렬 (헤더 클릭)

| # | 단계 | 기대 결과 | MariaDB | PostgreSQL |
|---|---|---|---|---|
| 1-1 | `SELECT * FROM dbw_check.orders`를 실행하고 `amount` 헤더를 두 번 클릭 | ▲ 다음 ▼. NULL(이영희)은 오름차순에서 맨 앞, 내림차순에서 맨 뒤. 두 엔진 결과 동일 | ☐ | ☐ |
| 1-2 | `customer` 헤더를 클릭(오름차순) | 한글·영문·대소문자 순서가 각 DB collation을 따름(`Zed`/`apple` 위치가 엔진마다 다를 수 있음, 오류 없음) | ☐ | ☐ |
| 1-3 | `SELECT * FROM dbw_check.big_rows`에서 `payload`를 내림차순 정렬한 뒤 **다음 500행** | 2페이지도 같은 정렬 기준으로 이어짐. 첫 페이지 첫 행이 `row-99999` | ☐ | ☐ |
| 1-4 | `SELECT customer FROM dbw_check.orders UNION SELECT item FROM dbw_check.order_lines`를 정렬 | UNION 전체가 정렬됨, 오류 없음 | ☐ | ☐ |
| 1-5 | 탐색기에서 `memo`를 클릭(처음 100행)하고 정렬 | 정렬 후에도 셀 편집 안내가 유지됨 | ☐ | ☐ |
| 1-6 | 세 번째 클릭 | 원래 SQL 순서로 돌아가고 ▲▼ 표시가 사라짐 | ☐ | ☐ |

## 2. 결과 다운로드 (불러온 행)

| # | 단계 | 기대 결과 | MariaDB | PostgreSQL |
|---|---|---|---|---|
| 2-1 | `orders` 결과에서 **CSV**를 받아 Excel에서 열기 | 한글이 깨지지 않음. 2번 행 `note`가 `C:\temp\'quoted'`, 4번 행 줄바꿈이 한 셀 안에 있음 | ☐ | ☐ |
| 2-2 | **Excel (XLSX)**를 받아 Excel과 Numbers에서 열기 | 복구 경고 없이 열림. `amount` 12.5는 숫자 셀(DECIMAL은 문자열일 수 있으니 실제 셀 형식 기록), 긴 값(2,000자 이상)이 잘리지 않음 | ☐ | ☐ |
| 2-3 | **JSON** 받기 | `amount`가 `"12.50"`처럼 자릿수 유지, `created_at`는 `2026-10-01 09:30:00`, NULL은 `null`, 이모지가 유지됨 | ☐ | ☐ |

## 3. 탐색기 우클릭 메뉴

| # | 단계 | 기대 결과 | MariaDB | PostgreSQL |
|---|---|---|---|---|
| 3-1 | `big_rows` → **행 수 조회** | `300,000행` | ☐ | ☐ |
| 3-2 | `MixedCase Table` → **전체 이름 복사** | MariaDB `` `dbw_check`.`MixedCase Table` ``, PostgreSQL `"dbw_check"."MixedCase Table"` | ☐ | ☐ |
| 3-3 | `MixedCase Table` → **SELECT 문 만들기** 후 실행 | 이름에 따옴표 문자가 든 컬럼(MariaDB ``Odd`Name``, PostgreSQL `Odd"Name`)이 정상 조회됨 | ☐ | ☐ |
| 3-4 | `memo` → **UPDATE 문 만들기**를 그대로 실행 | `?` 때문에 검증에서 거절되고 DB에 아무것도 쓰지 않음 | ☐ | ☐ |
| 3-5 | 3-4의 `?`를 실제 값으로 바꿔(`title = '수정'`, `price = 1`, … `id = 1`) 실행 | 변경 미리보기 1행이 뜨고, 적용하면 반영됨 | ☐ | ☐ |
| 3-6 | `orders` → **속성 보기** | 컬럼 6개(⚿ id), 인덱스: 기본키 + `ix_orders_customer`(일반), FK 0, 참조됨: `order_lines (order_id → id)` | ☐ | ☐ |
| 3-7 | `order_lines` → **속성 보기** | 인덱스에 `ux_lines_order_item` **고유**(컬럼 `order_id, item`. PostgreSQL은 정의문 표시), FK `dbw_check.orders` | ☐ | ☐ |

## 4. 조회 취소

다른 DB 클라이언트 창에서 실행 중인 세션을 확인합니다. MariaDB는 `SHOW PROCESSLIST`, PostgreSQL은 `SELECT pid, state, query FROM pg_stat_activity WHERE datname = current_database()`를 씁니다.

| # | 단계 | 기대 결과 | MariaDB | PostgreSQL |
|---|---|---|---|---|
| 4-1 | `SELECT COUNT(*) FROM dbw_check.big_rows a, dbw_check.big_rows b WHERE a.grp = b.grp`를 실행하고 3초 안에 **조회 취소** | 1~2초 안에 "사용자가 조회를 취소했습니다". 다른 창에서 해당 쿼리가 사라짐 | ☐ | ☐ |
| 4-2 | 4-1 직후 감사 기록 탭 확인 | 같은 SQL이 `error`로 기록되고 사유에 취소가 남음 | ☐ | ☐ |
| 4-3 | 취소 직후 다른 조회 실행 | 정상 실행(연결 재사용 문제 없음) | ☐ | ☐ |
| 4-4 | (선택) SSH 터널 연결로 4-1 반복 | 터널 경유에서도 취소됨(MariaDB는 별도 세션의 `KILL QUERY`) | ☐ | ☐ |
| 4-5 | 앱 DB 계정이 자기 세션을 KILL할 수 있는지(MariaDB) | 같은 사용자 세션은 권한 없이 가능. 실패하면 오류 문구 기록 | ☐ | — |

## 5. 실행 계획 (EXPLAIN)

| # | 단계 | 기대 결과 | MariaDB | PostgreSQL |
|---|---|---|---|---|
| 5-1 | 4-1의 느린 SQL을 입력하고 **실행 계획** | 즉시(1초 안에) 계획 탭이 열림. 조회 자체는 실행하지 않음 | ☐ | ☐ |
| 5-2 | `SELECT * FROM dbw_check.orders WHERE customer = '김철수'` 계획 | MariaDB: `possible_keys`/`key` 열이 있는 표 형식(행이 적으면 인덱스를 쓰지 않을 수 있음). PostgreSQL: `QUERY PLAN` 한 열, 들여쓰기 유지 | ☐ | ☐ |
| 5-3 | `DELETE FROM dbw_check.memo WHERE id = 1`로 실행 계획 | "실행 계획은 조회 SQL만" 오류, 삭제되지 않음 | ☐ | ☐ |

## 6. 결과 필터

| # | 단계 | 기대 결과 | MariaDB | PostgreSQL |
|---|---|---|---|---|
| 6-1 | `orders`(탐색기 클릭)에서 WHERE에 `amount > 10` | 3행(12.50, 1000.00, 99999999.99), 셀 편집 안내 유지 | ☐ | ☐ |
| 6-2 | 2번 행 `note` 셀 우클릭 → **이 값으로 필터** | 정확히 1행(백슬래시·따옴표 값이 그대로 일치) | ☐ | ☐ |
| 6-3 | `amount`가 NULL인 셀 → **NULL인 행만 보기** | 이영희 1행 | ☐ | ☐ |
| 6-4 | WHERE에 `customer LIKE '%철%'` | 김철수 1행(한글 LIKE) | ☐ | ☐ |
| 6-5 | `SELECT o.customer, l.item, l.qty * 2 AS q2 FROM dbw_check.orders o JOIN dbw_check.order_lines l ON l.order_id = o.id`에서 WHERE `q2 >= 4` | 별칭 컬럼 기준으로 필터됨(펜 1행) | ☐ | ☐ |
| 6-6 | `SELECT * FROM dbw_check.orders o JOIN dbw_check.order_lines l ON l.order_id = o.id`에 아무 필터나 적용 | MariaDB: 중복 컬럼 이름(`id`)으로 DB 오류가 문구로 표시됨(알려진 한계). PostgreSQL: 동작하거나 모호한 컬럼 오류 | ☐ | ☐ |
| 6-7 | WHERE에 `id IN (SELECT id FROM mysql.user)` / `pg_catalog.pg_user` | 허용하지 않은 스키마로 거절 | ☐ | ☐ |
| 6-8 | 6-1 상태에서 **이어서 질문**(AI 사용 시) | AI 문맥에 필터가 반영된 SQL이 전달됨(처리 기록에서 확인) | ☐ | ☐ |

## 7. 전체 행 수 · 전체 내보내기

| # | 단계 | 기대 결과 | MariaDB | PostgreSQL |
|---|---|---|---|---|
| 7-1 | `SELECT * FROM dbw_check.big_rows` → **전체 행 수** | `전체 300,000행` | ☐ | ☐ |
| 7-2 | WHERE `grp = 7` 적용 후 전체 행 수 | `전체 3,000행`(필터 반영) | ☐ | ☐ |
| 7-3 | 필터를 지우고 **전체 CSV** | 300,001줄 파일. 걸린 시간과 앱 프로세스 메모리 증가량을 기록(스트리밍이면 크게 늘지 않아야 함) | ☐ | ☐ |
| 7-4 | **전체 JSON** | 30만 개 객체의 올바른 JSON 배열(`python3 -m json.tool`로 확인) | ☐ | ☐ |
| 7-5 | 전체 CSV 중 **조회 취소** | 파일을 저장하지 않고 실패를 알림. 감사 기록 `export-stream` 오류 | ☐ | ☐ |
| 7-6 | `orders` 전체 JSON | DECIMAL은 `"12.50"`, 일시는 `2026-10-01 09:30:00` 형식, 불리언은 MariaDB `1/0`, PostgreSQL `true/false`(차이 기록) | ☐ | ☐ |
| 7-7 | (선택) 15초를 넘는 내보내기 | 일반 조회 15초 제한이 아니라 5분 제한이 적용됨 | ☐ | ☐ |

## 8. FK 따라가기 · 행 복제 · 레코드 보기

| # | 단계 | 기대 결과 | MariaDB | PostgreSQL |
|---|---|---|---|---|
| 8-1 | `order_lines`를 조회하고 1번 행 `order_id` 우클릭 → **참조 행 열기 → dbw_check.orders** | 새 탭에 김철수 1행. 입력창 내용은 그대로 | ☐ | ☐ |
| 8-2 | `orders` 1번 행 우클릭 → **이 행을 참조하는 행 → dbw_check.order_lines** | 펜·노트 2행 | ☐ | ☐ |
| 8-3 | `order_id`가 NULL인 샘플 행 | 참조 행 메뉴가 없음 | ☐ | ☐ |
| 8-4 | `memo`에서 첫 메모 우클릭 → **행 복제 (기본키 제외)** → 미리보기 → 적용 | 새 id가 자동 증가/identity로 들어가고 나머지 값이 같음 | ☐ | ☐ |
| 8-5 | `orders` 행 복제 → 미리보기 | FK가 연결된 테이블이라 변경 거절(알려진 제한) | ☐ | ☐ |
| 8-6 | `orders` 5번 행 → **레코드로 보기**, ↓로 이동, **이 레코드 복사** | 긴 값이 줄바꿈되어 전부 보임. 복사한 TSV가 정확함 | ☐ | ☐ |

## 9. 입력창 SQL 정렬 · .sql 저장

| # | 단계 | 기대 결과 | MariaDB | PostgreSQL |
|---|---|---|---|---|
| 9-1 | MariaDB: ``select `customer`, ifnull(amount,0) a from dbw_check.orders where id != 2 limit 2 -- 메모``를 ⌘/Ctrl+Shift+F | 정렬되고 주석 유지. **정렬 전후 실행 결과가 같음** | ☐ | — |
| 9-2 | PostgreSQL: `select amount::text, customer ilike '%c%' as m from dbw_check.orders where note is distinct from null`을 정렬 | `::`, `ILIKE`, `IS DISTINCT FROM`이 같은 뜻으로 유지되고 **실행 결과가 같음** | — | ☐ |
| 9-3 | 정렬 후 ⌘/Ctrl+Z | 한 번에 원문으로 돌아감 | ☐ | ☐ |
| 9-4 | 저장 버튼 | 입력 내용 그대로인 `.sql` 파일 | ☐ | ☐ |

## 10. CSV / XLSX 가져오기 (`memo`)

점검용 파일 예시는 아래와 같습니다. Excel에서 만든 파일로도 반드시 한 번 확인하세요.

```text
title,price,done,due,body
가져오기 1,12.50,true,2026-11-01,"쉼표, ""따옴표"""
가져오기 2,,false,,C:\temp\x
```

| # | 단계 | 기대 결과 | MariaDB | PostgreSQL |
|---|---|---|---|---|
| 10-1 | 위 CSV(UTF-8) 가져오기 → 미리보기 → 적용 | 2행 추가, id 자동 부여, `price` 12.50(자릿수 유지), 빈 칸은 NULL, 백슬래시 값 그대로 | ☐ | ☐ |
| 10-2 | 같은 내용을 Excel에서 **CSV(쉼표로 분리)**로 저장(한국어 Windows는 CP949)해 가져오기 | 한글이 깨지지 않음 | ☐ | ☐ |
| 10-3 | Excel에서 만든 **.xlsx**(날짜 셀 `2026-11-01`, 숫자, TRUE/FALSE) 가져오기 | `due`가 날짜로, `done`이 불리언으로 들어감 | ☐ | ☐ |
| 10-4 | 앱의 결과 **XLSX 다운로드** 파일을 다시 가져오기(헤더를 `title,price,…`로 맞춘 파일) | 그대로 들어감 | ☐ | ☐ |
| 10-5 | 데이터 101행 파일 | "최대 100행" 거절, DB 변화 없음 | ☐ | ☐ |
| 10-6 | `title`이 빈 행 | "n행 title: 이 컬럼은 NULL을 허용하지 않습니다" | ☐ | ☐ |
| 10-7 | `orders`에 가져오기 시도 | FK 연결 테이블 변경 거절(알려진 제한) | ☐ | ☐ |
| 10-8 | 연결 환경을 `운영`으로 바꾼 점검 연결에서 가져오기·셀 편집·행 복제 | 적용 시 연결 이름 입력을 요구함. 틀리면 쓰지 않고 미리보기와 편집 내용 유지 | ☐ | ☐ |
| 10-9 | 감사 기록 | `import-preview` 다음에 `confirm` 기록 | ☐ | ☐ |

## 11~15. 0.5.0 이후 추가 기능

대상 커밋: `ed5ccaa` ~ `195aa07`(한 화면·탐색기 연결 관리 → DDL → 덤프 → 구조 편집·스키마 비교 → 셀 안 편집).

### 자동 점검 결과 (2026-10-16, 2차)

같은 컨테이너(MariaDB 10.11, PostgreSQL 16)와 이 PC의 Homebrew 도구(**mariadb 클라이언트 13.0 / pg_dump·pg_restore 18.6**)로 [tests/live_engines.py](../tests/live_engines.py)를 다시 돌렸습니다. 결과는 **70개 중 70개 통과**입니다(기존 56개 + 새 14개).

처음 실행에서 실DB·실제 도구에서만 드러나는 문제가 세 개 나와 고쳤습니다.

- **MariaDB 덤프 접속 실패**: MariaDB 클라이언트 11.4 이상은 기본으로 TLS를 요구합니다. 그래서 TLS를 쓰지 않는 연결은 `SSL is required` 오류로 백업할 수 없었습니다. 이제 TLS를 끈 연결은 옵션 파일의 MariaDB 전용 묶음에 `skip-ssl`을 넣습니다.
- **PostgreSQL 복원 실패**: pg_restore 17 이상은 항상 `SET transaction_timeout`을 보내는데, PostgreSQL 16 이하 서버는 이 설정을 모릅니다. 도구가 서버보다 새 경우가 흔합니다(Homebrew libpq는 최신). 이제 그 조합에서는 pg_restore가 만든 SQL에서 그 한 줄만 빼고 psql로 한 트랜잭션에 실행합니다. 이때 pg_restore 출력에 psql 명령 차단(`\restrict`)이 있어야 하며, 없으면 복원하지 않습니다. 같은 이름 객체가 이미 있으면 지우고 다시 만들도록(`--clean --if-exists`) 바꿔, 기존 스키마에 복원할 수 있습니다.
- **PostgreSQL DDL 여러 문장 실패 문구**: 드라이버 오류만 보였습니다. 이제 "n번째 문장에서 실패해 전체를 롤백했습니다"를 앞에 붙입니다.

| 항목 | MariaDB | PostgreSQL | 기록 |
|---|---|---|---|
| 11-1 DDL 한 문장 | ✅ | ✅ | CREATE 후 테이블 생성, TRUNCATE 미리보기에 현재 2행 표시, DROP DATABASE·DEFAULT SLEEP()·허용 밖 스키마 거절 |
| 11-2 RENAME·컬럼 변경 | ✅ | ✅ | DB 없는 `RENAME TO`가 같은 DB/스키마에 남음, MariaDB `MODIFY` / PG `ALTER COLUMN TYPE`로 길이 40 |
| 11-3 DDL 여러 문장 | ✅ | ✅ | 3문장 순서 실행. 2번째 실패 시 MariaDB는 "앞의 1개 문장은 이미 적용" 안내, PostgreSQL은 전체 롤백 |
| 12-1 구조 편집기 SQL | ✅ | ✅ | `alterSql`로 만든 5~6문장(컬럼 이름·타입·주석 변경, 컬럼·인덱스 추가)을 실제 적용. MariaDB `AUTO_INCREMENT`·주석 유지, PG 컬럼 주석 반영, 새 컬럼 기본값 동작 |
| 13-1 지난 수집과 비교 | ✅ | ✅ | 구조 편집 뒤 다시 수집하면 `memo`가 변경으로 나옴 |
| 14-1 덤프 백업 → 복원 | ✅ | ✅ | MariaDB 7.6MB `.sql`(비밀번호 미포함), PG 1.5MB `.dump`. 행을 지운 뒤 복원하면 원래 행 수와 30만 행이 돌아옴(복원 1초 안팎) |
| 14-2 잘못된 비밀번호 | ✅ | ✅ | 400 응답에 DB 접속 오류만 표시, 비밀번호 문자열 없음 |

### 사람이 확인할 항목

| # | 단계 | 기대 결과 | MariaDB | PostgreSQL |
|---|---|---|---|---|
| 11-4 | 입력창에 `DROP TABLE dbw_check.ddl_items2` → 실행 | **구조 변경 미리보기**에 `DROP TABLE · 데이터 삭제`, 현재 행 수. 적용 뒤 탐색기에서 사라짐 | ☐ | ☐ |
| 11-5 | 운영 환경 연결에서 DDL 실행 | 연결 이름을 입력해야 적용 | ☐ | ☐ |
| 12-2 | `memo` 우클릭 → **구조 편집…** → 아무것도 안 바꿈 | "(바뀐 내용이 없습니다)", 미리보기 버튼 비활성 | ☐ | ☐ |
| 12-3 | 컬럼 타입·주석 변경, 컬럼 추가(타입 비우기 → 오류 문구), 인덱스 추가·삭제, 테이블 이름 변경 → **구조 변경 미리보기** → 적용 | 창 아래 SQL이 바뀐 항목만 보여 줌. 적용 뒤 탐색기·속성 보기에 반영 | ☐ | ☐ |
| 13-2 | DB 우클릭 → **스키마 비교…** → 다른 엔진 연결의 `dbw_check` | "엔진이 달라 컬럼만 비교", 타입 이름 차이가 컬럼 차이로 표시 | ☐ | ☐ |
| 13-3 | 같은 엔진의 다른 DB/스키마(하나를 바꾼 복사본)와 비교 | 한쪽에만 있는 테이블, 컬럼·인덱스 차이, DDL 차이(+/− 색) | ☐ | ☐ |
| 14-3 | DB 우클릭 → **덤프 백업…** → 비밀번호 창(비워 두기 / 직접 입력) | 파일 저장(`.sql` / `.dump`). 저장된 비밀번호 없이 비워 두면 접속 오류 문구 | ☐ | ☐ |
| 14-4 | **덤프로 복원…** → 14-3 파일 선택 → 미리보기 → 적용 | 요약(테이블 생성·삭제·INSERT 수 / pg_restore 목록), 덮어쓰기 안내, 운영 연결은 이름 입력 | ☐ | ☐ |
| 14-5 | MariaDB에 `USE mysql;`이 들어간 덤프, PostgreSQL에 일반 `.sql` 파일 복원 시도 | 미리보기 전에 거절 | ☐ | ☐ |
| 14-6 | (선택) SSH 터널 연결에서 백업 | 터널을 통해 백업됨 | ☐ | ☐ |
| 15-1 | 결과 셀 더블클릭·F2·글자 입력 | 그 셀 안에서 편집(파란 테두리), 커서는 값 끝, Enter·Tab·Esc 동작 | ☐ | ☐ |
| 15-2 | 편집 중 **⤢** 또는 ⌘/Ctrl+Shift+Enter, 긴 값(`orders.note` 5번 행) 더블클릭 | 확장 편집 창. ⌘/Ctrl+Enter 적용, Esc 취소, 읽기 전용 결과는 보기·복사만 | ☐ | ☐ |
| 15-3 | 한글 입력(IME)으로 셀 편집 시작 | 첫 글자가 깨지지 않음(알려진 위험: 조합 중 첫 키) | ☐ | ☐ |
| 16-1 | 창 크기 1440×900 / 1280×800 | 페이지 스크롤 없이 실행 SQL 확인·입력창이 보임 | ☐ | ☐ |
| 16-2 | 탐색기 연결 줄의 연결·해제·새로고침·설정 아이콘, 우클릭 **연결 복제** | 동작하고 복제본에 비밀번호 없음 | ☐ | ☐ |

## 정리 SQL

```sql
-- MariaDB
DROP DATABASE dbw_check;
-- PostgreSQL
DROP SCHEMA dbw_check CASCADE;
```

## 점검 결과 메모

| 항목 | 엔진 | 결과 | 메모(화면 문구, 감사 기록, 시간·메모리) |
|---|---|---|---|
| | | | |
