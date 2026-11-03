"""Real SQLite transactions exercise app preview/apply flow; vendor metadata is a boundary double."""
import contextlib
import sqlite3
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from dbworkbench.store import Store
from dbworkbench.database import Database

class Cursor:
 def __init__(self,raw):self.raw=raw
 def __enter__(self):return self
 def __exit__(self,*_):self.raw.close()
 def execute(self,sql,params=None):
  # Explicit vendor metadata boundary double for the offline SQLite fixture.
  if sql.startswith('/* dbworkbench runtime */'):
   sql=("SELECT VERSION() AS version, '' AS sqlMode, 'utf8mb4' AS characterSet, 'utf8mb4_general_ci' AS collation, '0' AS lowerCaseTableNames" if '@@SESSION' in sql else "SELECT VERSION() AS version, 'on' AS standardConformingStrings, 'UTF8' AS characterSet, 'C' AS collation")
  return self.raw.execute(sql.removesuffix(' FOR UPDATE'),params or ())
 @property
 def description(self):return self.raw.description
 @property
 def rowcount(self):return self.raw.rowcount
 def fetchmany(self,n):return self.raw.fetchmany(n)
class Connection:
 def __init__(self,path):
  self.raw=sqlite3.connect(path);self.raw.create_function('VERSION',0,lambda:'fixture')
 def cursor(self):return Cursor(self.raw.cursor())
 def commit(self):self.raw.commit()
 def rollback(self):self.raw.rollback()

class Transactions(unittest.TestCase):
 def setUp(self):
  self.tmp=tempfile.TemporaryDirectory();self.file=Path(self.tmp.name)/'test.db'
  with sqlite3.connect(self.file) as c:
   c.execute('CREATE TABLE items (id INTEGER PRIMARY KEY, status TEXT NOT NULL)')
   c.execute("INSERT INTO items VALUES (1,'old')")
  self.store=Store(Path(self.tmp.name)/'state');self.c=self.store.save_connection({'host':'localhost','engine':'mariadb','database':'main','allowWrites':True})
  self.db=Database(self.store)
  self.timestamp='preview time';self.timestamp_calls=[]
  def current_time(*args):self.timestamp_calls.append(args);return self.timestamp
  @contextlib.contextmanager
  def session(*args,**kwargs):
   conn=Connection(self.file)
   conn.raw.create_function('NOW',-1,current_time)  # Offline function double, not vendor timestamp semantics.
   try:yield conn
   finally:conn.raw.rollback();conn.raw.close()
  self.p1=patch('dbworkbench.database.session',session);self.p1.start()
  self.p2=patch.object(self.db,'_safe_write',return_value=None);self.p2.start()
 def tearDown(self):self.p1.stop();self.p2.stop();self.tmp.cleanup()
 def value(self):
  with sqlite3.connect(self.file) as c:return c.execute('SELECT status FROM items WHERE id=1').fetchone()[0]
 def test_preview_does_not_write_confirm_does_and_replay_fails(self):
  p=self.db.preview(self.c['id'],"UPDATE items SET status='new' WHERE id=1")
  self.assertEqual(self.value(),'old');self.assertEqual(p['rows'],[[1,'old']])
  self.assertEqual(self.db.confirm(self.c['id'],p['token']),{'affectedRows':1})
  self.assertEqual(self.value(),'new')
  with self.assertRaises(ValueError):self.db.confirm(self.c['id'],p['token'])
 def test_changed_target_blocks_apply(self):
  p=self.db.preview(self.c['id'],"UPDATE items SET status='new' WHERE id=1")
  with sqlite3.connect(self.file) as c:c.execute("UPDATE items SET status='other' WHERE id=1")
  with self.assertRaises(ValueError):self.db.confirm(self.c['id'],p['token'])
  self.assertEqual(self.value(),'other')
 def test_timestamp_is_evaluated_only_at_apply_and_replay_is_blocked(self):
  p=self.db.preview(self.c['id'],"UPDATE items SET status=NOW(3) WHERE id=1 AND status='old'")
  self.assertIn('NOW(3)',p['sql']);self.assertEqual(self.timestamp_calls,[]);self.assertEqual(self.value(),'old')
  self.timestamp='apply time'
  self.db.confirm(self.c['id'],p['token'])
  self.assertEqual(self.value(),'apply time');self.assertEqual(self.timestamp_calls,[(3,)])
  with self.assertRaises(ValueError):self.db.confirm(self.c['id'],p['token'])
  self.assertEqual(self.timestamp_calls,[(3,)])
  p=self.db.preview(self.c['id'],'UPDATE items SET status=NOW(3) WHERE id=1')
  with sqlite3.connect(self.file) as c:c.execute("UPDATE items SET status='external' WHERE id=1")
  with self.assertRaisesRegex(ValueError,'미리보기 이후'):self.db.confirm(self.c['id'],p['token'])
  self.assertEqual(self.value(),'external');self.assertEqual(self.timestamp_calls,[(3,)])
 def test_insert_only_at_confirm_and_constraint_error_rolls_back(self):
  p=self.db.preview(self.c['id'],"INSERT INTO items (id,status) VALUES (2,'a'),(1,'duplicate')")
  with self.assertRaises(sqlite3.IntegrityError):self.db.confirm(self.c['id'],p['token'])
  with sqlite3.connect(self.file) as c:self.assertEqual(c.execute('SELECT count(*) FROM items').fetchone()[0],1)
 def test_more_than_100_rows_refused_without_changes(self):
  with sqlite3.connect(self.file) as c:c.executemany("INSERT INTO items VALUES (?,'old')",[(n,) for n in range(2,103)])
  with self.assertRaises(ValueError):self.db.preview(self.c['id'],"DELETE FROM items WHERE id>0")
  with sqlite3.connect(self.file) as c:self.assertEqual(c.execute('SELECT count(*) FROM items').fetchone()[0],102)
