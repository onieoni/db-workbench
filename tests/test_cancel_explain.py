"""Cancelling a running read (MariaDB KILL QUERY / PostgreSQL cancel) and plain EXPLAIN; real policy and SQLite."""
import contextlib
import json
import sqlite3
import tempfile
import threading
import time
import unittest
import urllib.request
from pathlib import Path
from unittest.mock import patch
from dbworkbench.server import App, make_server
from test_transactions import Connection, Cursor

SLOW = 'SELECT COUNT(*) FROM main.n a, main.n b, main.n c, main.n d'
KILLED = []


class KillCursor(Cursor):
    def execute(self, sql, params=None):
        if sql.startswith('KILL QUERY'):
            KILLED.append(params[0]); LIVE[params[0]].interrupt(); return None
        return super().execute(sql, params)


LIVE = {}


class FixtureConnection(Connection):
    """SQLite double exposing both vendor cancel hooks: thread_id for KILL QUERY and cancel() for PostgreSQL."""
    ids = iter(range(100, 10**6))

    def __init__(self, path):
        super().__init__(path); self.id = next(self.ids); LIVE[self.id] = self.raw; self.statements = []
    def thread_id(self): return self.id
    def cancel(self): self.raw.interrupt()
    def cursor(self):
        cursor = KillCursor(self.raw.cursor()); execute = cursor.execute
        def record(sql, params=None):
            self.statements.append(sql); return execute(sql, params)
        cursor.execute = record
        return cursor


class CancelExplainTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(); self.addCleanup(self.temp.cleanup)
        self.path = Path(self.temp.name) / 'data.db'
        with sqlite3.connect(self.path) as c:
            c.execute('CREATE TABLE n (id INTEGER PRIMARY KEY)'); c.executemany('INSERT INTO n VALUES (?)', [(i,) for i in range(1, 1001)])
        self.state = Path(self.temp.name) / 'state'
        self.app = App(self.state); self.connections = []
        @contextlib.contextmanager
        def session(config, password, readonly=True, consistent=False, timeout=15):
            conn = FixtureConnection(self.path); conn.raw.execute('PRAGMA query_only=ON'); self.connections.append(conn)
            try: yield conn
            finally: conn.raw.rollback(); conn.raw.close()
        p = patch('dbworkbench.database.session', session); p.start(); self.addCleanup(p.stop)

    def connect(self, app, engine):
        return app.store.save_connection(dict(host='localhost', engine=engine, database='main', allowedSchemas=['main']))['id']

    def run_slow(self, app, cid):
        outcome = {}
        def target():
            try: outcome['result'] = app.action(cid, 'query', {'sql': SLOW})
            except Exception as e: outcome['error'] = e
        worker = threading.Thread(target=target); worker.start()
        deadline = time.time() + 5
        while not app.db.running.get(cid) and time.time() < deadline: time.sleep(.01)
        self.assertTrue(app.db.running.get(cid), 'slow read must be registered while it runs')
        return worker, outcome

    def test_cancel_stops_running_read_on_both_engines(self):
        for engine in ('mariadb', 'postgres'):
            with self.subTest(engine=engine):
                cid = self.connect(self.app, engine); KILLED.clear()
                worker, outcome = self.run_slow(self.app, cid)
                time.sleep(.1)
                self.assertEqual(self.app.db.cancel(cid), {'cancelled': 1})
                worker.join(5); self.assertFalse(worker.is_alive())
                self.assertRegex(str(outcome.get('error')), '사용자가 조회를 취소')
                self.assertEqual(self.app.db.running[cid], [])
                # MariaDB kills exactly the running session's thread from a separate session.
                self.assertEqual(KILLED, [self.connections[-2].id] if engine == 'mariadb' else [])
                self.assertEqual(self.app.db.cancel(cid), {'cancelled': 0})
                last = self.app.store.read(cid, 'history', [])[-1]
                self.assertEqual((last['kind'], last['status'], last['sql']), ('query', 'error', SLOW)); self.assertIn('취소', last['error'])

    def test_cancel_stops_a_streaming_export(self):
        cid = self.connect(self.app, 'postgres'); outcome = {}
        def target():
            try: outcome['first'] = next(self.app.export_stream(cid, {'sql': SLOW, 'format': 'csv'}))
            except Exception as e: outcome['error'] = e
        worker = threading.Thread(target=target); worker.start()
        deadline = time.time() + 5
        while not self.app.db.running.get(cid) and time.time() < deadline: time.sleep(.01)
        time.sleep(.1); self.assertEqual(self.app.db.cancel(cid), {'cancelled': 1}); worker.join(5)
        self.assertRegex(str(outcome.get('error')), '사용자가 조회를 취소')
        self.assertEqual(self.app.store.read(cid, 'history', [])[-1]['kind'], 'export-stream')

    def test_finished_read_is_not_cancelled_and_errors_keep_their_message(self):
        cid = self.connect(self.app, 'mariadb')
        self.assertEqual(self.app.action(cid, 'query', {'sql': 'SELECT id FROM main.n WHERE id=1'})['rows'], [[1]])
        self.assertEqual(self.app.db.cancel(cid), {'cancelled': 0}); self.assertEqual(KILLED, [])
        with self.assertRaises(Exception) as caught: self.app.action(cid, 'query', {'sql': 'SELECT nope FROM main.n'})
        self.assertNotIn('취소', str(caught.exception))

    def test_cancel_route_does_not_wait_for_the_connection_lock(self):
        server = make_server(self.state, 0); threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close); self.addCleanup(server.shutdown)
        cid = self.connect(server.app, 'mariadb'); held = threading.Event(); release = threading.Event()
        def hold():
            with server.app.connection_lock(cid): held.set(); release.wait(5)
        holder = threading.Thread(target=hold); holder.start(); self.assertTrue(held.wait(1))
        try:
            request = urllib.request.Request('http://127.0.0.1:' + str(server.server_port) + '/api/connections/' + cid + '/cancel-query', data=b'{}',
                                             headers={'X-DB-Workbench': '1', 'Content-Type': 'application/json'})
            with urllib.request.urlopen(request, timeout=2) as response: self.assertEqual(json.load(response), {'cancelled': 0})
        finally: release.set(); holder.join()

    def test_explain_uses_plain_explain_without_the_automatic_cap(self):
        cid = self.connect(self.app, 'mariadb')
        plan = self.app.action(cid, 'explain', {'sql': 'SELECT id FROM main.n WHERE id > 5 ORDER BY id'})
        self.assertTrue(plan['explain']); self.assertTrue(plan['columns']); self.assertTrue(plan['rows'])
        self.assertNotIn('LIMIT', plan['sql'])
        sent = [s for s in self.connections[-1].statements if s.startswith('EXPLAIN')]
        self.assertEqual(sent, ['EXPLAIN ' + plan['sql']]); self.assertNotIn('ANALYZE', sent[0].upper())
        self.assertIn('LIMIT 3', self.app.action(cid, 'explain', {'sql': 'SELECT id FROM main.n LIMIT 3'})['sql'])
        for sql in ('DELETE FROM main.n WHERE id=1', 'SELECT id FROM secret.t', 'SELECT 1; SELECT 2'):
            with self.subTest(sql=sql), self.assertRaises(ValueError): self.app.action(cid, 'explain', {'sql': sql})


if __name__ == '__main__':
    unittest.main()
