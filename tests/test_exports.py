import json
import tempfile
import unittest
from unittest.mock import patch
from dbworkbench import providers
from dbworkbench.server import App
from dbworkbench import exports
from decimal import Decimal
from datetime import datetime
from test_transactions import Connection
import contextlib
import sqlite3
from pathlib import Path

PLAN=[{'schema':'main','table':'genai','sql':'SELECT g.* FROM main.genai AS g WHERE g.domain_id=52'}]

class ExportContractTests(unittest.TestCase):
    def test_export_plan_is_preserved_and_cannot_mix_actions(self):
        value={'text':'추출','sql':None,'exportPlan':PLAN}
        self.assertEqual(providers.parse_output('codex',json.dumps(value)).get('exportPlan'),PLAN)
        for changes in ({'sql':'SELECT 1'},{'lookup':True},{'tables':[{'schema':'main','name':'genai'}]},{'exportPlan':[]}):
            with self.subTest(changes=changes),self.assertRaises(ValueError):
                providers.parse_output('codex',json.dumps({**value,**changes}))

    def test_legacy_string_sql_is_replanned_instead_of_executed(self):
        with tempfile.TemporaryDirectory() as root:
            app=App(root);self.addCleanup(app.memory_jobs.close);app.memory_jobs.enabled=False
            c=app.store.save_connection({'host':'localhost','database':'main','engine':'mariadb','allowedSchemas':['main']})
            with patch('dbworkbench.providers.propose',side_effect=[{'text':'old','sql':"SELECT 'INSERT INTO x VALUES (1)'"},{'text':'추출 범위를 확인하세요','sql':None}]) as model,patch.object(app.db,'query') as query:
                result=app.action(c['id'],'execute',{'input':'INSERT 쿼리로 추출해줘','inputType':'natural'})
                self.assertEqual(result['message']['text'],'추출 범위를 확인하세요');query.assert_not_called()
                self.assertEqual(model.call_count,2)

class ExportExecutionTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.addCleanup(self.tmp.cleanup)
        self.app=App(Path(self.tmp.name)/'state');self.app.memory_jobs.enabled=False;self.addCleanup(self.app.memory_jobs.close)
        self.c=self.app.store.save_connection({'host':'localhost','database':'main','engine':'mariadb','allowedSchemas':['main']});self.cid=self.c['id']
        self.path=Path(self.tmp.name)/'rows.db'
        with sqlite3.connect(self.path) as db:
            db.executescript('CREATE TABLE genai (id INTEGER PRIMARY KEY, domain_id INTEGER, label TEXT); CREATE TABLE details (id INTEGER, genai_id INTEGER, body TEXT);')
            db.execute('INSERT INTO genai VALUES (1,52,?)',("O'Reilly\\한글",));db.execute("INSERT INTO genai VALUES (2,53,'excluded')")
            db.execute("INSERT INTO details VALUES (9,1,'private exported body')")
        self.schema={'tables':[{'schema':'main','name':name,'columns':[{'name':n,'type':t} for n,t in cols]} for name,cols in [('genai',[('id','integer'),('domain_id','integer'),('label','text')]),('details',[('id','integer'),('genai_id','integer'),('body','text')])]]}
        self.app.store.write(self.cid,'schema',self.schema)
        self.sessions=[]
        @contextlib.contextmanager
        def session(config,password,readonly=True,consistent=False):
            self.sessions.append((readonly,consistent));conn=Connection(self.path);conn.raw.execute('PRAGMA query_only=ON')
            try:yield conn
            finally:conn.raw.close()
        def metadata(conn,sql,params):
            table=next(t for t in self.schema['tables'] if t['name']==params[1])
            return [{'column_name':c['name'],'data_type':c['type'],'is_generated':'NEVER','identity_generation':None} for c in table['columns']]
        for mocked in (patch('dbworkbench.database.session',session),patch('dbworkbench.database.records',side_effect=metadata)):
            mocked.start();self.addCleanup(mocked.stop)
        self.plan=PLAN+[{'schema':'main','table':'details','sql':'SELECT d.* FROM main.details AS d WHERE d.genai_id IN (SELECT g.id FROM main.genai AS g WHERE g.domain_id=52)'}]
    def test_multi_table_export_local_only_and_readonly(self):
        with patch('dbworkbench.providers.propose',return_value={'text':'생성','sql':None,'exportPlan':self.plan}) as model:
            result=self.app.action(self.cid,'execute',{'input':'52 도메인 관련 INSERT 쿼리로 뽑아줘','inputType':'natural'})
        self.assertIn('export',result);self.assertEqual(result['result']['rowCount'],2)
        script=result['export']['script'];self.assertIn('INSERT INTO `main`.`genai`',script);self.assertIn('private exported body',script);self.assertNotIn('excluded',script)
        self.assertEqual(self.sessions,[(True,True)]);self.assertEqual(model.call_count,1)
        self.assertNotIn('preview',result);self.assertFalse(self.app.db.pending.items)
        for filename in ('messages','requests','history'):
            self.assertNotIn('private exported body',json.dumps(self.app.store.read(self.cid,filename,[])))
        self.assertIsNone(result.get('sql'))
        import sqlglot
        with sqlite3.connect(':memory:') as target:
            target.execute('CREATE TABLE genai (id INTEGER, domain_id INTEGER, label TEXT)')
            target.execute('CREATE TABLE details (id INTEGER, genai_id INTEGER, body TEXT)')
            for _,statement in result['result']['rows']:target.execute(sqlglot.transpile(statement,read='mysql',write='sqlite')[0])
            self.assertEqual(target.execute('SELECT label FROM genai').fetchone()[0],"O'Reilly\\한글")
    def test_migration_file_has_ddl_before_inserts_and_is_never_applied(self):
        from dbworkbench import ddl
        self.app.store.write(self.cid,'ddl',ddl.snapshot({},{'main.genai':{'ddl':'CREATE TABLE `genai` (\n  `id` int(11) NOT NULL AUTO_INCREMENT,\n  PRIMARY KEY (`id`)\n) ENGINE=InnoDB','hash':'1'},
                                                            'main.details':{'ddl':'CREATE TABLE `details` (`id` int(11))','hash':'2'}},'2026-10-15T00:00:00+00:00',2))
        with patch('dbworkbench.providers.propose',return_value={'text':'생성','sql':None,'exportPlan':self.plan}) as model:
            result=self.app.action(self.cid,'execute',{'input':'52 도메인 genai를 다른 DB로 마이그레이션하게 SQL 파일로 줘','inputType':'natural'})
        self.assertIn('migration file request',model.call_args.args[2]['text'])
        script=result['export']['script'];self.assertTrue(result['export']['migration']);self.assertEqual(result['export']['filename'],'db-workbench-migration.sql')
        self.assertTrue(script.startswith('-- DB Workbench migration file (mariadb source). Nothing was applied'))
        self.assertLess(script.index('CREATE TABLE IF NOT EXISTS `main`.`genai`'),script.index('INSERT INTO `main`.`genai`'))
        self.assertIn('CREATE TABLE IF NOT EXISTS `main`.`details`',script);self.assertEqual(script.count('CREATE TABLE IF NOT EXISTS `'),2)
        self.assertEqual(result['result']['rowCount'],2);self.assertEqual(result['result']['columns'],['table','sql'])
        self.assertIn('마이그레이션용 SQL 파일',result['message']['text']);self.assertFalse(self.app.db.pending.items);self.assertEqual(self.sessions,[(True,True)])
        self.app.store.write(self.cid,'ddl',{})
        with patch('dbworkbench.providers.propose',return_value={'text':'생성','sql':None,'exportPlan':self.plan}):
            with self.assertRaisesRegex(ValueError,'DDL이 없습니다'):self.app.action(self.cid,'execute',{'input':'genai 마이그레이션 파일 줘','inputType':'natural'})
    def test_migration_ddl_is_idempotent(self):
        pg='CREATE TABLE "s"."t" (\n    "id" int\n);\nCREATE UNIQUE INDEX u ON s.t USING btree (id);\nCREATE INDEX i ON s.t USING btree (id);'
        out=exports.migration_ddl(pg,'s','postgres')
        self.assertIn('CREATE TABLE IF NOT EXISTS "s"."t"',out);self.assertIn('CREATE UNIQUE INDEX IF NOT EXISTS u',out);self.assertIn('CREATE INDEX IF NOT EXISTS i',out);self.assertTrue(out.endswith(';'))
        self.assertEqual(exports.migration_ddl('CREATE TABLE `t` (`id` int)','my`db','mariadb'),'CREATE TABLE IF NOT EXISTS `my``db`.`t` (`id` int);')
    def test_bad_plan_is_rejected_before_opening_connection(self):
        bad=['SELECT id FROM main.genai','SELECT 1 FROM main.genai','SELECT * FROM main.genai LIMIT 1','SELECT * FROM main.genai UNION SELECT * FROM main.genai','SELECT g.* FROM main.genai g JOIN main.details d ON g.id=d.genai_id','DELETE FROM main.genai','SELECT * FROM other.genai','SELECT * FROM main.genai WHERE id IN (SELECT id FROM other.hidden)','SELECT g.* FROM main.genai AS g(label,id,domain_id)']
        for sql in bad:
            with self.subTest(sql=sql),self.assertRaises(ValueError):exports.run(self.app,self.cid,[{**PLAN[0],'sql':sql}])
        with self.assertRaises(ValueError):exports.run(self.app,self.cid,PLAN+PLAN)
        self.assertEqual(self.sessions,[])
    def test_overflow_and_late_failure_return_no_partial_export(self):
        with patch('dbworkbench.exports.MAX_ROWS',1),self.assertRaisesRegex(ValueError,'행'):exports.run(self.app,self.cid,self.plan)
        with patch('dbworkbench.exports.literal',side_effect=ValueError('unsupported')),self.assertRaisesRegex(ValueError,'unsupported'):exports.run(self.app,self.cid,self.plan)
        with patch('dbworkbench.exports.MAX_BYTES',1),self.assertRaisesRegex(ValueError,'크기'):exports.run(self.app,self.cid,self.plan)
    def test_type_preservation_and_unknown_types(self):
        literal=exports.literal
        self.assertEqual(literal(None,'text','mariadb'),'NULL')
        self.assertEqual(literal(Decimal('123456789012345678.0001'),'numeric','postgres'),'123456789012345678.0001')
        self.assertEqual(literal("a'\\b\n",'text','postgres'),"E'a''\\\\b\n'")
        self.assertEqual(literal(bytes([0,255]),'bytea','postgres'),"decode('00ff', 'hex')")
        self.assertEqual(literal(b'\x00\xff','blob','mariadb'),"X'00ff'")
        self.assertIn('2026-10-08',literal(datetime(2026,10,8),'timestamp','mariadb'))
        for value,kind in [(float('nan'),'float'),([1,2],'ARRAY'),(b'xx','geometry'),('a\0b','text')]:
            with self.subTest(kind=kind),self.assertRaises(ValueError):literal(value,kind,'postgres')
    def test_generated_columns_omitted_and_schema_drift_fails(self):
        self.schema['tables'][0]['columns'].append({'name':'computed','type':'integer'})
        self.app.store.write(self.cid,'schema',self.schema)
        cols=[{'column_name':c['name'],'data_type':c['type'],'is_generated':'ALWAYS' if c['name']=='computed' else 'NEVER'} for c in self.schema['tables'][0]['columns']]
        with patch('dbworkbench.database.records',return_value=cols):
            result=exports.run(self.app,self.cid,PLAN)
            self.assertNotIn('computed',result['export']['script'])
        with patch('dbworkbench.database.records',return_value=cols[:-1]),self.assertRaisesRegex(ValueError,'구조'):exports.run(self.app,self.cid,PLAN)
    def test_postgres_json_text_and_identity_preserved(self):
        self.c=self.app.store.save_connection({'id':self.cid,'engine':'postgres'});self.cid=self.c['id']
        columns=[('id','bigint'),('payload','jsonb'),('raw','bytea')]
        self.schema={'tables':[{'schema':'main','name':'genai','columns':[{'name':n,'type':t} for n,t in columns]}]};self.app.store.write(self.cid,'schema',self.schema)
        metadata=[{'column_name':n,'data_type':t,'is_generated':'NEVER','identity_generation':'ALWAYS' if n=='id' else None} for n,t in columns]
        seen=[]
        def fetch(conn,sql,**kwargs):
            seen.append(sql);return {'columns':['id','payload','raw'],'rows':[[1,'null',b'\x00'],[2,None,b''],[3,'{"n":123456789012345678.0001}',b'\xff']]}
        with patch('dbworkbench.database.records',return_value=metadata),patch('dbworkbench.database.runtime_info',return_value={'standardConformingStrings':'on'}),patch('dbworkbench.database.fetch',side_effect=fetch):
            result=exports.run(self.app,self.cid,[{'schema':'main','table':'genai','sql':'SELECT * FROM main.genai'}])
        script=result['export']['script'];self.assertIn('OVERRIDING SYSTEM VALUE',script);self.assertIn("E'null'",script);self.assertIn('(2, NULL,',script);self.assertIn('123456789012345678.0001',script);self.assertIn('decode(',script)
        self.assertIn('CAST(',seen[0]);self.assertIn('AS TEXT',seen[0])
    def test_late_query_failure_and_connection_change_never_persist_rows(self):
        from dbworkbench.database import fetch as real_fetch
        def fail_second(conn,sql,**kwargs):
            if 'details' in sql:raise RuntimeError('private exported body')
            return real_fetch(conn,sql,**kwargs)
        with patch('dbworkbench.database.fetch',side_effect=fail_second),self.assertRaises(ValueError) as failure:exports.run(self.app,self.cid,self.plan)
        self.assertNotIn('private exported body',str(failure.exception))
        def change_connection(conn,sql,**kwargs):
            value=real_fetch(conn,sql,**kwargs)
            if 'genai' in sql:self.app.store.save_connection({'id':self.cid,'host':'changed'})
            return value
        with patch('dbworkbench.database.fetch',side_effect=change_connection),self.assertRaisesRegex(ValueError,'바뀌'):exports.run(self.app,self.cid,PLAN)
    def test_ordinary_question_cannot_trigger_export(self):
        with patch('dbworkbench.providers.propose',return_value={'text':'export','sql':None,'exportPlan':PLAN}),self.assertRaisesRegex(ValueError,'추출을 요청'):
            self.app.action(self.cid,'execute',{'input':'genai 의미 설명','inputType':'natural'})
        self.assertFalse(self.sessions)
    def test_zero_auto_increment_is_not_exported_as_a_different_id(self):
        with sqlite3.connect(self.path) as db:db.execute("INSERT INTO genai VALUES (0,52,'zero')")
        cols=[{'column_name':c['name'],'data_type':c['type'],'is_generated':'NEVER','extra':'auto_increment' if c['name']=='id' else ''} for c in self.schema['tables'][0]['columns']]
        with patch('dbworkbench.database.records',return_value=cols),self.assertRaisesRegex(ValueError,'AUTO_INCREMENT'):exports.run(self.app,self.cid,PLAN)
    def test_quotes_are_values_not_additional_statements(self):
        import sqlglot
        value="x'); DROP TABLE genai; -- \\ 한글\n"
        for engine,dialect in [('mariadb','mysql'),('postgres','postgres')]:
            parsed=sqlglot.parse('SELECT '+exports.literal(value,'text',engine),read=dialect)
            self.assertEqual(len(parsed),1)
            expression=parsed[0].expressions[0]
            if engine=='mariadb':self.assertEqual(expression.this,value)
            else:self.assertIsInstance(expression,sqlglot.exp.ByteString)  # SQLGlot retains E-string escapes; it is not a PostgreSQL evaluator.
