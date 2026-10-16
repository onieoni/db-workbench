"""Whole-result row count and streamed CSV/JSON export over real HTTP; real policy and SQLite."""
import contextlib
import csv
import http.client
import io
import json
import math
import sqlite3
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from datetime import datetime
from decimal import Decimal
from pathlib import Path
from unittest.mock import patch
from dbworkbench import database
from dbworkbench.server import make_server
from test_transactions import Connection

SQL = 'SELECT id, label FROM main.n ORDER BY id'


class ExportStreamTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(); self.addCleanup(self.temp.cleanup)
        path = Path(self.temp.name) / 'data.db'
        with sqlite3.connect(path) as c:
            c.execute('CREATE TABLE n (id INTEGER PRIMARY KEY, label TEXT)')
            c.executemany('INSERT INTO n VALUES (?,?)', [(i, None if i == 7 else '값, "%d"\n줄' % i) for i in range(1, 1203)])
        self.timeouts = []
        @contextlib.contextmanager
        def session(config, password, readonly=True, consistent=False, timeout=15):
            self.timeouts.append(timeout); conn = Connection(path); conn.raw.execute('PRAGMA query_only=ON')
            try: yield conn
            finally: conn.raw.rollback(); conn.raw.close()
        p = patch('dbworkbench.database.session', session); p.start(); self.addCleanup(p.stop)
        self.server = make_server(Path(self.temp.name) / 'state', 0); threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.addCleanup(self.server.server_close); self.addCleanup(self.server.shutdown)
        self.app = self.server.app
        self.cid = self.app.store.save_connection(dict(host='localhost', engine='mariadb', database='main', allowedSchemas=['main']))['id']

    def post(self, payload):
        request = urllib.request.Request('http://127.0.0.1:%d/api/connections/%s/export-stream' % (self.server.server_port, self.cid),
                                         data=json.dumps(payload).encode(), headers={'X-DB-Workbench': '1', 'Content-Type': 'application/json'})
        return urllib.request.urlopen(request, timeout=10)

    def audit(self): return self.app.store.read(self.cid, 'history', [])[-1]

    def test_csv_streams_every_row_with_sort_and_filter(self):
        with self.post({'sql': SQL, 'format': 'csv'}) as r:
            self.assertEqual(r.headers['Transfer-Encoding'], 'chunked'); body = r.read().decode('utf-8')
        self.assertTrue(body.startswith('﻿id,label\r\n'))
        rows = list(csv.reader(io.StringIO(body[1:])))
        self.assertEqual(len(rows), 1203); self.assertEqual(rows[1], ['1', '값, "1"\n줄']); self.assertEqual(rows[7], ['7', ''])
        self.assertEqual((self.audit()['kind'], self.audit()['status'], self.audit()['rowCount']), ('export-stream', 'success', 1202))
        self.assertIn(300, self.timeouts, 'exports use their own longer statement timeout')
        with self.post({'sql': SQL, 'format': 'csv', 'filter': 'id > 1100', 'sort': {'column': 1, 'desc': True}}) as r:
            rows = list(csv.reader(io.StringIO(r.read().decode()[1:])))
        self.assertEqual([rows[1][0], rows[-1][0], len(rows)], ['1202', '1101', 103])

    def test_json_is_one_valid_array(self):
        with self.post({'sql': SQL, 'format': 'json'}) as r: data = json.loads(r.read())
        self.assertEqual(len(data), 1202); self.assertEqual(data[6], {'id': 7, 'label': None})
        with self.post({'sql': SQL, 'format': 'json', 'filter': 'id < 0'}) as r: self.assertEqual(json.loads(r.read()), [])

    def test_errors_before_streaming_are_ordinary_json_errors(self):
        for payload in ({'sql': SQL, 'format': 'xlsx'}, {'sql': 'DELETE FROM main.n WHERE id=1', 'format': 'csv'},
                        {'sql': SQL, 'format': 'csv', 'filter': 'id=1) UNION SELECT 1'}, {'sql': 'SELECT id FROM secret.t', 'format': 'csv'}):
            with self.subTest(payload=payload), self.assertRaises(urllib.error.HTTPError) as caught: self.post(payload)
            self.assertEqual(caught.exception.code, 400); self.assertIn('error', json.loads(caught.exception.read()))
        self.assertEqual(self.audit()['status'], 'error')

    def test_row_limit_interrupts_instead_of_truncating(self):
        with patch.object(database, 'EXPORT_MAX_ROWS', 1000), self.post({'sql': SQL, 'format': 'csv'}) as r:
            with self.assertRaises((http.client.IncompleteRead, http.client.HTTPException, ConnectionError, ValueError)): r.read()
        self.assertEqual(self.audit()['status'], 'error'); self.assertIn('1,000,000', self.audit()['error'])

    def test_cancel_flag_stops_between_streamed_chunks(self):
        # A driver cancel cannot interrupt the gaps between server-side cursor fetches; the flag must.
        chunks = self.app.export_stream(self.cid, {'sql': SQL, 'format': 'csv'})
        next(chunks); next(chunks)
        self.app.db.running[self.cid][0]['cancelled'] = True
        with self.assertRaisesRegex(ValueError, '사용자가 조회를 취소'): list(chunks)
        self.assertEqual(self.audit()['status'], 'error'); self.assertEqual(self.app.db.running[self.cid], [])

    def test_own_errors_keep_their_message_after_a_cancel(self):
        c = self.app.store.connection(self.cid)
        with self.assertRaisesRegex(ValueError, '^1,000,000'):
            with self.app.db._cancellable(self.cid, c, object()) as item:
                item['cancelled'] = True; raise ValueError('1,000,000행 한도')
        with self.assertRaisesRegex(ValueError, '사용자가 조회를 취소'):
            with self.app.db._cancellable(self.cid, c, object()) as item:
                item['cancelled'] = True; raise RuntimeError('driver: query canceled')

    def test_count_covers_whole_filtered_result(self):
        self.assertEqual(self.app.action(self.cid, 'count', {'sql': SQL}), {'rowCount': 1202})
        self.assertEqual(self.app.action(self.cid, 'count', {'sql': SQL + ' LIMIT 10'}), {'rowCount': 10}, 'a typed LIMIT is part of the result')
        self.assertEqual(self.app.action(self.cid, 'count', {'sql': SQL, 'filter': 'id <= 600'}), {'rowCount': 600})
        with self.assertRaises(ValueError): self.app.action(self.cid, 'count', {'sql': 'DELETE FROM main.n WHERE id=1'})

    def test_export_values(self):
        self.assertEqual([database.export_value(v) for v in (None, True, 3, 1.5, Decimal('1.10'), b'\x00\xff', {'a': [1]}, datetime(2026, 10, 1, 9, 30))],
                         [None, True, 3, 1.5, '1.10', '0x00ff', '{"a": [1]}', '2026-10-01 09:30:00'])
        self.assertEqual(database.export_value(math.inf), 'inf')


if __name__ == '__main__':
    unittest.main()
