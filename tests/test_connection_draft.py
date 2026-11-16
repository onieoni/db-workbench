import contextlib
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch, MagicMock
from dbworkbench.server import App

class DraftConnectionTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.addCleanup(self.tmp.cleanup)
        self.app=App(self.tmp.name)
    def snapshot(self):
        return {str(p.relative_to(self.tmp.name)):p.read_bytes() for p in Path(self.tmp.name).rglob('*') if p.is_file()}
    def test_new_draft_tests_without_persisting_or_writing_keychain(self):
        before=self.snapshot();seen=[]
        def test(config,password):
            seen.append((config,password));return {'ok':True,'version':'fixture'}
        with patch.object(self.app.db,'test_config',test,create=True), patch.object(self.app.store,'_keychain_call',side_effect=AssertionError('must not write Keychain')):
            result=self.app.test_connection(dict(host='draft.example',database='demo',user='u',password='draft-secret',savePassword=True,ssh={'enabled':True,'host':'jump.example','port':22,'user':'u'}))
        self.assertTrue(result['ok']);self.assertEqual(seen[0][0]['host'],'draft.example')
        self.assertTrue(seen[0][0]['ssh']['enabled']);self.assertEqual(seen[0][1],'draft-secret')
        self.assertEqual(self.snapshot(),before);self.assertEqual(self.app.store._passwords,{})
    def test_existing_blank_password_uses_saved_secret_without_changing_revision(self):
        c=self.app.store.save_connection(dict(host='localhost',database='demo',password='saved-secret'))
        before=self.snapshot();seen=[]
        with patch.object(self.app.db,'test_config',lambda config,password:seen.append(password) or {'ok':True},create=True):
            self.app.test_connection(dict(id=c['id'],password=''))
        self.assertEqual(seen,['saved-secret']);self.assertEqual(self.snapshot(),before)
        self.assertEqual(self.app.store.connection(c['id'])['revision'],c['revision'])
    def test_changed_target_requires_explicit_password_before_reusing_credentials(self):
        c=self.app.store.save_connection(dict(host='localhost',database='demo',password='saved-secret'))
        with self.assertRaisesRegex(ValueError,'비밀번호'):
            self.app.test_connection(dict(id=c['id'],host='other.example',password=''))
    def test_changed_kubernetes_target_requires_explicit_password(self):
        k8s={'enabled':True,'context':'dev','namespace':'apps'}
        c=self.app.store.save_connection(dict(host='db-svc',database='demo',password='saved-secret',k8s=k8s))
        self.assertEqual(self.app.store.connection(c['id'])['k8s'],k8s)
        for change in ({'context':'prod'},{'namespace':'other'},{'enabled':False}):
            with self.subTest(change=change),self.assertRaisesRegex(ValueError,'비밀번호'):
                self.app.test_connection(dict(id=c['id'],k8s=dict(k8s,**change),password=''))
    def test_profile_saved_before_kubernetes_support_keeps_credentials_and_cache(self):
        import json
        c=self.app.store.save_connection(dict(host='localhost',database='demo',password='saved-secret'))
        path=Path(self.tmp.name)/'connections.json';configs=json.loads(path.read_text())
        del configs[0]['k8s'];path.write_text(json.dumps(configs))
        self.app.store.write(c['id'],'schema',{'tables':['kept']});seen=[]
        with patch.object(self.app.db,'test_config',lambda config,password:seen.append(password) or {'ok':True},create=True):
            self.app.test_connection(dict(id=c['id'],password=''))
        self.app.store.save_connection(dict(id=c['id'],name='renamed'))
        self.assertEqual(seen,['saved-secret']);self.assertEqual(self.app.store.read(c['id'],'schema'),{'tables':['kept']})
    def test_kubernetes_settings_are_validated(self):
        for extra in (dict(k8s={'enabled':True,'context':'','namespace':'apps'}),dict(k8s={'enabled':True,'context':'dev','namespace':'apps'},host='not a service'),
                      dict(k8s={'enabled':True,'context':'dev','namespace':'apps'},ssh={'enabled':True,'host':'jump','port':22,'user':'u'})):
            with self.subTest(extra=extra),self.assertRaises(ValueError):
                self.app.store.save_connection(dict(dict(host='db-svc',database='demo'),**extra))
        self.assertEqual(self.app.store.connections(),[])
    def test_test_failure_redacts_draft_and_existing_passwords(self):
        c=self.app.store.save_connection(dict(host='localhost',database='demo',password='saved-secret'))
        before=self.snapshot()
        with patch.object(self.app.db,'test_config',side_effect=ValueError('failed draft-secret saved-secret'),create=True):
            with self.assertRaises(ValueError) as error:
                self.app.test_connection(dict(id=c['id'],password='draft-secret'))
        self.assertNotIn('draft-secret',str(error.exception));self.assertNotIn('saved-secret',str(error.exception))
        self.assertEqual(self.snapshot(),before)
    def test_bad_port_is_rejected_without_persistence(self):
        with self.assertRaises(ValueError):self.app.test_connection(dict(host='localhost',database='demo',port=0))
        self.assertEqual(self.app.store.connections(),[])

    def test_mariadb_can_test_server_without_default_database_or_scope(self):
        before = self.snapshot()
        with patch.object(self.app.db, 'test_config', return_value={'ok':True}) as test:
            self.assertTrue(self.app.test_connection(dict(engine='mariadb', host='localhost', database='', allowedSchemas=[]))['ok'])
        config = test.call_args.args[0]
        self.assertEqual(config['database'], '')
        self.assertEqual(config['allowedSchemas'], [])
        self.assertEqual(self.snapshot(), before)

    def test_mariadb_save_without_default_can_defer_scope_selection(self):
        from dbworkbench.database import qualify_read
        unselected = self.app.store.save_connection(dict(host='localhost', database='', allowedSchemas=[]))
        self.assertEqual(unselected['allowedSchemas'], [])
        c = self.app.store.save_connection(dict(host='localhost', database='', allowedSchemas=['one','two']))
        for sql in ('SELECT * FROM one.products', 'UPDATE two.products SET price=1 WHERE id=2'):
            self.assertIn('products', self.app.db.policy(c['id'], sql)['sql'])
        with self.assertRaises(ValueError):
            self.app.db.policy(c['id'], 'SELECT * FROM secret.products')
        with self.assertRaisesRegex(ValueError, '기본 데이터베이스'):
            qualify_read(None, c, self.app.db.policy(c['id'], 'SELECT * FROM products'))
        for sql in ('UPDATE products SET price=1 WHERE id=2', 'DELETE FROM products WHERE id=1',
                    'INSERT INTO products (id) VALUES (1)'):
            with self.subTest(sql=sql), self.assertRaisesRegex(ValueError, '기본 데이터베이스'):
                self.app.db.policy(c['id'], sql)

    def test_mariadb_driver_omits_default_database_when_blank(self):
        from dbworkbench.database import session
        config, _, _ = self.app.store.prepare_connection(dict(host='localhost', database=''), for_test=True)
        conn = MagicMock()
        with patch('dbworkbench.database.target') as target, patch('pymysql.connect', return_value=conn) as connect:
            target.return_value.__enter__.return_value = ('localhost', 3306)
            with session(config, 'test'):
                pass
        self.assertIsNone(connect.call_args.kwargs['database'])
        conn.rollback.assert_called_once()
        conn.close.assert_called_once()

    def test_postgres_still_requires_connection_database(self):
        for for_test in (False, True):
            with self.subTest(for_test=for_test), self.assertRaisesRegex(ValueError, 'PostgreSQL'):
                self.app.store.prepare_connection(dict(engine='postgres', host='localhost', database=''), for_test=for_test)
