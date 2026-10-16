"""CSV/XLSX import: stdlib parsing, typed literals, and the ordinary ≤100-row preview → confirm path on SQLite."""
import base64
import contextlib
import io
import sqlite3
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch
from dbworkbench import imports
from dbworkbench.server import App
from test_cell_edits import Connection

COLUMNS = [dict(name='id', type='integer', nullable=False), dict(name='name', type='varchar(50)', nullable=False),
           dict(name='qty', type='int', nullable=True), dict(name='price', type='decimal(10,2)', nullable=True),
           dict(name='active', type='boolean', nullable=True), dict(name='day', type='date', nullable=True),
           dict(name='note', type='text', nullable=True), dict(name='total', type='int', nullable=True, generated=True)]


def b64(data): return base64.b64encode(data).decode()


def xlsx(cells, styles=True):
    """Minimal workbook: shared string, inline string, bool, number and a date-formatted serial."""
    sheet = ''.join('<row r="%d">%s</row>' % (r + 1, ''.join(cells[r])) for r in range(len(cells)))
    files = {
        '[Content_Types].xml': '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>',
        'xl/workbook.xml': '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="A" sheetId="1" r:id="rId9"/></sheets></workbook>',
        'xl/_rels/workbook.xml.rels': '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId9" Type="x" Target="worksheets/data.xml"/></Relationships>',
        'xl/sharedStrings.xml': '<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><si><t>id</t></si><si><r><t>na</t></r><r><t>me</t></r></si><si><t>공유 문자열</t></si></sst>',
        'xl/worksheets/data.xml': '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>' + sheet + '</sheetData></worksheet>'}
    if styles:
        files['xl/styles.xml'] = '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts><numFmt numFmtId="164" formatCode="yyyy\\-mm\\-dd hh:mm"/></numFmts><cellXfs><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="164"/></cellXfs></styleSheet>'
    out = io.BytesIO()
    with zipfile.ZipFile(out, 'w') as z:
        for name, text in files.items(): z.writestr(name, text)
    return out.getvalue()


class ImportTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(); self.addCleanup(self.tmp.cleanup); self.file = Path(self.tmp.name) / 'data.db'
        with sqlite3.connect(self.file) as conn:
            conn.execute("CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT NOT NULL, qty INTEGER DEFAULT 7, price TEXT, active BOOLEAN, day TEXT, note TEXT, total INTEGER)")
        self.app = App(Path(self.tmp.name) / 'state'); self.store = self.app.store
        self.cid = self.store.save_connection({'host': 'localhost', 'engine': 'mariadb', 'database': 'main', 'allowedSchemas': ['main'], 'allowWrites': True})['id']
        self.store.write(self.cid, 'schema', {'tables': [dict(schema='main', name='items', columns=COLUMNS, primaryKey=['id'])]})
        @contextlib.contextmanager
        def session(config, password, readonly=True, consistent=False, timeout=15):
            conn = Connection(self.file, config['engine'])
            if readonly: conn.raw.execute('PRAGMA query_only=ON')
            try: yield conn
            finally: conn.raw.rollback(); conn.raw.close()
        for target in (patch('dbworkbench.database.session', session), patch.object(self.app.db, '_safe_write', return_value=None)):
            target.start(); self.addCleanup(target.stop)

    def preview(self, filename, data, **extra):
        return self.app.action(self.cid, 'import-preview', {'schema': 'main', 'table': 'items', 'filename': filename, 'data': b64(data), **extra})

    def rows(self):
        with sqlite3.connect(self.file) as conn: return conn.execute('SELECT id,name,qty,price,active,day,note FROM items ORDER BY id').fetchall()

    def test_csv_previews_then_confirm_inserts_typed_values(self):
        csv_text = '﻿ID,Name,price,active,day,note\r\n1,"쉼표, ""따옴표""",12.50,true,2026-10-01,"두 줄\r\n값"\r\n2,백\\슬래시\',,FALSE,,\r\n\r\n'
        p = self.preview('items.csv', csv_text.encode('utf-8'))
        self.assertEqual((p['kind'], p['rowCount'], p['columns']), ('insert', 2, ['id', 'name', 'price', 'active', 'day', 'note']))
        self.assertEqual(self.rows(), [], 'preview never writes')
        self.assertIn("'쉼표, \"따옴표\"'", p['sql']); self.assertIn('12.50', p['sql']); self.assertIn('NULL', p['sql']); self.assertNotIn('qty', p['sql'])
        self.assertEqual(self.app.action(self.cid, 'confirm', {'token': p['token']})['affectedRows'], 2)
        # SQLite stores the numeric literal 12.50 as 12.5 (fixture); vendor DECIMAL keeps the scale.
        self.assertEqual(self.rows(), [(1, '쉼표, "따옴표"', 7, '12.5', 1, '2026-10-01', '두 줄\r\n값'), (2, "백\\슬래시'", 7, None, 0, None, None)])
        self.assertEqual([h['kind'] for h in self.store.read(self.cid, 'history', [])[-3:]], ['import-preview', 'confirm', 'confirm'], 'preview, then confirm pending + success')

    def test_true_false_into_integer_columns(self):
        # MariaDB reports BOOLEAN as tinyint; CSV/Excel booleans arrive as TRUE/FALSE.
        p = self.preview('a.csv', b'id,name,qty\n1,a,TRUE\n2,b,false\n')
        self.assertEqual([row[2] for row in p['rows']], ['1', '0'])
        with self.assertRaisesRegex(ValueError, '2행 qty'): self.preview('a.csv', b'id,name,qty\n1,a,yes\n')

    def test_cp949_csv(self):
        self.assertEqual(self.preview('a.csv', 'id,name\n3,한글 이름\n'.encode('cp949'))['rows'], [['3', "'한글 이름'"]])

    def test_xlsx_first_sheet_types_and_dates(self):
        cells = [['<c r="A1" t="s"><v>0</v></c>', '<c r="B1" t="s"><v>1</v></c>', '<c r="D1" t="inlineStr"><is><t>day</t></is></c>', '<c r="E1" t="inlineStr"><is><t>active</t></is></c>', '<c r="F1" t="inlineStr"><is><t>note</t></is></c>'],
                 ['<c r="A2"><v>5</v></c>', '<c r="B2" t="s"><v>2</v></c>', '<c r="D2" s="1"><v>45931</v></c>', '<c r="E2" t="b"><v>1</v></c>', '<c r="F2" s="2"><v>45931.5</v></c>']]
        rows = imports.parse_xlsx(xlsx(cells))
        self.assertEqual(rows, [['id', 'name', '', 'day', 'active', 'note'], ['5', '공유 문자열', '', '2025-10-01', 'true', '2025-10-01 12:00:00']])
        with self.assertRaisesRegex(ValueError, '테이블에 없는 컬럼'): self.preview('x.xlsx', xlsx(cells))  # empty header in column C
        rows = imports.parse_xlsx(xlsx([['<c r="A1" t="s"><v>0</v></c>', '<c r="B1" t="s"><v>1</v></c>', '<c r="C1" t="inlineStr"><is><t>day</t></is></c>'],
                                        ['<c r="A2"><v>5</v></c>', '<c r="B2" t="s"><v>2</v></c>', '<c r="C2" s="1"><v>45931</v></c>']]))
        self.assertEqual(rows[1], ['5', '공유 문자열', '2025-10-01'])

    def test_rejections_name_the_row_and_column(self):
        cases = [('a.csv', b'id,nope\n1,x\n', '테이블에 없는 컬럼입니다: nope'), ('a.csv', b'id,id\n1,2\n', '두 번'),
                 ('a.csv', b'id,total\n1,2\n', '생성 컬럼'), ('a.csv', b'id,name,qty\n1,a,1.5\n', '2행 qty'),
                 ('a.csv', b'id,name\n1,\n', '2행 name'), ('a.csv', b'id,name\n1,a,extra\n', '2행에 컬럼 이름보다'),
                 ('a.csv', b'id,name\n', '둘째 행부터'), ('a.txt', b'id,name\n1,a\n', 'CSV 또는 XLSX'),
                 ('a.csv', ('id,name\n' + ''.join('%d,n\n' % i for i in range(101))).encode(), '최대 100행'),
                 ('a.csv', b'x' * (700 * 1024 + 1), '700KB'), ('a.xlsx', b'not a zip', 'XLSX 파일을 읽지 못했습니다')]
        for filename, data, message in cases:
            with self.subTest(message=message), self.assertRaisesRegex(ValueError, message): self.preview(filename, data)
        bomb = io.BytesIO()
        with zipfile.ZipFile(bomb, 'w') as z: z.writestr('xl/workbook.xml', '<!DOCTYPE x [<!ENTITY a "aaaa">]><workbook/>')
        with self.assertRaisesRegex(ValueError, 'XLSX 형식'): imports.parse_xlsx(bomb.getvalue())
        for bad in ({'schema': 'other'}, {'table': 'missing'}):
            with self.subTest(bad=bad), self.assertRaises(ValueError): self.preview('a.csv', b'id,name\n1,a\n', **bad)
        self.assertEqual(self.rows(), [])

    def test_production_import_requires_the_connection_name(self):
        self.store.save_connection({'id': self.cid, 'environment': 'production', 'name': '운영'})
        p = self.preview('a.csv', b'id,name\n1,a\n'); self.assertTrue(p['requiresConfirmName'])
        with self.assertRaisesRegex(ValueError, '연결 이름'): self.app.action(self.cid, 'confirm', {'token': p['token']})
        self.assertEqual(self.rows(), [])
        self.app.action(self.cid, 'confirm', {'token': p['token'], 'confirmName': '운영'}); self.assertEqual(len(self.rows()), 1)

    def test_read_only_connection_cannot_preview(self):
        self.store.save_connection({'id': self.cid, 'allowWrites': False})
        with self.assertRaisesRegex(ValueError, '데이터 변경을 허용'): self.preview('a.csv', b'id,name\n1,a\n')


if __name__ == '__main__':
    unittest.main()
