"""CSV/XLSX import into one table through the ordinary change preview (single table, up to 100 rows, literals only).
Files are parsed with the standard library; the generated INSERT is validated and previewed like any typed change."""
import base64
import csv
import io
import math
import re
import zipfile
from datetime import datetime, timedelta
import xml.etree.ElementTree as ET
from sqlglot import exp
from .cell_edits import type_family, value_literal

MAX_FILE_BYTES = 700 * 1024          # base64 must fit the 1 MB request limit
MAX_MEMBER_BYTES = 20 * 1024 * 1024  # uncompressed XLSX part (zip bomb guard)
MAX_ROWS = 100                       # same bound as every other change
NS = {'m': 'http://schemas.openxmlformats.org/spreadsheetml/2006/main',
      'r': 'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
      'p': 'http://schemas.openxmlformats.org/package/2006/relationships'}
DATE_FORMAT_IDS = set(range(14, 23)) | {45, 46, 47}


def decode_file(data):
    if not isinstance(data, str):
        raise ValueError('가져올 파일을 확인하세요.')
    try:
        raw = base64.b64decode(data, validate=True)
    except ValueError:
        raise ValueError('파일 내용을 읽지 못했습니다.') from None
    if not raw or len(raw) > MAX_FILE_BYTES:
        raise ValueError('가져올 파일은 700KB 이하여야 합니다. 한 번에 최대 100행까지 가져올 수 있습니다.')
    return raw


def parse_csv(raw):
    for encoding in ('utf-8-sig', 'cp949'):  # Korean Excel saves CSV as CP949
        try:
            text = raw.decode(encoding)
            break
        except UnicodeDecodeError:
            continue
    else:
        raise ValueError('CSV 인코딩을 확인하세요. UTF-8 또는 CP949(EUC-KR)를 지원합니다.')
    try:
        return [row for row in csv.reader(io.StringIO(text, newline=''))]
    except csv.Error as e:
        raise ValueError('CSV 형식을 읽지 못했습니다: ' + str(e)) from None


def _xml(book, name):
    info = book.getinfo(name)
    if info.file_size > MAX_MEMBER_BYTES:
        raise ValueError('XLSX 내용이 너무 큽니다.')
    data = book.read(info)
    # Office files never declare entities; refusing them avoids entity-expansion attacks on the XML parser.
    if b'<!DOCTYPE' in data or b'<!ENTITY' in data:
        raise ValueError('XLSX 형식을 확인하세요.')
    return ET.fromstring(data)


def _date_styles(book):
    if 'xl/styles.xml' not in book.namelist():
        return set()
    styles = _xml(book, 'xl/styles.xml')
    custom = {int(f.get('numFmtId')): f.get('formatCode', '') for f in styles.findall('m:numFmts/m:numFmt', NS)}
    def is_date(fmt_id):
        if fmt_id in DATE_FORMAT_IDS:
            return True
        code = re.sub(r'"[^"]*"|\[[^\]]*\]|\\.', '', custom.get(fmt_id, ''))
        return bool(re.search(r'[ymdhs]', code, re.I))
    return {i for i, xf in enumerate(styles.findall('m:cellXfs/m:xf', NS)) if is_date(int(xf.get('numFmtId', '0')))}


def _serial(value):
    # Excel date serial (1900 system) → ISO date, or date and time when there is a time part.
    days = float(value)
    day = datetime(1899, 12, 30) + timedelta(days=math.floor(days))
    seconds = round((days - math.floor(days)) * 86400)
    if seconds == 0:
        return day.date().isoformat()
    return (day + timedelta(seconds=seconds)).isoformat(sep=' ')


def parse_xlsx(raw):
    """First worksheet as rows of text. Shared/inline strings, booleans, numbers and date-formatted serials."""
    try:
        book = zipfile.ZipFile(io.BytesIO(raw))
        workbook = _xml(book, 'xl/workbook.xml')
        sheet = workbook.find('m:sheets/m:sheet', NS)
        rels = _xml(book, 'xl/_rels/workbook.xml.rels')
        target = next(r.get('Target') for r in rels.findall('p:Relationship', NS) if r.get('Id') == sheet.get('{%s}id' % NS['r']))
        path = target.lstrip('/') if target.startswith('/') else 'xl/' + target
        shared = []
        if 'xl/sharedStrings.xml' in book.namelist():
            shared = [''.join(t.text or '' for t in si.iter('{%s}t' % NS['m'])) for si in _xml(book, 'xl/sharedStrings.xml').findall('m:si', NS)]
        dates = _date_styles(book)
        rows = {}
        for row in _xml(book, path).findall('m:sheetData/m:row', NS):
            r = int(row.get('r')) - 1
            for cell in row.findall('m:c', NS):
                ref = re.match(r'([A-Z]+)', cell.get('r', ''))
                col = 0
                for ch in ref.group(1):
                    col = col * 26 + ord(ch) - 64
                kind, v = cell.get('t'), cell.find('m:v', NS)
                if kind == 'inlineStr':
                    text = ''.join(t.text or '' for t in cell.iter('{%s}t' % NS['m']))
                elif v is None:
                    continue
                elif kind == 's':
                    text = shared[int(v.text)]
                elif kind == 'b':
                    text = 'true' if v.text == '1' else 'false'
                elif kind == 'e':
                    raise ValueError('수식 오류 셀(%s)이 있습니다.' % cell.get('r'))
                elif kind in (None, 'n') and int(cell.get('s', '0')) in dates:
                    text = _serial(v.text)
                else:
                    text = v.text or ''
                rows.setdefault(r, {})[col - 1] = text
    except ValueError:
        raise
    except Exception:
        raise ValueError('XLSX 파일을 읽지 못했습니다. Excel 통합 문서(.xlsx)인지 확인하세요.') from None
    if not rows:
        return []
    width = max(max(cells) for cells in rows.values()) + 1
    return [[rows.get(r, {}).get(c, '') for c in range(width)] for r in range(max(rows) + 1)]


def insert_sql(store, cid, data):
    """Header row names the table's columns (case-insensitive); empty cells become NULL; omitted columns use the DB default."""
    c = store.connection(cid)
    schema, name, filename = data.get('schema'), data.get('table'), data.get('filename')
    if not isinstance(schema, str) or schema not in c['allowedSchemas'] or not isinstance(name, str) or not isinstance(filename, str):
        raise ValueError('허용된 스키마의 테이블을 선택하세요.')
    table = next((t for t in store.read(cid, 'schema', {}).get('tables', []) if t['schema'] == schema and t['name'] == name), None)
    if table is None:
        raise ValueError('테이블 목록을 갱신한 후 다시 선택하세요.')
    raw = decode_file(data.get('data'))
    lower = filename.lower()
    if lower.endswith('.csv'):
        rows = parse_csv(raw)
    elif lower.endswith('.xlsx'):
        rows = parse_xlsx(raw)
    else:
        raise ValueError('CSV 또는 XLSX 파일만 가져올 수 있습니다.')
    rows = [row for row in rows if any(cell.strip() for cell in row)]
    if len(rows) < 2:
        raise ValueError('첫 행은 컬럼 이름, 둘째 행부터 데이터가 있어야 합니다.')
    header, body = [h.strip() for h in rows[0]], rows[1:]
    if len(body) > MAX_ROWS:
        raise ValueError('한 번에 최대 100행까지 가져올 수 있습니다. 파일의 데이터는 %d행입니다.' % len(body))
    columns = {col['name'].lower(): col for col in table['columns']}
    chosen = []
    for h in header:
        col = columns.get(h.lower())
        if not h or col is None:
            raise ValueError('테이블에 없는 컬럼입니다: ' + (h or '(빈 이름)') + '. 첫 행은 ' + schema + '.' + name + '의 컬럼 이름이어야 합니다.')
        if col.get('generated'):
            raise ValueError('생성 컬럼에는 값을 넣을 수 없습니다: ' + col['name'])
        if col in chosen:
            raise ValueError('같은 컬럼이 두 번 있습니다: ' + col['name'])
        chosen.append(col)
    tuples = []
    for number, row in enumerate(body, start=2):
        if len(row) > len(header) and any(cell.strip() for cell in row[len(header):]):
            raise ValueError('%d행에 컬럼 이름보다 많은 값이 있습니다.' % number)
        cells = (row + [''] * len(header))[:len(header)]
        literals = []
        for col, cell in zip(chosen, cells):
            # MariaDB BOOLEAN is TINYINT(1): accept the TRUE/FALSE that CSV/Excel booleans produce, as the DB itself does.
            if type_family(col) == 'integer' and cell.strip().lower() in ('true', 'false'):
                cell = '1' if cell.strip().lower() == 'true' else '0'
            try:
                literals.append(value_literal(col, cell, cell == ''))
            except ValueError as e:
                raise ValueError('%d행 %s: %s' % (number, col['name'], e)) from None
        tuples.append(exp.Tuple(expressions=literals))
    target = exp.Schema(this=exp.Table(this=exp.to_identifier(name, quoted=True), db=exp.to_identifier(schema, quoted=True)),
                        expressions=[exp.to_identifier(col['name'], quoted=True) for col in chosen])
    return exp.Insert(this=target, expression=exp.Values(expressions=tuples)).sql(dialect='mysql' if c['engine'] == 'mariadb' else 'postgres')
