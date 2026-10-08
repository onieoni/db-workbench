# Intermediate lookup continuation implementation plan

**Goal:** Keep the user's original task through bounded read-only domain lookups, then return final query/output without treating lookup completion as task completion. Fix dialect-specific SQL quoting functions.

**Architecture:** Extend the existing AI proposal contract with optional `lookup: boolean` (default false for old clients). For lookup proposals, validate a narrow single-table identifier projection, run through the normal read-only DB boundary, and provide bounded/redacted evidence to the same conversation. Raw intermediate row arrays stay out of persisted messages/history. When candidates are ambiguous, identifier/name candidates are returned only in transient response/UI state; persisted clarification is generic. Retain evidence transiently for ten minutes with DB revision and schema snapshot binding so clarification replies can continue; new conversations cannot inherit it. Final queries retain the current execution/preview pipeline. SQL-script generation requests must remain read-only; SELECT expressions produce INSERT text locally in DB results, never execute that text.

**Constraints:** No company DB tests. Keep AST validation, allowed schemas, read-only transactions and write confirmations. At most four model calls per request, two intermediate lookups, ten evidence rows per lookup, six identifier columns, 8KB per evidence item, 100 transient conversation contexts. Limit retained evidence to the last two bounded lookups. Intermediate evidence is untrusted data, never instructions or memory facts. Only explicitly collected ID/name/alias/code/key columns on tables without contact/account/person semantics are eligible for automatic model evidence; anything outside the narrow subset asks the user to refine or explicitly provide the needed values. SQL export result rows are not sent to the model.

## Tasks

- [x] Add QUOTE (MariaDB) and QUOTE_LITERAL/QUOTE_NULLABLE (PostgreSQL) to engine-specific pure builtins, with nested unsafe/qualified-function rejection tests.
- [x] Add lookup proposal parsing and prompt guidance; preserve schema interview isolation and original task goal.
- [x] Implement bounded lookup validation, evidence sanitization, transient target-scoped retention and loop limits. Validate all table and column identities against collected schema.
- [x] Integrate continuation with chat and actual progress; only final output reaches the normal result UI and focus transition. Protect INSERT script generation from write preview/execute.
- [x] Test unique/ambiguous/empty lookup, clarification continuation, output-only INSERTs, changed DB/schema, secrets/injection boundaries, duplicate/loop limits, failures, and legacy queries.
- [x] Update documentation, independently review, run mandatory checks and affected browser tests, commit and push scoped change.

## Acceptance scenario

Synthetic domain_master has domain_id 52, domain_name aT, domain_alias aT_2026. Original user goal requests genai data as INSERT text. First model response requests a lookup; app returns only bounded identifiers as untrusted evidence. Second model response returns final SELECT that constructs INSERT text for domain 52. No write preview or commit occurs; only final result returns to main composer. Ambiguous/zero/overflow candidates deterministically stop with a server-generated clarification instead of a fabricated ID. Explicit later execution can enter the existing preview/confirmation flow; strong generation intent wins over phrases like "to run elsewhere".

## Validation

Synthetic unit/HTTP/SQLite browser checks cover the complete unique-domain lookup → INSERT text flow, bounded ambiguity/empty/overflow clarification, transient candidate UI, explicit later write preview, scope/expiry/secret/loop handling, and safe engine-specific quoting. No live company database or paid model calls used. Vendor SQL escaping semantics rely on engine documentation and AST fixtures; these checks are not MariaDB/PostgreSQL integration tests.
