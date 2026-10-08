"""Price question through the real app; SQLite is only an offline driver adapter.

These tests do not claim MariaDB/PostgreSQL server compatibility. Policy and
generated SQL are checked in their original dialect before SQLite translation.
"""
import contextlib
import json
from pathlib import Path
import sqlite3
import tempfile
import unittest
from unittest.mock import patch

import sqlglot
from sqlglot.errors import ErrorLevel, OptimizeError
from sqlglot import exp
from sqlglot.optimizer.normalize_identifiers import normalize_identifiers
from sqlglot.optimizer.qualify import qualify
from sqlglot.optimizer.scope import traverse_scope
from sqlglot.schema import MappingSchema
from dbworkbench.server import App
from test_transactions import Connection, Cursor

QUESTION = '제품들 중에 당근의 가격들을 확인하고싶어'


class PriceFixture:
    def __init__(self, root, engine):
        self.path = Path(root) / 'prices.db'
        self.engine = engine
        self.app = App(Path(root) / 'state')
        self.config = self.app.store.save_connection(dict(
            host='synthetic.invalid', engine=engine, database='main', allowedSchemas=['main']))
        self.cid = self.config['id']
        tables = [
            ('PRODUCT', [('PRODUCT_ID', 'integer'), ('PRODUCT_NAME', 'text')]),
            ('PRICE_CURRENT', [('PRODUCT_ID', 'integer'), ('PRICE', 'integer')]),
        ]
        self.app.store.write(self.cid, 'schema', {'tables': [
            dict(schema='main', name=name, primaryKey=[], foreignKeys=[],
                 columns=[dict(name=n, type=t, nullable=True) for n, t in cols])
            for name, cols in tables]})
        self.app.store.save_note(self.cid, '제품 가격 조회 규칙',
            'PRODUCT는 제품 목록, PRODUCT_NAME은 제품명입니다. PRICE_CURRENT는 현재 가격입니다. '
            'PRODUCT_ID로 연결하며 한 제품에 여러 현재 가격이 있을 수 있습니다. '
            '당근 가격 조회는 제품명에 당근이 포함된 제품의 각 가격을 보여주세요. '
            '제품명과 PRICE를 출력하고 가격 행을 합치거나 최소/최대만 보여주지 마세요. '
            '가격이 NULL인 행은 제외하며, 가격의 통화나 단위는 미확정입니다.')
        with sqlite3.connect(self.path) as conn:
            conn.executescript('CREATE TABLE PRODUCT (PRODUCT_ID INTEGER, PRODUCT_NAME TEXT); '
                               'CREATE TABLE PRICE_CURRENT (PRODUCT_ID INTEGER, PRICE INTEGER);')
            conn.executemany('INSERT INTO PRODUCT VALUES (?,?)',
                             [(1, '제주당근'), (2, '흙당근'), (3, '양파'), (4, '미등록당근')])
            conn.executemany('INSERT INTO PRICE_CURRENT VALUES (?,?)',
                             [(1, 1200), (1, 1500), (2, 900), (3, 800), (4, None)])

    @contextlib.contextmanager
    def session(self, config, password, readonly=True):
        dialect = 'mysql' if config['engine'] == 'mariadb' else 'postgres'
        physical_schema = MappingSchema({'main': {
            'PRODUCT': {'PRODUCT_ID': 'INT', 'PRODUCT_NAME': 'TEXT'},
            'PRICE_CURRENT': {'PRODUCT_ID': 'INT', 'PRICE': 'INT'},
        }}, dialect='postgres', normalize=False)
        class PriceCursor(Cursor):
            def execute(self, sql, params=None):
                if sql.startswith('/* dbworkbench runtime */'):return super().execute(sql,params)
                # SQLite ignores identifier case, unlike PostgreSQL. Check physical
                # relation names before translating so smoke tests cannot hide it.
                if dialect == 'postgres':
                    normalized = normalize_identifiers(sqlglot.parse_one(sql, read=dialect), dialect=dialect)
                    for scope in traverse_scope(normalized):
                        for table in scope.sources.values():
                            if isinstance(table, exp.Table) and table.name not in ('PRODUCT', 'PRICE_CURRENT'):
                                raise ValueError('PostgreSQL relation name/case mismatch: ' + table.name)
                    try:
                        qualify(normalized.copy(), dialect=dialect, schema=physical_schema)
                    except OptimizeError as error:
                        raise ValueError('PostgreSQL column name/case mismatch: ' + str(error)) from error
                sql = sqlglot.transpile(sql, read=dialect, write='sqlite', unsupported_level=ErrorLevel.RAISE)[0]
                return super().execute(sql, params)
        class PriceConnection(Connection):
            def cursor(self):
                return PriceCursor(self.raw.cursor())
        conn = PriceConnection(self.path)
        conn.raw.execute('PRAGMA query_only=ON')
        try:
            yield conn
        finally:
            conn.raw.rollback()
            conn.raw.close()

    def execute(self, provider='codex'):
        with patch('dbworkbench.database.session', self.session):
            return self.app.action(self.cid, 'execute', {'input': QUESTION, 'provider': provider})


class PriceWorkflowTests(unittest.TestCase):
    def test_question_expands_schema_and_returns_each_price_without_foreign_keys(self):
        for engine in ('mariadb', 'postgres'):
            with self.subTest(engine=engine), tempfile.TemporaryDirectory() as root:
                fixture = PriceFixture(root, engine)
                sql = '''SELECT p."PRODUCT_NAME", CASE WHEN r."PRICE" IS NOT NULL THEN r."PRICE" ELSE 0 END AS price
                         FROM main."PRODUCT" p JOIN main."PRICE_CURRENT" r ON p."PRODUCT_ID"=r."PRODUCT_ID"
                         WHERE p."PRODUCT_NAME" LIKE '%당근%' AND r."PRICE" IS NOT NULL
                         AND EXISTS (SELECT 1 FROM main."PRICE_CURRENT" x WHERE x."PRODUCT_ID"=p."PRODUCT_ID")
                         ORDER BY p."PRODUCT_NAME", r."PRICE"'''
                if engine == 'mariadb':
                    sql = sql.replace('"', '`')
                replies = [dict(text='구조 확인', sql=None, tables=[dict(schema='main', name='PRICE_CURRENT')]),
                           dict(text='제품별 가격 조회', sql=sql, tables=[])]
                with patch('dbworkbench.providers.propose', side_effect=replies) as propose:
                    response = fixture.execute()
                self.assertEqual(propose.call_args.args[1], QUESTION)
                self.assertIn('REQUESTED SCHEMA', propose.call_args.args[2]['text'])
                self.assertIn('가격의 통화나 단위는 미확정', propose.call_args.args[2]['text'])
                self.assertEqual(response['inputType'], 'natural')
                self.assertEqual(response['result']['rows'], [['제주당근', 1200], ['제주당근', 1500], ['흙당근', 900]])
                history = fixture.app.detail(fixture.cid)['requests']
                self.assertEqual(history[-1]['status'], 'success')
                self.assertNotIn('제주당근', json.dumps(history, ensure_ascii=False))

    def test_string_aggregate_executes_through_original_dialect_policy(self):
        for engine in ('mariadb', 'postgres'):
            with self.subTest(engine=engine), tempfile.TemporaryDirectory() as root:
                fixture = PriceFixture(root, engine)
                aggregate = ("GROUP_CONCAT(CAST(r.\"PRICE\" AS CHAR) SEPARATOR ',')" if engine == 'mariadb'
                             else "STRING_AGG(CAST(r.\"PRICE\" AS TEXT), ',')")
                sql = ('SELECT p."PRODUCT_NAME", ' + aggregate + ' AS prices FROM main."PRODUCT" p '
                       'JOIN main."PRICE_CURRENT" r ON p."PRODUCT_ID"=r."PRODUCT_ID" '
                       'WHERE p."PRODUCT_NAME" LIKE \'%당근%\' AND r."PRICE" IS NOT NULL '
                       'GROUP BY p."PRODUCT_NAME" ORDER BY p."PRODUCT_NAME"')
                if engine == 'mariadb':
                    sql = sql.replace('"', '`')
                with patch('dbworkbench.providers.propose', return_value=dict(text='조회', sql=sql)):
                    response = fixture.execute()
                rows = response['result']['rows']
                self.assertEqual(rows[0][0], '제주당근')
                self.assertEqual(set(rows[0][1].split(',')), {'1200', '1500'})
                self.assertEqual(rows[1], ['흙당근', '900'])

    def test_sqlite_adapter_does_not_hide_postgres_unquoted_uppercase_tables(self):
        with tempfile.TemporaryDirectory() as root:
            fixture = PriceFixture(root, 'postgres')
            for sql in ('SELECT * FROM main.PRODUCT', 'SELECT p.PRODUCT_NAME FROM main."PRODUCT" p',
                        'SELECT PRODUCT_NAME FROM main."PRODUCT"',
                        'SELECT "PRODUCT_ID" FROM main."PRODUCT" p JOIN main."PRICE_CURRENT" r ON p."PRODUCT_ID"=r."PRODUCT_ID"'):
                with self.subTest(sql=sql), patch('dbworkbench.providers.propose', return_value=dict(text='조회', sql=sql)), self.assertRaisesRegex(ValueError, 'name/case mismatch'):
                    fixture.execute()


if __name__ == '__main__':
    unittest.main()
