"""DDL runs only through preview → one confirmation: supported kinds, refusals, production name, schema refresh flag."""
import contextlib
import sqlite3
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from dbworkbench.store import Store
from dbworkbench.database import Database
from dbworkbench.sql_policy import analyze
from test_transactions import Connection


class DdlPolicy(unittest.TestCase):
    def test_supported_statements(self):
        for sql,action,destructive in [
                ('CREATE TABLE main.t2 (id INT PRIMARY KEY, at DATETIME DEFAULT CURRENT_TIMESTAMP)','CREATE TABLE',False),
                ('ALTER TABLE main.t2 ADD COLUMN x INT','ALTER TABLE',False),('ALTER TABLE main.t2 DROP COLUMN x','ALTER TABLE',True),
                ('DROP TABLE main.t2','DROP TABLE',True),('TRUNCATE TABLE main.t2','TRUNCATE',True),
                ('CREATE INDEX ix ON main.t2 (x)','CREATE INDEX',False),('CREATE VIEW main.v AS SELECT id FROM main.t2','CREATE VIEW',False)]:
            p=analyze(sql,'mariadb',['main'])
            self.assertEqual((p['kind'],p['action'],p['destructive']),('ddl',action,destructive),sql)
        p=analyze('CREATE TABLE s.t (id serial PRIMARY KEY, u uuid DEFAULT gen_random_uuid())','postgres',['s'])
        self.assertEqual(p['objects'],['s.t'])

    def test_refusals(self):
        for sql in ['DROP DATABASE main','DROP SCHEMA main','CREATE FUNCTION main.f() RETURNS INT RETURN 1','RENAME TABLE main.a TO main.b',
                    'CREATE TABLE other.t (a INT)','CREATE TABLE main.x AS SELECT * FROM mysql.user','CREATE TABLE main.y AS SELECT SLEEP(5)',
                    'CREATE TRIGGER tr BEFORE INSERT ON main.t FOR EACH ROW SET NEW.a=1','DROP TABLE main.a; DROP TABLE main.b']:
            with self.assertRaises(ValueError,msg=sql):analyze(sql,'mariadb',['main'])

    def test_mariadb_modify_is_validated_as_a_column_definition(self):
        p=analyze("ALTER TABLE main.t MODIFY a VARCHAR(20) NOT NULL DEFAULT 'x' COMMENT 'c'",'mariadb',['main'])
        self.assertEqual(p['sql'],"ALTER TABLE main.t MODIFY COLUMN a VARCHAR(20) NOT NULL DEFAULT 'x' COMMENT 'c'");self.assertTrue(p['destructive'])
        self.assertEqual(analyze('ALTER TABLE main.t MODIFY COLUMN at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP','mariadb',['main'])['action'],'ALTER TABLE')
        for bad in ['ALTER TABLE main.t MODIFY COLUMN a INT DEFAULT SLEEP(1)','ALTER TABLE main.t MODIFY COLUMN a INT, DROP COLUMN b',
                    'ALTER TABLE other.t MODIFY COLUMN a INT','ALTER TABLE main.t RENAME TO other.t2','CREATE TABLE main.z (a INT DEFAULT LOAD_FILE(\'/etc/passwd\'))']:
            with self.assertRaises(ValueError,msg=bad):analyze(bad,'mariadb',['main'])

class DdlFlow(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.file=Path(self.tmp.name)/'test.db'
        with sqlite3.connect(self.file) as c:
            c.execute("ATTACH DATABASE ':memory:' AS unused");c.execute('CREATE TABLE items (id INTEGER PRIMARY KEY)');c.execute('INSERT INTO items VALUES (1),(2)')
        self.store=Store(Path(self.tmp.name)/'state');self.db=Database(self.store)
        @contextlib.contextmanager
        def session(*args,**kwargs):
            conn=Connection(self.file)
            try:yield conn
            finally:conn.raw.rollback();conn.raw.close()
        self.patch=patch('dbworkbench.database.session',session);self.patch.start()
    def tearDown(self):self.patch.stop();self.tmp.cleanup()
    def connection(self,**extra):return self.store.save_connection({'host':'localhost','engine':'mariadb','database':'main','allowWrites':True,**extra})['id']
    def tables(self):
        with sqlite3.connect(self.file) as c:return {r[0] for r in c.execute("SELECT name FROM sqlite_master WHERE type='table'")}

    def test_drop_previews_row_count_and_runs_once_after_confirm(self):
        cid=self.connection()
        p=self.db.preview(cid,'DROP TABLE items')
        self.assertEqual((p['kind'],p['rows']),('ddl',[['DROP TABLE','`main`.items',2]]))
        self.assertIn('되돌릴 수 없습니다',p['notice']);self.assertIn('items',self.tables(),'preview does not run DDL')
        self.assertEqual(self.db.confirm(cid,p['token']),{'affectedRows':0,'ddl':True,'action':'DROP TABLE','statements':1})
        self.assertNotIn('items',self.tables())
        with self.assertRaises(ValueError):self.db.confirm(cid,p['token'])

    def test_create_and_missing_table_count(self):
        cid=self.connection()
        p=self.db.preview(cid,'CREATE TABLE fresh (id INT PRIMARY KEY)')
        self.assertEqual(p['rows'],[['CREATE TABLE','`main`.fresh','-']]);self.db.confirm(cid,p['token'])
        self.assertIn('fresh',self.tables())
        p=self.db.preview(cid,'DROP TABLE IF EXISTS main.ghost');self.assertIn('확인 불가',str(p['rows'][0][2]))

    def test_mariadb_rename_stays_in_the_source_database(self):
        cid=self.connection()
        self.assertEqual(self.db.policy(cid,'ALTER TABLE items RENAME TO items2')['sql'],'ALTER TABLE `main`.items RENAME TO `main`.items2')
        p=self.db.policy(cid,'ALTER TABLE items MODIFY COLUMN id BIGINT');self.assertEqual(p['sql'],'ALTER TABLE `main`.items MODIFY COLUMN id BIGINT')

    def test_production_requires_name_and_writes_must_be_allowed(self):
        cid=self.connection(name='운영 DB',environment='production')
        p=self.db.preview(cid,'DROP TABLE items');self.assertTrue(p['requiresConfirmName'])
        with self.assertRaisesRegex(ValueError,'연결 이름'):self.db.confirm(cid,p['token'],'틀림')
        self.assertEqual(self.db.confirm(cid,p['token'],'운영 DB')['ddl'],True)
        readonly=self.connection(allowWrites=False)
        with self.assertRaisesRegex(ValueError,'변경을 허용'):self.db.preview(readonly,'DROP TABLE items')

if __name__=='__main__':unittest.main()
