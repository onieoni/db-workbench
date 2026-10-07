"""Opt-in real CLI smoke test using only synthetic metadata/data.

Run: .venv/bin/python tests/smoke_price_cli.py --provider codex --engine postgres
Repeat with claude/mariadb as needed. Uses CLI subscription; never a live DB.
SQLite adaptation is not a substitute for vendor server integration tests.
"""
import argparse
import json
from pathlib import Path
import sys
import tempfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from test_price_workflow import PriceFixture, QUESTION


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--provider', choices=['codex', 'claude'], required=True)
    parser.add_argument('--engine', choices=['mariadb', 'postgres'], required=True)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix='dbw-price-smoke-') as root:
        fixture = PriceFixture(root, args.engine)
        response = fixture.execute(args.provider)
        if 'result' not in response:
            raise AssertionError('Expected a price query: ' + json.dumps(response, ensure_ascii=False))
        rows = response['result']['rows']
        expected = [('제주당근', 1200), ('제주당근', 1500), ('흙당근', 900)]
        if len(rows) != len(expected) or not all(any(name in row and price in row for row in rows) for name, price in expected):
            raise AssertionError('Incorrect synthetic prices: ' + repr(rows))
        print(json.dumps(dict(provider=args.provider, engine=args.engine, question=QUESTION,
                              sql=response['sql'], result=response['result'], status='passed'), ensure_ascii=False))


if __name__ == '__main__':
    main()
