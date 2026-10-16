"""Explorer SQL templates (built in sql-completion.js) against the real SQL policy."""
import json
import shutil
import subprocess
import unittest
from pathlib import Path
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

if __name__ == '__main__':
    unittest.main()
