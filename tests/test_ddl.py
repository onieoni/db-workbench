"""DDL snapshots: exact MariaDB text, PostgreSQL rebuilt from catalog rows, isolation, change tracking and use."""
import contextlib
import tempfile
import unittest
from pathlib import Path
from dbworkbench import ddl
from dbworkbench.server import App

class FakeCursor:
    def __init__(self,log):self.log=log
    def __enter__(self):return self
    def __exit__(self,*a):return False
    def execute(self,sql,params=None):self.log.append(sql)
class FakeConn:
    def __init__(self):self.log=[]
    def cursor(self):return FakeCursor(self.log)

class DdlTests(unittest.TestCase):
    def test_mariadb_text_is_exact_without_auto_increment_counter(self):
        text='CREATE TABLE `tb_kb_intentmaster` (\n  `intent_id` int(11) NOT NULL AUTO_INCREMENT,\n  `name` varchar(255) DEFAULT NULL,\n  PRIMARY KEY (`intent_id`),\n  KEY `ix_name` (`name`(100))\n) ENGINE=InnoDB AUTO_INCREMENT=5821 DEFAULT CHARSET=utf8mb4'
        seen=[]
        result=ddl.mariadb_ddl(None,lambda conn,sql,params=():(seen.append(sql),[{'table':'t','create table':text}])[1],'dv_nlu','tb`x')
        self.assertEqual(seen,['SHOW CREATE TABLE `dv_nlu`.`tb``x`'])
        self.assertNotIn('AUTO_INCREMENT=5821',result);self.assertIn('`name`(100)',result);self.assertIn('NOT NULL AUTO_INCREMENT',result)

    def test_postgres_ddl_from_catalog_rows(self):
        columns=[{'attname':'id','type':'bigint','notnull':True,'default':None,'identity':'a','generated':'','comment':None},
                 {'attname':'code','type':'character varying(32)','notnull':True,'default':"'x'::character varying",'identity':'','generated':'','comment':"코드's"},
                 {'attname':'upper_code','type':'text','notnull':False,'default':'upper((code)::text)','identity':'','generated':'s','comment':None}]
        constraints=[{'conname':'fk_x','contype':'f','def':'FOREIGN KEY (code) REFERENCES public.codes(code) ON DELETE CASCADE'},
                     {'conname':'t_pkey','contype':'p','def':'PRIMARY KEY (id)'}]
        text=ddl.build_postgres('public','t',columns,constraints,[{'def':'CREATE INDEX ix_code ON public.t USING btree (code)'}],'테이블')
        self.assertIn('"id" bigint GENERATED ALWAYS AS IDENTITY NOT NULL',text)
        self.assertIn("\"code\" character varying(32) DEFAULT 'x'::character varying NOT NULL",text)
        self.assertIn('"upper_code" text GENERATED ALWAYS AS (upper((code)::text)) STORED',text)
        self.assertLess(text.index('t_pkey'),text.index('fk_x'),'primary key before foreign keys')
        self.assertIn('CREATE INDEX ix_code ON public.t USING btree (code);',text)
        self.assertIn("COMMENT ON COLUMN \"public\".\"t\".\"code\" IS '코드''s';",text)

    def test_one_failing_table_is_isolated_and_postgres_uses_savepoints(self):
        conn=FakeConn()
        def records(c,sql,params=()):
            if params and params[0]=='"public"."bad"':raise ValueError('permission denied')
            if 'pg_attribute' in sql:return [{'attname':'id','type':'int','notnull':True,'default':None,'identity':'','generated':'','comment':None}]
            if 'obj_description' in sql:return [{'comment':None}]
            return []
        out=ddl.collect(conn,'postgres',records,[{'schema':'public','name':'bad'},{'schema':'public','name':'good'}])
        self.assertIn('permission denied',out['public.bad']['error']);self.assertIn('CREATE TABLE "public"."good"',out['public.good']['ddl'])
        self.assertEqual(conn.log,['SAVEPOINT dbw_ddl','ROLLBACK TO SAVEPOINT dbw_ddl','SAVEPOINT dbw_ddl'])

    def test_snapshot_changes(self):
        first=ddl.snapshot({},{'s.a':{'ddl':'A','hash':'1'},'s.b':{'ddl':'B','hash':'2'}},'t1',2)
        self.assertEqual(first['changes'],{'added':[],'changed':[],'removed':[]},'first collection has no baseline')
        second=ddl.snapshot(first,{'s.a':{'ddl':'A2','hash':'9'},'s.c':{'ddl':'C','hash':'3'}},'t2',2)
        self.assertEqual(second['changes'],{'added':['s.c'],'changed':['s.a'],'removed':['s.b']})

class DdlUseTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup)
        self.app=App(Path(self.temp.name)/'state')
        self.cid=self.app.store.save_connection(dict(host='h',engine='mariadb',database='dv_nlu'))['id']
        self.app.store.write(self.cid,'schema',{'tables':[{'schema':'dv_nlu','name':'tb_kb_intentmaster','primaryKey':['intent_id'],'columns':[{'name':'intent_id','type':'int'}]},
                                                          {'schema':'dv_nlu','name':'other','primaryKey':['id'],'columns':[{'name':'id','type':'int'}]}]})
        self.app.store.write(self.cid,'ddl',ddl.snapshot({'tables':{'dv_nlu.other':{'ddl':'old','hash':'0'}}},
            {'dv_nlu.tb_kb_intentmaster':{'ddl':'CREATE TABLE `tb_kb_intentmaster` (`intent_id` int(11) NOT NULL)','hash':'1'},'dv_nlu.other':{'error':'DDL을 읽지 못했습니다: denied'}},'2026-10-15T00:00:00+00:00',2))

    def test_action_summary_and_context(self):
        r=self.app.action(self.cid,'ddl',{'schema':'dv_nlu','table':'tb_kb_intentmaster'})
        self.assertIn('int(11) NOT NULL',r['ddl']);self.assertTrue(r['added'])
        with self.assertRaisesRegex(ValueError,'denied'):self.app.action(self.cid,'ddl',{'schema':'dv_nlu','table':'other'})
        for bad in ({'schema':'mysql','table':'user'},{'schema':'dv_nlu','table':'missing'},{'schema':None,'table':'x'}):
            with self.subTest(bad=bad),self.assertRaises(ValueError):self.app.action(self.cid,'ddl',bad)
        summary=self.app.detail(self.cid)['ddl'];self.assertEqual((summary['count'],summary['errors']),(1,1))
        text=self.app.knowledge.context(self.cid,'intentmaster 100건 보여줘')['text']
        self.assertIn('EXACT TABLE DDL',text);self.assertIn('int(11) NOT NULL',text)
        self.assertNotIn('EXACT TABLE DDL',self.app.knowledge.context(self.cid,'안녕')['text'],'unrelated questions get no DDL')

    def test_identity_change_resets_snapshot(self):
        self.app.store.save_connection({**self.app.store.connection(self.cid),'host':'other'})
        self.assertEqual(self.app.store.read(self.cid,'ddl',{}),{})

if __name__=='__main__':unittest.main()
