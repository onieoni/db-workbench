import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from dbworkbench.server import App


def table(name,columns,schema='public'):
    return dict(schema=schema,name=name,columns=[dict(name=n,type=t,nullable=True,default='DO_NOT_SEND_DEFAULT') for n,t in columns],primaryKey=[],foreignKeys=[],indexes=[])

class AnalysisTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.addCleanup(self.tmp.cleanup)
        self.app=App(self.tmp.name)
        self.c=self.app.store.save_connection(dict(host='localhost',engine='postgres',database='db',password='DO_NOT_SEND_SECRET'))
        self.cid=self.c['id']
        self.schema={'tables':[table('PRODUCT',[('PRODUCT_ID','integer'),('NAME','text'),('id','integer')]),table('PRICE_CURRENT',[('PRODUCT_ID','bigint'),('PRICE','numeric'),('id','integer')])]}
        self.app.store.write(self.cid,'schema',self.schema)
    def analyze(self,scopes=None):
        from dbworkbench.analysis import build
        def describe(provider,tables,relations,engine,**_):
            self.assertNotIn('DO_NOT_SEND',json.dumps(tables))
            return {t['schema']+'.'+t['name']:{'summary':'상품 당근 가격 정보','notes':'가격 단위는 업무 확인 필요'} for t in tables}
        with patch('dbworkbench.providers.describe_tables',side_effect=describe):
            return build(self.app,self.cid,scopes or ['public'],'codex')
    def test_markdown_relations_and_personal_notes_preserved(self):
        note=self.app.store.save_note(self.cid,'가격 규칙','금액 단위는 원')
        self.analyze()
        documents=self.app.analysis.documents(self.cid)
        self.assertEqual(len(documents),3)
        combined='\n'.join(d['body'] for d in documents)
        self.assertIn('PRODUCT_ID',combined);self.assertIn('타입',combined)
        self.assertIn('공통',combined);self.assertIn('기본 연관 후보',combined)
        self.assertNotIn('DO_NOT_SEND',combined)
        files=list((Path(self.tmp.name)/self.cid/'generated').rglob('*.md'))
        self.assertEqual(len(files),3)
        self.assertEqual(files[0].stat().st_mode & 0o777,0o600)
        self.analyze()
        self.assertEqual(self.app.store.notes(self.cid)[0]['id'],note['id'])
        context=self.app.knowledge.context(self.cid,'당근 가격')
        self.assertIn('AUTO ANALYSIS',context['text']);self.assertIn('PRICE_CURRENT',context['text'])
    def test_schema_change_marks_stale_and_excludes_documents(self):
        self.analyze()
        self.schema['tables'][1]['columns'].append(dict(name='NEW_PRICE',type='numeric'))
        self.app.store.write(self.cid,'schema',self.schema)
        self.assertTrue(self.app.analysis.status(self.cid)['scopes'][0]['stale'])
        self.assertNotIn('AUTO ANALYSIS',self.app.knowledge.context(self.cid,'당근')['text'])
    def test_failed_reanalysis_preserves_published_markdown(self):
        self.analyze();before=self.app.analysis.documents(self.cid)
        from dbworkbench.analysis import build
        with patch('dbworkbench.providers.describe_tables',side_effect=ValueError('CLI failed')):
            with self.assertRaises(ValueError):build(self.app,self.cid,['public'],'codex')
        self.assertEqual(before,self.app.analysis.documents(self.cid))
    def test_target_change_during_analysis_cannot_publish(self):
        from dbworkbench.analysis import build
        def changed(*args,**_):
            self.app.store.save_connection(dict(id=self.cid,host='different'))
            return {t['schema']+'.'+t['name']:{'summary':'old','notes':''} for t in self.schema['tables']}
        with patch('dbworkbench.providers.describe_tables',side_effect=changed):
            with self.assertRaisesRegex(ValueError,'연결'):build(self.app,self.cid,['public'],'codex')
        self.assertEqual(self.app.analysis.documents(self.cid),[])
    def test_requested_schema_expansion_and_reject_unknown(self):
        proposals=[{'text':'구조 필요','sql':None,'tables':[{'schema':'public','name':'PRICE_CURRENT'}]}, {'text':'조회','sql':'SELECT "PRICE" FROM public."PRICE_CURRENT"'}]
        with patch('dbworkbench.providers.propose',side_effect=proposals) as propose:
            response=self.app.action(self.cid,'chat',dict(question='당근 가격',provider='codex',executeRead=False))
        self.assertIn('PRICE',response['message']['sql'])
        self.assertIn('REQUESTED SCHEMA',propose.call_args.args[2]['text'])
        self.assertNotIn('DO_NOT_SEND_DEFAULT',propose.call_args.args[2]['text'])
        with patch('dbworkbench.providers.propose',return_value={'text':'','sql':None,'tables':[{'schema':'private','name':'missing'}]}):
            with self.assertRaises(ValueError):self.app.action(self.cid,'chat',dict(question='가격',executeRead=False))

    def test_reanalysis_preserves_unselected_schema_and_target_invalidation(self):
        self.app.store.save_connection(dict(id=self.cid,allowedSchemas=['public','catalog']))
        self.schema['tables'].append(table('EXTRA',[('PRODUCT_ID','integer')],schema='catalog'))
        self.app.store.write(self.cid,'schema',self.schema)
        self.analyze(['public','catalog'])
        old=[d for d in self.app.analysis.documents(self.cid) if d['scope']=='catalog']
        self.analyze(['public'])
        self.assertEqual(old,[d for d in self.app.analysis.documents(self.cid) if d['scope']=='catalog'])
        self.app.store.save_connection(dict(id=self.cid,host='new-host'))
        self.assertTrue(all(s['stale'] for s in self.app.analysis.status(self.cid)['scopes']))
        self.assertNotIn('AUTO ANALYSIS',self.app.knowledge.context(self.cid,'당근')['text'])

    def test_generated_path_refuses_symlinks(self):
        self.analyze();docs=self.app.analysis.documents(self.cid)
        first=docs[0];p=Path(self.tmp.name)/self.cid/'generated'/first['generation']/first['filename']
        p.unlink();p.symlink_to('/etc/passwd')
        with self.assertRaises(ValueError):self.app.analysis.documents(self.cid)

    def test_cancelled_build_keeps_old_documents(self):
        self.analyze();before=self.app.analysis.documents(self.cid)
        from dbworkbench.analysis import build
        def cancel(*args):raise InterruptedError('cancel')
        with self.assertRaises(InterruptedError):build(self.app,self.cid,['public'],'codex',cancel)
        self.assertEqual(before,self.app.analysis.documents(self.cid))

    def test_describe_tables_contract_uses_metadata_only(self):
        from dbworkbench.providers import describe_tables,parse_output
        tables=[{'schema':'public','name':'PRODUCT','columns':[]}]
        text=json.dumps({'public.PRODUCT':{'summary':'상품','notes':'확인 필요'}})
        with patch('dbworkbench.providers.propose',return_value={'text':text,'sql':None}):
            self.assertEqual(describe_tables('codex',tables,[],'postgres')['public.PRODUCT']['summary'],'상품')
        with self.assertRaises(ValueError):parse_output('codex',json.dumps({'text':'','sql':None,'tables':[{'schema':'public','name':5}]}))

    def test_related_schema_changes_invalidate_cross_schema_notes(self):
        self.app.store.save_connection(dict(id=self.cid,allowedSchemas=['public','catalog']))
        self.schema['tables'].append(table('EXTRA',[('PRODUCT_ID','integer')],schema='catalog'))
        self.app.store.write(self.cid,'schema',self.schema);self.analyze(['public','catalog'])
        self.schema['tables'][-1]['columns'].append({'name':'CHANGED','type':'text'})
        self.app.store.write(self.cid,'schema',self.schema)
        self.assertTrue(all(scope['stale'] for scope in self.app.analysis.status(self.cid)['scopes']))

    def test_personal_price_correction_precedes_verbose_ai_analysis(self):
        docs=[{'id':str(i),'title':'PRODUCT_'+str(i),'body':('상품 가격 설명 '*400)} for i in range(5)]
        self.app.store.save_note(self.cid,'가격 규칙','금액 단위는 원입니다.')
        with patch.object(self.app.analysis,'documents',return_value=docs):
            context=self.app.knowledge.context(self.cid,'제품들 중에 당근의 가격들을 확인하고싶어')
        self.assertIn('금액 단위는 원',context['text'])
        self.assertLess(context['text'].index('PERSONAL NOTE'),context['text'].index('AUTO ANALYSIS'))

    def test_relationship_prompt_is_bounded_for_many_shared_columns(self):
        from dbworkbench.analysis import prompt_relations,relations,structure
        tables=[structure(table('TABLE_'+str(i),[('SHARED_'+str(j),'integer') for j in range(25)])) for i in range(300)]
        prompt=prompt_relations(relations(tables),{'public.TABLE_0'})
        self.assertLess(len(json.dumps(prompt)),25000)
        self.assertEqual(prompt[0]['targetCount'],300)

    def test_cancel_after_file_creation_does_not_publish(self):
        self.analyze();before=self.app.analysis.documents(self.cid)
        self.app.analysis.jobs[self.cid]={'state':'running','cancel':False}
        directory=self.app.analysis.directory
        def cancel_at_write(cid):
            result=directory(cid)
            self.app.analysis.cancel(cid)
            return result
        result={t['schema']+'.'+t['name']:{'summary':'test','notes':'test'} for t in self.schema['tables']}
        with patch.object(self.app.db,'schema',return_value=self.schema),patch('dbworkbench.providers.describe_tables',return_value=result),patch.object(self.app.analysis,'directory',side_effect=cancel_at_write):
            self.app.analysis._run(self.cid,['public'],'codex',self.app.store.connection(self.cid)['revision'])
        self.assertEqual(self.app.analysis.jobs[self.cid]['state'],'cancelled')
        self.assertEqual(before,self.app.analysis.documents(self.cid))

    def test_stop_ends_running_cli_immediately(self):
        import subprocess,sys,threading,time
        from dbworkbench.providers import structured_cli
        real=subprocess.Popen;stop=threading.Event();threading.Timer(.3,stop.set).start();started=time.monotonic()
        slow=lambda args,**kw:real([sys.executable,'-c','import time;time.sleep(30)'],**kw)
        with patch('dbworkbench.providers.require_provider',return_value=sys.executable),patch('dbworkbench.providers.subprocess.Popen',side_effect=slow):
            with self.assertRaises(InterruptedError):structured_cli('claude','prompt',{},stop)
        self.assertLess(time.monotonic()-started,5)

    def test_running_job_reports_current_batch(self):
        seen=[]
        def describe(provider,tables,relations,engine,stop=None):
            seen.append(dict(self.app.analysis.jobs[self.cid]));return {t['schema']+'.'+t['name']:{'summary':'s','notes':'n'} for t in tables}
        self.app.analysis.jobs[self.cid]={'state':'running','cancel':False}
        with patch.object(self.app.db,'schema',return_value=self.schema),patch('dbworkbench.providers.describe_tables',side_effect=describe):
            self.app.analysis._run(self.cid,['public'],'codex',self.app.store.connection(self.cid)['revision'])
        self.assertEqual(seen[0]['phase'],'AI 분석 1/1 묶음')
        self.assertEqual(seen[0]['current'],['public.PRICE_CURRENT','public.PRODUCT'])
        self.assertEqual(self.app.analysis.jobs[self.cid]['state'],'success')
