"""Conversation context uses real policy and SQLite transactions; only AI/vendor boundaries are doubled."""
import contextlib
import json
import sqlite3
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from dbworkbench.server import App
from test_transactions import Connection

class ConversationTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup)
        self.path=Path(self.temp.name)/'data.db'
        with sqlite3.connect(self.path) as c:
            c.execute('CREATE TABLE users (id INTEGER PRIMARY KEY, login_id TEXT)')
            c.execute("INSERT INTO users VALUES (1,'sdp')")
        self.app=App(Path(self.temp.name)/'state')
        self.c=self.app.store.save_connection(dict(host='localhost',engine='mariadb',database='main',allowWrites=True))
        self.cid=self.c['id']
        self.app.store.write(self.cid,'schema',{'tables':[{'schema':'main','name':'users','primaryKey':['id'],'columns':[{'name':'id','type':'integer'},{'name':'login_id','type':'text'}]}]})
        @contextlib.contextmanager
        def session(config,password,readonly=True):
            conn=Connection(self.path)
            if readonly:conn.raw.execute('PRAGMA query_only=ON')
            try:yield conn
            finally:conn.raw.rollback();conn.raw.close()
        p=patch('dbworkbench.database.session',session);p.start();self.addCleanup(p.stop)
        p=patch.object(self.app.db,'_safe_write',return_value=None);p.start();self.addCleanup(p.stop)

    def run_input(self,text,**extra):
        return self.app.action(self.cid,'execute',dict(input=text,**extra))

    def view(self,**extra):
        return dict(connectionId=self.cid,revision=self.c['revision'],sql='SELECT * FROM main.users',**extra)

    def test_clarification_then_followup_read_has_linked_messages_and_view_without_rows(self):
        seen=[]
        def propose(provider,question,context,history,engine,**kwargs):
            seen.append((question,context,history))
            if len(seen)==1:return dict(text='login_id가 sdp인 사용자인가요?',sql=None)
            return dict(text='대상 사용자입니다.',sql="SELECT * FROM main.users WHERE login_id='sdp'")
        with patch('dbworkbench.providers.propose',side_effect=propose):
            first=self.run_input('이 사용자를 확인하고 싶어',viewContext=self.view(rows=[['PRIVATE_ROW']]))
            second=self.run_input('yes',contextRequestId=first['requestId'],viewContext=self.view())
        self.assertNotIn('result',first)
        self.assertEqual(second['result']['rows'],[[1,'sdp']])
        self.assertIn('CURRENT VIEW',seen[0][1]['text'])
        self.assertIn('main',seen[0][1]['text'])
        self.assertNotIn('PRIVATE_ROW',json.dumps(seen))
        self.assertEqual(seen[1][2][-1]['text'],'login_id가 sdp인 사용자인가요?')
        messages=self.app.detail(self.cid)['messages']
        self.assertEqual(messages[0]['requestId'],first['requestId'])
        self.assertEqual(messages[-1]['requestId'],second['requestId'])
        self.assertEqual(messages[-1]['executionStatus'],'success')
        self.assertEqual(messages[-1]['rowCount'],1)

    def test_foreign_stale_disallowed_and_write_views_rejected_before_ai(self):
        views=[{**self.view(),'connectionId':'other'}, {**self.view(),'revision':'old'},
               {**self.view(),'sql':'SELECT * FROM secret.users'},
               {**self.view(),'sql':'DELETE FROM main.users WHERE id=1'}, {'sql':42}]
        for view in views:
            with self.subTest(view=view),patch('dbworkbench.providers.propose') as ai:
                with self.assertRaises(ValueError):self.run_input('이거 설명해줘',viewContext=view)
                ai.assert_not_called()
        self.assertEqual(self.app.detail(self.cid)['messages'],[])

    def test_connection_revision_rejected_even_for_explicit_sql(self):
        with self.assertRaisesRegex(ValueError,'연결 설정'):
            self.run_input('SELECT 1',connectionRevision='stale')
        self.assertEqual(self.app.detail(self.cid)['requests'],[])

    def test_clear_chat_is_connection_scoped_and_keeps_request_history(self):
        other=self.app.store.save_connection(dict(host='localhost',engine='mariadb',database='main'))
        with patch('dbworkbench.providers.propose',return_value=dict(text='설명입니다.',sql=None)):
            self.run_input('설명해줘')
            self.app.action(other['id'],'execute',{'input':'다른 DB 설명해줘'})
        self.app.action(self.cid,'clear-chat',{})
        self.assertEqual(self.app.detail(self.cid)['messages'],[])
        self.assertEqual(len(self.app.detail(self.cid)['requests']),1)
        self.assertEqual(len(self.app.detail(other['id'])['messages']),2)

    def test_clarification_to_delete_requires_confirm_and_reports_completed_operation(self):
        with patch('dbworkbench.providers.propose',side_effect=[dict(text='id 1 사용자인가요?',sql=None),dict(text='삭제 미리보기를 확인하세요.',sql='DELETE FROM main.users WHERE id=1')]):
            first=self.run_input('sdp 사용자 삭제해줘',viewContext=self.view())
            response=self.run_input('응 그 사용자만',contextRequestId=first['requestId'])
        self.assertIn('preview',response)
        with sqlite3.connect(self.path) as c:self.assertEqual(c.execute('SELECT count(*) FROM users').fetchone()[0],1)
        self.assertEqual(self.app.detail(self.cid)['messages'][-1]['executionStatus'],'preview')
        token=response['preview']['token']
        self.app.action(self.cid,'confirm',{'token':token})
        with sqlite3.connect(self.path) as c:self.assertEqual(c.execute('SELECT count(*) FROM users').fetchone()[0],0)
        messages=self.app.detail(self.cid)['messages']
        self.assertEqual(messages[-1]['kind'],'operation')
        self.assertEqual(messages[-1]['executionStatus'],'applied')
        self.assertNotIn(token,json.dumps(messages))
        with self.assertRaises(ValueError):self.app.action(self.cid,'confirm',{'token':token})

    def test_failed_read_records_failure_without_claiming_result(self):
        with patch('dbworkbench.providers.propose',return_value=dict(text='결과입니다.',sql='SELECT missing FROM main.users')):
            with self.assertRaises(Exception):self.run_input('사용자 보여줘')
        message=self.app.detail(self.cid)['messages'][-1]
        self.assertEqual(message['executionStatus'],'error')
        self.assertIn('executionError',message)
        self.assertNotIn('rowCount',message)

    def test_new_request_does_not_inherit_previous_domain_or_view(self):
        seen=[]
        def propose(provider,question,context,history,engine,**kwargs):
            seen.append((context,history))
            return dict(text='clinkers 도메인 설명' if len(seen)==1 else '일반 사용자 조회',sql=None)
        with patch('dbworkbench.providers.propose',side_effect=propose):
            self.run_input('clinkers 설명해줘',viewContext=self.view())
            self.run_input('우선 유저정보 조회해줘')
        self.assertEqual(seen[1][1],[])
        self.assertNotIn('clinkers',seen[1][0]['text'])
        self.assertNotIn('CURRENT VIEW',seen[1][0]['text'])
        self.assertEqual(len(self.app.detail(self.cid)['messages']),4)

    def test_continuation_selects_only_anchored_request_group(self):
        seen=[]
        def propose(provider,question,context,history,engine,**kwargs):
            seen.append(history)
            return dict(text='설명 '+question,sql=None)
        with patch('dbworkbench.providers.propose',side_effect=propose):
            first=self.run_input('clinkers 설명해줘')
            self.run_input('다른 도메인 설명해줘')
            self.run_input('그 조건 더 설명해줘',contextRequestId=first['requestId'])
        self.assertEqual([m['text'] for m in seen[-1]],['clinkers 설명해줘','설명 clinkers 설명해줘'])
        messages=self.app.detail(self.cid)['messages']
        self.assertEqual(messages[-1]['conversationId'],messages[0]['conversationId'])
        self.assertNotEqual(messages[2]['conversationId'],messages[0]['conversationId'])

    def test_invalid_continuation_rejected_before_ai(self):
        for anchor in ('missing',42,{}):
            with self.subTest(anchor=anchor),patch('dbworkbench.providers.propose') as ai:
                with self.assertRaises(ValueError):self.run_input('이어서 설명해줘',contextRequestId=anchor)
                ai.assert_not_called()

    def test_confirmation_belongs_to_its_preview_even_with_identical_sql(self):
        with patch('dbworkbench.providers.propose',return_value=dict(text='변경 미리보기',sql="UPDATE main.users SET login_id='changed' WHERE id=1")):
            first=self.run_input('첫 작업 수정해줘')
            second=self.run_input('별도 작업 수정해줘')
        self.app.action(self.cid,'confirm',{'token':first['preview']['token']})
        operation=self.app.detail(self.cid)['messages'][-1]
        self.assertEqual(operation['conversationId'],first['message']['conversationId'])
        self.assertNotEqual(operation['conversationId'],second['message']['conversationId'])
