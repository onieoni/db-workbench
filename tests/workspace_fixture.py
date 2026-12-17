"""Local browser fixture: real HTTP app/SQLite, synthetic metadata and AI responses."""
import base64
import contextlib
import hashlib
import re
import sqlite3
import sys
import tempfile
from pathlib import Path
from unittest.mock import patch
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from dbworkbench import providers, dumps
from dbworkbench.server import make_server
from test_ssh_host_keys import public_key
from test_transactions import Connection, Cursor

LIVE={}
class BrowserCursor(Cursor):
    def execute(self,sql,params=None):
        # MariaDB cancel boundary double: KILL QUERY <thread id> interrupts that fixture session.
        if sql.startswith('KILL QUERY'):LIVE[params[0]].interrupt();return self.raw.execute('SELECT 1')
        if sql.startswith('/* dbworkbench export columns */'):
            return self.raw.execute("SELECT name AS column_name, lower(type) AS data_type, 'NEVER' AS is_generated, NULL AS identity_generation, '' AS extra FROM pragma_table_info(?) ORDER BY cid",(params[1],))
        # SQLite exercises transaction changes; PostgreSQL table locking is a vendor boundary double.
        if sql.startswith("LOCK TABLE "):return self.raw.execute("SELECT 1")
        if params is not None:sql=re.sub(r'%%|%s',lambda match:'%' if match[0]=='%%' else '?',sql)
        return super().execute(sql,params)
    def fetchall(self):return self.raw.fetchall()

class BrowserConnection(Connection):
    def __init__(self,path):super().__init__(path);LIVE[id(self)]=self.raw
    def thread_id(self):return id(self)
    def cancel(self):self.raw.interrupt()  # PostgreSQL cancel boundary double.
    def cursor(self):return BrowserCursor(self.raw.cursor())

with tempfile.TemporaryDirectory(prefix='dbw-browser-') as root:
    dbpath=Path(root)/'fixture.db'
    with sqlite3.connect(dbpath) as conn:
        conn.execute('CREATE TABLE orders (id INTEGER PRIMARY KEY, customer TEXT, amount INTEGER)')
        conn.executemany('INSERT INTO orders VALUES (?,?,?)',[(i,'고객 '+str(i),i*1000) for i in range(1,151)])
        conn.execute('CREATE TABLE empty_table (id INTEGER PRIMARY KEY)')
        conn.execute('CREATE TABLE order_lines (id INTEGER PRIMARY KEY, order_id INTEGER, item TEXT)')
        conn.executemany('INSERT INTO order_lines VALUES (?,?,?)',[(1,2,'펜'),(2,2,'노트'),(3,5,'가방'),(4,None,'샘플')])
        conn.execute('CREATE TABLE domain_master (domain_id INTEGER, domain_name TEXT, domain_alias TEXT)')
        conn.execute("INSERT INTO domain_master VALUES (52,'aT','aT_2026'),(53,'bT','bT_2026')")
        conn.execute('CREATE TABLE genai (domain_id INTEGER, label TEXT)')
        conn.execute("INSERT INTO genai VALUES (52,'synthetic data')")
    server=make_server(Path(root)/'state',0)
    app=server.app
    # Keep the real confirmation API and file lookup, with no network or personal SSH files.
    app.ssh_host_keys.path=Path(root)/'.ssh'/'known_hosts'
    key=public_key(b'a')
    digest=hashlib.sha256(base64.b64decode(key.split()[1])).digest()
    fingerprint='SHA256:'+base64.b64encode(digest).decode().rstrip('=')
    app.memory_jobs.enabled=False
    app.memory_jobs.evaluator=lambda *args:dict(choice='new',confidence=.9,grounded=.4,relevant=.9,targetId=None,targetVersion=None,model='fixture-jev',policyVersion='fixture')
    app.memory_jobs.reviewer=lambda *args:dict(choice='uncertain',confidence=.5,grounded=.5,relevant=.9,targetId=None,targetVersion=None,model='fixture-review',policyVersion='fixture',clarification='고객 조회 위치는 항상 orders인가요?')
    schema={'collectedAt':'2026-10-06T12:00:00+09:00','tables':[
        dict(schema='main',name='orders',primaryKey=['id'],columns=[dict(name='id',type='integer',nullable=False),dict(name='customer',type='text',nullable=True),dict(name='amount',type='integer',nullable=True)]),
        dict(schema='main',name='empty_table',primaryKey=['id'],columns=[dict(name='id',type='integer',nullable=False)])]}
    if '--fk' in sys.argv:
        schema['tables'].append(dict(schema='main',name='order_lines',primaryKey=['id'],columns=[dict(name='id',type='integer',nullable=False),dict(name='order_id',type='integer',nullable=True),dict(name='item',type='text',nullable=True)],
            foreignKeys=[dict(table_schema='main',table_name='order_lines',column_name='order_id',referenced_table_schema='main',referenced_table_name='orders',referenced_column_name='id')]))
    if '--lookups' in sys.argv:
        schema['tables'] += [dict(schema='main',name='domain_master',primaryKey=['domain_id'],columns=[dict(name=n,type='integer' if n=='domain_id' else 'text',nullable=False) for n in ('domain_id','domain_name','domain_alias')]),dict(schema='main',name='genai',primaryKey=[],columns=[dict(name='domain_id',type='integer',nullable=False),dict(name='label',type='text',nullable=True)])]
    def write_ddl(cid,data):
        from dbworkbench import ddl
        tables={t['schema']+'.'+t['name']:{'ddl':'CREATE TABLE `'+t['name']+'` (\n  '+',\n  '.join('`'+c['name']+'` '+c['type'] for c in t['columns'])+'\n)','hash':t['name']} for t in data['tables']}
        app.store.write(cid,'ddl',ddl.snapshot({},tables,data.get('collectedAt'),len(tables)))
    for engine,name in [('mariadb','테스트 MariaDB'),('postgres','테스트 PostgreSQL')]:
        c=app.store.save_connection(dict(name=name,engine=engine,host='localhost',database='main',allowedSchemas=['main'],allowWrites=True))
        app.store.write(c['id'],'schema',schema);write_ddl(c['id'],schema)
    @contextlib.contextmanager
    def session(config,password,readonly=True,consistent=False,timeout=15):
        conn=BrowserConnection(dbpath)
        conn.raw.create_function('VERSION',0,lambda:'fixture '+config['host'])
        conn.raw.create_function('CONCAT',-1,lambda *args:None if None in args else ''.join(str(a) for a in args))
        if readonly:conn.raw.execute('PRAGMA query_only=ON')
        try:yield conn
        finally:LIVE.pop(id(conn),None);conn.raw.rollback();conn.raw.close()
    count=[0];knowledge_call=[None]
    def propose(provider,question,context,history,engine,**kwargs):
        if '--no-model' in sys.argv:raise ValueError(providers.NO_MODEL)
        count[0]+=1
        if question=='도메인 후보들 확인해줘':return {'text':'후보 확인','sql':'SELECT domain_id, domain_name, domain_alias FROM main.domain_master','lookup':True}
        if question=='genai 52 도메인 마이그레이션 SQL 파일로 줘':
            return {'text':'마이그레이션 파일을 만듭니다.','sql':None,'lookup':False,'exportPlan':[{'schema':'main','table':'genai','sql':'SELECT * FROM main.genai WHERE domain_id=52'}]}
        if question=='at 도메인 genai 데이터를 INSERT 쿼리로 뽑아줘':
            if 'INTERMEDIATE LOOKUP EVIDENCE' in context['text']:
                return {'text':'도메인 52의 INSERT 문장을 생성합니다.','sql':None,'lookup':False,'exportPlan':[{'schema':'main','table':'genai','sql':'SELECT * FROM main.genai WHERE domain_id=52'}]}
            return {'text':'도메인 이름과 별칭을 확인합니다.','sql':"SELECT domain_id, domain_name, domain_alias FROM main.domain_master WHERE LOWER(domain_alias) LIKE '%at%'",'lookup':True}

        if question=='고객 정보는 orders에서 조회해':
            return {'text':'고객 정보의 조회 위치를 확인했습니다.','sql':None,'memoryCandidates':[{'title':'고객 정보 조회','body':'고객 정보는 main.orders에서 조회한다.','kind':'data_location','tables':[{'schema':'main','name':'orders','columns':['customer']}],'evidence':[{'requestId':'CURRENT','quote':question}]}]}

        if question=='금액은 원 단위이고 예외는 없습니다.':
            return {'text':'설명한 금액 단위를 확인했습니다.','sql':'SELECT * FROM main.orders','memoryCandidates':[{'title':'주문 금액 단위','body':'main.orders.amount는 원 단위이며 예외는 없다.','kind':'business_rule','tables':[{'schema':'main','name':'orders','columns':['amount']}],'evidence':[{'requestId':'CURRENT','quote':question}]}]}
        if question=='고객 조회 위치를 기억해줘':
            app.memory_jobs.enabled=True
            return {'text':'관계 확인이 필요합니다.','sql':None,'memoryCandidates':[{'title':'고객 조회 위치','body':'고객은 orders에서 조회한다.','kind':'data_location','tables':[{'schema':'main','name':'orders','columns':['customer']}],'evidence':[{'requestId':'CURRENT','quote':question}]}]}
        if question=='항상 orders에서 조회해':
            return {'text':'확인 질문 문맥 연결됨' if any('고객 조회 위치는 항상 orders인가요?' in m.get('text','') for m in history) else '문맥 누락','sql':None}
        if kwargs.get('knowledge'):
            if question=='허용한 조회 결과를 확인하고 이어서 답해주세요.':return {'text':'조회 근거로 확인했습니다.','sql':None}
            if question.startswith('도메인 확인'):
                # The same history object means the chat loop is continuing after an automatic read.
                if knowledge_call[0] is history:return {'text':'자동 조회로 확인했습니다.','sql':None}
                knowledge_call[0]=history;return {'text':'주문 1을 확인합니다.','sql':'SELECT id FROM main.orders WHERE id=1','lookup':True}
        if question=='없는 컬럼 조회해줘':return {'text':'조회합니다.','sql':'SELECT missing FROM main.orders'}
        if question=='매출 상위 고객 보여줘':return {'text':'기간은 어떻게 할까요?','sql':None}
        if question=='전체 기간으로':
            if any('기간은 어떻게' in m.get('text','') for m in history):return {'text':'금액 상위 3명을 조회합니다.','sql':'SELECT customer, amount FROM main.orders ORDER BY amount DESC LIMIT 3'}
            return {'text':'어떤 질문의 기간인지 알려주세요.','sql':None}
        if question=='사용자 삭제해줘':return {'text':'id가 1인 사용자만 삭제할까요?','sql':None}
        if question=='응 그 사용자만':
            if any('id가 1인 사용자' in m.get('text','') for m in history):return {'text':'삭제 대상을 미리보기로 확인해 주세요.','sql':'DELETE FROM main.orders WHERE id=1'}
            return {'text':'어떤 사용자를 말씀하시는지 알려주세요.','sql':None}
        if question=='그 대상 조회해줘':return {'text':'조건에 맞는 사용자를 조회합니다.','sql':'SELECT * FROM main.orders WHERE id=1'}
        if '설명' in question:return {'text':'테이블을 조회하는 SQL입니다.','sql':None}
        return {'text':'현재 요청을 다시 해석했습니다.','sql':'SELECT '+str(count[0])+' AS generation'}
    def describe(provider,tables,relations,engine,**_):
        return {t['schema']+'.'+t['name']:{'summary':'주문과 고객 정보의 구조 설명','notes':'동일 컬럼명 관계 후보를 확인하세요.','questions':['이 테이블의 금액 단위와 업무상 예외는 무엇인가요?']} for t in tables}
    def collect_schema(cid):
        selected=app.store.connection(cid)['allowedSchemas']
        result={**schema,'tables':[t for t in schema['tables'] if t['schema'] in selected]}
        app.store.write(cid,'schema',result)
        write_ddl(cid,result)
        return result
    def discover_scopes(cid):
        result={'schemas':['main','archive'],'collectedAt':schema['collectedAt']}
        app.store.write(cid,'catalog',result)
        return result
    with patch.object(app.updates,'check',return_value={'currentVersion':'0.1.0','status':'current','latestVersion':'0.1.0'}), patch('dbworkbench.providers.describe_tables',describe), patch('dbworkbench.database.session',session), patch('dbworkbench.providers.available',return_value={'codex':'--no-model' not in sys.argv,'claude':'--no-model' not in sys.argv}), patch('dbworkbench.providers.propose',propose), patch.object(app.db,'_safe_write',return_value=None), patch.object(app.db,'schema',side_effect=collect_schema), patch.object(app.db,'discover_scopes',side_effect=discover_scopes), patch.object(dumps,'SEARCH_DIRS',[]):
        with patch('dbworkbench.ssh_host_keys._fetch', return_value=(key,'ssh-ed25519',fingerprint)):
            print(server.server_port,flush=True)
            try:server.serve_forever()
            finally:server.server_close()
