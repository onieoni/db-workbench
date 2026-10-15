"""Knowledge-tab conversations pause proposed reads for approval; real policy and SQLite, only AI is doubled."""
import contextlib
import sqlite3
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from dbworkbench.server import App
from test_transactions import Connection

LOOKUP="SELECT product_code, product_name FROM main.products WHERE product_code='A1'"

class KnowledgeLookupTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup)
        self.path=Path(self.temp.name)/'data.db'
        with sqlite3.connect(self.path) as c:
            c.execute('CREATE TABLE products (id INTEGER PRIMARY KEY, product_code TEXT, product_name TEXT)')
            c.execute("INSERT INTO products VALUES (1,'A1','Widget')")
        self.app=App(Path(self.temp.name)/'state')
        self.c=self.app.store.save_connection(dict(host='localhost',engine='mariadb',database='main'))
        self.cid=self.c['id']
        self.app.store.write(self.cid,'schema',{'tables':[{'schema':'main','name':'products','primaryKey':['id'],'columns':[{'name':'id','type':'integer'},{'name':'product_code','type':'text'},{'name':'product_name','type':'text'}]}]})
        @contextlib.contextmanager
        def session(config,password,readonly=True):
            conn=Connection(self.path);conn.raw.execute('PRAGMA query_only=ON')
            try:yield conn
            finally:conn.raw.rollback();conn.raw.close()
        p=patch('dbworkbench.database.session',session);p.start();self.addCleanup(p.stop)
        self.seen=[];self.replies=[]
        def propose(provider,question,context,history,engine,**kwargs):
            self.seen.append({'question':question,'context':context['text'],'knowledge':kwargs.get('knowledge')})
            return self.replies.pop(0)
        p=patch('dbworkbench.providers.propose',side_effect=propose);p.start();self.addCleanup(p.stop)
        self.queries=[]
        real=self.app.db.query
        p=patch.object(self.app.db,'query',side_effect=lambda cid,sql:(self.queries.append(sql),real(cid,sql))[1]);p.start();self.addCleanup(p.stop)
        self.replies.append(dict(text='상품 코드 규칙을 확인했습니다.',sql=None))
        self.root=self.app.action(self.cid,'execute',{'input':'상품 코드 규칙을 기억해줘','inputType':'natural'})['requestId']

    def ask(self,text='코드가 실제로 그런지 봐줘'):
        return self.app.action(self.cid,'knowledge-chat',{'contextRequestId':self.root,'question':text})
    def lookup_reply(self):self.replies.append(dict(text='A1 코드를 확인합니다.',sql=LOOKUP,lookup=True))

    def test_lookup_waits_for_approval_then_runs_and_continues(self):
        self.lookup_reply()
        paused=self.ask()
        self.assertEqual(paused['message']['kind'],'lookup-request');self.assertTrue(paused['message']['text'].startswith('제가 한번 찾아보겠습니다'))
        self.assertEqual(paused['message']['lookupSql'],LOOKUP);self.assertTrue(paused['message']['canAlways'])
        self.assertEqual(self.queries,[],'nothing runs before approval');self.assertTrue(self.seen[-1]['knowledge'])
        self.replies.append(dict(text='A1은 Widget입니다.',sql=None))
        done=self.app.action(self.cid,'knowledge-lookup',{'requestId':paused['message']['requestId'],'decision':'once'})
        self.assertEqual(len(self.queries),1);self.assertEqual(done['lookupResult']['rows'],[['A1','Widget']])
        self.assertIn('INTERMEDIATE LOOKUP EVIDENCE',self.seen[-1]['context']);self.assertEqual(done['message']['text'],'A1은 Widget입니다.')
        self.assertFalse(self.app.detail(self.cid)['knowledgeLookup']['always'])
        with self.assertRaisesRegex(ValueError,'만료'):self.app.action(self.cid,'knowledge-lookup',{'requestId':paused['message']['requestId'],'decision':'once'})

    def test_deny_never_runs(self):
        self.lookup_reply();paused=self.ask()
        denied=self.app.action(self.cid,'knowledge-lookup',{'requestId':paused['message']['requestId'],'decision':'deny'})
        self.assertIn('조회하지 않았습니다',denied['message']['text']);self.assertEqual(self.queries,[])

    def test_always_auto_runs_up_to_three_then_asks_again(self):
        self.lookup_reply();paused=self.ask()
        self.replies.append(dict(text='확인했습니다.',sql=None))
        self.app.action(self.cid,'knowledge-lookup',{'requestId':paused['message']['requestId'],'decision':'always'})
        self.assertTrue(self.app.detail(self.cid)['knowledgeLookup']['always'])
        for _ in range(2):
            self.lookup_reply();self.replies.append(dict(text='자동 확인 완료',sql=None))
            self.assertEqual(self.ask()['message']['text'],'자동 확인 완료')
        self.assertEqual(len(self.queries),3)
        self.lookup_reply()
        self.assertEqual(self.ask()['message']['kind'],'lookup-request','fourth read in one conversation asks again')
        self.assertEqual(len(self.queries),3)

    def test_always_is_dropped_when_connection_identity_changes_and_blocked_for_production(self):
        self.app.action(self.cid,'knowledge-lookup-permission',{'always':True})
        self.app.store.save_connection({**self.app.store.connection(self.cid),'host':'other-host'})
        self.assertFalse(self.app.detail(self.cid)['knowledgeLookup']['always'])
        self.app.store.save_connection({**self.app.store.connection(self.cid),'environment':'production'})
        self.assertFalse(self.app.detail(self.cid)['knowledgeLookup']['canAlways'])
        with self.assertRaisesRegex(ValueError,'운영'):self.app.action(self.cid,'knowledge-lookup-permission',{'always':True})
        # The host change cleared old conversations; start a new one.
        self.replies.append(dict(text='새 대화',sql=None));self.root=self.app.action(self.cid,'execute',{'input':'다시 시작','inputType':'natural'})['requestId']
        self.lookup_reply();paused=self.ask();self.assertFalse(paused['message']['canAlways'])
        with self.assertRaisesRegex(ValueError,'운영'):self.app.action(self.cid,'knowledge-lookup',{'requestId':paused['message']['requestId'],'decision':'always'})
        self.assertEqual(self.queries,[])

    def test_final_sql_and_writes_are_never_executed_in_knowledge_mode(self):
        self.app.action(self.cid,'knowledge-lookup-permission',{'always':True})
        for sql in ['SELECT * FROM main.products',"UPDATE main.products SET product_name='x' WHERE id=1"]:
            self.replies.append(dict(text='이렇게 조회하면 됩니다.',sql=sql))
            response=self.ask()
            self.assertNotIn('result',response);self.assertIsNone(response['message']['sql']);self.assertIn('데이터 조회 탭',response['message']['text'])
        self.assertEqual(self.queries,[])

    def test_disallowed_lookup_is_rejected_by_existing_policy(self):
        self.replies.append(dict(text='전체를 볼게요',sql='SELECT * FROM main.products',lookup=True))
        paused=self.ask()
        with self.assertRaisesRegex(ValueError,'식별 컬럼'):self.app.action(self.cid,'knowledge-lookup',{'requestId':paused['message']['requestId'],'decision':'once'})
        self.assertEqual(self.queries,[])

if __name__=='__main__':unittest.main()
