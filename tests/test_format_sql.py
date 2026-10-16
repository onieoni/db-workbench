"""Composer SQL formatting: dialect pretty-print only, never validated or executed, never drops comments."""
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from dbworkbench import sql_policy
from dbworkbench.server import App
from dbworkbench.sql_policy import format_sql


class FormatSqlTests(unittest.TestCase):
    def test_multi_statement_comments_and_trailing_semicolon(self):
        sql = "-- 주문\nselect o.id, o.customer /* 고객 */ from main.orders o where o.id != 3;\nupdate main.orders set amount=1 where id=2;"
        self.assertEqual(format_sql(sql, 'mariadb'),
                         "/* 주문 */\nSELECT\n  o.id,\n  o.customer /* 고객 */\nFROM main.orders AS o\nWHERE\n  o.id <> 3;\n\nUPDATE main.orders SET amount = 1\nWHERE\n  id = 2;")
        self.assertEqual(format_sql('select a from "s"."t" limit 3', 'postgres'), 'SELECT\n  a\nFROM "s"."t"\nLIMIT 3')

    def test_string_literals_keep_their_value(self):
        formatted = format_sql("select 'it''s \\\\ back' as v", 'mariadb')
        import sqlglot
        self.assertEqual(sqlglot.parse_one(formatted, read='mysql').expressions[0].this.this, "it's \\ back")

    def test_unparsable_or_empty_input_is_refused(self):
        for sql in ('', '   ', '주문 목록 보여줘', 'select from where (', 'x' * 200001):
            with self.subTest(sql=sql[:20]), self.assertRaises(ValueError): format_sql(sql, 'mariadb')

    def test_a_dropped_comment_refuses_the_whole_format(self):
        real = sql_policy.sqlglot.tokenize
        def tokens(sql, read=None):
            items = real(sql, read=read); items[0].comments = ['사라질 주석']; return items
        with patch.object(sql_policy.sqlglot, 'tokenize', side_effect=tokens), self.assertRaisesRegex(ValueError, '주석'):
            format_sql('select 1', 'mariadb')

    def test_format_action_never_touches_the_database(self):
        with tempfile.TemporaryDirectory() as root:
            app = App(Path(root)); cid = app.store.save_connection(dict(host='localhost', engine='postgres', database='main', allowedSchemas=['main']))['id']
            with patch('dbworkbench.database.session', side_effect=AssertionError('no DB access')):
                self.assertEqual(app.action(cid, 'format', {'sql': 'delete from secret.t where 1=1'}), {'sql': 'DELETE FROM secret.t\nWHERE\n  1 = 1'})
            self.assertEqual(app.store.read(cid, 'history', []), [], 'formatting is not an audited execution')


if __name__ == '__main__':
    unittest.main()
