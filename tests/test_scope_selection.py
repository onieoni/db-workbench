import tempfile
import unittest
from unittest.mock import patch, MagicMock
from dbworkbench.server import App


class ScopeSelectionTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.app = App(self.tmp.name)

    def blank(self):
        return self.app.store.save_connection(dict(host='localhost', database='', allowedSchemas=[]))

    def test_unselected_connection_saves_but_cannot_query_or_call_ai(self):
        c = self.blank()
        self.assertEqual(self.app.detail(c['id'])['connection']['allowedSchemas'], [])
        with patch('dbworkbench.database.session') as session, patch('dbworkbench.providers.propose') as propose:
            for sql in ('SELECT 1', 'SELECT * FROM secret.products', 'DELETE FROM secret.products WHERE id=1'):
                with self.subTest(sql=sql), self.assertRaisesRegex(ValueError, '선택'):
                    self.app.action(c['id'], 'execute', {'input':sql})
            with self.assertRaisesRegex(ValueError, '선택'):
                self.app.action(c['id'], 'chat', {'question':'제품 보여줘'})
            self.assertEqual(self.app.db.schema(c['id'])['tables'], [])
            session.assert_not_called()
            propose.assert_not_called()

    def test_discovery_does_not_grant_scope_or_change_revision(self):
        cases = [('mariadb', ['mysql','sys','performance_schema','information_schema','shop','billing']),
                 ('postgres', ['pg_catalog','pg_toast','pg_temp_3','information_schema','shop','billing'])]
        for engine, names in cases:
            with self.subTest(engine=engine):
                c = self.app.store.save_connection(dict(host='localhost', engine=engine, database='' if engine=='mariadb' else 'db'))
                with patch('dbworkbench.database.session') as session, patch('dbworkbench.database.records', return_value=[{'name':n} for n in names]):
                    catalog = self.app.action(c['id'], 'discover-scopes', {})
                self.assertEqual(catalog['schemas'], ['billing','shop'])
                self.assertEqual(self.app.detail(c['id'])['catalog'], catalog)
                self.assertEqual(self.app.store.connection(c['id']), c)
                self.assertTrue(session.call_args.kwargs.get('readonly', True))

    def test_select_scopes_uses_catalog_and_invalidates_old_context_and_tokens(self):
        c = self.blank(); cid = c['id']
        self.app.store.write(cid, 'catalog', {'schemas':['shop','billing']})
        self.app.store.write(cid, 'schema', {'tables':[{'name':'old'}]})
        self.app.store.write(cid, 'messages', [{'text':'old'}])
        self.app.store.save_note(cid, '規則', 'keep')
        token = self.app.db.pending.add(cid, c['revision'], {})
        chosen = self.app.action(cid, 'select-scopes', {'schemas':['shop']})
        self.assertEqual(chosen['allowedSchemas'], ['shop'])
        self.assertNotEqual(chosen['revision'], c['revision'])
        self.assertEqual(self.app.detail(cid)['schema'], {})
        self.assertEqual(self.app.detail(cid)['messages'], [])
        self.assertEqual(self.app.detail(cid)['notes'][0]['body'], 'keep')
        self.assertEqual(self.app.detail(cid)['catalog']['schemas'], ['shop','billing'])
        with self.assertRaises(ValueError):
            self.app.db.pending.take(token, cid, chosen['revision'])
        self.assertEqual(self.app.db.policy(cid, 'SELECT * FROM shop.products')['kind'], 'read')
        with self.assertRaises(ValueError):
            self.app.db.policy(cid, 'SELECT * FROM billing.products')
        for schemas in (['secret'], ['shop','shop'], 'shop', None):
            with self.subTest(schemas=schemas), self.assertRaises(ValueError):
                self.app.action(cid, 'select-scopes', {'schemas':schemas})
        self.assertEqual(self.app.action(cid, 'select-scopes', {'schemas':[]})['allowedSchemas'], [])

    def test_endpoint_change_discards_discovered_catalog(self):
        c = self.blank()
        self.app.store.write(c['id'], 'catalog', {'schemas':['old']})
        self.app.store.save_connection(dict(id=c['id'],host='new-server'))
        self.assertEqual(self.app.detail(c['id'])['catalog'], {})

    def test_default_database_stays_in_selected_scope(self):
        c = self.app.store.save_connection(dict(host='localhost', database='shop'))
        self.app.store.write(c['id'], 'catalog', {'schemas':['shop','billing']})
        with self.assertRaises(ValueError):
            self.app.action(c['id'], 'select-scopes', {'schemas':['billing']})

    def test_empty_schema_does_not_reuse_old_snapshot(self):
        c = self.blank()
        self.app.store.write(c['id'], 'schema', {'tables':[{'schema':'secret','name':'old'}]})
        with patch('dbworkbench.database.session') as session:
            self.assertEqual(self.app.db.schema(c['id'])['tables'], [])
            session.assert_not_called()
        self.assertEqual(self.app.detail(c['id'])['schema']['tables'], [])

    def test_discovered_names_with_spaces_and_hyphens_are_quoted_safely(self):
        c = self.blank(); cid = c['id']
        names = ['tenant-db', 'sales 2026']
        self.app.store.write(cid, 'catalog', {'schemas':names})
        self.app.action(cid, 'select-scopes', {'schemas':names})
        for name in names:
            self.assertEqual(self.app.db.policy(cid, 'SELECT * FROM `'+name+'`.products')['kind'], 'read')
        for names in ([''], ['bad\x00name'], ['bad\nname']):
            with self.subTest(names=names), self.assertRaises(ValueError):
                self.app.store.save_connection(dict(id=cid,allowedSchemas=names))

    def test_schema_metadata_only_collects_base_tables_in_selected_scopes(self):
        c = self.app.store.save_connection(dict(host='localhost',database='shop'))
        with patch('dbworkbench.database.session'), patch('dbworkbench.database.records',return_value=[]) as records:
            self.assertEqual(self.app.db.schema(c['id'])['tables'], [])
        sql = records.call_args_list[0].args[1]
        self.assertIn("tbl.table_type='BASE TABLE'", sql)
        self.assertEqual(records.call_args_list[0].args[2], ['shop'])
