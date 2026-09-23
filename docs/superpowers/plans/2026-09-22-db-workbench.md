# DB Workbench Implementation Plan

> Execute in this session; independent UI work may be delegated under subagent-driven-development. Each task includes behavior verification.

**Goal:** 실행 가능한 MariaDB/PostgreSQL 개인용 DB 작업실.
**Architecture:** Local Python HTTP application separates provider, metadata/knowledge, and DB execution. A browser UI calls JSON endpoints.
**Tech Stack:** Python 3.9+, PyMySQL, psycopg3, sqlglot, keyring, vanilla JS.
**Spec:** ../specs/2026-09-22-db-workbench.md

## Global Constraints
- Documents repo read-only; user data outside app source.
- No saved plaintext passwords, DB secrets excluded from model context.
- Listen on 127.0.0.1. No automatic corporate DB access.
- Direct + SSH key/agent, MariaDB + PostgreSQL.

## Task 1: Store and knowledge
Files: dbworkbench/store.py, knowledge.py; tests/test_store.py.
- [x] Write failing test: source refresh after file edit preserves personal note and reports changed source.
- [x] Run `python -m unittest discover -s tests`.
- [x] Implement Store(root), save_connection(data), connection(id), notes(id), save_note(id,title,body), index_sources(id), context(id,question).
- [x] Test cross-connection isolation, secret exclusion, symlink rejection, content hash refresh.

## Task 2: SQL policy and execution
Files: sql_policy.py, database.py, tunnel.py; tests/test_sql.py, test_tunnel.py, test_database.py.
- [x] Test `analyze(sql, engine)` rejects multiple statements, mutating CTE, unsafe functions, unconditional writes, and wrong SQL dialect.
- [x] Add SQL AST validation and canonical SQL output; results capped at 500.
- [x] Implement direct/SSH connection context and read-only query/schema extraction.
- [x] Implement preview/confirm with bound one-use tokens and apply-time snapshot revalidation in transaction.
- [x] Test expiry/replay/connection mismatch/change detection, rollback and affected-row cap with DB fixture when available.

## Task 3: CLI provider + HTTP application
Files: providers.py, server.py, __main__.py; tests/test_providers.py, test_http.py.
- [x] Test JSON parsing (Codex events/Claude envelopes), subprocess failure and timeout.
- [x] Implement provider structured output; disable command tools and inherited project integrations. No secret passing.
- [x] Implement API contract in docs/api.md, local host/origin checks, request limits, user-facing errors, persistent chat/history.
- [x] Verify endpoint behavior with isolated temp data.

## Task 4: Frontend
Files: dbworkbench/static/index.html, app.js, style.css.
- [x] Implement connecting, configuring sources, saving notes, refreshing schema, chat, SQL/results, write preview/confirmation.
- [x] Ensure empty/error/loading states and desktop/mobile layouts; use textContent for untrusted content.
- [x] Browser verification against real server with isolated data (no corporate DB).

## Task 5: Delivery
Files: README.md, start.command, requirements.txt, .gitignore.
- [x] Document install/run, CLI auth, SSH setup, SQL scope and verification limitations.
- [x] Run all tests and Python compilation, inspect UI, review SQL/secret boundaries.
- [x] Copy verified source to authorized independent project path, install local venv, initialize codex/initial-app branch, launch localhost UI.

## 검증 기록
- 기능 검증과 독립 코드 검토 완료. 발견된 스키마 우회, TLS downgrade, 비밀정보 필터, 연결 전환 race, 적용 후 기록 실패 처리 보완.
- 실제 MariaDB/PostgreSQL/SSH 통합 검증은 접속 정보가 없어 미수행. 테스트 DB fixture와 CLI·HTTP·브라우저 검증 범위는 README에 명시.
