# DB Workbench

Personal loopback-only Python app. See README.md and docs/superpowers/specs/2026-09-22-db-workbench.md.

- Treat configured document repositories as read-only. Store personal notes as Markdown in the app data directory.
- No credentials in source/config JSON/prompts/history. Passwords stay in memory or macOS Keychain.
- Keep DB execution separate from AI proposal. Never auto-apply writes.
- Maintain engine-specific SQL AST validation, read-only transactions, schema allowlists, one-use preview tokens, and target revalidation.
- Changes affecting SQL, credentials, connection identity, or confirmation need regression tests.
- Run `.venv/bin/python -m unittest discover -s tests`, Python compilation, and `node --check dbworkbench/static/app.js` before completion.
- Never use live company databases for tests without explicit target authorization. Offline transaction fixtures are not vendor integration tests.
- Default branch prefix for new work: codex/.
