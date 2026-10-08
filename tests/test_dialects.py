import unittest
from dbworkbench.dialects import profile, validate_runtime, normalize_runtime
from dbworkbench.sql_policy import analyze

class DialectTests(unittest.TestCase):
    def test_unknown_engine_rejected(self):
        with self.assertRaises(ValueError):profile('sqlite')
    def test_completion_excludes_unsupported_and_wrong_engine_functions(self):
        maria=profile('mariadb');pg=profile('postgres')
        for item in (maria,pg):
            for unsupported in ('SHOW','EXPLAIN','RETURNING','CREATE'):self.assertNotIn(unsupported,item['keywords'])
        self.assertIn('QUOTE',maria['functions']);self.assertNotIn('QUOTE',pg['functions'])
        self.assertIn('QUOTE_NULLABLE',pg['functions']);self.assertNotIn('QUOTE_NULLABLE',maria['functions'])
        for engine in ('mariadb','postgres'):
            for example in profile(engine)['examples']:self.assertEqual(analyze('SELECT '+example,engine)['kind'],'read')
    def test_runtime_semantics_must_be_known_and_supported(self):
        validate_runtime('mariadb',{'sqlMode':'STRICT_TRANS_TABLES','version':'10.11-MariaDB'})
        validate_runtime('postgres',{'standardConformingStrings':'on','version':'17.0'})
        for engine,facts in [('mariadb',{'sqlMode':'NO_BACKSLASH_ESCAPES'}),('mariadb',{'sqlMode':'ANSI_QUOTES'}),('postgres',{'standardConformingStrings':'off'}),('mariadb',{})]:
            with self.assertRaises(ValueError):validate_runtime(engine,facts)
    def test_long_mode_list_cannot_hide_incompatible_suffix(self):
        modes='REAL_AS_FLOAT,IGNORE_SPACE,IGNORE_BAD_TABLE_OPTIONS,ONLY_FULL_GROUP_BY,NO_UNSIGNED_SUBTRACTION,NO_DIR_IN_CREATE,NO_KEY_OPTIONS,NO_TABLE_OPTIONS,NO_FIELD_OPTIONS,NO_AUTO_VALUE_ON_ZERO,STRICT_TRANS_TABLES,STRICT_ALL_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,ALLOW_INVALID_DATES,ERROR_FOR_DIVISION_BY_ZERO,NO_AUTO_CREATE_USER,NO_ENGINE_SUBSTITUTION,PAD_CHAR_TO_FULL_LENGTH,EMPTY_STRING_IS_NULL'
        facts=normalize_runtime('mariadb',{'sqlMode':modes})
        with self.assertRaises(ValueError):validate_runtime('mariadb',facts)

import tempfile
from unittest.mock import patch, MagicMock
from dbworkbench.server import App
from dbworkbench.dialects import connection_profile
from dbworkbench.analysis import structure

class DialectBoundaryTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.addCleanup(self.tmp.cleanup)
        self.app=App(self.tmp.name);self.addCleanup(self.app.memory_jobs.close)
        self.c=self.app.store.save_connection(dict(host='localhost',database='main',engine='mariadb',allowWrites=True));self.cid=self.c['id']
    def test_query_and_preview_stop_before_sql_on_incompatible_session(self):
        with patch('dbworkbench.database.session'),patch('dbworkbench.database.runtime_info',return_value={'sqlMode':'ANSI_QUOTES'}),patch('dbworkbench.database.fetch') as fetch,patch.object(self.app.db,'_safe_write') as safe:
            with self.assertRaises(ValueError):self.app.db.query(self.cid,'SELECT 1')
            with self.assertRaises(ValueError):self.app.db.preview(self.cid,'INSERT INTO main.t (id) VALUES (1)')
            fetch.assert_not_called();safe.assert_not_called();self.assertEqual(self.app.db.pending.items,{})
        self.assertIsNotNone(self.app.detail(self.cid)['dialect']['blockingReason'])
    def test_confirm_rechecks_runtime_after_preview(self):
        with patch('dbworkbench.database.session') as session,patch('dbworkbench.database.runtime_info',side_effect=[{'sqlMode':''},{'sqlMode':'NO_BACKSLASH_ESCAPES'}]) as runtime,patch.object(self.app.db,'_safe_write'):
            preview=self.app.db.preview(self.cid,'INSERT INTO main.t (id) VALUES (1)')
            with self.assertRaises(ValueError):self.app.db.confirm(self.cid,preview['token'])
            self.assertEqual(runtime.call_count,2);session.return_value.__enter__.return_value.commit.assert_not_called()
            self.assertNotIn(preview['token'],self.app.db.pending.items)
    def test_old_connection_runtime_not_reused(self):
        snapshot={'engine':'mariadb','connectionRevision':self.c['revision'],'runtime':{'version':'10.11','sqlMode':''}}
        self.assertEqual(connection_profile(self.c,snapshot)['runtimeStatus'],'collected')
        changed=self.app.store.save_connection({'id':self.cid,'host':'other'})
        self.assertEqual(connection_profile(changed,snapshot)['runtimeStatus'],'unknown')
    def test_column_collation_collected_and_exposed_to_context(self):
        columns=[dict(table_schema='main',table_name='t',column_name='name',data_type='varchar',is_nullable='YES',column_default=None,character_set_name='utf8mb4',collation_name='utf8mb4_unicode_ci')]
        with patch('dbworkbench.database.session'),patch('dbworkbench.database.records',side_effect=[columns,[],[],[]]),patch('dbworkbench.database.runtime_info',return_value={'version':'10.11','sqlMode':''}):schema=self.app.db.schema(self.cid)
        self.assertEqual(structure(schema['tables'][0])['columns'][0]['collation'],'utf8mb4_unicode_ci')
        self.assertIn('utf8mb4_unicode_ci',self.app.knowledge.context(self.cid,'t')['text'])
