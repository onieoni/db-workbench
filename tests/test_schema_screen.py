"""스키마 분석 screen backend: run history, free schema chat in knowledge mode, combined Markdown export."""
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch
from dbworkbench.server import App


class SchemaScreen(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup)
        self.app=App(Path(self.temp.name)/'state');self.addCleanup(self.app.analysis.close)
        self.cid=self.app.store.save_connection(dict(name='개발 DB',host='localhost',engine='mariadb',database='main'))['id']

    def analyze(self,provider):
        self.app.action(self.cid,'analysis-start',{'scopes':['main'],'provider':provider})
        for _ in range(100):
            if self.app.action(self.cid,'analysis-status',{})['job']['state']!='running' and not self.app.analysis.workers.get(self.cid):return
            time.sleep(.05)
        raise AssertionError('analysis did not finish')

    def test_runs_are_recorded_newest_first(self):
        with patch.object(self.app.db,'schema'),patch('dbworkbench.analysis.build'):
            self.analyze('codex')
        with patch.object(self.app.db,'schema'),patch('dbworkbench.analysis.build',side_effect=ValueError('AI 실패')):
            self.analyze('claude')
        runs=self.app.action(self.cid,'analysis-status',{})['runs']
        self.assertEqual([(r['state'],r['provider'],r['scopes']) for r in runs],[('error','claude',['main']),('success','codex',['main'])])
        self.assertIn('AI 실패',runs[0]['error'])

    def test_schema_chat_starts_a_knowledge_conversation(self):
        seen=[]
        def propose(provider,question,context,history,engine,**kwargs):
            seen.append((question,kwargs.get('knowledge')));return {'text':'orders.status는 주문 상태 코드로 보입니다.','sql':None}
        with patch('dbworkbench.providers.propose',side_effect=propose):
            r=self.app.action(self.cid,'schema-chat',{'question':'  orders.status 값의 의미는?  ','provider':'codex'})
        self.assertEqual(seen,[('orders.status 값의 의미는?',True)],'knowledge mode, trimmed question')
        messages=self.app.detail(self.cid)['messages'];root=next(m for m in messages if m['requestId']==r['requestId'])
        self.assertEqual((root['kind'],root['conversationId']),('schema_chat',r['requestId']))
        self.assertEqual(r['message']['conversationId'],r['requestId']);self.assertNotIn('result',r,'no data query runs')
        for bad in ('',' '*3,'x'*10001,None):
            with self.assertRaises(ValueError):self.app.action(self.cid,'schema-chat',{'question':bad})

    def test_schema_document_combines_analysis_and_approved_memory(self):
        docs=[{'scope':'main','title':'orders','body':'### orders\n주문'},{'scope':'main','title':'customers','body':'### customers\n고객'}]
        memories=[{'title':'금액 단위','body':'amount는 원 단위'}]
        with patch.object(self.app.analysis,'documents',return_value=docs),patch.object(self.app.memory,'active',return_value=memories):
            r=self.app.action(self.cid,'schema-document',{})
        self.assertEqual(r['filename'],'개발_DB-schema.md')
        md=r['markdown'];self.assertTrue(md.startswith('# 개발 DB 스키마 정리 문서'))
        self.assertLess(md.index('### customers'),md.index('### orders'));self.assertIn('## 확인한 업무 지식 (DB 기억)\n\n### 금액 단위\n\namount는 원 단위',md)
        with patch.object(self.app.analysis,'documents',return_value=[]),patch.object(self.app.memory,'active',return_value=[]):
            self.assertIn('아직 분석 문서나 승인한 기억이 없습니다',self.app.action(self.cid,'schema-document',{})['markdown'])

if __name__=='__main__':unittest.main()
