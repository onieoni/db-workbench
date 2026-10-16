"""Explorer SQL templates (built in sql-completion.js) against the real SQL policy."""
import json
import shutil
import subprocess
import unittest
from pathlib import Path
import sqlglot
from sqlglot import exp
from dbworkbench.sql_policy import analyze

SCRIPT = """
const {tableSql}=require(process.argv[1]);
const t={schema:'main',name:'odd`"t',primaryKey:['id'],columns:[{name:'id'},{name:'na`me'}]};
console.log(JSON.stringify({mariadb:tableSql('mariadb',t),postgres:tableSql('postgres',t)}));
"""

@unittest.skipUnless(shutil.which('node'), 'node is required')
class TableSqlTemplateTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        module = Path(__file__).resolve().parents[1] / 'dbworkbench/static/sql-completion.js'
        cls.sql = json.loads(subprocess.run(['node', '-e', SCRIPT, str(module)], check=True, capture_output=True, text=True).stdout)

    def test_select_and_count_are_valid_reads_on_quoted_names(self):
        for engine, sql in self.sql.items():
            for key in ('select', 'count'):
                with self.subTest(engine=engine, key=key):
                    policy = analyze(sql[key], engine, ['main'])
                    self.assertEqual(policy['kind'], 'read')
                    self.assertEqual([t.name for t in policy['tree'].find_all(exp.Table)], ['odd`"t'])

    def test_unedited_write_templates_are_rejected(self):
        for engine, sql in self.sql.items():
            for key in ('insert', 'update', 'delete'):
                with self.subTest(engine=engine, key=key), self.assertRaises(ValueError):
                    analyze(sql[key], engine, ['main'])

    def test_write_templates_validate_once_values_are_filled(self):
        for engine, sql in self.sql.items():
            for key, kind in (('insert', 'insert'), ('update', 'update'), ('delete', 'delete')):
                with self.subTest(engine=engine, key=key):
                    filled = sql[key].replace('?', '1')
                    self.assertEqual(analyze(filled, engine, ['main'])['kind'], kind)

VALUES = ["plain", "it's", "back\\slash", "\\'", "줄\n바꿈", "%_", "trailing\\"]


@unittest.skipUnless(shutil.which('node'), 'node is required')
class ValueFilterLiteralTests(unittest.TestCase):
    """Value filters build `col = <literal>` in the browser; the literal must parse back to the exact value."""
    def test_literals_round_trip_and_filter_validates(self):
        module = Path(__file__).resolve().parents[1] / 'dbworkbench/static/sql-completion.js'
        script = "const {sqlString,quoteIdent}=require(process.argv[1]);const v=JSON.parse(process.argv[2]);" \
                 "console.log(JSON.stringify(Object.fromEntries(['mariadb','postgres'].map(e=>[e,v.map(x=>quoteIdent(e,'na`me')+' = '+sqlString(e,x))]))))"
        out = json.loads(subprocess.run(['node', '-e', script, str(module), json.dumps(VALUES)], check=True, capture_output=True, text=True).stdout)
        from dbworkbench.database import Database
        for engine, conditions in out.items():
            dialect = 'mysql' if engine == 'mariadb' else 'postgres'
            for value, condition in zip(VALUES, conditions):
                with self.subTest(engine=engine, value=value):
                    parsed = sqlglot.condition(condition, dialect=dialect)
                    self.assertEqual(parsed.expression.this, value); self.assertEqual(parsed.this.name, 'na`me')
                    sql = Database._filtered({'engine': engine}, 'SELECT * FROM main.t', condition)
                    tree = analyze(sql, engine, ['main'])['tree']
                    self.assertEqual(tree.args['where'].this.expression.this, value)


if __name__ == '__main__':
    unittest.main()
