import json
from unittest.mock import patch
import unittest
import test_analysis
from dbworkbench.analysis import build
from dbworkbench.providers import describe_tables

FIELDS={'rowMeaning':'상품당 한 행으로 추정','lookupRules':'상품은 PRODUCT에서 조회한다. 업무 확인 필요','relationshipRules':'PRODUCT_ID 관계 후보. 유일성 미확인','scopeRules':'이력 포함 여부 미확인','exceptions':'삭제 상태의 의미 미확인'}

class QualityTests(unittest.TestCase):
    setUp=test_analysis.AnalysisTests.setUp
    analyze=test_analysis.AnalysisTests.analyze
    def test_quality_contract_and_markdown_sections(self):
        result={t['schema']+'.'+t['name']:{'summary':'상품 정보','notes':'업무 승인 전','quality':FIELDS,'questions':['이력도 포함하나요?']} for t in self.schema['tables']}
        with patch('dbworkbench.providers.propose',return_value={'text':json.dumps(result),'sql':None}):
            parsed=describe_tables('codex',self.schema['tables'],[],'postgres')
        with patch('dbworkbench.providers.describe_tables',return_value=parsed):build(self.app,self.cid,['public'],'codex')
        doc=next(d for d in self.app.analysis.documents(self.cid) if d['table']=='PRODUCT')
        for title in ('한 행의 의미','조회 기준','관계와 조인','포함·제외 범위','예외·주의점','미승인','출처','확인 질문'):
            self.assertIn(title,doc['body'])
        self.assertEqual(doc['formatVersion'],2)
        self.assertEqual(self.app.memory.active(self.cid),[])
    def test_missing_quality_is_explicitly_unknown_and_legacy_needs_update(self):
        self.analyze()
        doc=next(d for d in self.app.analysis.documents(self.cid) if d['table']=='PRODUCT')
        self.assertIn('미확인',doc['body']);self.assertFalse(self.app.analysis.status(self.cid)['scopes'][0]['needsQualityUpdate'])
        manifest=self.app.store.read(self.cid,'analysis',{})
        manifest['scopes']['public'].pop('formatVersion',None);self.app.store.write(self.cid,'analysis',manifest)
        status=self.app.analysis.status(self.cid)
        self.assertTrue(status['scopes'][0]['needsQualityUpdate']);self.assertTrue(status['guidance']['show'])
    def test_query_context_keeps_rule_and_exception_together(self):
        body='## 조회 기준\n'+'상품 '*1400+'\n## 예외·주의점\nEXCEPTION_MUST_STAY_WITH_RULE'
        doc={'id':'quality','title':'PRODUCT','body':body+'\nRAW_SCHEMA_APPENDIX','formatVersion':2,'contextLength':len(body)}
        with patch.object(self.app.analysis,'documents',return_value=[doc]):context=self.app.knowledge.context(self.cid,'상품')
        self.assertIn('EXCEPTION_MUST_STAY_WITH_RULE',context['text']);self.assertNotIn('RAW_SCHEMA_APPENDIX',context['text'])
    def test_quality_contract_rejects_unbounded_or_partial_fields(self):
        for quality in ({'rowMeaning':'x'},{**FIELDS,'scopeRules':'x'*1001},{**FIELDS,'confirmed':True}):
            with patch('dbworkbench.providers.propose',return_value={'text':json.dumps({'public.PRODUCT':{'summary':'상품','notes':'','quality':quality}}),'sql':None}),self.assertRaises(ValueError):
                describe_tables('codex',[{'schema':'public','name':'PRODUCT'}],[],'postgres')
    def test_unknown_fields_create_interview_without_approving_facts(self):
        self.analyze()
        status=self.app.analysis.status(self.cid)
        self.assertTrue(status['interviews']);self.assertIn('미확인',status['interviews'][0]['question'])
        self.assertEqual(self.app.memory.active(self.cid),[])
    def test_approved_memory_precedes_whole_draft_and_long_draft_is_not_cut(self):
        memory={'title':'상품 범위','body':'승인 사실: 상품 이력 제외','tables':[],'memoryId':'m','version':1}
        body='상품 추정: 이력 포함\n'+('x'*9000)+'\n꼭 함께 읽을 예외'
        doc={'id':'q','title':'PRODUCT','body':body,'formatVersion':2,'contextLength':len(body)}
        with patch.object(self.app.analysis,'documents',return_value=[doc]),patch.object(self.app.memory,'retrieve',return_value=[memory]):
            context=self.app.knowledge.context(self.cid,'상품')
        self.assertIn('승인 사실',context['text'])
        # Not enough budget for the whole draft: never supply its claim without the exception.
        self.assertNotIn('상품 추정',context['text']);self.assertNotIn('analysis:q',context['sources'])
    def test_fk_with_different_names_is_separate_from_model_inference(self):
        self.schema['tables'][1]['foreignKeys']=[dict(column_name='PRODUCT_ID',referenced_table_schema='public',referenced_table_name='PRODUCT',referenced_column_name='id')]
        self.app.store.write(self.cid,'schema',self.schema);self.analyze()
        doc=next(d for d in self.app.analysis.documents(self.cid) if d['table']=='PRICE_CURRENT')
        self.assertIn('수집 구조에서 확인한 키와 관계',doc['body']);self.assertIn('"referenced_column_name": "id"',doc['body'])
        self.assertIn('스키마 확인 시각: 미확인',doc['body'])
    def test_rendered_guidance_over_budget_never_replaces_good_generation(self):
        self.analyze();before=self.app.analysis.documents(self.cid)
        cases=[{'summary':'x'*4000,'notes':'y'*4000,'questions':['z'*500]*3},
               {'summary':'상품','notes':'','quality':{key:'x\n'*500 for key in FIELDS}}]
        for info in cases:
            with patch('dbworkbench.providers.describe_tables',return_value={t['schema']+'.'+t['name']:info for t in self.schema['tables']}),self.assertRaisesRegex(ValueError,'분석 안내'):
                build(self.app,self.cid,['public'],'codex')
            self.assertEqual(self.app.analysis.documents(self.cid),before)
