import tempfile,unittest
from pathlib import Path
from dbworkbench.database import PendingChanges, fingerprint
class PendingTests(unittest.TestCase):
 def test_one_use_and_binding(self):
  p=PendingChanges(); token=p.add('a','v1',{'sql':'x'})
  with self.assertRaises(ValueError):p.take(token,'b','v1')
  token=p.add('a','v1',{'sql':'x'})
  self.assertEqual(p.take(token,'a','v1')['sql'],'x')
  with self.assertRaises(ValueError):p.take(token,'a','v1')
 def test_expiry_and_reconfiguration(self):
  p=PendingChanges(ttl=-1); t=p.add('a','v1',{})
  with self.assertRaises(ValueError):p.take(t,'a','v1')
  p=PendingChanges(); t=p.add('a','v1',{})
  with self.assertRaises(ValueError):p.take(t,'a','v2')
 def test_snapshot_order_independent_but_values_matter(self):
  self.assertEqual(fingerprint([(1,'x'),(2,'y')]),fingerprint([(2,'y'),(1,'x')]))
  self.assertNotEqual(fingerprint([(1,'x')]),fingerprint([(1,'changed')]))

class QualifyTests(unittest.TestCase):
 def test_unqualified_unknown_and_system_table_rejected(self):
  from dbworkbench.database import qualify_read
  from dbworkbench.sql_policy import analyze
  from unittest.mock import patch
  c={'engine':'postgres','allowedSchemas':['public'],'database':'test'}
  with patch('dbworkbench.database.records',return_value=[]):
   with self.assertRaises(ValueError):qualify_read(None,c,analyze('SELECT * FROM pg_class','postgres'))
 def test_known_table_explicitly_qualified_and_cte_kept(self):
  from dbworkbench.database import qualify_read
  from dbworkbench.sql_policy import analyze
  from unittest.mock import patch
  c={'engine':'postgres','allowedSchemas':['public'],'database':'test'}
  with patch('dbworkbench.database.records',return_value=[{'table_schema':'public','table_name':'items'}]):
   sql=qualify_read(None,c,analyze('WITH x AS (SELECT * FROM items) SELECT * FROM x','postgres'))
   self.assertIn('"public".items',sql);self.assertIn('FROM x',sql)
 def test_tls_refuses_non_ssl_before_auth(self):
  from dbworkbench.database import VerifiedTLSConnection
  from unittest.mock import patch
  conn=object.__new__(VerifiedTLSConnection);conn.server_capabilities=0
  with patch('pymysql.connections.Connection._request_authentication') as auth:
   with self.assertRaises(ValueError):conn._request_authentication()
   auth.assert_not_called()

class WriteTargetTests(unittest.TestCase):
 def test_unqualified_write_cannot_resolve_system_schema(self):
  from dbworkbench.store import Store
  from dbworkbench.database import Database
  with tempfile.TemporaryDirectory() as temp:
   store=Store(temp);c=store.save_connection({'host':'localhost','engine':'postgres','database':'test'})
   p=Database(store).policy(c['id'],'UPDATE pg_class SET relname=\'x\' WHERE oid=1')
   self.assertEqual(p['schema'],'public')
   self.assertIn('"public".pg_class',p['sql'])

class CTEScopeTests(unittest.TestCase):
 def test_nested_cte_name_does_not_exempt_outer_system_table(self):
  from dbworkbench.database import qualify_read
  from dbworkbench.sql_policy import analyze
  from unittest.mock import patch
  c={'engine':'postgres','allowedSchemas':['public'],'database':'test'}
  p=analyze('SELECT * FROM pg_class JOIN (WITH pg_class AS (SELECT 1 AS x) SELECT * FROM pg_class) q ON TRUE','postgres')
  with patch('dbworkbench.database.records',return_value=[]):
   with self.assertRaises(ValueError):qualify_read(None,c,p)
