# Conversation docking implementation plan

**Goal:** Preserve the visible result during clarification, move the single composer to a right-side chat panel when an answer needs conversation, and open result tabs only for executed reads.

**Architecture:** Reuse connection-scoped persisted messages and the existing validated execute/preview/confirm pipeline. Link messages to request IDs, pass a validated read-only view descriptor (never result rows) to the model, and move the existing composer DOM between two slots with a FLIP transition. Keep one input and completion controller.

**Tech stack:** Vanilla JS/CSS, Python HTTP app, existing sqlglot policy, SQLite fixtures and Playwright.

**Spec:** User-approved flow in this task: bottom composer moves right on conversational answers; right panel has chat/history tabs; read results open centrally; writes require preview and confirmation.

## Global constraints
- Keep configured document repositories read-only; never query live company databases for tests.
- Credentials, result rows and approval tokens do not enter conversation context or history.
- Preserve engine policy, schema allowlists, read-only transactions, one-use write confirmation and connection revision checks.
- Keep SQL autocomplete and Cmd/Ctrl+Enter, with Enter as newline.
- Publish only scoped files after checking baseline hashes; preserve existing uncommitted changes.

## Review focus
- A reply such as 'yes' must use prior dialogue without changing SQL classification for explicit SELECT statements.
- Switching connection or changing revision must not leak the old view or local chat state.
- A write proposal must never be described as applied before confirmation, including failures.
- Reparenting the composer must preserve input, focus, model choice and completion; mobile and reduced-motion users must retain access.
- Result links must remain safe when a tab has been closed or a page reloaded; clicking cannot re-execute.

## Tasks
- [x] Backend regression tests: multi-turn clarification followed by a safe query, current-view metadata with no rows, malformed/foreign/stale view rejection, clear-chat isolation, request/message linkage, and explicit confirmation boundaries.
- [x] Backend: validate optional connection revision/current view; enrich schema retrieval with recent dialogue; tag messages with request IDs and expose request ID in execute response; append execution outcomes for follow-up reasoning without tokens or rows. Preserve response shape for existing clients.
- [x] UI: add right chat/history tab panels and composer slots; defer result tab creation until a read response; render conversation text/status and safe result links; dock on answer/write preview, keep ordinary immediate reads at bottom; new conversation and undock controls.
- [x] Motion/layout: animate moved composer without duplicates; desktop enlarged sticky side panel and mobile stacked layout; respect reduced motion. Keep one autocomplete instance attached to the original textarea.
- [x] Browser regressions: explanation preserves active tab, follow-up query opens one tab, write clarification/preview/confirm, history load only, new conversation, connection isolation, error recovery, focus/completion, mobile/reduced motion.
- [x] Verify full Python suite, compilation, JS/completion checks, existing browser suites and screenshots; review scoped diff; update README/API documentation; copy scoped verified files and log.

## Execution ledger
- Existing per-connection messages already supply ten recent messages to providers. Reuse rather than introduce a second conversation store.
- A model response without SQL is the concrete docking signal, avoiding an extra speculative intent-classification call. Direct reads stay central; once docked, follow-up reads leave chat open.
- Current view contains validated SQL and table names only; displayed row values are not automatically sent to the model.

## Verification and review
- 126 Python tests passed, including six conversation regressions. Compilation, JavaScript syntax and SQL completion checks passed.
- Existing workspace and cell-edit browser suites passed. Conversation browser suite covers clarification/read/write, docking, model/input retention, history navigation, connection isolation, refresh failure, stale view revision, repeated errors, reload and responsive layout.
- Reviewed desktop/mobile screenshots using synthetic data. No live DB or subscription CLI calls.
- Independent review identified stale view provenance and repeated-error suppression. Result tabs now capture original connection/revision; current failures deduplicate by new request identity. Both original review reproductions pass after fixes.
- Ruling: do not create result tabs for failed requests or previews either; preserve the central result and use dialogue/notice or the existing preview modal, consistent with tabs representing executed reads.
- Ruling: dock after a concrete non-SQL natural response or write preview; no extra model call for speculative intent prediction.
