#!/bin/zsh
set -e
cd "${0:A:h}"
export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin:$PATH"
if [[ ! -x .venv/bin/python ]]; then
  python3 -m venv .venv
fi
if ! .venv/bin/python -c 'import pymysql, psycopg, sqlglot, keyring' >/dev/null 2>&1; then
  .venv/bin/python -m pip install -r requirements.lock
fi
# The screen is built from frontend/ (source archives already include it).
if [[ ! -f dbworkbench/static/ui/app.js ]]; then
  npm ci --prefix frontend && npm run build --prefix frontend
fi
exec .venv/bin/python -m dbworkbench --open "$@"
