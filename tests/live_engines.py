"""Automated part of docs/manual-checks-2026-10-16.md against real, throwaway MariaDB and PostgreSQL servers.

Not part of the unit suite. Run only against disposable local containers loaded with the checklist's setup SQL:

    DBW_LIVE_PASSWORD=... DBW_LIVE_MARIADB_PORT=33061 DBW_LIVE_POSTGRES_PORT=54331 \\
        .venv/bin/python tests/live_engines.py

The password comes from the environment only and is never written to app data (savePassword is off).
Browser-only items (Excel/Numbers opening, keyboard undo, AI follow-ups) stay manual.
"""
import base64
import contextlib
import csv
import io
import json
import os
import resource
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT)); sys.path.insert(0, str(ROOT / 'tests'))
from dbworkbench.server import App, make_server  # noqa: E402
from test_imports import xlsx  # noqa: E402

S = 'dbw_check'
RESULTS = []


def check(cid_engine, item, fn):
    started = time.time()
    try:
        detail = fn()
        RESULTS.append((item, cid_engine, 'PASS', detail or '', time.time() - started))
    except AssertionError as e:
        RESULTS.append((item, cid_engine, 'FAIL', str(e), time.time() - started))
    except Exception as e:
        RESULTS.append((item, cid_engine, 'FAIL', type(e).__name__ + ': ' + str(e)[:300], time.time() - started))


def js(expr, *args):
    """Evaluate the browser helpers the UI uses (sql-completion.js) so checks run the real client logic."""
    script = "const h=require(process.argv[1]);const a=JSON.parse(process.argv[2]);console.log(JSON.stringify((" + expr + ")(h,...a)))"
    out = subprocess.run(['node', '-e', script, str(ROOT / 'dbworkbench/static/sql-completion.js'), json.dumps(args)], check=True, capture_output=True, text=True)
    return json.loads(out.stdout)


def driver(engine, port, password):
    if engine == 'mariadb':
        import pymysql
        return pymysql.connect(host='127.0.0.1', port=port, user='root', password=password, database=S, autocommit=True)
    import psycopg
    return psycopg.connect(host='127.0.0.1', port=port, user='dbw', password=password, dbname='dbw', autocommit=True)


def scalar(conn, sql, params=None):
    with conn.cursor() as cur:
        cur.execute(sql, params); row = cur.fetchone(); return row[0] if row else None


def run_engine(app, server, engine, port, password):
    E = engine
    cid = app.store.save_connection(dict(name='점검 ' + engine, engine=engine, host='127.0.0.1', port=port, user='dbw', password=password,
                                         database=S if engine == 'mariadb' else 'dbw', allowedSchemas=[S], allowWrites=True))['id']
    q = lambda sql, **kw: app.action(cid, 'query', {'sql': sql, **kw})
    col = lambda result, name: [c if isinstance(c, str) else c['name'] for c in result['columns']].index(name)
    admin = driver(engine, port, password)
    schema = {}

    def collect():
        schema.update(app.action(cid, 'schema', {}))
        names = sorted(t['name'] for t in schema['tables'])
        assert names == sorted(['orders', 'order_lines', 'memo', 'MixedCase Table', 'big_rows']), names
        return '5 tables'
    check(E, '0 스키마 수집', collect)
    table = lambda name: next(t for t in schema['tables'] if t['name'] == name)

    # 1. Sort
    def sort_nulls():
        asc = q('SELECT * FROM %s.orders' % S, sort={'column': 3, 'desc': False})
        desc = q('SELECT * FROM %s.orders' % S, sort={'column': 3, 'desc': True})
        c = col(asc, 'customer')
        assert asc['rows'][0][c] == '이영희' and desc['rows'][-1][c] == '이영희', (asc['rows'][0][c], desc['rows'][-1][c])
        return 'NULL first asc / last desc'
    check(E, '1-1 NULL 정렬', sort_nulls)

    def collation():
        r = q('SELECT customer FROM %s.orders' % S, sort={'column': 1, 'desc': False})
        return '오름차순: ' + ', '.join(x[0] for x in r['rows'])
    check(E, '1-2 문자 정렬(기록)', collation)

    def sort_pages():
        p1 = q('SELECT * FROM %s.big_rows' % S, sort={'column': 3, 'desc': True})
        p2 = q('SELECT * FROM %s.big_rows' % S, sort={'column': 3, 'desc': True}, offset=500)
        assert p1['rows'][0][2] == 'row-99999', p1['rows'][0][2]
        assert p1['truncated'] and p2['offset'] == 500 and p2['rows'][0][2] <= p1['rows'][-1][2], (p1['rows'][-1][2], p2['rows'][0][2])
        return 'p1 %s…%s / p2 %s' % (p1['rows'][0][2], p1['rows'][-1][2], p2['rows'][0][2])
    check(E, '1-3 정렬 + 다음 500행', sort_pages)

    def sort_union():
        r = q('SELECT customer AS v FROM %s.orders UNION SELECT item FROM %s.order_lines' % (S, S), sort={'column': 1, 'desc': True})
        return '%d행, 첫 값 %s' % (len(r['rows']), r['rows'][0][0])
    check(E, '1-4 UNION 정렬', sort_union)

    def sort_editable():
        browse = app.action(cid, 'browse', {'schema': S, 'table': 'memo'})
        r = q(browse['pageSql'] or browse['sql'], sort={'column': 2, 'desc': True})
        assert 'edit' in r, 'edit metadata missing after sort'
        return '편집 유지'
    check(E, '1-5 정렬 후 편집 유지', sort_editable)

    # 3. Explorer menu
    check(E, '3-1 행 수 조회', lambda: (lambda n: None if n == 300000 else (_ for _ in ()).throw(AssertionError(n)))(
        q(js('(h,e,t)=>h.tableSql(e,t).count', engine, table('big_rows')))['rows'][0][0]) or '300,000')

    def odd_names():
        sql = js('(h,e,t)=>h.tableSql(e,t)', engine, table('MixedCase Table'))
        r = q(sql['select'])
        names = [c if isinstance(c, str) else c['name'] for c in r['columns']]
        expected = 'Odd`Name' if engine == 'mariadb' else 'Odd"Name'
        assert names == ['Id', expected] and r['rows'] == [[1, 'x']], (names, r['rows'])
        return sql['qualified']
    check(E, '3-2/3-3 특수 이름 인용', odd_names)

    def template_write():
        upd = js('(h,e,t)=>h.tableSql(e,t).update', engine, table('memo'))
        try:
            app.action(cid, 'preview', {'sql': upd}); raise AssertionError('unedited template was accepted')
        except ValueError as e:
            refused = str(e)
        # Fill the placeholders in template order (title, price, done, due, body, then the id key).
        filled = upd
        for value in ("'수정'", '1.50', 'TRUE', "'2026-12-01'", "'본문 수정'", '1'):
            filled = filled.replace('?', value, 1)
        p = app.action(cid, 'preview', {'sql': filled})
        assert p['rowCount'] == 1, p['rowCount']
        app.action(cid, 'confirm', {'token': p['token']})
        assert scalar(admin, 'SELECT title FROM %s.memo WHERE id = 1' % S) == '수정'
        return '거절: ' + refused[:40]
    check(E, '3-4/3-5 UPDATE 템플릿', template_write)

    def properties():
        orders = js('(h,t,all)=>h.tableInfo(t,all)', table('orders'), schema['tables'])
        lines = js('(h,t,all)=>h.tableInfo(t,all)', table('order_lines'), schema['tables'])
        idx = {i['name']: i for i in orders['indexes']}
        assert any(i['primary'] for i in orders['indexes']), orders['indexes']
        assert 'ix_orders_customer' in idx and not idx['ix_orders_customer']['unique'], idx
        assert orders['referencedBy'] and orders['referencedBy'][0]['pairs'] == [['order_id', 'id']], orders['referencedBy']
        ux = next(i for i in lines['indexes'] if i['name'] == 'ux_lines_order_item')
        assert ux['unique'], ux
        assert lines['foreignKeys'] == [{'target': S + '.orders', 'schema': S, 'table': 'orders', 'pairs': [['order_id', 'id']]}], lines['foreignKeys']
        return 'PK·일반·고유 인덱스, FK, 참조됨'
    check(E, '3-6/3-7 속성 보기 메타데이터', properties)

    # 4. Cancel
    slow = 'SELECT COUNT(*) FROM %s.big_rows a, %s.big_rows b WHERE a.grp = b.grp' % (S, S)

    def cancel():
        outcome = {}
        def target():
            try: outcome['result'] = q(slow)
            except Exception as e: outcome['error'] = str(e)
        worker = threading.Thread(target=target); worker.start()
        deadline = time.time() + 10
        while not app.db.running.get(cid) and time.time() < deadline: time.sleep(.05)
        time.sleep(1.5); asked = time.time()
        assert app.db.cancel(cid) == {'cancelled': 1}
        worker.join(10); took = time.time() - asked
        assert not worker.is_alive() and '사용자가 조회를 취소' in outcome.get('error', ''), outcome
        time.sleep(.5)
        if engine == 'mariadb':
            left = scalar(admin, "SELECT COUNT(*) FROM information_schema.processlist WHERE info LIKE %s AND id <> CONNECTION_ID()", ('%big_rows a, %',))
        else:
            left = scalar(admin, "SELECT COUNT(*) FROM pg_stat_activity WHERE state = 'active' AND query LIKE %s AND pid <> pg_backend_pid()", ('%big_rows a, %',))
        assert left == 0, 'query still running on server: %s' % left
        last = app.store.read(cid, 'history', [])[-1]
        assert last['status'] == 'error' and '취소' in last['error'], last
        assert q('SELECT COUNT(*) FROM %s.memo' % S)['rows'][0][0] >= 1
        return '%.2fs 만에 중단, 서버 쿼리 없음, 감사 오류 기록' % took
    check(E, '4-1~4-3 조회 취소', cancel)

    # 5. EXPLAIN
    def explain():
        started = time.time(); plan = app.action(cid, 'explain', {'sql': slow}); took = time.time() - started
        assert took < 3, took
        names = [c if isinstance(c, str) else c['name'] for c in plan['columns']]
        if engine == 'mariadb':
            assert 'possible_keys' in names and 'key' in names, names
        else:
            assert names == ['QUERY PLAN'] and any(r[0].startswith(' ') for r in plan['rows']), (names, plan['rows'][:3])
        try:
            app.action(cid, 'explain', {'sql': 'DELETE FROM %s.memo WHERE id = 1' % S}); raise AssertionError('DELETE explained')
        except ValueError:
            pass
        return '%.2fs, 열: %s' % (took, ', '.join(names[:5]))
    check(E, '5-1~5-3 실행 계획', explain)

    # 6. Filter
    browse = app.action(cid, 'browse', {'schema': S, 'table': 'orders'}); base = browse['pageSql'] or browse['sql']
    def filters():
        r = q(base, filter='amount > 10'); assert len(r['rows']) == 3, r['rows']
        assert 'edit' in r, 'filtered table view lost editing'
        note = scalar(admin, 'SELECT note FROM %s.orders WHERE id = 2' % S)
        cond = js("(h,e,c,v)=>h.quoteIdent(e,c)+' = '+h.sqlString(e,v)", engine, 'note', note)
        assert len(q(base, filter=cond)['rows']) == 1, cond
        assert [x[1] for x in q(base, filter=js("(h,e)=>h.quoteIdent(e,'amount')+' IS NULL'", engine))['rows']] == ['이영희']
        assert [x[1] for x in q(base, filter="customer LIKE '%철%'")['rows']] == ['김철수']
        return '값 필터 조건: ' + cond
    check(E, '6-1~6-4 필터', filters)

    def alias_filter():
        r = q('SELECT o.customer, l.item, l.qty * 2 AS q2 FROM %s.orders o JOIN %s.order_lines l ON l.order_id = o.id' % (S, S), filter='q2 >= 4')
        assert [x[1] for x in r['rows']] == ['펜'], r['rows']
        return '별칭 컬럼 필터'
    check(E, '6-5 별칭 필터', alias_filter)

    def duplicate_columns():
        try:
            r = q('SELECT * FROM %s.orders o JOIN %s.order_lines l ON l.order_id = o.id' % (S, S), filter='qty > 1')
            return '동작함(%d행)' % len(r['rows'])
        except Exception as e:
            return '오류 문구: ' + str(e)[:120]
    check(E, '6-6 중복 컬럼 필터(기록)', duplicate_columns)

    def foreign_schema():
        other = 'mysql.user' if engine == 'mariadb' else 'pg_catalog.pg_user'
        try:
            q(base, filter='id IN (SELECT 1 FROM %s)' % other); raise AssertionError('foreign schema allowed')
        except ValueError as e:
            return str(e)[:60]
    check(E, '6-7 허용 외 스키마 거절', foreign_schema)

    # 7. Count / full export
    def counts():
        assert app.action(cid, 'count', {'sql': 'SELECT * FROM %s.big_rows' % S}) == {'rowCount': 300000}
        assert app.action(cid, 'count', {'sql': 'SELECT * FROM %s.big_rows' % S, 'filter': 'grp = 7'}) == {'rowCount': 3000}
        return '300,000 / 필터 3,000'
    check(E, '7-1/7-2 전체 행 수', counts)

    def post(payload):
        request = urllib.request.Request('http://127.0.0.1:%d/api/connections/%s/export-stream' % (server.server_port, cid),
                                         data=json.dumps(payload).encode(), headers={'X-DB-Workbench': '1', 'Content-Type': 'application/json'})
        return urllib.request.urlopen(request, timeout=330)

    def export_csv():
        before = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss; started = time.time(); size = 0; lines = 0
        with post({'sql': 'SELECT * FROM %s.big_rows' % S, 'format': 'csv'}) as response:
            for chunk in iter(lambda: response.read(1 << 16), b''):
                size += len(chunk); lines += chunk.count(b'\r\n')
        peak = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss - before
        unit = 1 if sys.platform == 'darwin' else 1024  # ru_maxrss: bytes on macOS, KiB on Linux
        assert lines == 300001, lines
        return '%.1fs, %.1fMB 파일, 프로세스 최대 메모리 증가 %.1fMB' % (time.time() - started, size / 1e6, peak * unit / 1e6)
    check(E, '7-3 전체 CSV 스트리밍', export_csv)

    def export_json():
        with post({'sql': 'SELECT * FROM %s.big_rows' % S, 'format': 'json', 'sort': {'column': 1, 'desc': True}}) as response:
            data = json.loads(response.read())
        assert len(data) == 300000 and data[0]['id'] == 300000, (len(data), data[0])
        return '300,000개 객체, 정렬 반영'
    check(E, '7-4 전체 JSON', export_json)

    def export_cancel():
        response = post({'sql': 'SELECT a.id FROM %s.big_rows a, %s.big_rows b WHERE a.grp = b.grp' % (S, S), 'format': 'csv'})
        threading.Timer(.3, lambda: app.db.cancel(cid)).start()
        try:
            while response.read(1 << 16): pass
            raise AssertionError('stream completed instead of being interrupted')
        except AssertionError:
            raise
        except Exception as e:
            kind = type(e).__name__
        finally:
            response.close()
        time.sleep(.5)
        last = app.store.read(cid, 'history', [])[-1]
        assert last['kind'] == 'export-stream' and last['status'] == 'error', last
        return '중단(%s), 감사: %s, %s행 후' % (kind, last['error'][:50], last.get('rowCount'))
    check(E, '7-5 내보내기 중단', export_cancel)

    def export_types():
        with post({'sql': 'SELECT * FROM %s.orders ORDER BY id' % S, 'format': 'json'}) as response:
            first = json.loads(response.read())[0]
        assert first['amount'] == '12.50' and first['created_at'] == '2026-10-01 09:30:00', first
        return 'flag=%r (엔진 기본 표현)' % first['flag']
    check(E, '7-6 값 형식', export_types)

    # 8. FK navigation / duplicate
    def references():
        lines = q('SELECT * FROM %s.order_lines ORDER BY id' % S)
        assert lines.get('source') == {'schema': S, 'table': 'order_lines'}, lines.get('source')
        to_order = q(js("(h,e,s)=>'SELECT *\\nFROM '+h.quoteIdent(e,s)+'.'+h.quoteIdent(e,'orders')+'\\nWHERE '+h.quoteIdent(e,'id')+' = '+h.sqlString(e,'1')", engine, S))
        back = q(js("(h,e,s)=>'SELECT *\\nFROM '+h.quoteIdent(e,s)+'.'+h.quoteIdent(e,'order_lines')+'\\nWHERE '+h.quoteIdent(e,'order_id')+' = '+h.sqlString(e,'1')", engine, S))
        assert len(to_order['rows']) == 1 and sorted(r[2] for r in back['rows']) == ['노트', '펜'], (to_order['rows'], back['rows'])
        return "문자열 리터럴 '1'로 정수 키 비교 정상"
    check(E, '8-1/8-2 FK 이동 SQL', references)

    def duplicate():
        r = q('SELECT * FROM %s.memo WHERE id = 1' % S); edit = r['edit']; names = [c['name'] for c in edit['columns']]
        values = [{'column': n, 'value': edit['values'][0][names.index(n) if False else [x if isinstance(x, str) else x['name'] for x in r['columns']].index(n)] or '',
                   'isNull': edit['values'][0][[x if isinstance(x, str) else x['name'] for x in r['columns']].index(n)] is None} for n in names if n != 'id']
        before = scalar(admin, 'SELECT MAX(id) FROM %s.memo' % S)
        p = app.action(cid, 'grid-preview', {'editToken': edit['token'], 'changes': [], 'deletes': [], 'inserts': [{'values': values}]})
        app.action(cid, 'confirm', {'token': p['token']})
        after = scalar(admin, 'SELECT MAX(id) FROM %s.memo' % S)
        assert after == before + 1, (before, after)
        try:
            app.action(cid, 'preview', {'sql': "INSERT INTO %s.orders (customer) VALUES ('x')" % S}); raise AssertionError('FK table write allowed')
        except ValueError as e:
            refused = str(e)
        return '새 id %s 자동 부여 / orders 거절: %s' % (after, refused[:40])
    check(E, '8-4/8-5 행 복제(서버 경로)', duplicate)

    # 9. Format
    def formatting():
        sql = ("select `customer`, ifnull(amount,0) a from %s.orders where id != 2 limit 2 -- 메모" % S if engine == 'mariadb'
               else "select amount::text, customer ilike '%%c%%' as m from %s.orders where note is distinct from null order by 1" % S)
        formatted = app.action(cid, 'format', {'sql': sql})['sql']
        assert q(sql)['rows'] == q(formatted)['rows'], formatted
        return formatted.replace('\n', ' ')[:90]
    check(E, '9-1/9-2 정렬 전후 결과 동일', formatting)

    # 10. Import into memo
    def imp(filename, data):
        return app.action(cid, 'import-preview', {'schema': S, 'table': 'memo', 'filename': filename, 'data': base64.b64encode(data).decode()})

    def import_csv():
        p = imp('memo.csv', '\ufefftitle,price,done,due,body\r\n가져오기 1,12.50,true,2026-11-01,"쉼표, ""따옴표"""\r\n가져오기 2,,false,,C:\\temp\\x\r\n'.encode())
        app.action(cid, 'confirm', {'token': p['token']})
        with admin.cursor() as cur:
            cur.execute("SELECT title, price, done, due, body FROM %s.memo WHERE title LIKE '가져오기%%' ORDER BY title" % S); rows = cur.fetchall()
        assert str(rows[0][1]) == '12.50' and str(rows[0][3]) == '2026-11-01' and rows[0][4] == '쉼표, "따옴표"', rows[0]
        assert rows[1][1] is None and rows[1][3] is None and rows[1][4] == 'C:\\temp\\x', rows[1]
        return 'DECIMAL 12.50 유지, 빈 칸 NULL, 백슬래시 유지'
    check(E, '10-1 CSV 가져오기', import_csv)

    def import_cp949_xlsx():
        p = imp('cp.csv', 'title,body\n한글 CP949,본문\n'.encode('cp949')); app.action(cid, 'confirm', {'token': p['token']})
        cells = [['<c r="A1" t="inlineStr"><is><t>title</t></is></c>', '<c r="B1" t="inlineStr"><is><t>due</t></is></c>', '<c r="C1" t="inlineStr"><is><t>done</t></is></c>', '<c r="D1" t="inlineStr"><is><t>price</t></is></c>'],
                 ['<c r="A2" t="inlineStr"><is><t>엑셀 행</t></is></c>', '<c r="B2" s="1"><v>46327</v></c>', '<c r="C2" t="b"><v>1</v></c>', '<c r="D2"><v>7.5</v></c>']]
        p = imp('memo.xlsx', xlsx(cells)); app.action(cid, 'confirm', {'token': p['token']})
        with admin.cursor() as cur:
            cur.execute("SELECT due, done, price FROM %s.memo WHERE title = '엑셀 행'" % S); due, done, price = cur.fetchone()
        assert scalar(admin, "SELECT COUNT(*) FROM %s.memo WHERE title = '한글 CP949'" % S) == 1
        assert str(due) == '2026-11-01' and done in (1, True) and str(price) == '7.50', (due, done, price)
        return 'CP949, XLSX 날짜·불리언·숫자'
    check(E, '10-2/10-3 CP949·XLSX', import_cp949_xlsx)

    def import_refusals():
        messages = []
        for filename, data in [('a.csv', ('title\n' + ''.join('t%d\n' % i for i in range(101))).encode()), ('a.csv', b'title,body\n,x\n')]:
            try: imp(filename, data); raise AssertionError('accepted ' + filename)
            except ValueError as e: messages.append(str(e)[:40])
        try:
            app.action(cid, 'import-preview', {'schema': S, 'table': 'orders', 'filename': 'o.csv', 'data': base64.b64encode(b'customer\nx\n').decode()})
            raise AssertionError('FK table import allowed')
        except ValueError as e:
            messages.append(str(e)[:40])
        hist = [h['kind'] for h in app.store.read(cid, 'history', [])]
        assert 'import-preview' in hist and 'confirm' in hist
        return ' / '.join(messages)
    check(E, '10-5~10-7 거절', import_refusals)

    def production_confirm():
        app.store.save_connection({'id': cid, 'environment': 'production'})
        try:
            p = imp('memo.csv', b'title\nprod\n')
            assert p.get('requiresConfirmName') is True, p.get('requiresConfirmName')
            return '가져오기 미리보기 requiresConfirmName=True'
        finally:
            app.store.save_connection({'id': cid, 'environment': 'development'})
    check(E, '10-8 운영 연결 이름 확인', production_confirm)
    run_changes(app, server, engine, cid, admin, password)
    admin.close()


def run_changes(app, server, engine, cid, admin, password):
    """0.5.0+ items: DDL with one confirmation, structure editor SQL, schema compare, dump backup/restore."""
    E = engine
    q = lambda sql: app.action(cid, 'query', {'sql': sql})
    execute = lambda sql: app.action(cid, 'execute', {'input': sql, 'inputType': 'sql'})
    confirm = lambda preview: app.action(cid, 'confirm', {'token': preview['token']})
    ident = lambda name: js('(h,e,n)=>h.quoteIdent(e,n)', engine, name)
    T = lambda name: ident(S) + '.' + ident(name)
    def columns(name):
        with admin.cursor() as cur:
            cur.execute("SELECT column_name FROM information_schema.columns WHERE table_schema = %s AND table_name = %s ORDER BY ordinal_position", (S, name))
            return [r[0] for r in cur.fetchall()]
    def tables():
        with admin.cursor() as cur:
            cur.execute("SELECT table_name FROM information_schema.tables WHERE table_schema = %s", (S,)); return sorted(r[0] for r in cur.fetchall())

    def ddl_single():
        p = execute('CREATE TABLE %s (id INT PRIMARY KEY, title VARCHAR(20) NOT NULL, at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP)' % T('ddl_items'))['preview']
        assert p['kind'] == 'ddl' and 'ddl_items' not in tables(), p['kind']
        r = confirm(p); assert r['ddl'] and 'ddl_items' in tables(), r
        with admin.cursor() as cur:cur.execute("INSERT INTO %s (id, title) VALUES (1,'a'),(2,'b')" % T('ddl_items'))
        p = execute('TRUNCATE TABLE %s' % T('ddl_items'))['preview']
        assert p['rows'][0][2] == 2 and '되돌릴 수 없습니다' in p['notice'], p['rows']
        confirm(p); assert scalar(admin, 'SELECT COUNT(*) FROM %s' % T('ddl_items')) == 0
        refused = []
        for sql in ('DROP DATABASE %s' % ident(S), 'CREATE TABLE %s (a INT DEFAULT SLEEP(1))' % T('bad'), 'CREATE TABLE %s (a INT)' % ('mysql.bad' if engine == 'mariadb' else 'pg_catalog.bad')):
            try: execute(sql); refused.append('NOT REFUSED ' + sql)
            except ValueError as e: refused.append(str(e)[:25])
        assert not any(x.startswith('NOT') for x in refused), refused
        return 'CREATE·TRUNCATE(현재 2행 표시) / 거절 3건'
    check(E, '11-1 DDL 단일 문장', ddl_single)

    def ddl_rename_modify():
        p = execute('ALTER TABLE %s RENAME TO %s' % (T('ddl_items'), ident('ddl_items2') if engine == 'mariadb' else ident('ddl_items2')))['preview']
        confirm(p); assert 'ddl_items2' in tables() and 'ddl_items' not in tables(), tables()
        execute_sql = ('ALTER TABLE %s MODIFY COLUMN title VARCHAR(40) NULL' if engine == 'mariadb' else 'ALTER TABLE %s ALTER COLUMN title TYPE varchar(40)') % T('ddl_items2')
        confirm(execute(execute_sql)['preview'])
        size = scalar(admin, "SELECT character_maximum_length FROM information_schema.columns WHERE table_schema=%s AND table_name='ddl_items2' AND column_name='title'", (S,))
        assert size == 40, size
        return '이름 없는 RENAME TO가 같은 DB/스키마에 남음, 길이 40'
    check(E, '11-2 RENAME·컬럼 변경', ddl_rename_modify)

    def ddl_script():
        good = execute('ALTER TABLE %s ADD COLUMN note VARCHAR(10) NULL;\nCREATE INDEX ix_ddl_note ON %s (note);\nALTER TABLE %s ADD COLUMN qty INT NULL' % (T('ddl_items2'), T('ddl_items2'), T('ddl_items2')))['preview']
        assert good['statementCount'] == 3 and len(good['rows']) == 3, good
        r = confirm(good); assert r['statements'] == 3 and columns('ddl_items2')[-2:] == ['note', 'qty'], columns('ddl_items2')
        bad = execute('ALTER TABLE %s ADD COLUMN extra INT NULL;\nALTER TABLE %s ADD COLUMN note INT NULL' % (T('ddl_items2'), T('ddl_items2')))['preview']
        try: confirm(bad); raise AssertionError('duplicate column applied')
        except ValueError as e: message = str(e)
        has_extra = 'extra' in columns('ddl_items2')
        if engine == 'postgres':assert not has_extra and '전체를 롤백' in message, (has_extra, message)
        else:assert has_extra and '앞의 1개 문장은 이미 적용' in message, (has_extra, message)
        return ('PG 전체 롤백' if engine == 'postgres' else 'MariaDB 부분 적용 안내') + ': ' + message[:50]
    check(E, '11-3 DDL 여러 문장', ddl_script)

    def editor():
        schema = app.action(cid, 'schema', {})
        memo = next(t for t in schema['tables'] if t['name'] == 'memo')
        draft = js('''(h,e,t)=>({name:t.name,columns:t.columns.map(c=>({original:c.name,name:c.name,type:c.columnType||c.type,nullable:c.nullable,default:h.editableDefault(e,c.default),comment:c.comment||'',drop:false}))
            .map(c=>c.name==='title'?{...c,comment:'제목 설명'}:c.name==='body'?{...c,name:'content'}:c.name==='price'?{...c,type:e==='mariadb'?'decimal(12,2)':'numeric(12,2)'}:c)
            .concat([{original:null,name:'tag',type:'varchar(30)',nullable:true,default:"'x'",comment:'태그',drop:false}]),
            indexes:[{original:null,name:'ix_memo_tag',columns:['tag'],unique:false,drop:false}]})''', engine, memo)
        r = js('(h,e,t,d)=>h.alterSql(e,t,d)', engine, memo, draft)
        assert not r['errors'] and r['statements'], r
        p = execute(';\n'.join(r['statements']))['preview']; confirm(p)
        after = columns('memo'); assert 'content' in after and 'tag' in after and 'body' not in after, after
        if engine == 'mariadb':
            ddl_text = scalar(admin, 'SHOW CREATE TABLE %s' % T('memo')) if False else None
            with admin.cursor() as cur:cur.execute('SHOW CREATE TABLE %s' % T('memo')); ddl_text = cur.fetchone()[1]
            assert 'AUTO_INCREMENT' in ddl_text and "COMMENT '제목 설명'" in ddl_text and 'decimal(12,2)' in ddl_text, ddl_text
        else:
            note = scalar(admin, "SELECT col_description('%s.memo'::regclass, 2)" % S)
            assert note == '제목 설명', note
        with admin.cursor() as cur:cur.execute("INSERT INTO %s (title) VALUES ('편집 후')" % T('memo'))
        assert scalar(admin, "SELECT tag FROM %s WHERE title = '편집 후'" % T('memo')) == 'x'
        return '%d개 문장: 이름 변경·타입·주석·컬럼/인덱스 추가, AUTO_INCREMENT/IDENTITY 유지' % len(r['statements'])
    check(E, '12-1 구조 편집기 SQL 실제 적용', editor)

    def compare_previous():
        app.action(cid, 'schema', {})
        r = app.action(cid, 'schema-compare', {'scope': S, 'target': {'previous': True}})
        changed = {c['table'] for c in r['changed']}
        assert 'memo' in changed, (changed, r['onlyLeft'], r['onlyRight'])
        return '지난 수집 대비 변경: ' + ', '.join(sorted(changed)) + ' / 새 테이블: ' + ', '.join(r['onlyRight'])
    check(E, '13-1 지난 수집과 비교', compare_previous)

    def http(path, body, content_type='application/json'):
        request = urllib.request.Request('http://127.0.0.1:%d/api/connections/%s/%s' % (server.server_port, cid, path), data=body,
                                         headers={'X-DB-Workbench': '1', 'Content-Type': content_type})
        return urllib.request.urlopen(request, timeout=300)

    def dump_restore():
        with http('dump-stream', json.dumps({'schema': S, 'password': password}).encode()) as response:dump = response.read()
        assert len(dump) > 100000, len(dump)
        if engine == 'mariadb':assert b'CREATE TABLE `memo`' in dump and password.encode() not in dump
        else:assert dump.startswith(b'PGDMP')
        before = scalar(admin, 'SELECT COUNT(*) FROM %s' % T('memo'))
        with admin.cursor() as cur:cur.execute("DELETE FROM %s WHERE title = '편집 후'" % T('memo'))
        with http('restore-upload?schema=%s&name=backup' % S, dump, 'application/octet-stream') as response:upload = json.loads(response.read())['upload']
        p = app.action(cid, 'restore-preview', {'upload': upload, 'password': ''})
        assert p['kind'] == 'restore' and p['rows'], p
        started = time.time(); confirm(p)
        assert scalar(admin, 'SELECT COUNT(*) FROM %s' % T('memo')) == before, 'restored row count'
        assert scalar(admin, 'SELECT COUNT(*) FROM %s' % T('big_rows')) == 300000
        return '덤프 %.1fMB, 복원 %.1fs, 요약 %s' % (len(dump) / 1e6, time.time() - started, p['rows'][:3])
    check(E, '14-1 덤프 백업 → 복원', dump_restore)

    def dump_wrong_password():
        try:
            with http('dump-stream', json.dumps({'schema': S, 'password': 'wrong-' + password[:3]}).encode()) as response:response.read()
            raise AssertionError('wrong password accepted')
        except urllib.error.HTTPError as e:
            body = e.read().decode(); assert password not in body; return 'HTTP %d: %s' % (e.code, json.loads(body)['error'][:60])
    check(E, '14-2 잘못된 비밀번호', dump_wrong_password)


def main():
    password = os.environ.get('DBW_LIVE_PASSWORD')
    if not password:
        sys.exit('DBW_LIVE_PASSWORD (and ports) must be set for disposable test servers.')
    with tempfile.TemporaryDirectory(prefix='dbw-live-') as root:
        server = make_server(Path(root) / 'state', 0); threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            for engine, var in (('mariadb', 'DBW_LIVE_MARIADB_PORT'), ('postgres', 'DBW_LIVE_POSTGRES_PORT')):
                run_engine(server.app, server, engine, int(os.environ[var]), password)
        finally:
            server.shutdown(); server.server_close()
    width = max(len(r[0]) for r in RESULTS)
    for item, engine, status, detail, took in RESULTS:
        print('%-4s %-8s %-*s %5.1fs  %s' % (status, engine, width, item, took, detail))
    failed = [r for r in RESULTS if r[2] != 'PASS']
    print('\n%d checks, %d failed' % (len(RESULTS), len(failed)))
    sys.exit(1 if failed else 0)


if __name__ == '__main__':
    main()
