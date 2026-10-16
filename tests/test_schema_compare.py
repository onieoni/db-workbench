"""Schema compare uses only stored snapshots: column/PK/index details, schema-insensitive DDL diff, previous collection."""
import tempfile
import unittest
from pathlib import Path
from dbworkbench import ddl, schema_compare
from dbworkbench.server import App

def table(name,schema='app',**extra):
    return {'schema':schema,'name':name,'primaryKey':['id'],'columns':[{'name':'id','type':'integer','nullable':False,'default':None}],'indexes':[],**extra}

class Compare(unittest.TestCase):
    def test_details_and_ddl_diff_ignore_schema_name(self):
        left=schema_compare.side('dev','postgres','app',{'tables':[table('a'),table('b'),table('same')]},
            {'tables':{'app.a':{'ddl':'CREATE TABLE "app"."a" (\n    "id" integer NOT NULL\n);'},'app.same':{'ddl':'CREATE TABLE "app"."same" ();'}}})
        right=schema_compare.side('prod','postgres','live',{'tables':[table('a',schema='live',columns=[{'name':'id','type':'bigint','nullable':False,'default':None},{'name':'x','type':'text','nullable':True,'default':None}],indexes=[{'index_name':'ix'}]),
            table('same',schema='live'),table('c',schema='live')]},
            {'tables':{'live.a':{'ddl':'CREATE TABLE "live"."a" (\n    "id" bigint NOT NULL\n);'},'live.same':{'ddl':'CREATE TABLE "live"."same" ();'}}})
        r=schema_compare.compare(left,right)
        self.assertEqual((r['onlyLeft'],r['onlyRight'],r['same']),(['b'],['c'],1))
        [a]=r['changed'];self.assertEqual(a['table'],'a')
        self.assertEqual(a['details'],['컬럼 id 타입: integer → bigint','컬럼 x: 왼쪽에 없음','인덱스 ix: 왼쪽에 없음'])
        self.assertIn('-    "id" integer NOT NULL',a['diff']);self.assertIn('+    "id" bigint NOT NULL',a['diff']);self.assertNotIn('live',a['diff'])

    def test_snapshot_keeps_the_structure_before_the_last_change(self):
        first=ddl.snapshot({},{'app.t':{'ddl':'v1','hash':'1'}},'t1',1);self.assertNotIn('previous',first)
        second=ddl.snapshot(first,{'app.t':{'ddl':'v2','hash':'2'}},'t2',1);self.assertEqual(second['previous'],{'collectedAt':'t1','tables':{'app.t':{'ddl':'v1','hash':'1'}}})
        third=ddl.snapshot(second,{'app.t':{'ddl':'v2','hash':'2'}},'t3',1);self.assertEqual(third['previous']['collectedAt'],'t1','an unchanged collection keeps the last difference')

    def test_action_between_connections_and_with_previous(self):
        with tempfile.TemporaryDirectory() as tmp:
            app=App(Path(tmp));s=app.store
            dev=s.save_connection({'name':'dev','host':'h','engine':'mariadb','database':'app','allowedSchemas':['app']})['id']
            prod=s.save_connection({'name':'prod','host':'h','engine':'mariadb','database':'app','allowedSchemas':['app']})['id']
            s.write(dev,'schema',{'tables':[table('t')],'collectedAt':'t2'})
            s.write(dev,'ddl',{'collectedAt':'t2','tables':{'app.t':{'ddl':'CREATE TABLE `t` (`id` int)'}},'previous':{'collectedAt':'t1','tables':{'app.t':{'ddl':'CREATE TABLE `t` (`id` smallint)'}}}})
            with self.assertRaisesRegex(ValueError,'수집되지 않았습니다'):app.action(dev,'schema-compare',{'scope':'app','target':{'connection':prod,'scope':'app'}})
            s.write(prod,'schema',{'tables':[table('t'),table('u')],'collectedAt':'t9'});s.write(prod,'ddl',{'tables':{'app.t':{'ddl':'CREATE TABLE `t` (`id` int)'}}})
            r=app.action(dev,'schema-compare',{'scope':'app','target':{'connection':prod,'scope':'app'}})
            self.assertEqual((r['onlyRight'],r['changed'],r['same']),(['u'],[],1))
            r=app.action(dev,'schema-compare',{'scope':'app','target':{'previous':True}})
            self.assertEqual(r['left']['label'],'dev · app (지난 수집)');self.assertIn('+CREATE TABLE `t` (`id` int)',r['changed'][0]['diff'])
            for bad in ({'scope':'mysql','target':{'previous':True}},{'scope':'app','target':{'connection':prod,'scope':'other'}}):
                with self.assertRaises(ValueError):app.action(dev,'schema-compare',bad)

if __name__=='__main__':unittest.main()
