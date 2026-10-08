import json
import unittest
from unittest.mock import patch
import test_requests


class DiagnosticsTests(unittest.TestCase):
    setUp=test_requests.RequestTests.setUp
    run_input=test_requests.RequestTests.run_input

    def test_request_records_sources_versions_tables_and_timings_without_contents(self):
        note=self.app.store.save_note(self.cid,'주문 기준','orders BUSINESS_TEXT_NOT_COPIED')
        with patch('dbworkbench.providers.propose',return_value={'text':'확인','sql':"WITH x AS (SELECT * FROM public.orders WHERE id=987654) SELECT * FROM x"}),patch.object(self.app.db,'query',return_value=self.result):
            result=self.run_input('주문 조회해줘')
        self.assertIn('diagnostics',result)
        trace=result['diagnostics']
        self.assertEqual(trace['modelCalls'],1)
        self.assertEqual(trace['tables'],[{'schema':'public','name':'orders'}])
        source=next(s for s in trace['retrieval']['sources'] if s['id']=='note:'+note['id'])
        self.assertEqual(source['status'],'included');self.assertEqual(len(source['version']),64)
        self.assertGreaterEqual(trace['phases']['model']['ms'],0)
        encoded=json.dumps(trace)
        for value in ('BUSINESS_TEXT_NOT_COPIED','ROW_NOT_FOR_HISTORY','987654','SELECT'):
            self.assertNotIn(value,encoded)
        self.assertEqual(self.app.detail(self.cid)['requests'][0]['diagnostics'],trace)

    def test_failure_retains_diagnostics_and_replay_gets_fresh_version(self):
        note=self.app.store.save_note(self.cid,'주문','orders old')
        with patch('dbworkbench.providers.propose',return_value={'text':'조회','sql':'SELECT * FROM public.orders'}),patch.object(self.app.db,'query',side_effect=ValueError('failed')):
            with self.assertRaises(ValueError):self.run_input('주문 보여줘')
        entry=self.app.detail(self.cid)['requests'][0]
        self.assertIn('diagnostics',entry)
        self.assertEqual(entry['diagnostics']['lastStage'],'query')
        old=entry['diagnostics']['retrieval']['sources'][0]['version']
        self.app.store.save_note(self.cid,'주문','orders changed',note['id'])
        with patch('dbworkbench.providers.propose',return_value={'text':'다시','sql':None}):
            result=self.app.action(self.cid,'replay',{'requestId':entry['id']})
        self.assertNotEqual(old,result['diagnostics']['retrieval']['sources'][0]['version'])
        self.assertEqual(result['diagnostics']['modelCalls'],1)

    def test_budget_omission_is_visible_and_does_not_claim_use(self):
        body='orders '+('x'*9000)
        doc={'id':'q','title':'orders','body':body,'formatVersion':2,'contextLength':len(body)}
        with patch.object(self.app.analysis,'documents',return_value=[doc]):ctx=self.app.knowledge.context(self.cid,'orders')
        self.assertIn('retrieval',ctx)
        source=ctx['retrieval']['sources'][0]
        self.assertEqual(source['reason'],'budget');self.assertEqual(source['status'],'omitted')
        self.assertNotIn('analysis:q',ctx['sources'])

    def test_feedback_copies_trace_and_records_human_diagnosis(self):
        with patch('dbworkbench.providers.propose',return_value={'text':'답변','sql':None}):result=self.run_input('주문 조회 위치 알려줘')
        report=self.app.memory.feedback(self.cid,{'connectionRevision':self.c['revision'],'requestId':result['requestId'],'category':'not_used','expected':'이력 제외 기준 반영'})
        self.assertIn('diagnostics',report)
        updated=self.app.memory.feedback_update(self.cid,{'connectionRevision':self.c['revision'],'feedbackId':report['id'],'feedbackRevision':report['revision'],'status':'reviewing','note':'전달한 문서에 이력 제외 조건이 없었음','cause':'knowledge'})
        self.assertEqual(updated['history'][-1]['cause'],'knowledge')
        self.assertEqual(updated['diagnostics'],report['diagnostics'])
        self.assertEqual(self.app.memory.active(self.cid),[])

    def test_direct_sql_does_not_invent_model_or_retrieval(self):
        with patch.object(self.app.db,'query',return_value=self.result):result=self.run_input('SELECT 1')
        self.assertIn('diagnostics',result)
        self.assertEqual(result['diagnostics']['modelCalls'],0)
        self.assertNotIn('retrieval',result['diagnostics'])

    def test_source_metadata_is_bounded_and_credential_titles_redacted(self):
        self.app.store._passwords[self.cid]='UNIQUE_SECRET_123456'
        self.app.store.save_note(self.cid,'UNIQUE_SECRET_123456','orders reference')
        with patch('dbworkbench.providers.propose',return_value={'text':'답변','sql':None}):result=self.run_input('주문 알려줘')
        self.assertNotIn('UNIQUE_SECRET_123456',json.dumps(result['diagnostics']))
        self.app.store.write(self.cid,'source-snapshots',[{'path':str(i)+'.md','text':'orders '*1000} for i in range(100)])
        trace=self.app.knowledge.context(self.cid,'orders')['retrieval']
        self.assertEqual(len(trace['sources']),80)
        self.assertEqual(trace['unlistedCount'],21)
        self.assertEqual(trace['candidateCount'],101)

    def test_repeated_model_and_schema_calls_accumulate(self):
        self.app.store.write(self.cid,'schema',{'tables':[{'schema':'public','name':'orders','columns':[]},{'schema':'public','name':'items','columns':[]}]})
        proposals=[{'text':'추가 구조','sql':None,'tables':[{'schema':'public','name':'orders'}]},
                   {'text':'추가 구조','sql':None,'tables':[{'schema':'public','name':'items'}]},
                   {'text':'조회','sql':'SELECT * FROM public.orders'}]
        with patch('dbworkbench.providers.propose',side_effect=proposals),patch.object(self.app.db,'query',return_value=self.result):result=self.run_input('주문 보여줘')
        trace=result['diagnostics'];self.assertEqual(trace['modelCalls'],3)
        self.assertEqual(trace['schemaExpanded'],[{'schema':'public','name':'orders'},{'schema':'public','name':'items'}])

    def test_progress_phase_durations_accumulate_without_poll_token(self):
        clock=[0]
        def work():
            self.app.progress.stage('model');clock[0]=2
            self.app.progress.stage('lookup');clock[0]=5
            self.app.progress.stage('model');clock[0]=9
            return self.app.progress.diagnostics()
        with patch('dbworkbench.progress.time.monotonic',side_effect=lambda:clock[0]):trace=self.app.progress.run(self.cid,None,work)
        self.assertEqual(trace['phases']['model'],{'ms':6000,'count':2})
        self.assertEqual(trace['phases']['lookup'],{'ms':3000,'count':1})
        self.assertEqual(trace['totalMs'],9000)
        self.assertEqual(self.app.progress.diagnostics(),{})

    def test_credential_redaction_cannot_break_success_or_leak_escaped_secrets(self):
        for title in ('password=foo','abc"s3cret'):
            self.app.store._passwords[self.cid]='abc"s3cret'
            self.app.store.save_note(self.cid,title,'orders reference')
            with patch('dbworkbench.providers.propose',return_value={'text':'답변','sql':None}):result=self.run_input('주문 알려줘')
            trace=result['diagnostics']
            self.assertNotIn('abc"s3cret',str(trace));self.assertNotIn('password=foo',str(trace))
            self.assertEqual(trace['modelCalls'],1)

    def test_observation_failure_does_not_fail_successful_query(self):
        with patch.object(self.app.progress,'diagnostics',side_effect=ValueError('private internal failure')),patch.object(self.app.db,'query',return_value=self.result):
            result=self.run_input('SELECT 1')
        self.assertEqual(result['result'],self.result)
        self.assertEqual(result['diagnostics'],{'version':1,'unavailable':True})

    def test_memory_ranking_and_nonmatch_omissions_are_visible(self):
        memories=[{'memoryId':str(i),'version':1,'title':'orders' if i<9 else 'other','body':'rule','tables':[]} for i in range(10)]
        with patch.object(self.app.memory,'active',return_value=memories):trace=self.app.knowledge.context(self.cid,'orders')['retrieval']
        self.assertEqual(trace['candidateCount'],10)
        sources={s['id']:s for s in trace['sources']}
        self.assertEqual(sources['memory:8:1']['reason'],'rank')
        self.assertEqual(sources['memory:9:1']['reason'],'no_match')

    def test_ambiguous_intermediate_lookup_keeps_separate_tables(self):
        self.app.store.write(self.cid,'schema',{'tables':[{'schema':'public','name':'projects','columns':[{'name':'id'},{'name':'name'}]}]})
        with patch('dbworkbench.providers.propose',return_value={'text':'찾기','sql':'SELECT id,name FROM public.projects','lookup':True}),patch.object(self.app.db,'query',return_value={'columns':['id','name'],'rows':[[1,'a'],[2,'b']],'rowCount':2}):result=self.run_input('프로젝트를 찾아줘')
        trace=result['diagnostics']
        self.assertEqual(trace.get('lookupTables'),[{'schema':'public','name':'projects'}])
        self.assertNotIn('tables',trace)
