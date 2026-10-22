import uuid
from unittest.mock import patch
import unittest
import test_analysis
from dbworkbench.analysis import build

class GuidanceTests(unittest.TestCase):
    setUp=test_analysis.AnalysisTests.setUp
    def with_questions(self):
        def describe(provider,tables,*args,**_):
            return {t['schema']+'.'+t['name']:{'summary':'상품 정보 추정','notes':'업무 확인 필요','questions':['가격 단위와 적용되는 예외는 무엇인가요?']} for t in tables}
        with patch('dbworkbench.providers.describe_tables',side_effect=describe):return build(self.app,self.cid,['public'],'codex')
    def test_guidance_defer_and_schema_change(self):
        status=self.app.analysis.status(self.cid)
        self.assertTrue(status['guidance']['show'])
        self.app.analysis.defer(self.cid,dict(connectionRevision=self.c['revision'],key=status['guidance']['key']))
        self.assertFalse(self.app.analysis.status(self.cid)['guidance']['show'])
        self.schema['tables'][0]['columns'].append({'name':'extra','type':'text'})
        self.app.store.write(self.cid,'schema',self.schema)
        self.assertTrue(self.app.analysis.status(self.cid)['guidance']['show'])
    def test_interview_is_explicit_idempotent_and_not_user_evidence(self):
        status=self.with_questions();self.assertFalse(status['guidance']['show'])
        question=status['interviews'][0]
        payload=dict(id=question['id'],connectionRevision=self.c['revision'])
        result=self.app.action(self.cid,'analysis-interview',payload)
        self.assertEqual(result,self.app.action(self.cid,'analysis-interview',payload))
        messages=self.app.store.read(self.cid,'messages',[])
        self.assertEqual(len(messages),1);self.assertEqual(messages[0]['role'],'assistant')
        self.assertEqual(self.app.memory.active(self.cid),[])
        with patch('dbworkbench.providers.propose',return_value={'text':'確認','sql':None}) as propose:
            self.app.action(self.cid,'chat',dict(question='가격은 원 단위입니다.',requestId=str(uuid.uuid4()),contextRequestId=result['requestId']))
        self.assertIn(question['question'],propose.call_args.args[3][0]['text'])
        self.assertTrue(self.app.analysis.status(self.cid)['interviews'][0]['answered'])
    def test_skip_hides_question_and_can_be_undone(self):
        question=self.with_questions()['interviews'][0]
        payload=dict(id=question['id'],connectionRevision=self.c['revision'])
        status=self.app.action(self.cid,'analysis-interview-skip',payload)
        self.assertTrue(next(q for q in status['interviews'] if q['id']==question['id'])['skipped'])
        self.assertEqual(self.app.store.read(self.cid,'messages',[]),[]);self.assertEqual(self.app.memory.active(self.cid),[])
        status=self.app.action(self.cid,'analysis-interview-skip',{**payload,'skip':False})
        self.assertFalse(next(q for q in status['interviews'] if q['id']==question['id'])['skipped'])
        with self.assertRaises(ValueError):self.app.action(self.cid,'analysis-interview-skip',{**payload,'connectionRevision':'old'})
        with self.assertRaises(ValueError):self.app.action(self.cid,'analysis-interview-skip',{**payload,'id':'unknown'})
    def test_status_carries_answers_and_table_summary(self):
        question=self.with_questions()['interviews'][0]
        result=self.app.action(self.cid,'analysis-interview',dict(id=question['id'],connectionRevision=self.c['revision']))
        with patch('dbworkbench.providers.propose',return_value={'text':'확인','sql':None}):
            self.app.action(self.cid,'chat',dict(question='가격은 원 단위입니다.',requestId=str(uuid.uuid4()),contextRequestId=result['requestId']))
        status=self.app.analysis.status(self.cid)
        self.assertEqual(next(q for q in status['interviews'] if q['id']==question['id'])['answers'],['가격은 원 단위입니다.'])
        files=[f for f in status['scopes'][0]['files'] if f['table']]
        self.assertTrue(files and all(f['summary']=='상품 정보 추정' for f in files))
    def test_stale_interview_and_other_connection_rejected(self):
        question=self.with_questions()['interviews'][0]
        self.app.store.save_connection(dict(id=self.cid,host='other'))
        with self.assertRaises(ValueError):self.app.action(self.cid,'analysis-interview',dict(id=question['id'],connectionRevision=self.app.store.connection(self.cid)['revision']))
    def test_optional_question_contract(self):
        import json
        from dbworkbench.providers import describe_tables
        value={'public.PRODUCT':{'summary':'상품','notes':'','questions':['판매 단위는 무엇인가요?']}}
        with patch('dbworkbench.providers.propose',return_value={'text':json.dumps(value),'sql':None}):
            self.assertEqual(describe_tables('codex',[{'schema':'public','name':'PRODUCT'}],[],'postgres'),value)
    def test_interview_cannot_execute_model_sql(self):
        question=self.with_questions()['interviews'][0]
        result=self.app.action(self.cid,'analysis-interview',dict(id=question['id'],connectionRevision=self.c['revision']))
        with patch('dbworkbench.providers.propose',return_value={'text':'조회합니다','sql':'SELECT * FROM public.PRODUCT'}),patch.object(self.app.db,'query') as query:
            response=self.app.action(self.cid,'chat',dict(question='가격은 원입니다.',requestId=str(uuid.uuid4()),contextRequestId=result['requestId']))
        query.assert_not_called();self.assertIsNone(response['message']['sql'])
        self.assertIn('실행하지 않습니다',response['message']['text'])
    def test_answer_to_replaced_analysis_is_rejected(self):
        question=self.with_questions()['interviews'][0]
        result=self.app.action(self.cid,'analysis-interview',dict(id=question['id'],connectionRevision=self.c['revision']))
        self.with_questions()
        with patch('dbworkbench.providers.propose') as propose,self.assertRaises(ValueError):
            self.app.action(self.cid,'chat',dict(question='가격은 원입니다.',requestId=str(uuid.uuid4()),contextRequestId=result['requestId']))
        propose.assert_not_called()
