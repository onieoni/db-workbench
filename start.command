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
exec .venv/bin/python -m dbworkbench --open "$@"
