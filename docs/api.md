# HTTP API (all JSON, errors {error:string})
All API calls use header X-DB-Workbench: 1. POST requests send application/json. GET /api/state returns {connections:[],providers:{codex:bool,claude:bool},defaultSource:string}. Password excluded from GETs.
Connection fields: id (generated), name, company, project, environment (development/staging/production), engine (mariadb/postgres), host, port, database (optional for MariaDB, required for PostgreSQL), allowedSchemas (array, nonempty MariaDB default database must be included; PostgreSQL defaults public), user, password (write only, omitted retains), savePassword (bool), allowWrites (bool), tls (disable/verify), caFile, sourceRoot, sourcePaths (array of relative paths), ssh:{enabled,host,port,user,keyFile}.
POST /api/connections body connection -> saved connection. DELETE /api/connections/:id removes config/local data, never remote DB/source.
GET /api/connections/:id -> {connection,notes:[{id,title,body}],sources:{files:[],changed:[],removed:[],indexedAt},schema:{tables:[],collectedAt},messages:[],history:[],requests:[],analysis:{scopes:[],job:{}}}
POST /api/connections/:id/test {} -> {ok:true,version:string}
POST /api/connections/:id/schema {} -> schema object; tables [{schema,name,columns:[{name,type,nullable,default}],primaryKey:[],foreignKeys:[],indexes:[]}]
POST /api/connections/:id/sources {} -> {files:[{path,hash}],changed:[],removed:[],indexedAt}
POST /api/connections/:id/notes {title,body,id?} -> saved note
POST /api/connections/:id/chat {question,provider:'codex'|'claude'} -> {message:{role:'assistant',text,sql,kind,sources:[]},result?:{columns:[],rows:[[]],truncated:bool,rowCount:int}}
POST /api/connections/:id/query {sql, offset?, sort?} -> {columns,rows,truncated,rowCount,offset}
POST /api/connections/:id/preview {sql} -> {token,sql,kind,columns,rows,rowCount,expiresAt (ISO UTC),notice}
POST /api/connections/:id/confirm {token} -> {affectedRows:int}
POST /api/connections/:id/clear-chat {} -> {ok:true}
Chat runs SELECT automatically after validation. Writes return proposal; preview/confirm are UI actions. Long CLI calls may take 180s; UI shows busy. Read result rows not sent back to models. Source folder default only suggested, never attached to all new connections automatically.

Successful execution may include auditWarning if final local history persistence failed. Confirm records pending intent before any write, and a post-commit history error must not become a failed-commit response.

## Explorer scope selection

MariaDB allows saving `database:"", allowedSchemas:[]` before choosing databases. An empty scope blocks SQL execution and AI queries; schema refresh returns an empty snapshot without contacting the DB. Discovery is allowed and never grants query scope automatically.

- Detail additionally includes `catalog:{schemas:[string],collectedAt}` or `{}` before discovery.
- `POST /api/connections/:id/discover-scopes {}` lists visible non-system DBs for MariaDB or schemas in the connected PostgreSQL DB, and caches the catalog. Returns the catalog without modifying the connection revision or allowlist. No table data is read.
- `POST /api/connections/:id/select-scopes {schemas:[string]}` selects names from the discovered catalog or current allowlist and returns the updated connection. Duplicates and unknown names are rejected. An explicit MariaDB default DB must remain selected. Scope changes generate a new revision and invalidate old schema/messages and approval tokens; personal notes remain. An unchanged selection preserves the revision.
- Physical connection changes clear the cached catalog. Metadata collection includes only `BASE TABLE` objects, not views. Names requiring quoting (e.g. spaces/hyphens) are accepted; metadata binds parameters and generated SQL quotes identifiers.

## Unified workspace

- `POST /api/connections/:id/execute {input,provider?,inputType?:"auto"|"sql"|"natural"}`: returns `{inputType,sql?,formattedSql?,message?,result?,preview?}`. Ambiguous input returns `{needsInputType:true,message}` without executing or recording a request. SQL-looking input never falls back to AI on validation failure. Natural language uses the existing proposal adapter; read SQL executes automatically, writes create a preview only.
- `POST /api/connections/:id/replay {requestId}`: locates the request in this connection only and verifies its configuration revision. Replays the original input/type/provider, not cached results. Natural language generates a new proposal with current knowledge and time. Writes get a fresh preview/token, never automatic confirmation.
- `POST /api/connections/:id/browse {schema,table}`: requires the table to exist in the collected schema and belong to the connection allowlist. Builds quoted, engine-specific SELECT (no fixed LIMIT; the read policy caps the first page at 500 rows and the result pager continues with `query` offsets), ordered by primary key if available, and uses the same execute pipeline.

`requests` contains up to 500 entries: `{id,at,input,inputType,provider,connectionRevision,status,sql,formattedSql?,error?}`. Status is pending/success/preview/error. Pending after interruption does not imply successful execution. Entries store neither result rows nor preview rows/tokens. Existing `history` remains the separate execution audit. `historyWarning` reports post-operation request-history persistence failure without reporting an already completed operation as failed.

Browser history clicks only load the original `input` into the editor; they do not call `replay` or execute SQL. Execution starts on the explicit run action. `formattedSql` is a display-only, dialect-aware pretty rendering of the validated SQL; execution still uses `sql`. New request history entries retain the formatted value; older entries fall back to their original SQL.

## Draft connection test and result tabs

`POST /api/connections/test` accepts the same connection fields as save, with optional existing `id`, and returns `{ok:true,version}`. Validation and read-only connectivity testing use the draft values, without persisting connections, changing revisions, or writing Keychain entries. For existing connections an omitted/blank password reuses the saved secret only when engine/host/port/database/user/SSH/TLS identity is unchanged. An edited endpoint requires an explicit password. Test errors redact the supplied and cached passwords. The legacy saved-connection `/:id/test` remains available.

The browser keeps result tabs only in page memory. Each execute/replay/browse opens a tab (ambiguous input creates no retained tab); switching tabs never executes SQL or changes the editor. Tabs hold display results, not approval tokens, and clear on connection change/reload. Closing tabs does not delete request history.

## Structure analysis

- `POST /api/connections/:id/analysis-start {scopes:[string],provider:"codex"|"claude"}` validates allowed scopes, starts a per-connection background job and returns status. Collection is metadata-only. Selected tables are described in bounded batches and published as an immutable Markdown generation plus an atomic `analysis.json` manifest. An existing active job prevents duplicates.
- `POST /api/connections/:id/analysis-status {}` returns `{job:{state,phase?,done?,total?,cancel?,error?},scopes:[{name,at,provider,stale,files:[{id,title,table}]}]}`. Job states are idle/running/success/error/cancelled. Runtime jobs do not survive server restart; previously published docs do.
- `POST /api/connections/:id/analysis-cancel {}` requests cancellation at the next checkpoint, including immediately before publication. A running CLI call may take up to 180 seconds to finish.
- `POST /api/connections/:id/analysis-document {id}` returns `{title,body}` for a generated Markdown document in that connection. The UI renders it as text, never executable HTML.

Generated files live in `<data-root>/<connection-id>/generated/<generation-uuid>/<sha256>.md`. Only the current manifest is retrieved; old generations remain on disk. Personal Markdown and configured baseline repos are untouched. Staleness uses target identity and fingerprints of all scopes involved in the document's relations, evaluated against the latest collected snapshot (no live monitoring). Outdated documents remain viewable but are excluded from prompts.

Provider proposals may include `tables:[{schema,name}]` with `sql:null` to request full collected structure. The chat pipeline verifies allowlists and table existence, expands bounded context, and retries at most twice. Providers cannot execute introspection or arbitrary tools. Same-name relation candidates are not proven FK/cardinality constraints. Row data, credential configuration and column defaults are excluded from analysis inputs.


## Grid cell editing

Eligible `query` results include `edit: {token, schema, table, primaryKey, columns, values}`. This also appears at `result.edit` in `execute` and `browse` responses. `columns` lists supported editable scalar fields (including PK) as `{name,type,nullable}`; `values` contains exact strings or null aligned with all result rows/columns. Tokens bind a server-owned original row snapshot to a connection revision, live in memory for 15 minutes, and are bounded to 32 result snapshots. No editing metadata is persisted in request history.

`POST /api/connections/{id}/cell-preview` accepts `{editToken,rowIndex,column,value,isNull}`. `value` is a string (maximum 10,000 characters), `isNull` is boolean, and `rowIndex` is a zero-based index into the displayed result. The server resolves the table/PK/original values from the token, validates the scalar type, checks that the whole original row is unchanged, and returns the existing flat preview response. It never applies a change. Client SQL, target names, keys and original values are not trusted.

`POST .../confirm` still requires explicit user confirmation and a fresh one-use approval token. It revalidates the row and column layout in the write transaction. Cell values and PK predicates use driver parameters; literal SQL is retained for policy checks, preview and auditing. Existing per-engine transaction and `_safe_write` restrictions remain in force. The frontend refreshes the original read in the same tab after a successful commit and reports refresh failures separately from write success.

Grid editing currently requires an allowed writable connection, known primary key, exact full-column metadata/result alignment and a direct single-table raw-star SELECT; joins, CTEs, derived queries, aggregation, DISTINCT and projected expressions remain read-only. The legacy cell-preview endpoint edits one scalar cell per confirmation; the spreadsheet UI uses grid-preview for atomic batches.


## Conversation context and execution outcomes

`POST /connections/{id}/execute` optionally accepts `connectionRevision`, `contextRequestId`, and `viewContext`:

```json
{
  "input": "그 사용자만 조회해줘",
  "provider": "claude",
  "inputType": "auto",
  "connectionRevision": "current-revision",
  "viewContext": {
    "connectionId": "current-connection-id",
    "revision": "current-revision",
    "sql": "SELECT * FROM allowed_schema.users"
  }
}
```

The view descriptor must match the connection/revision and pass the normal SQL policy as a read. Extra row/column payloads are ignored; result rows are never added to model context. Omit or use null for new independent requests, even when a read result is active. Explicit SQL classification remains in force; short English acknowledgements such as `yes` are conversational only when an explicit `contextRequestId` is supplied.

Execute responses include a server-generated `requestId`; natural-language user/assistant messages carry the same ID. Assistant messages record `executionStatus` (`success`, `preview`, `error`) and optional `rowCount` or sanitized `executionError`. The query result/preview objects and approval tokens never enter messages. A successful explicit confirm adds a `kind: operation`, `executionStatus: applied` message with the approved SQL and affected row count. Failure to save this ancillary message does not cause a committed write to be retried.

`POST /connections/{id}/clear-chat` resets only that connection's messages. It does not clear request/audit history, notes or database data. Existing single-use confirmation checks remain authoritative.

Clients keep the active result during dialogue, failed execution and write previews. Create a result tab only when `result` exists; `message` alone belongs to conversation. Result links are page-local navigation, never automatic replay.

## Local release updates

All routes retain the loopback Host/Origin and `X-DB-Workbench: 1` checks. POST requests require a JSON object. The repository is fixed to `onieoni/db-workbench`; clients cannot provide a repository, URL, shell command or token.

- `GET /api/updates`: cached status without network access. `currentVersion`, `status` (`unchecked`, `current`, `available`, `unavailable`); valid releases also include `latestVersion`, plain-text `notes`, `releaseUrl`.
- `POST /api/updates/check` with `{ "force": false }`: query stable GitHub release metadata through locally authenticated `gh`. Success cache: four hours; unavailable cache: five minutes; forced checks: minimum 60 seconds. Concurrent checks return the existing snapshot. Failure is `unavailable`, never a false `current`.
- `POST /api/updates/download` with `{ "version": "0.1.0" }`: only the last validated release is accepted. Downloads versioned ZIP and `SHA256SUMS` from the fixed private repository into a temporary directory. Returns verified `application/zip` attachment; checksum mismatch, invalid versions or CLI failures return a sanitized error. No extraction, installation or restart occurs.

Update checks do not send connection settings, query text, schema information, results or notes to GitHub. `gh` authentication uses the local login store; arbitrary CLI stderr and environment tokens are not returned to the browser.

### Explicit conversation scope

`execute` and `chat` start an independent request by default: no previous dialogue is included in knowledge retrieval or provider history. An optional `contextRequestId` anchors continuation to a stored message on the same connection. Only messages with that anchor's `conversationId` are used (at most ten reach the provider); legacy messages without a group are limited to that request. Unknown or malformed anchors are rejected before calling AI. Connection changes invalidate stored messages as before.

Natural request messages persist `conversationId` alongside `requestId`. Starting a new request preserves the log. `viewContext` is supplied only on explicit result continuation and still validates the source connection/revision and read-only SQL; it never carries row values. Confirmation operation messages inherit their conversation from the exact server-owned preview token, not from SQL matching. Tokens remain transient and one-use.

The UI's **새 조회** action returns attention to the bottom editor without calling `clear-chat`. That API remains available for explicit record clearing. Successful reads (including zero rows) return attention to the bottom; explanations, failures and previews preserve results and use the side input. Result tabs are created only for completed reads.

## DB 기억

모든 경로는 `POST /api/connections/:id/memory-<action>`이며 기존 loopback/Origin/X-DB-Workbench 검증을 적용한다. 모델 판정은 저장 승인이 아니다.

| action | 입력 / 응답 |
|---|---|
| status | `{}` → `{candidates, memories}`. 내부 파일 경로·인증 정보·fingerprints 제외 |
| review | 후보의 `candidateId`, `candidateRevision`, `connectionRevision` → 직접 검토 가능한 새 revision |
| edit | 위 revision + `title`, `body`, `tables:[{schema,name,columns}]` → 변경된 후보. 이후 별도 accept 필요 |
| accept | 위 revision + 화면에 표시된 `targetId`, `targetVersion`(신규는 null) → `{memoryId,version}`. 동일 승인 재시도는 같은 결과 |
| dismiss | 후보 revision → 이번만 사용 상태 |
| retry | 후보 revision → `{ok:true}`. 네트워크 응답을 기다리지 않음 |
| document | `memoryId`, 선택적 `version` → 본문·관련 테이블·사용자 인용·버전 |
| revert | `memoryId`, `expectedVersion`, `restoreVersion`, `connectionRevision` → 새 버전으로 복구 |
| deactivate | `memoryId`, `expectedVersion`, `connectionRevision` → 새 이력 버전 생성 후 검색에서 제외 |

최대 후보 3개, 테이블 8개, 테이블별 컬럼 32개, 근거 3개. 오래된 후보·연결·대상 버전은 HTTP 400으로 거절한다. 판정 작업은 대기열 30개·작업자 2개·DB별 동시 1개로 제한하며 종료된 작업은 자동 재전송하지 않는다. Jev 모델/정책 버전과 점수는 후보에 기록한다. 낮은 확신이나 실패는 직접 검토 없이는 승인할 수 없다.

### 개선 피드백

- `memory-feedback`: `connectionRevision`, `category`, `expected`(1–2000자)와 관련 대상을 보낸다. 대상은 `requestId`, 또는 `requestId+candidateId+candidateRevision`, 또는 `memoryId+version`이다. 유형은 `missed`, `unnecessary`, `wrong_target`, `not_used`, `wrong_query`다.
- 서버가 해당 연결의 대상을 검증하고 당시 후보 내용·판정 또는 기억 버전을 기록한다. 요청만 연결하면 대화 원문은 복사하지 않는다. 동일 내용 재전송은 같은 기록을 반환한다.
- `memory-feedback-update`: `connectionRevision`, `feedbackId`, `feedbackRevision`, `status`(`open/reviewing/resolved/deferred`), `note`(1–2000자). 오래된 revision은 거절하고 처리 이력을 보존한다.
- `memory-status.feedback`: 기록 목록. 연결별 `memory-feedback.json`에 저장하며 최대 1000건, 건별 처리 이력 최대 100개다. 한도 도달 시 기존 자료를 삭제하지 않고 오류를 반환한다.
- 피드백은 검색·기억 승인·Jev 프롬프트에 자동 포함되지 않는다. 조회 행·접속 정보·전체 대화는 자동 수집하지 않는다. 해결 표시는 수동 처리 기록이며 코드나 모델을 자동 변경하지 않는다.

### 불확실한 기억 재검토

Jev의 `uncertain`, confidence < 0.75 또는 신규·수정·중복 후보의 grounded/relevant < 0.8이면 해당 대화에서 선택한 Codex/Claude CLI로 한 번만 재검토한다. 충분한 확신의 일시 조건은 재검토하지 않는다. 후보·사용자 인용·관련 기존 기억만 전달하며 본문을 새로 작성하거나 SQL을 실행하지 않는다. 작업은 기존 대기열 안에서 진행되며 CLI 실패 시 원래 판정과 직접 검토 경로를 유지한다. Jev 자체의 호출 실패는 기존 수동 경로로 처리한다.

후보 및 피드백에 `primaryDecision`, 최종 `decision`, `reviewStatus`를 보존한다. 후보에는 선택적 `clarification`도 포함된다. 재검토는 기억 승인 권한을 갖지 않는다. CLI 모델 식별자는 설정된 기본 모델을 뜻하는 `codex-cli-default` / `claude-cli-default`이며 정확한 모델 버전을 보고받았다는 의미가 아니다.

`memory-question`은 후보·연결 revision을 검증한 뒤 불확실 후보의 확인 질문을 같은 요청 대화에 assistant 메시지로 연결하고 `{requestId}`를 반환한다. 같은 후보 revision은 기존 질문을 반환한다. 사용자 답변은 기존 대화 실행 경로를 통해 새 근거로 검토되며 승인 없이 저장되지 않는다.

참조 & 개인노트 탭의 기억 확인 대화:

- `knowledge-chat` `{contextRequestId, question, provider}`: 같은 대화를 지식 검토 모드로 이어간다. 최종 SQL은 실행하지 않고 제거한다. AI가 `lookup`을 제안하면 자동 허용 상태가 아닌 한 `kind:'lookup-request'`, `lookupSql`, `canAlways` 메시지로 멈춘다.
- `knowledge-lookup` `{requestId, decision:'once'|'always'|'deny', provider}`: 대기 중인 조회(10분, 1회용)를 처리한다. 허용하면 기존 `Lookups.run` 정책으로 실행하고, 그 결과를 근거로 대화를 이어간 응답에 `lookupResult`를 붙인다. 행은 대화 기록에 저장하지 않는다.
- `knowledge-lookup-permission` `{always:boolean}`: 연결별 항상 허용을 켜고 끈다. 운영 환경에서는 켤 수 없다. 저장 값은 연결 identity(엔진·호스트·포트·DB·사용자·SSH·TLS)에 묶여 바뀌면 무효가 된다. 상세 응답의 `knowledgeLookup:{always,canAlways}`로 상태를 제공한다.

CSV/XLSX 가져오기: `import-preview` 액션 `{schema, table, filename, data(base64, ≤700KB)}` → 일반 `preview`와 같은 응답. 첫 행 = 컬럼 이름, 빈 칸 = NULL, 컬럼 형식별 리터럴(`cell_edits.value_literal`)로 INSERT 한 문장을 만든 뒤 기존 변경 미리보기를 그대로 사용한다(최대 100행, 적용은 `confirm`). 감사 기록에는 생성한 INSERT가 `import-preview`로 남는다. SQL 정렬: `format` 액션 `{sql}` → `{sql}`. 연결 엔진 방언으로 pretty-print만 하며 검증·실행·감사 기록을 하지 않는다. 해석할 수 없거나 주석을 보존할 수 없으면 400 오류로 원문을 바꾸지 않는다. 전체 행 수: `count` 액션 `{sql, filter?}` → `{rowCount}`. 자동 500행 제한을 빼고(필터 포함) `SELECT COUNT(*) FROM (<조회>) AS dbw_count`를 읽기 정책으로 다시 검증해 실행한다. 전체 내보내기: `POST /api/connections/:id/export-stream {sql, format:'csv'|'json', sort?, filter?}` → `Transfer-Encoding: chunked` 본문. 검증·연결·첫 실행 오류는 일반 JSON 오류(400)로 응답하고, 스트리밍 시작 후 오류(취소·5분 제한·1,000,000행 초과·연결 오류)는 마지막 빈 chunk 없이 연결을 닫아 클라이언트가 실패로 인식한다. 결과는 감사 기록 `export-stream`에 행 수와 함께 남는다. 조회 취소: `POST /api/connections/:id/cancel-query {}` → `{cancelled}`. 연결 잠금을 기다리지 않으며, 그 연결에서 실행 중인 `query`/`explain` 읽기만 취소한다(MariaDB `KILL QUERY <등록된 thread id>`를 별도 세션에서, PostgreSQL은 연결 cancel). 취소된 읽기는 `사용자가 조회를 취소했습니다.` 오류로 끝나고 감사 기록에 남는다. 실행 계획: `explain` 액션 `{sql}` → `{columns,rows,rowCount,truncated,explain:true,sql}`. 읽기 정책·허용 스키마 검증 후 읽기 전용 세션에서 `EXPLAIN <검증 SQL>`만 실행하며 ANALYZE는 쓰지 않는다. 원문에 LIMIT이 없으면 자동 500행 제한을 제거한다.

화면 설정: `POST /api/preferences`는 `sidebarWidth`(220–640), `explorerCollapsed`(불리언), `sidePanel`(`conversation`·`history`·`null`) 중 보낸 값만 검증해 기존 설정에 합친다. 그 밖의 키는 거절한다. 연결 정보나 자격 증명은 저장하지 않는다.

조회 페이징: `query` 액션은 `{sql, offset}`(500 단위, 0–100,000)을 받아 같은 읽기 정책으로 검증하고 앞 행을 건너뛴 다음 500행을 `offset`과 함께 반환한다. 선택 항목 `filter`(1–2,000자 문자열)는 하나의 SQL 조건식으로 파싱하며, 단순 단일 테이블 조회(별칭·집계·조인·서브쿼리 없음)는 원래 WHERE와 AND로 결합하고, 그 밖의 조회는 `SELECT * FROM (<SQL>) AS dbw_filtered WHERE <조건>`으로 감싼다. 자동 500행 제한은 먼저 제거하고, 결합한 SQL 전체를 읽기 정책으로 다시 검증한다. 필터 응답에는 후속 질문 문맥용 `viewSql`이 포함된다. 조회 SQL이 별칭·조인·집계·서브쿼리 없는 단일 허용 테이블 읽기이면 응답에 `source: {schema, table}`가 포함되며, 브라우저는 이를 수집한 FK와 함께 써서 참조 행 SQL을 만든다. 선택 항목 `sort: {column, desc}`는 결과 컬럼 위치(1–4096 정수)와 불리언 방향만 받으며, 검증한 조회의 바깥 ORDER BY를 `ORDER BY <위치> ASC|DESC`(NULL이 가장 작음)로 교체한다. 그 밖의 형태는 거절한다. `execute`의 읽기 응답은 페이징용 `pageSql`(직접 입력 SQL은 원문, AI SQL은 검증 SQL)을 포함한다. 대화 답변 메시지는 사용한 `provider`를 기록한다.

SQL 스크립트: `execute`의 SQL 입력이 여러 문장이면 응답에 `script:{statements,reads,writes,skipped}`가 붙는다. 조회만 있으면 `results:[{sql,result}]`, 변경이 있으면 `preview`(kind `script`, `statementCount`, `requiresConfirmName`)를 반환한다. `script-file` 액션 `{sql, filename}`은 2MB까지의 파일을 같은 경로로 처리하고 히스토리에는 파일 이름만 남긴다. `confirm`은 운영(`environment: production`) 연결의 모든 변경 미리보기(`preview`·`cell-preview`·`grid-preview`·`import-preview`·`script-preview`)에 `confirmName`(연결 이름)이 필요하며, 각 미리보기 응답은 `requiresConfirmName`으로 이를 알린다. 이름이 틀리면 토큰을 소비하지 않는다.

DDL 스냅샷: `schema` 수집 응답에 `ddlChanges:{added,changed,removed}`가 포함된다. `ddl` 액션 `{schema, table}`은 허용 스키마의 저장된 DDL(`ddl`, `collectedAt`, `changed`, `added`)을 반환하며 DB를 다시 조회하지 않는다. 연결 상세의 `ddl`은 개수·오류 수·변경 요약이다.

탐색기 레이아웃: `POST /api/connections/order {ids}`는 현재 연결 전체의 순열만 받아 저장 순서를 바꾼다. `POST /api/preferences {sidebarWidth}`(220–640)는 `/api/state`의 `preferences`로 돌아온다.

## 분석 안내·업무 인터뷰

`analysis-status`와 연결 상세의 `analysis` 응답은 다음 항목을 포함한다.

- `guidance: {key, show, needsScopes}`: 연결 대상·허용 스키마·수집 구조를 기준으로 필요한 분석 안내. 실행 중인 분석이나 유효한 전체 범위 분석에는 안내하지 않는다.
- `interviews: [{id, scope, table, question, requestId, answered}]`: 현재 유효한 분석 세대의 질문. 질문은 테이블당 최대 3개·각 500자이며 모델이 없다고 판단하면 빈 목록이다. answered는 관련 대화에 사용자 답변이 있다는 표시로, 지식 승인을 뜻하지 않는다.
- `analysis-defer`: `{connectionRevision, key}`를 검증한 뒤 안내 연기를 연결별 `analysis-guidance.json`에 기록한다. 대상·범위·구조가 달라지면 다시 안내할 수 있다.
- `analysis-interview`: `{connectionRevision, id}`를 검증해 질문을 assistant 메시지로 기록하고 `{requestId}`를 반환한다. 현재 대화 기록에 같은 질문이 있으면 기존 요청을 반환한다. 모델 질문을 사용자 근거로 취급하지 않는다.

후속 채팅은 기존 `contextRequestId`로 이어가며, 현재 분석 질문이 유효한지 다시 검증한다. 인터뷰 문맥에서는 모델이 반환한 SQL·위치 조회·추가 스키마 요청을 실행하지 않는다. 사용자 답변의 기억 후보는 기존 검증과 명시적 승인을 거친다. 분석 재생성이 실패하거나 취소되면 이전 분석 세대의 문서·질문을 유지한다.

### Reviewed schema documents

Connection-scoped POST actions `documents-inspect` (`body`), `documents-preview` (`connectionRevision`, `title`, `body`, `tables`), `documents-accept` (`connectionRevision`, `previewId`, `reviewed: true`), `documents-status`, `documents-disable` (`connectionRevision`, `id`, `revision`), `documents-export` (`id`). Tables use `{schema,name,columns}`. Preview binds immutable submitted text to current identity/schema and the current knowledge snapshot. Accept never takes replacement body text. Export returns `{filename,body}` for a local browser download, without connection credentials or identity. Pending drafts are capped at 20; imported records at 100 per connection. The immutable Markdown payload uses the existing private version-file writer; its separate `documents.json` manifest controls visibility. Disabled records remain available for inspection/export.

### Request progress

`execute` optionally accepts a fresh UUID `progressId`. POST `request-progress` with that ID reads `{stage,steps}` without waiting for the execution connection lock; existing loopback/origin/header checks apply. Steps contain fixed stage identifiers and labels only. Final execute responses include `progress` when requested. Unknown IDs return `waiting`; IDs are connection-scoped, duplicate IDs are rejected, completed records expire from the bounded in-memory registry after ten minutes on subsequent registration. This is operation status, not model reasoning or SQL content.

### Intermediate lookup proposals

AI proposals may set `lookup: true` for a bounded identifier read; omitted/false retains final-response behavior. The app validates one collected table, up to six direct identifier columns, literal predicates and simple lower/upper normalization, and enforces LIMIT 11 to detect overflow beyond ten rather than trusting a model's LIMIT 1. Queries pass through normal policy/read-only execution. At most two lookups and four model calls occur per request. Zero/multiple/overflow matches stop with clarification; only a single candidate continues. Evidence is untrusted, redacted, connection/revision/schema/conversation scoped, bounded to two 8KB items and 100 memory-only contexts, with ten-minute expiry. Replay starts its own evidence context. Schema interviews cannot use lookups. The progress stage `lookup` reports actual intermediate execution. Generation-only INSERT intent rejects proposed writes before preview; a separate explicit execute request can use the existing approval path.

### Spreadsheet batch edits

`POST /api/connections/{id}/grid-preview` accepts `{editToken, changes:[{rowIndex,column,value,isNull}], deletes:[rowIndex], inserts:[{values:[{column,value,isNull}]}]}`. Deletes use the snapshot row's primary key and are re-verified and locked before apply; a deleted row cannot also carry cell changes. Inserts use the same typed validation as cells, omit unlisted columns (DB defaults) and reject an existing or duplicated full primary key at preview. Updated rows, deletes and inserts together count toward the 100-row limit and apply in one transaction. Limits: 100 rows, 1,000 unique cells, 256KB changes, 10,000 characters per value; each generated row UPDATE is still subject to the 20,000-character SQL policy limit. Editable scalar PK columns are included; generated columns are excluded. Row identities and original values come only from the server snapshot.

The response includes `changes:[{row,column,before,after}]` and the normal flat preview/token shape. SQL is shown as separate statements, but is never sent to the generic multi-statement executor. `confirm` revalidates the connection/revision, runtime, write policy and every original row under locks, then applies typed bound row UPDATEs in one transaction. Constraint/conflict failures roll back all changes; the approval token is one-use. Existing-key replacements and key swaps are rejected. A commit error requires checking actual DB state rather than retrying automatically.

Drafts and typed clipboard values are client memory only. TSV export to other applications represents NULL as an empty field; internal clipboard metadata preserves NULL versus empty strings. No row insertion/deletion is included.
