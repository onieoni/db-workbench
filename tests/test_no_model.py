"""With no AI connected the app runs SQL only and explains why natural-language features are unavailable."""
import contextlib
import sqlite3
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from dbworkbench import providers
from dbworkbench.server import App
from test_transactions import Connection

class NoModelTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup)
        path=Path(self.temp.name)/'data.db'
        with sqlite3.connect(path) as c:c.execute('CREATE TABLE n (id INTEGER PRIMARY KEY)');c.execute('INSERT INTO n VALUES (1)')
        self.app=App(Path(self.temp.name)/'state')
        self.cid=self.app.store.save_connection(dict(host='localhost',engine='mariadb',database='main'))['id']
        self.app.store.write(self.cid,'schema',{'tables':[{'schema':'main','name':'n','primaryKey':['id'],'columns':[{'name':'id','type':'integer'}]}]})
        @contextlib.contextmanager
        def session(config,password,readonly=True):
            conn=Connection(path)
            try:yield conn
            finally:conn.raw.close()
        for p in (patch('dbworkbench.database.session',session),patch('dbworkbench.providers.available',return_value={'codex':False,'claude':False})):
            p.start();self.addCleanup(p.stop)

    def test_sql_runs_and_ai_features_explain_no_model(self):
        self.assertEqual(self.app.action(self.cid,'execute',{'input':'SELECT id FROM main.n','inputType':'auto'})['result']['rows'],[[1]])
        for provider in ('codex',''):
            with self.subTest(provider=provider),self.assertRaises(ValueError) as error:
                self.app.action(self.cid,'execute',{'input':'아이디 목록 보여줘','inputType':'natural','provider':provider})
            self.assertEqual(str(error.exception),providers.NO_MODEL)
        with self.assertRaises(ValueError) as error:providers.structured_cli('codex','prompt',{})
        self.assertEqual(str(error.exception),providers.NO_MODEL)
        self.assertEqual([p['available'] for p in providers.catalog()],[False,False])

    def test_unavailable_choice_when_another_model_exists(self):
        with patch('dbworkbench.providers.available',return_value={'codex':True,'claude':False}):
            with self.assertRaisesRegex(ValueError,'Claude Code CLI가 설치되어 있지 않습니다'):providers.require_provider('claude')
            with self.assertRaisesRegex(ValueError,'AI 모델을 선택'):providers.require_provider('')

if __name__=='__main__':unittest.main()
