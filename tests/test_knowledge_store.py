import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from types import SimpleNamespace
from dbworkbench.store import Store
from dbworkbench.knowledge import Knowledge, redact
from dbworkbench.providers import parse_output, propose

class BackendTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.store = Store(self.root / 'state')
    def tearDown(self):
        self.tmp.cleanup()
    def connection(self, **kw):
        return self.store.save_connection(dict(name='test', engine='postgres', host='localhost', database='db', user='me', **kw))
    def test_password_and_isolation(self):
        a = self.connection(password='secret')
        b = self.connection()
        self.assertNotIn('password', a)
        self.assertNotIn('secret', (self.root/'state'/'connections.json').read_text())
        self.assertEqual('secret', self.store.password(a['id']))
        self.store.save_note(a['id'], 'private', 'A')
        self.assertEqual([], self.store.notes(b['id']))
        self.assertEqual(0o600, (self.root/'state'/'connections.json').stat().st_mode & 0o777)
        with self.assertRaises(ValueError): self.store.read('../bad','schema',{})
    def test_sources_changes_notes_and_redaction(self):
        src = self.root/'src'; src.mkdir()
        (src/'one.md').write_text('customers table\npassword=supersecret')
        (src/'archive').mkdir(); (src/'archive'/'old.md').write_text('discard')
        (src/'escape.md').symlink_to('/etc/passwd')
        a = self.connection(sourceRoot=str(src), sourcePaths=['.'])
        knowledge = Knowledge(self.store)
        first = knowledge.index_sources(a['id'])
        self.assertEqual(['one.md'], [f['path'] for f in first['files']])
        self.store.save_note(a['id'], 'customers', 'personal insight')
        ctx = knowledge.context(a['id'], 'customers')
        self.assertNotIn('supersecret', ctx['text'])
        self.assertIn('personal insight', ctx['text'])
        (src/'one.md').write_text('customers changed')
        changed = knowledge.index_sources(a['id'])
        self.assertEqual(['one.md'], changed['changed'])
        (src/'one.md').unlink()
        second = knowledge.index_sources(a['id'])
        self.assertEqual(['one.md'], second['removed'])
        self.assertEqual(1,len(self.store.notes(a['id'])))
    def test_large_schema_retrieves_last_table_details(self):
        a=self.connection()
        tables=[{'schema':'public','name':'table_'+str(i),'columns':[{'name':'field_'+str(j),'type':'text','default':'long default '*5} for j in range(30)]} for i in range(108)]
        tables[-1]['columns'].append({'name':'special_final_column','type':'uuid'})
        self.store.write(a['id'],'schema',{'tables':tables})
        context=Knowledge(self.store).context(a['id'],'Show table_107 rows')
        self.assertIn('special_final_column',context['text'])
        self.assertIn('public.table_0',context['text'])
        self.assertIn('public.table_107',context['text'])
        self.assertLessEqual(len(context['text']),28000)
    def test_documents_rank_related_schema_details(self):
        a=self.connection()
        tables=[{'schema':'public','name':'table_'+str(i),'columns':[{'name':'special_'+str(i),'type':'text'}]} for i in range(150)]
        self.store.write(a['id'],'schema',{'tables':tables})
        self.store.write(a['id'],'source-snapshots',[{'path':'billing.md','text':'Billing uses table_149.'}])
        context=Knowledge(self.store).context(a['id'],'Billing')
        details=context['text'].split('SCHEMA DETAILS')[1]
        self.assertLess(details.index('table_149'),details.index('table_0'))
    def test_additional_exclusions(self):
        src=self.root/'sources'; src.mkdir()
        for name in ('_archive','doc-templates'):
            (src/name).mkdir(); (src/name/'skip.md').write_text('skip')
        (src/'keep.md').write_text('keep')
        a=self.connection(sourceRoot=str(src),sourcePaths=['.'])
        self.assertEqual(['keep.md'],[x['path'] for x in Knowledge(self.store).index_sources(a['id'])['files']])
    def test_validation(self):
        for kw in [{'port':0}, {'engine':'mysql'}, {'sourceRoot':str(self.root),'sourcePaths':['../x']}]:
            with self.assertRaises(ValueError): self.store.save_connection(dict(host='localhost', **kw))
    def test_provider_events(self):
        payload = {'text':'hello','sql':'SELECT 1'}
        events = '\n'.join([json.dumps({'type':'thread.started'}),json.dumps({'type':'item.completed','item':{'type':'agent_message','text':json.dumps(payload)}})])
        self.assertEqual(payload,parse_output('codex',events))
        self.assertEqual(payload,parse_output('claude',json.dumps({'structured_output':payload})))
        with self.assertRaises(ValueError): parse_output('codex','garbage')
    def test_markdown_notes_are_authoritative(self):
        a=self.connection()
        note=self.store.save_note(a['id'],'local','original')
        path=self.root/'state'/a['id']/'knowledge'/(note['id']+'.md')
        self.assertEqual('original',path.read_text())
        self.assertEqual(0o600,path.stat().st_mode & 0o777)
        path.write_text('edited externally')
        self.assertEqual('edited externally',self.store.notes(a['id'])[0]['body'])
        Knowledge(self.store).index_sources(a['id'])
        self.assertEqual('edited externally',path.read_text())
        self.store.save_note(a['id'],'new title','updated',note['id'])
        self.assertEqual('updated',path.read_text())
    def test_mariadb_default_database_is_allowed(self):
        with self.assertRaises(ValueError):
            self.store.save_connection({'engine':'mariadb','host':'localhost','database':'main','allowedSchemas':['other']})
    def test_database_change_invalidates_context_preserves_notes(self):
        a=self.connection()
        self.store.write(a['id'],'schema',{'tables':[{'name':'old'}]})
        self.store.write(a['id'],'messages',[{'text':'old database'}])
        self.store.write(a['id'],'history',[{'sql':'SELECT 1'}])
        self.store.save_note(a['id'],'logical connection note','keep')
        self.store.save_connection({'id':a['id'],'host':'newhost'})
        self.assertEqual([{'sql':'SELECT 1'}],self.store.read(a['id'],'history',None))
        self.assertEqual({},self.store.read(a['id'],'schema',None))
        self.assertEqual([],self.store.read(a['id'],'messages',None))
        self.assertEqual('keep',self.store.notes(a['id'])[0]['body'])
    def test_keychain_retrieval_cached(self):
        a=self.connection()
        configs=self.store._configs(); configs[0]['savePassword']=True
        self.store._save(self.store.root/'connections.json',configs)
        self.store._passwords.clear()
        with patch.object(self.store,'_keychain_call',return_value='from-keychain') as call:
            self.assertEqual('from-keychain',self.store.password(a['id']))
            self.assertEqual('from-keychain',self.store.password(a['id']))
            self.assertEqual(1,call.call_count)
        self.assertEqual('from-keychain',self.store._passwords[a['id']])
    def test_keychain_error_is_sanitized(self):
        with patch.object(self.store,'_keyring',side_effect=RuntimeError('secret diagnostic')):
            with self.assertRaisesRegex(ValueError,'Keychain operation failed') as raised:
                self.connection(password='hidden',savePassword=True)
            self.assertNotIn('secret diagnostic',str(raised.exception))
        self.assertEqual([],self.store.connections())
    def test_source_selection_change_invalidates_snapshot(self):
        src=self.root/'source'; src.mkdir(); (src/'a.md').write_text('old baseline')
        a=self.connection(sourceRoot=str(src),sourcePaths=['.'])
        Knowledge(self.store).index_sources(a['id'])
        self.store.save_connection({'id':a['id'],'sourcePaths':[]})
        self.assertEqual([],self.store.read(a['id'],'source-snapshots',None))
    def test_provider_size_limits(self):
        with self.assertRaises(ValueError): parse_output('codex',json.dumps({'text':'x'*40001,'sql':None}))
        with self.assertRaises(ValueError): propose('codex','x'*10001,{},[],'postgres')
    def test_long_conversation_keeps_early_and_middle_conditions(self):
        history=[{'role':'user','text':text,'rows':['PRIVATE_ROW']} for text in
                 ['수원시청 근처 당근', '유기농만'] + ['조건 확인 '+str(i) for i in range(12)]]
        with patch('dbworkbench.providers.shutil.which', return_value='/bin/codex'), patch('dbworkbench.providers.subprocess.run') as run:
            run.return_value=SimpleNamespace(returncode=0,stdout=json.dumps({'text':'ok','sql':None}))
            propose('codex','2km로 해줘',{'text':'schema'},history,'postgres')
        payload=json.loads(run.call_args.kwargs['input'].rsplit('\n',1)[1])
        self.assertEqual([m['text'] for m in payload['history']], [m['text'] for m in history])
        self.assertNotIn('PRIVATE_ROW', run.call_args.kwargs['input'])

    def test_oversized_conversation_stops_before_cli_instead_of_dropping_conditions(self):
        history=[{'role':'user','text':'조건'*10000} for _ in range(20)]
        with patch('dbworkbench.providers.shutil.which', return_value='/bin/codex'), patch('dbworkbench.providers.subprocess.run') as run:
            with self.assertRaisesRegex(ValueError, '대화가 너무 깁니다'):
                propose('codex','이 조건대로',{'text':'schema'},history,'postgres')
            run.assert_not_called()

    def test_provider_location_evidence_survives_structured_response_parsing(self):
        details=dict(place='테스트시청',latitude=37.25,longitude=127.1,coordinateEvidence='테스트시청 위도 37.25, 경도 127.1',
                     systemEvidence='stores.lat=위도, stores.lon=경도; WGS84 도 단위',radius=2,radiusUnit='km',radiusEvidence='2km')
        for provider in ('codex','claude'):
            payload=dict(text='조회',sql='SELECT 1',tables=[],location=details)
            self.assertEqual(parse_output(provider,json.dumps(payload))['location'],details)
            payload['location']=['invalid']
            with self.assertRaisesRegex(ValueError, 'Invalid location'):
                parse_output(provider,json.dumps(payload))
    def test_cli_isolation(self):
        for provider in ('codex','claude'):
            with patch('dbworkbench.providers.shutil.which', return_value='/bin/'+provider), patch('dbworkbench.providers.subprocess.run') as run:
                run.return_value = SimpleNamespace(returncode=0,stdout=json.dumps({'text':'ok','sql':None}))
                self.assertEqual('ok',propose(provider,'help',{'text':'schema'},[],'postgres')['text'])
                args, kw = run.call_args
                self.assertEqual(180,kw['timeout'])
                self.assertNotEqual(os.getcwd(),kw['cwd'])
                self.assertNotIn('shell',kw)
                self.assertIn('--ignore-user-config' if provider=='codex' else '--strict-mcp-config',args[0])
    def test_quoted_and_table_secrets(self):
        samples=[('{"password": "topsecret", "api_key": "abc123"}', ['topsecret','abc123']),
                 ('password = "top secret"', ['top secret','secret']),
                 ("token: 'multi word secret'", ['multi word secret']),
                 ('| password | very secret value |', ['very secret value']),
                 ('Authorization: Bearer abc123token', ['abc123token']),
                 ('"Authorization": "Bearer abc123token"', ['abc123token'])]
        for value,secrets in samples:
            result=redact(value)
            self.assertEqual(result,redact(result))
            for secret in secrets: self.assertNotIn(secret,result)
        prose='Password policies should be documented.\nOrdinary text stays intact.\nsecret:\nNext paragraph is prose.'
        self.assertEqual(prose,redact(prose))
    def test_redact(self):
        self.assertNotIn('abc123',redact('api_key: abc123'))

if __name__ == '__main__': unittest.main()
