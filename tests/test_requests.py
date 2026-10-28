import json
import tempfile
import unittest
from unittest.mock import patch
from dbworkbench.server import App

class RequestTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.app = App(self.temp.name)
        self.c = self.app.store.save_connection(dict(host='localhost', database='demo', engine='postgres'))
        self.cid = self.c['id']
        self.result = dict(columns=['id'], rows=[['ROW_NOT_FOR_HISTORY']], rowCount=1)

    def run_input(self, text, **extra):
        return self.app.action(self.cid, 'execute', dict(input=text, **extra))

    def test_sql_records_original_request_without_result_rows(self):
        with patch.object(self.app.db, 'query', return_value=self.result):
            r = self.run_input('-- comment\nWITH x AS (SELECT 1) SELECT * FROM x')
        self.assertEqual(r['inputType'], 'sql')
        entries = self.app.detail(self.cid)['requests']
        self.assertEqual(len(entries), 1)
        self.assertEqual(entries[0]['input'], '-- comment\nWITH x AS (SELECT 1) SELECT * FROM x')
        self.assertNotIn('ROW_NOT_FOR_HISTORY', json.dumps(entries))
        self.assertEqual(entries[0]['status'], 'success')

    def test_natural_language_replay_generates_again_and_is_connection_scoped(self):
        with patch('dbworkbench.providers.propose', side_effect=[dict(text='one', sql='SELECT 1'), dict(text='two', sql='SELECT 2')]), patch.object(self.app.db, 'query', return_value=self.result):
            self.run_input('최근 주문 보여줘', provider='claude')
            first = self.app.detail(self.cid)['requests'][0]
            r = self.app.action(self.cid, 'replay', {'requestId':first['id']})
        entries = self.app.detail(self.cid)['requests']
        self.assertEqual(len(entries), 2)
        self.assertEqual(entries[1]['input'], '최근 주문 보여줘')
        self.assertEqual(entries[1]['provider'], 'claude')
        self.assertIn('SELECT 2', r['sql'])
        self.assertNotEqual(entries[0]['sql'], entries[1]['sql'])
        other = self.app.store.save_connection(dict(host='localhost', database='other'))
        self.assertEqual(self.app.detail(other['id'])['requests'], [])
        with self.assertRaises(ValueError): self.app.action(other['id'], 'replay', {'requestId':first['id']})

    def test_malformed_sql_does_not_fall_back_to_ai(self):
        for text in ('SELEC * FROM orders', 'SELECT * FROM', '/* note */ SELECT * FROM', 'DROP TABLE orders'):
            with self.subTest(text=text), patch('dbworkbench.providers.propose') as propose:
                with self.assertRaises(ValueError): self.run_input(text)
                propose.assert_not_called()
        self.assertTrue(all(e['status']=='error' for e in self.app.detail(self.cid)['requests']))

    def test_ambiguous_input_needs_choice_before_execution(self):
        r = self.run_input('orders')
        self.assertTrue(r['needsInputType'])
        self.assertEqual(self.app.detail(self.cid)['requests'], [])

    def test_sql_explanation_is_natural_language(self):
        with patch('dbworkbench.providers.propose', return_value=dict(text='설명', sql=None)):
            r = self.run_input('이 SQL 설명해줘: SELECT * FROM orders', provider='codex')
        self.assertEqual(r['inputType'], 'natural')
        self.assertNotIn('result', r)

    def test_write_only_previews_and_replay_never_confirms(self):
        self.app.store.save_connection(dict(id=self.cid, allowWrites=True))
        preview = dict(token='SECRET_TOKEN', rows=[['ROW_NOT_FOR_HISTORY']], columns=['id'], rowCount=1, kind='delete')
        with patch.object(self.app.db,'preview',return_value=preview), patch.object(self.app.db,'confirm') as confirm:
            r = self.run_input('DELETE FROM orders WHERE id=1')
            first = self.app.detail(self.cid)['requests'][0]
            again = self.app.action(self.cid,'replay',dict(requestId=first['id']))
            confirm.assert_not_called()
        self.assertIn('preview', r)
        self.assertIn('preview', again)
        encoded = json.dumps(self.app.detail(self.cid)['requests'])
        self.assertNotIn('SECRET_TOKEN', encoded)
        self.assertNotIn('ROW_NOT_FOR_HISTORY', encoded)
        self.assertEqual(first['status'], 'preview')

    def test_replay_rejects_changed_connection(self):
        with patch.object(self.app.db,'query',return_value=self.result): self.run_input('SELECT 1')
        first = self.app.detail(self.cid)['requests'][0]
        self.app.store.save_connection(dict(id=self.cid, database='another'))
        with self.assertRaisesRegex(ValueError, '연결 설정'):
            self.app.action(self.cid,'replay',dict(requestId=first['id']))

    def test_table_browse_quotes_identifiers_and_requires_known_allowed_table(self):
        name = 'order"; DROP TABLE users;--'
        self.app.store.write(self.cid,'schema',dict(tables=[dict(schema='public',name=name,primaryKey=['id'],columns=[])]))
        observed = []
        def query(cid, sql):
            policy = self.app.db.policy(cid,sql)
            self.assertEqual(policy['kind'],'read')
            observed.append(policy['tree'])
            return self.result
        with patch.object(self.app.db,'query',side_effect=query):
            r = self.app.action(self.cid,'browse',dict(schema='public',table=name))
        from sqlglot import exp
        self.assertEqual(next(observed[0].find_all(exp.Table)).name, name)
        # No fixed LIMIT: the read policy caps the first page and the result pager continues from there.
        self.assertEqual(observed[0].args['limit'].expression.this, '501')
        self.assertEqual(r['result'],self.result)
        with self.assertRaises(ValueError): self.app.action(self.cid,'browse',dict(schema='private',table=name))
        with self.assertRaises(ValueError): self.app.action(self.cid,'browse',dict(schema='public',table='missing'))

    def test_failed_read_keeps_request_sql_and_no_rows(self):
        with patch('dbworkbench.providers.propose', return_value=dict(text='조회',sql='SELECT 1')), patch.object(self.app.db,'query',side_effect=ValueError('read failed')):
            with self.assertRaises(ValueError): self.run_input('데이터 보여줘',provider='codex')
        entry=self.app.detail(self.cid)['requests'][0]
        self.assertEqual(entry['status'],'error')
        self.assertIn('SELECT 1',entry['sql'])
        self.assertEqual(entry['input'],'데이터 보여줘')

    def test_rejected_ai_sql_is_kept_redacted_without_execution(self):
        sql = "SELECT unknown_function(), 'password=do-not-store'"
        with patch('dbworkbench.providers.propose', return_value=dict(text='조회', sql=sql)), patch.object(self.app.db, 'query') as query:
            with self.assertRaisesRegex(ValueError, 'UNKNOWN_FUNCTION'):
                self.run_input('가격 조회해줘')
            query.assert_not_called()
        detail = self.app.detail(self.cid)
        self.assertIn('unknown_function()', detail['requests'][-1]['sql'])
        self.assertEqual(detail['messages'][-1]['sql'], detail['requests'][-1]['sql'])
        self.assertNotIn('do-not-store', json.dumps(detail))
        self.assertEqual(detail['requests'][-1]['status'], 'error')

    def test_followup_replay_preserves_original_context_not_later_changes(self):
        view = dict(connectionId=self.cid, revision=self.c['revision'], sql='SELECT 1', rows=['PRIVATE_ROW'])
        with patch('dbworkbench.providers.propose', return_value=dict(text='몇 km인가요?', sql=None)):
            first = self.run_input('수원시청 근처 당근 가격')
        with patch('dbworkbench.providers.propose', return_value=dict(text='설명', sql=None)):
            second = self.run_input('2km로 해줘', contextRequestId=first['requestId'], viewContext=view)
            self.run_input('이제 부산 양파로 바꿔줘', contextRequestId=second['requestId'])
        with patch('dbworkbench.providers.propose', return_value=dict(text='설명', sql=None)) as ai:
            replay = self.app.action(self.cid, 'replay', dict(requestId=second['requestId']))
        history = ai.call_args.args[3]
        self.assertEqual([m['text'] for m in history], ['수원시청 근처 당근 가격', '몇 km인가요?'])
        self.assertIn('CURRENT VIEW', ai.call_args.args[2]['text'])
        self.assertNotIn('PRIVATE_ROW', json.dumps(self.app.detail(self.cid)))
        with patch('dbworkbench.providers.propose', return_value=dict(text='설명', sql=None)) as ai:
            self.app.action(self.cid, 'replay', dict(requestId=replay['requestId']))
        self.assertEqual([m['text'] for m in ai.call_args.args[3]], ['수원시청 근처 당근 가격', '몇 km인가요?'])

    def test_followup_after_replay_does_not_reintroduce_later_original_conditions(self):
        with patch('dbworkbench.providers.propose', return_value=dict(text='확인', sql=None)):
            first = self.run_input('수원시청 당근')
            second = self.run_input('가격순으로', contextRequestId=first['requestId'])
            self.run_input('부산 양파로 변경', contextRequestId=second['requestId'])
            replay = self.app.action(self.cid, 'replay', dict(requestId=second['requestId']))
        with patch('dbworkbench.providers.propose', return_value=dict(text='확인', sql=None)) as ai:
            self.run_input('오름차순으로', contextRequestId=replay['requestId'])
        texts = [m['text'] for m in ai.call_args.args[3]]
        self.assertIn('수원시청 당근', texts)
        self.assertIn('가격순으로', texts)
        self.assertNotIn('부산 양파로 변경', texts)

    def test_replay_with_missing_conversation_fails_before_ai(self):
        with patch('dbworkbench.providers.propose', return_value=dict(text='몇 km인가요?', sql=None)):
            first = self.run_input('근처 당근 가격')
            second = self.run_input('2km로 해줘', contextRequestId=first['requestId'])
        self.app.action(self.cid, 'clear-chat', {})
        with patch('dbworkbench.providers.propose') as ai, self.assertRaisesRegex(ValueError, '대화'):
            self.app.action(self.cid, 'replay', dict(requestId=second['requestId']))
        ai.assert_not_called()

    def test_pruned_initial_request_does_not_silently_lose_conditions(self):
        with patch('dbworkbench.providers.propose', return_value=dict(text='확인', sql=None)):
            first = self.run_input('수원시청 근처 당근')
            second = self.run_input('2km로 해줘', contextRequestId=first['requestId'])
        messages = self.app.store.read(self.cid, 'messages', [])
        self.app.store.write(self.cid, 'messages', messages[2:])
        with patch('dbworkbench.providers.propose') as ai, self.assertRaisesRegex(ValueError, '대화'):
            self.run_input('가격순으로', contextRequestId=second['requestId'])
        ai.assert_not_called()

    def test_mariadb_table_browse_and_readonly_write_rejection(self):
        c=self.app.store.save_connection(dict(host='localhost',engine='mariadb',database='demo'))
        self.app.store.write(c['id'],'schema',dict(tables=[dict(schema='demo',name='odd`name',primaryKey=[],columns=[])]))
        seen=[]
        def query(cid,sql):
            from sqlglot import exp
            p=self.app.db.policy(cid,sql)
            seen.append(next(p['tree'].find_all(exp.Table)).name)
            return self.result
        with patch.object(self.app.db,'query',side_effect=query):
            self.app.action(c['id'],'browse',dict(schema='demo',table='odd`name'))
        self.assertEqual(seen,['odd`name'])
        with self.assertRaises(ValueError):
            self.app.action(c['id'],'execute',dict(input='DELETE FROM demo.orders WHERE id=1'))
        self.assertEqual(self.app.detail(c['id'])['requests'][-1]['status'],'error')

    def test_dialect_comments_and_ambiguous_typos_do_not_route_to_ai(self):
        from dbworkbench.requests import classify
        cases=[('# 한글 메모\nSELECT 1','mariadb','sql'),
               ('# count things\nSELECT 1','mariadb','sql'),
               ('SELXT id FRM orders','postgres','ambiguous'),
               ('show me recent orders','postgres','natural'),
               ('explain how orders are counted','postgres','natural'),
               ('(운영) 최근 주문 보여줘','postgres','natural'),
               ('(SELECT 1)','postgres','sql'),
               ("SELECT '설명해줘'",'postgres','sql')]
        for text,engine,expected in cases:
            with self.subTest(text=text): self.assertEqual(classify(text,engine),expected)

    def test_formatted_sql_keeps_execution_statement_and_literals_unchanged(self):
        import sqlglot
        for engine, dialect in (('mariadb','mysql'), ('postgres','postgres')):
            with self.subTest(engine=engine):
                c = self.app.store.save_connection(dict(host='localhost',engine=engine,database='demo',allowedSchemas=['demo']))
                sql = "SELECT p.id, p.name, r.price FROM demo.products p LEFT JOIN demo.prices r ON p.id=r.product_id WHERE p.name LIKE '%FROM, WHERE%' OR r.price>10 ORDER BY p.id, r.price"
                with patch('dbworkbench.providers.propose',return_value=dict(text='조회',sql=sql)), patch.object(self.app.db,'query',return_value=self.result) as query:
                    response = self.app.action(c['id'], 'execute', dict(input='상품 가격 알려줘'))
                self.assertIn('\n', response['formattedSql'])
                self.assertIn('\n  ', response['formattedSql'])
                self.assertIn("'%FROM, WHERE%'", response['formattedSql'])
                self.assertIn('LEFT JOIN', response['formattedSql'])
                self.assertEqual(sqlglot.parse_one(response['formattedSql'],read=dialect),sqlglot.parse_one(response['sql'],read=dialect))
                self.assertEqual(query.call_args.args[1], response['sql'])
                self.assertNotIn('\n', response['sql'])
                self.assertEqual(self.app.detail(c['id'])['requests'][-1]['formattedSql'], response['formattedSql'])
