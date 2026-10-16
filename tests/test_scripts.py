"""Multi-statement scripts and .sql files: reads run, writes share one preview and one transaction; real policy and SQLite."""
import contextlib
import sqlite3
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from dbworkbench.server import App
from test_transactions import Connection

class ScriptTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup)
        self.path=Path(self.temp.name)/'data.db'
        with sqlite3.connect(self.path) as c:
            c.execute('CREATE TABLE commoncode (code_id TEXT PRIMARY KEY, name TEXT)')
            c.executemany('INSERT INTO commoncode VALUES (?,?)',[('A','에이'),('B','비')])
        self.app=App(Path(self.temp.name)/'state')
        self.c=self.app.store.save_connection(dict(name='개발 DB',host='localhost',engine='mariadb',database='main',allowWrites=True))
        self.cid=self.c['id']
        self.app.store.write(self.cid,'schema',{'tables':[{'schema':'main','name':'commoncode','primaryKey':['code_id'],'columns':[{'name':'code_id','type':'text'},{'name':'name','type':'text'}]}]})
        @contextlib.contextmanager
        def session(config,password,readonly=True):
            conn=Connection(self.path)
            if readonly:conn.raw.execute('PRAGMA query_only=ON')
            try:yield conn
            finally:conn.raw.rollback();conn.raw.close()
        for p in (patch('dbworkbench.database.session',session),patch.object(self.app.db,'_safe_write',return_value=None)):
            p.start();self.addCleanup(p.stop)

    def run_sql(self,text):return self.app.action(self.cid,'execute',{'input':text,'inputType':'sql'})
    def rows(self):
        with sqlite3.connect(self.path) as c:return c.execute('SELECT code_id,name FROM commoncode ORDER BY code_id').fetchall()

    def test_several_selects_return_one_result_each(self):
        r=self.run_sql("SELECT code_id FROM main.commoncode WHERE code_id='A'; SELECT name FROM main.commoncode ORDER BY code_id")
        self.assertNotIn('preview',r);self.assertEqual([x['result']['rows'] for x in r['results']],[[['A']],[['에이'],['비']]])
        self.assertEqual(r['script']['statements'],2)

    def test_writes_preview_together_then_apply_in_one_transaction(self):
        script=("-- comment line\nINSERT INTO main.commoncode (code_id, name) VALUES ('C','씨'),('D','디');\n"
                "UPDATE main.commoncode SET name='에이2' WHERE code_id='A';\nDELETE FROM main.commoncode WHERE code_id='B';\n"
                "CREATE TABLE IF NOT EXISTS main.other (id int);\nSELECT COUNT(*) FROM main.commoncode;")
        r=self.run_sql(script);p=r['preview']
        self.assertEqual((p['kind'],p['statementCount'],p['rowCount']),('script',3,4))
        self.assertEqual([row[1] for row in p['rows']],['INSERT','UPDATE','DELETE'])
        self.assertEqual(r['script']['skipped'],[{'index':4,'reason':'조회·데이터 변경과 섞인 DDL은 실행하지 않습니다. DDL만 모아 따로 실행하세요'}]);self.assertEqual(len(r['script']['reads']),1)
        self.assertEqual(self.rows(),[('A','에이'),('B','비')],'preview never writes')
        done=self.app.action(self.cid,'confirm',{'token':p['token']})
        self.assertEqual((done['affectedRows'],done['statements']),(4,3))
        self.assertEqual(self.rows(),[('A','에이2'),('C','씨'),('D','디')])

    def test_late_failure_rolls_back_and_changed_target_is_rejected(self):
        p=self.run_sql("INSERT INTO main.commoncode (code_id, name) VALUES ('E','이');INSERT INTO main.commoncode (code_id, name) VALUES ('A','dup')")['preview']
        with self.assertRaises(Exception):self.app.action(self.cid,'confirm',{'token':p['token']})
        self.assertEqual(self.rows(),[('A','에이'),('B','비')])
        p=self.run_sql("UPDATE main.commoncode SET name='x' WHERE code_id='A';DELETE FROM main.commoncode WHERE code_id='B'")['preview']
        with sqlite3.connect(self.path) as c:c.execute("UPDATE commoncode SET name='changed' WHERE code_id='B'")
        with self.assertRaisesRegex(ValueError,'2번째 문장: 미리보기 이후'):self.app.action(self.cid,'confirm',{'token':p['token']})
        self.assertEqual(self.rows(),[('A','에이'),('B','changed')])

    def test_limits_and_statement_errors(self):
        with self.assertRaisesRegex(ValueError,'20개'):self.run_sql(';'.join(['SELECT 1']*21))
        many=';'.join("INSERT INTO main.commoncode (code_id, name) VALUES "+','.join("('%d-%d','n')"%(i,j) for j in range(100)) for i in range(11))
        with self.assertRaisesRegex(ValueError,'1,000행'):self.app.action(self.cid,'script-file',{'sql':many,'filename':'big.sql'})
        with self.assertRaisesRegex(ValueError,'2번째 문장'):self.run_sql("SELECT 1; DELETE FROM main.commoncode")
        with self.assertRaisesRegex(ValueError,'2번째 문장'):self.run_sql('CREATE TABLE a (id int); DROP DATABASE main')
        self.assertFalse(self.app.db.pending.items)

    def test_ddl_only_script_is_one_ordered_preview(self):
        r=self.run_sql('CREATE TABLE main.a (id int);\nALTER TABLE main.a ADD COLUMN x INT;\nDROP TABLE main.commoncode')
        p=r['preview'];self.assertEqual((p['kind'],p['statementCount'],p['action']),('ddl',3,'3개 문장'))
        self.assertEqual([row[:4] for row in p['rows']],[[1,'CREATE TABLE','main.a','-'],[2,'ALTER TABLE','main.a','-'],[3,'DROP TABLE','main.commoncode',2]])
        self.assertEqual(self.app.action(self.cid,'confirm',{'token':p['token']})['statements'],3)
        with sqlite3.connect(self.path) as c:self.assertEqual({x[0] for x in c.execute("SELECT name FROM sqlite_master WHERE type='table'")},{'a'})

    def test_production_requires_connection_name(self):
        self.app.store.save_connection({**self.app.store.connection(self.cid),'environment':'production'})
        p=self.run_sql("UPDATE main.commoncode SET name='x' WHERE code_id='A';UPDATE main.commoncode SET name='y' WHERE code_id='B'")['preview']
        self.assertTrue(p['requiresConfirmName'])
        for name in (None,'wrong'):
            with self.subTest(name=name),self.assertRaisesRegex(ValueError,'연결 이름'):self.app.action(self.cid,'confirm',{'token':p['token'],'confirmName':name})
        self.assertEqual(self.app.action(self.cid,'confirm',{'token':p['token'],'confirmName':'개발 DB'})['affectedRows'],2)

    def test_sql_file_is_recorded_by_name_only_and_not_replayable(self):
        r=self.app.action(self.cid,'script-file',{'sql':"SELECT code_id FROM main.commoncode;SELECT name FROM main.commoncode",'filename':'codes.sql'})
        self.assertEqual(len(r['results']),2)
        entry=self.app.store.read(self.cid,'requests',[])[-1]
        self.assertEqual(entry['input'],'[SQL 파일] codes.sql');self.assertIsNone(entry['sql']);self.assertTrue(entry['file'])
        with self.assertRaisesRegex(ValueError,'파일을 다시 열어'):self.app.action(self.cid,'replay',{'requestId':entry['id']})
        with self.assertRaisesRegex(ValueError,'2MB'):self.app.action(self.cid,'script-file',{'sql':'-- '+'x'*(2*1024*1024),'filename':'huge.sql'})

if __name__=='__main__':unittest.main()
