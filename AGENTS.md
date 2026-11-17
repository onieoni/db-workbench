# DB Workbench

Personal loopback-only Python app. See README.md and docs/superpowers/specs/2026-09-22-db-workbench.md.

- Follow docs/product-principles.md: keep DB-specific business knowledge in reviewed Markdown, use a common execution workflow, and distinguish knowledge/retrieval/planning defects from execution bugs. Avoid hardcoding domain IDs or table-specific behavior.
- Treat configured document repositories as read-only. Store personal notes as Markdown in the app data directory.
- No credentials in source/config JSON/prompts/history. Passwords stay in memory or macOS Keychain.
- Keep DB execution separate from AI proposal. Never auto-apply writes.
- Maintain engine-specific SQL AST validation, read-only transactions, schema allowlists, one-use preview tokens, and target revalidation.
- Changes affecting SQL, credentials, connection identity, or confirmation need regression tests.
- Run `.venv/bin/python -m unittest discover -s tests`, Python compilation, and `npm run build --prefix frontend` (type check and bundle of the React screen) before completion. Run the browser tests for screens you changed.
- Never use live company databases for tests without explicit target authorization. Offline transaction fixtures are not vendor integration tests.
- Default branch prefix for new work: codex/.

- After completing and verifying a user-requested change in this repository, commit the scoped changes and push the current development branch to the personal GitHub remote. This is standing user authorization; do not ask again for each completed change. Preserve unrelated edits and never force-push. Release publication and app updates use a separate release workflow once configured; a development push alone is not a deployment.

- Release process: see docs/releases.md. Only verified commits on `release` with a matching version tag publish source ZIPs. Preserve private repository visibility. Future release publication must follow the user-approved release scope; do not tag every development change. Never distribute app data, credentials or repository document content.
