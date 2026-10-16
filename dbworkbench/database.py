"""Drivers, metadata and explicit preview/apply transaction boundary."""
import contextlib
import os
import re
import csv
import io
import math
import hashlib
import json
import secrets
import ssl
import threading
import time
from datetime import datetime, timezone, timedelta
import pymysql
import sqlglot
from . import ddl
from sqlglot import exp
from sqlglot.optimizer.scope import traverse_scope
from .sql_policy import analyze, ddl_nodes, render, MODIFY
from . import dumps
from .dialects import profile, normalize_runtime, validate_runtime
from .cell_edits import CellEdits, row_fingerprint
from .tunnel import target

def now(): return datetime.now(timezone.utc).isoformat()
def fingerprint(rows):
    return hashlib.sha256(json.dumps(sorted(json.dumps(list(r),default=str,ensure_ascii=False) for r in rows),ensure_ascii=False).encode()).hexdigest()

class PendingChanges:
    def __init__(self,ttl=300): self.ttl=ttl; self.items={}; self.lock=threading.Lock()
    def add(self,connection,revision,payload):
        with self.lock:
            self.items={k:v for k,v in self.items.items() if v[2]>time.time()}
            token=secrets.token_urlsafe(32)
            self.items[token]=(connection,revision,time.time()+self.ttl,payload)
            return token
    def take(self,token,connection,revision):
        with self.lock: item=self.items.pop(token,None)
        if item is None or item[:2]!=(connection,revision) or item[2]<=time.time():
            raise ValueError('미리보기가 만료되었거나 연결이 변경됐습니다. 다시 미리보기 하세요.')
        return item[3]

class VerifiedTLSConnection(pymysql.connections.Connection):
    def _request_authentication(self):
        if not self.server_capabilities & pymysql.constants.CLIENT.SSL:
            raise ValueError('서버가 TLS를 지원하지 않아 인증 정보를 전송하지 않았습니다.')
        return super()._request_authentication()

class TunnelTLSContext(ssl.SSLContext):
    def wrap_socket(self,*args,**kwargs):
        kwargs['server_hostname']=self.original_host
        return super().wrap_socket(*args,**kwargs)

@contextlib.contextmanager
def session(config,password,readonly=True,consistent=False,timeout=15):
    profile(config['engine'])
    with target(config) as (host,port):
        if config['engine']=='mariadb':
            import pymysql
            tls=None
            if config.get('tls')=='verify':
                tls=TunnelTLSContext(ssl.PROTOCOL_TLS_CLIENT); tls.original_host=config['host']
                tls.load_verify_locations(config['caFile']) if config.get('caFile') else tls.load_default_certs()
            driver=VerifiedTLSConnection if tls else pymysql.connect
            conn=driver(host=host,port=port,user=config['user'],password=password,database=config['database'] or None,
                charset='utf8mb4',connect_timeout=10,read_timeout=timeout+5,write_timeout=20,autocommit=False,ssl=tls,local_infile=False)
            try:
                with conn.cursor() as cur:
                    cur.execute('SET SESSION max_statement_time=%d'%int(timeout))
                    cur.execute('SET SESSION innodb_lock_wait_timeout=3')
                    if not readonly: cur.execute('SET SESSION TRANSACTION ISOLATION LEVEL SERIALIZABLE')
                    elif consistent:cur.execute('SET SESSION TRANSACTION ISOLATION LEVEL REPEATABLE READ')
                    cur.execute('START TRANSACTION READ ONLY' if readonly else 'START TRANSACTION')
                yield conn
            finally:
                with contextlib.suppress(Exception): conn.rollback()
                with contextlib.suppress(Exception): conn.close()
        else:
            import psycopg
            opts=dict(host=config['host'] if config.get('tls')=='verify' else host,port=port,user=config['user'],password=password,
                dbname=config['database'],connect_timeout=10,sslmode='verify-full' if config.get('tls')=='verify' else 'disable')
            if host!=config['host'] and config.get('tls')=='verify': opts['hostaddr']=host
            if config.get('caFile') and config.get('tls')=='verify': opts['sslrootcert']=config['caFile']
            conn=psycopg.connect(**opts)
            try:
                if consistent:conn.isolation_level=psycopg.IsolationLevel.REPEATABLE_READ
                conn.read_only=readonly
                # Transaction-local settings also work with proxies rejecting startup options.
                conn.execute('SET LOCAL statement_timeout = %d'%(int(timeout)*1000))
                conn.execute('SET LOCAL lock_timeout = 3000')
                # Explicit search path avoids accidentally reading an unrelated schema.
                from psycopg import sql
                schemas=config.get('allowedSchemas') or ['public']
                conn.execute(sql.SQL('SET LOCAL search_path TO {}').format(sql.SQL(',').join(sql.Identifier(s) for s in schemas)))
                yield conn
            finally:
                with contextlib.suppress(Exception): conn.rollback()
                with contextlib.suppress(Exception): conn.close()

MAX_OFFSET=100000
# Full exports stream with an unbuffered cursor under their own bounds; reads elsewhere keep 15 s / 500 rows.
EXPORT_TIMEOUT=300
EXPORT_MAX_ROWS=1000000

def result_source(c,qualified):
    """The table behind a plain single-table read (all result columns are that table's columns), else None.
    The browser uses it to follow FK references from a result row."""
    try:tree=sqlglot.parse_one(qualified,read='mysql' if c['engine']=='mariadb' else 'postgres')
    except Exception:return None
    if not isinstance(tree,exp.Select) or any(tree.args.get(k) for k in ('with','with_','joins','group','having','distinct','qualify')):return None
    if any(isinstance(n,(exp.Subquery,exp.Union,exp.AggFunc,exp.Window)) for n in tree.walk()):return None
    tables=list(tree.find_all(exp.Table))
    if len(tables)!=1 or not tables[0].db or tables[0].db not in c.get('allowedSchemas',[]):return None
    # Aliased projections are exp.Alias, so result names equal table column names here.
    if not all(isinstance(e,exp.Star) or isinstance(e,exp.Column) and e.table in ('',tables[0].alias_or_name) for e in tree.expressions):return None
    return {'schema':tables[0].db,'table':tables[0].name}

def stream_cursor(conn,engine):
    # Unbuffered (MariaDB) / server-side (PostgreSQL) cursors keep a large export out of app memory.
    if engine=='mariadb' and isinstance(conn,pymysql.connections.Connection):return conn.cursor(pymysql.cursors.SSCursor)
    if engine=='postgres' and hasattr(conn,'pgconn'):return conn.cursor(name='dbworkbench_export')
    return conn.cursor()

def export_value(v):
    # Same text the grid shows (JSON default=str), plus readable binary and JSON values.
    if v is None or isinstance(v,(bool,int)):return v
    if isinstance(v,float):return v if math.isfinite(v) else str(v)
    if isinstance(v,(bytes,bytearray,memoryview)):return '0x'+bytes(v).hex()
    if isinstance(v,(dict,list)):return json.dumps(v,ensure_ascii=False)
    return str(v)

def csv_bytes(rows,header=None):
    out=io.StringIO();w=csv.writer(out,lineterminator='\r\n')
    # BOM lets Excel open UTF-8 (Korean) text correctly; matches the in-browser CSV download.
    if header is not None:out.write('\ufeff');w.writerow(header)
    for row in rows:w.writerow(['' if v is None else 'true' if v is True else 'false' if v is False else v for v in map(export_value,row)])
    return out.getvalue().encode()

def json_bytes(columns,rows,first):
    # One JSON array streamed as "[", objects separated by ",", then "]".
    items=[json.dumps(dict(zip(columns,map(export_value,row))),ensure_ascii=False) for row in rows]
    return (('[\n' if first else ',\n')+',\n'.join(items)).encode()

def fetch(conn,sql,params=None,limit=501,offset=0):
    with conn.cursor() as cur:
        cur.execute(sql,params)
        cols=[d[0] for d in cur.description] if cur.description else []
        # Paging re-runs the validated SQL unchanged and skips rows client-side; the SQL is never rewritten.
        skipped=0
        while cols and skipped<offset:
            chunk=cur.fetchmany(min(1000,offset-skipped))
            if not chunk:break
            skipped+=len(chunk)
        rows=cur.fetchmany(limit) if cols else []
        return {'columns':cols,'rows':[list(r) for r in rows],'truncated':len(rows)>500,'rowCount':min(len(rows),500),'offset':offset}

def records(conn,sql,params=()):
    with conn.cursor() as cur:
        cur.execute(sql,params)
        names=[d[0].lower() for d in cur.description]
        return [dict(zip(names,row)) for row in cur.fetchall()]

def runtime_info(conn,engine):
    profile(engine)
    query=("SELECT VERSION() AS version, @@SESSION.sql_mode AS sqlMode, @@SESSION.character_set_connection AS characterSet, @@SESSION.collation_connection AS collation, @@lower_case_table_names AS lowerCaseTableNames" if engine=='mariadb' else
           """SELECT current_setting('server_version') AS version, current_setting('standard_conforming_strings') AS "standardConformingStrings", current_setting('server_encoding') AS "characterSet", (SELECT datcollate FROM pg_catalog.pg_database WHERE datname=current_database()) AS collation""")
    result=fetch(conn,'/* dbworkbench runtime */ '+query,limit=1)
    return normalize_runtime(engine,dict(zip(result['columns'],result['rows'][0])) if result['rows'] else {})

def qualify_read(conn,c,p):
    tree=p['tree'].copy()
    tables=[node for scope in traverse_scope(tree) for node in scope.sources.values() if isinstance(node,exp.Table)]
    schemas=c.get('allowedSchemas') or ([c['database']] if c['engine']=='mariadb' else ['public'])
    for table in tables:
        if table.db: continue
        if c['engine']=='mariadb':
            if not c['database']:raise ValueError('기본 데이터베이스가 없습니다. DB명.테이블명으로 지정하거나 연결 설정에서 기본 DB를 선택하세요.')
            if c['database'] not in schemas:raise ValueError('기본 데이터베이스가 허용 목록에 없습니다.')
            chosen=c['database']
        else:
            marks=','.join(['%s']*len(schemas))
            found=records(conn,'SELECT table_schema,table_name FROM information_schema.tables WHERE table_name=%s AND table_schema IN ('+marks+')',[table.name]+schemas)
            chosen=next((s for s in schemas if any(r['table_schema']==s for r in found)),None)
            if not chosen:raise ValueError('허용된 스키마에서 테이블을 찾을 수 없습니다: '+table.name)
        table.set('db',exp.to_identifier(chosen,quoted=True))
    return tree.sql(dialect='mysql' if c['engine']=='mariadb' else 'postgres')

MAX_SCRIPT_BYTES=2*1024*1024
MAX_SCRIPT_STATEMENTS=1000
MAX_SCRIPT_READS=20
MAX_SCRIPT_ROWS=1000
MAX_DDL_STATEMENTS=50
WRITE_LABELS={'insert':'INSERT','update':'UPDATE','delete':'DELETE'}

class Database:
    def __init__(self,store): self.store=store; self.pending=PendingChanges(); self.cell_edits=CellEdits(); self.running={}; self.running_lock=threading.Lock()
    @contextlib.contextmanager
    def _cancellable(self,cid,c,conn):
        # Registered only while the read runs; the entry lock keeps the connection open (and its
        # MariaDB thread id unreused) until an in-flight cancel finishes.
        thread_id=getattr(conn,'thread_id',None)
        item={'engine':c['engine'],'conn':conn,'threadId':thread_id() if c['engine']=='mariadb' and callable(thread_id) else None,'lock':threading.Lock(),'done':False,'cancelled':False}
        with self.running_lock:self.running.setdefault(cid,[]).append(item)
        try:yield item
        except Exception as e:
            # Only a driver error after a cancel is the cancellation; the app's own errors (e.g. the export row
            # limit) keep their message even when a cancel arrived meanwhile.
            if item['cancelled'] and not isinstance(e,ValueError):raise ValueError('사용자가 조회를 취소했습니다.') from e
            raise
        finally:
            with item['lock']:item['done']=True
            with self.running_lock:self.running[cid].remove(item)
    def cancel(self,cid):
        c=self.config(cid)
        with self.running_lock:items=list(self.running.get(cid,()))
        cancelled=0
        for item in items:
            with item['lock']:
                if item['done']:continue
                # Flag first: the driver error can surface before this call returns.
                item['cancelled']=True
                try:
                    if item['engine']=='postgres':
                        conn=item['conn'];(getattr(conn,'cancel_safe',None) or conn.cancel)()
                    else:
                        if item['threadId'] is None:raise ValueError('취소할 조회의 세션을 확인하지 못했습니다.')
                        # KILL QUERY stops only the statement; the read-only session then rolls back as usual.
                        with session(c,self.store.password(cid)) as killer,killer.cursor() as cur:cur.execute('KILL QUERY %s',(item['threadId'],))
                except Exception:
                    item['cancelled']=False;raise
                cancelled+=1
        return {'cancelled':cancelled}
    def config(self,cid): return self.store.connection(cid)
    def _runtime(self,cid,config,conn,check=True):
        facts=runtime_info(conn,config['engine'])
        self.store.write(cid,'dialect-runtime',{'engine':config['engine'],'connectionRevision':config['revision'],'runtime':facts,'collectedAt':now()})
        if check:validate_runtime(config['engine'],facts)
        return facts
    def policy(self,cid,sql,row_cap=501):
        c=self.config(cid)
        schemas=c.get('allowedSchemas',[])
        if not schemas:raise ValueError('왼쪽 탐색기에서 조회할 DB/스키마를 먼저 선택하세요.')
        p=analyze(sql,c['engine'],schemas,row_cap)
        if p['kind'] not in ('read','ddl') and not p['schema']:
            if c['engine']=='mariadb' and not c['database']:
                raise ValueError('기본 데이터베이스가 없습니다. DB명.테이블명으로 지정하거나 연결 설정에서 기본 DB를 선택하세요.')
            table=next(p['tree'].find_all(exp.Table))
            table.set('db',exp.to_identifier(c['database'] if c['engine']=='mariadb' else schemas[0],quoted=True))
            p=analyze(p['tree'].sql(dialect='mysql' if c['engine']=='mariadb' else 'postgres'),c['engine'],schemas)
        if p['kind']=='ddl':
            # Name the DB/schema explicitly so the preview and the run act on the same object.
            nodes=[n for n in ddl_nodes(p['tree']) if not n.args.get('db')]
            # MariaDB moves a table renamed to an unqualified name into the default DB; keep it in the source DB.
            renames=[r.this for r in p['tree'].find_all(exp.AlterRename) if isinstance(r.this,exp.Table) and not r.this.args.get('db')] if c['engine']=='mariadb' else []
            if nodes or renames:
                if c['engine']=='mariadb' and not c['database'] and nodes:raise ValueError('기본 데이터베이스가 없습니다. DB명.테이블명으로 지정하세요.')
                for n in nodes:n.set('db',exp.to_identifier(c['database'] if c['engine']=='mariadb' else schemas[0],quoted=True))
                for n in renames:n.set('db',ddl_nodes(p['tree'])[0].args['db'].copy())
                p=analyze(render(p['tree'],'mysql' if c['engine']=='mariadb' else 'postgres'),c['engine'],schemas)
        return p
    def test(self,cid):
        return self.test_config(self.config(cid),self.store.password(cid))
    def test_config(self,config,password):
        with session(config,password) as conn:
            facts=runtime_info(conn,config['engine']);validate_runtime(config['engine'],facts)
            return {'ok':True,'version':facts.get('version'),'runtime':facts}
    def discover_scopes(self,cid):
        c=self.config(cid)
        with session(c,self.store.password(cid),readonly=True) as conn:
            rows=records(conn,'SELECT schema_name AS name FROM information_schema.schemata ORDER BY schema_name')
        def visible(name):
            return (name not in ('information_schema','mysql','performance_schema','sys') if c['engine']=='mariadb'
                    else name!='information_schema' and not name.startswith('pg_'))
        names=sorted({r['name'] for r in rows if isinstance(r.get('name'),str) and visible(r['name'])})
        output={'schemas':names,'collectedAt':now()}
        self.store.write(cid,'catalog',output)
        return output
    @staticmethod
    def _uncap(c,sql):
        # Stored AI SQL carries the automatic first-page LIMIT 501; drop only that outer cap when paging.
        dialect='mysql' if c['engine']=='mariadb' else 'postgres'
        try:tree=sqlglot.parse_one(sql,read=dialect)
        except Exception:return sql
        limit=tree.args.get('limit') if isinstance(tree,exp.Select) else None
        if limit is not None and isinstance(limit.expression,exp.Literal) and limit.expression.this=='501' and not tree.args.get('offset'):
            tree.set('limit',None);return tree.sql(dialect=dialect)
        return sql
    @staticmethod
    def _filtered(c,sql,condition):
        # Result filter, like DBeaver's WHERE box. The condition is parsed as one expression (never spliced as text)
        # and the combined SQL then goes through the full read policy. Plain single-table reads get the condition
        # in their own WHERE (so a table view filters the whole table and stays editable); anything else is
        # filtered as a derived table, so the condition sees result column names.
        if not isinstance(condition,str) or not condition.strip() or len(condition)>2000:raise ValueError('필터 조건은 1~2,000자로 입력하세요.')
        dialect='mysql' if c['engine']=='mariadb' else 'postgres'
        try:cond=sqlglot.condition(condition.strip(),dialect=dialect)
        except Exception as e:raise ValueError('필터 조건을 해석하지 못했습니다. WHERE 뒤에 올 조건만 입력하세요: '+str(e)[:160]) from e
        tree=sqlglot.parse_one(sql,read=dialect)
        plain=isinstance(tree,exp.Select) and not any(tree.args.get(k) for k in ('with','with_','joins','group','having','distinct','qualify','offset')) \
            and not any(isinstance(n,(exp.AggFunc,exp.Window,exp.Subquery)) for n in tree.walk()) \
            and all(isinstance(e,exp.Star) or (isinstance(e,exp.Column) and not e.args.get('alias')) for e in tree.expressions)
        if plain:
            where=tree.args.get('where')
            tree.set('where',exp.Where(this=exp.and_(exp.Paren(this=where.this),exp.Paren(this=cond)) if where else cond))
        else:
            tree=exp.select('*').from_(tree.subquery('dbw_filtered')).where(cond)
        return tree.sql(dialect=dialect)
    def _read_plan(self,cid,sql,offset,sort,filter,row_cap):
        if sort is not None and (not isinstance(sort,dict) or set(sort)!={'column','desc'} or type(sort['column']) is not int or not 1<=sort['column']<=4096 or type(sort['desc']) is not bool):
            raise ValueError('정렬 조건을 확인하세요.')
        c=self.config(cid)
        if offset or filter is not None:sql=self._uncap(c,sql)
        if filter is not None:sql=self._filtered(c,sql,filter)
        p=self.policy(cid,sql,row_cap)
        if p['kind']!='read': raise ValueError('변경 SQL은 미리보기 후 적용하세요.')
        # Grid sort replaces the outer ORDER BY with a result-column position, like DBeaver's server-side ordering:
        # a user LIMIT then keeps the first rows by the new order. Positions avoid quoting result names.
        # NULL sorts as the smallest value on both engines (MariaDB's native rule).
        if sort:p['tree'].set('order',exp.Order(expressions=[exp.Ordered(this=exp.Literal.number(sort['column']),desc=sort['desc'],nulls_first=not sort['desc'])]))
        return c,p,sql
    def query(self,cid,sql,offset=0,sort=None,filter=None):
        if type(offset) is not int or offset<0 or offset%500 or offset>MAX_OFFSET:raise ValueError('다음 행은 500행 단위로 최대 100,000행까지 조회할 수 있습니다.')
        c,p,sql=self._read_plan(cid,sql,offset,sort,filter,offset+501)
        with session(c,self.store.password(cid)) as conn:
            self._runtime(cid,c,conn)
            with self._cancellable(cid,c,conn):qualified=qualify_read(conn,c,p);r=fetch(conn,qualified,offset=offset)
        r['rows']=r['rows'][:500]
        source=result_source(c,qualified)
        if source:r['source']=source
        # A filtered tab's follow-up questions refer to the filtered read, not the original SQL.
        if filter is not None:r['viewSql']=sql
        # Editing is optional: absent/stale metadata must never break a successful read.
        with contextlib.suppress(Exception):
            self.cell_edits.attach(c,qualified,r,self.store.read(cid,'schema',{}))
        return r
    def count(self,cid,sql,filter=None):
        # Rows of the whole (filtered) result, without the page cap; the COUNT wrapper is validated as a read again.
        c,p,_=self._read_plan(cid,sql,0,None,filter,None)
        dialect='mysql' if c['engine']=='mariadb' else 'postgres'
        p=self.policy(cid,exp.select(exp.Count(this=exp.Star()).as_('row_count')).from_(p['tree'].subquery('dbw_count')).sql(dialect=dialect),None)
        with session(c,self.store.password(cid)) as conn:
            self._runtime(cid,c,conn)
            with self._cancellable(cid,c,conn):r=fetch(conn,qualify_read(conn,c,p),limit=1)
        return {'rowCount':r['rows'][0][0] if r['rows'] else 0}
    def export(self,cid,sql,fmt,sort=None,filter=None,stats=None):
        """Stream the whole (sorted/filtered) read as CSV or JSON bytes. Validation, connection and the first fetch
        happen before the first yield, so callers can still report those errors normally."""
        if fmt not in ('csv','json'):raise ValueError('전체 내보내기는 CSV 또는 JSON만 지원합니다.')
        c,p,_=self._read_plan(cid,sql,0,sort,filter,None)
        stats=stats if stats is not None else {}
        with session(c,self.store.password(cid),timeout=EXPORT_TIMEOUT) as conn:
            self._runtime(cid,c,conn)
            with self._cancellable(cid,c,conn) as running,stream_cursor(conn,c['engine']) as cur:
                cur.execute(qualify_read(conn,c,p))
                columns=[d[0] for d in cur.description];rows=cur.fetchmany(1000);stats['rows']=0
                yield csv_bytes([],columns) if fmt=='csv' else b''
                first=True
                while rows:
                    # A driver cancel only stops a statement that is executing; between streamed fetches
                    # (PostgreSQL server-side cursor) the flag is what stops the export.
                    if running['cancelled']:raise ValueError('사용자가 조회를 취소했습니다.')
                    stats['rows']+=len(rows)
                    if stats['rows']>EXPORT_MAX_ROWS:raise ValueError('내보내기는 최대 1,000,000행까지입니다. 필터로 범위를 줄이세요.')
                    yield csv_bytes(rows) if fmt=='csv' else json_bytes(columns,rows,first)
                    first=False;rows=cur.fetchmany(1000)
                if fmt=='json':yield b'[]\n' if first else b'\n]\n'
    def explain(self,cid,sql):
        # Plain EXPLAIN (never ANALYZE) shows the optimizer's plan without running the read; it still uses the
        # validated SQL, the read-only session, and the statement timeout.
        c=self.config(cid);dialect='mysql' if c['engine']=='mariadb' else 'postgres'
        p=self.policy(cid,sql)
        if p['kind']!='read':raise ValueError('실행 계획은 조회 SQL만 볼 수 있습니다.')
        if sqlglot.parse_one(sql,read=dialect).args.get('limit') is None:p['tree'].set('limit',None)  # drop the automatic row cap
        with session(c,self.store.password(cid)) as conn:
            self._runtime(cid,c,conn)
            with self._cancellable(cid,c,conn):
                qualified=qualify_read(conn,c,p);r=fetch(conn,'EXPLAIN '+qualified)
        r['rows']=r['rows'][:500];r['explain']=True;r['sql']=qualified
        return r
    def schema(self,cid):
        c=self.config(cid); schemas=c.get('allowedSchemas',[])
        if not schemas:
            output={'tables':[],'collectedAt':now()}
            self.store.write(cid,'schema',output)
            return output
        marks=','.join(['%s']*len(schemas)); result={}
        with session(c,self.store.password(cid)) as conn:
            # Full type, extra (auto_increment, ON UPDATE) and comment feed the table structure editor.
            detail=',col.column_type,col.extra,col.column_comment' if c['engine']=='mariadb' else ''
            cols=records(conn,f'''SELECT col.table_schema,col.table_name,col.column_name,col.data_type,col.is_nullable,col.column_default,col.is_generated,col.character_set_name,col.collation_name{detail}
              FROM information_schema.columns col JOIN information_schema.tables tbl
              ON tbl.table_schema=col.table_schema AND tbl.table_name=col.table_name
              WHERE col.table_schema IN ({marks}) AND tbl.table_type='BASE TABLE'
              ORDER BY col.table_schema,col.table_name,col.ordinal_position''',schemas)
            if c['engine']=='postgres':
                pg_types={(r['table_schema'],r['table_name'],r['column_name']):r for r in records(conn,f'''SELECT n.nspname AS table_schema,c.relname AS table_name,a.attname AS column_name,
                  pg_catalog.format_type(a.atttypid,a.atttypmod) AS column_type,pg_catalog.col_description(c.oid,a.attnum) AS column_comment
                  FROM pg_catalog.pg_attribute a JOIN pg_catalog.pg_class c ON a.attrelid=c.oid JOIN pg_catalog.pg_namespace n ON c.relnamespace=n.oid
                  WHERE n.nspname IN ({marks}) AND a.attnum>0 AND NOT a.attisdropped AND c.relkind IN ('r','p')''',schemas)}
                for col in cols:
                    extra=pg_types.get((col['table_schema'],col['table_name'],col['column_name']),{})
                    col['column_type']=extra.get('column_type');col['column_comment']=extra.get('column_comment')
            for col in cols:
                key=(col['table_schema'],col['table_name'])
                t=result.setdefault(key,{'schema':key[0],'name':key[1],'columns':[],'primaryKey':[],'foreignKeys':[],'indexes':[]})
                t['columns'].append({'name':col['column_name'],'type':col['data_type'],'nullable':col['is_nullable']=='YES','default':col['column_default'],'generated':col.get('is_generated')=='ALWAYS','characterSet':col.get('character_set_name'),'collation':col.get('collation_name'),
                                     'columnType':col.get('column_type'),'extra':col.get('extra') or '','comment':col.get('column_comment') or ''})
            keys=records(conn,f'''SELECT k.table_schema,k.table_name,k.column_name FROM information_schema.table_constraints t
              JOIN information_schema.key_column_usage k ON t.constraint_name=k.constraint_name AND t.table_schema=k.table_schema AND t.table_name=k.table_name
              WHERE t.constraint_type='PRIMARY KEY' AND t.table_schema IN ({marks}) ORDER BY k.ordinal_position''',schemas)
            for k in keys:
                if (k['table_schema'],k['table_name']) in result:result[(k['table_schema'],k['table_name'])]['primaryKey'].append(k['column_name'])
            if c['engine']=='mariadb':
                fks=records(conn,f'''SELECT table_schema,table_name,column_name,referenced_table_schema,referenced_table_name,referenced_column_name
                  FROM information_schema.key_column_usage WHERE referenced_table_name IS NOT NULL AND table_schema IN ({marks})''',schemas)
                indexes=records(conn,f'''SELECT table_schema,table_name,index_name,column_name,non_unique FROM information_schema.statistics
                  WHERE table_schema IN ({marks}) ORDER BY index_name,seq_in_index''',schemas)
            else:
                fks=records(conn,f'''SELECT k.table_schema,k.table_name,k.column_name,ccu.table_schema AS referenced_table_schema,
                 ccu.table_name AS referenced_table_name,ccu.column_name AS referenced_column_name
                 FROM information_schema.key_column_usage k JOIN information_schema.referential_constraints rc
                 ON k.constraint_schema=rc.constraint_schema AND k.constraint_name=rc.constraint_name
                 JOIN information_schema.key_column_usage ccu ON ccu.constraint_schema=rc.unique_constraint_schema
                 AND ccu.constraint_name=rc.unique_constraint_name AND ccu.ordinal_position=k.position_in_unique_constraint
                 WHERE k.table_schema IN ({marks})''',schemas)
                indexes=records(conn,f'''SELECT schemaname AS table_schema,tablename AS table_name,indexname AS index_name,indexdef
                 FROM pg_catalog.pg_indexes WHERE schemaname IN ({marks})''',schemas)
            for field,items in [('foreignKeys',fks),('indexes',indexes)]:
                for row in items:
                    t=result.get((row['table_schema'],row['table_name']))
                    if t is not None: t[field].append(row)
            ddl_tables=ddl.collect(conn,c['engine'],records,list(result.values()))
            self._runtime(cid,c,conn,check=False)
        output={'tables':list(result.values()),'collectedAt':now()}
        self.store.write(cid,'schema',output)
        snap=ddl.snapshot(self.store.read(cid,'ddl',{}),ddl_tables,output['collectedAt'],len(result))
        self.store.write(cid,'ddl',snap)
        return {**output,'ddlChanges':snap['changes']}
    def _safe_write(self,c,conn,p):
        schema=p['schema'] or (c['database'] if c['engine']=='mariadb' else (c.get('allowedSchemas') or ['public'])[0])
        table=p['table']
        if c['engine']=='mariadb':
            info=records(conn,'SELECT engine,table_type FROM information_schema.tables WHERE table_schema=%s AND table_name=%s',(schema,table))
            if not info or info[0]['engine']!='InnoDB' or info[0]['table_type']!='BASE TABLE': raise ValueError('변경은 InnoDB 기본 테이블만 지원합니다.')
            triggers=records(conn,'SELECT trigger_name FROM information_schema.triggers WHERE event_object_schema=%s AND event_object_table=%s',(schema,table))
            fks=records(conn,'''SELECT constraint_name FROM information_schema.key_column_usage WHERE referenced_table_name IS NOT NULL
             AND ((table_schema=%s AND table_name=%s) OR (referenced_table_schema=%s AND referenced_table_name=%s))''',(schema,table,schema,table))
            if triggers or fks: raise ValueError('트리거 또는 FK가 연결된 테이블 변경은 첫 버전에서 지원하지 않습니다.')
        else:
            info=records(conn,'''SELECT c.oid,c.relkind FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON c.relnamespace=n.oid
             WHERE n.nspname=%s AND c.relname=%s''',(schema,table))
            if not info or info[0]['relkind']!='r':raise ValueError('변경은 일반 테이블만 지원합니다.')
            oid=info[0]['oid']
            triggers=records(conn,'SELECT oid FROM pg_catalog.pg_trigger WHERE tgrelid=%s OR tgconstrrelid=%s',(oid,oid))
            rules=records(conn,'SELECT oid FROM pg_catalog.pg_rewrite WHERE ev_class=%s',(oid,))
            inherits=records(conn,'SELECT inhrelid FROM pg_catalog.pg_inherits WHERE inhrelid=%s OR inhparent=%s',(oid,oid))
            if triggers or rules or inherits: raise ValueError('트리거·FK·규칙·상속이 있는 테이블 변경은 첫 버전에서 지원하지 않습니다.')
        pk=records(conn,'''SELECT k.column_name FROM information_schema.table_constraints t JOIN information_schema.key_column_usage k
         ON t.constraint_name=k.constraint_name AND t.table_schema=k.table_schema AND t.table_name=k.table_name
         WHERE t.constraint_type='PRIMARY KEY' AND t.table_schema=%s AND t.table_name=%s''',(schema,table))
        if not pk: raise ValueError('기본키가 있는 테이블만 변경할 수 있습니다.')
    def _check_grid_rows(self,conn,plans,confirm=False):
        suffix=' FOR UPDATE' if confirm else ''
        for item in plans:
            params=item['parameters']
            if item.get('kind')=='insert':
                # Omitted keys come from DB defaults and are checked by the DB itself at apply time.
                if 'newKeys' in params and fetch(conn,params['previewSql']+suffix,params['newKeys'],limit=101)['rows']:
                    raise ValueError('추가할 행의 기본키가 이미 존재합니다.')
                continue
            r=fetch(conn,params['previewSql']+suffix,params['previewParams'],limit=101)
            if (r['columns']!=item['columns'] or len(r['rows'])!=1 or
                    row_fingerprint(r['rows'][0])!=row_fingerprint(item['row'])):
                raise ValueError(('미리보기 이후' if confirm else '조회 이후')+' 대상 데이터가 바뀌었습니다. 다시 조회한 뒤 편집하세요.')
            if 'newKeys' in params:
                collision=fetch(conn,params['previewSql']+suffix,params['newKeys'],limit=101)
                if collision['rows']:raise ValueError('변경할 기본키가 이미 존재합니다. 기본키 교환은 지원하지 않습니다.')

    @staticmethod
    def _confirm_name(c):
        # Every change preview on a production connection asks for the connection name before it applies.
        return c['name'] if c['environment']=='production' else None
    def grid_preview(self,cid,data):
        c=self.config(cid);plans,changes=self.cell_edits.batch(c,data)
        with session(c,self.store.password(cid)) as conn:
            self._runtime(cid,c,conn)
            for item in plans:self._safe_write(c,conn,self.policy(cid,item['sql']))
            self._check_grid_rows(conn,plans)
        sql=';\n'.join(item['sql'] for item in plans)
        token=self.pending.add(cid,c['revision'],{'sql':sql,'gridPlans':plans,'requireName':self._confirm_name(c)})
        return {'token':token,'sql':sql,'requiresConfirmName':self._confirm_name(c) is not None,'kind':'update' if all(p.get('kind','update')=='update' for p in plans) else 'grid','rowCount':len(plans),'changes':changes,
                'columns':['행','컬럼','변경 전','변경 후'],
                'rows':[[v['row'],v['column'],v['before'],v['after']] for v in changes],
                'expiresAt':(datetime.now(timezone.utc)+timedelta(seconds=300)).isoformat(),
                'notice':'아직 DB에 반영하지 않았습니다. 확인하면 셀 변경·행 삭제·행 추가를 한 트랜잭션으로 적용합니다. 하나라도 실패하면 전체를 롤백합니다. 새 행에서 비워 둔 컬럼은 DB 기본값을 사용합니다.'}

    def _confirm_grid(self,cid,c,payload):
        plans=payload['gridPlans']
        policies=[self.policy(cid,item['sql']) for item in plans]
        with session(c,self.store.password(cid),readonly=False) as conn:
            self._runtime(cid,c,conn)
            if c['engine']=='postgres':
                with conn.cursor() as cur:cur.execute('LOCK TABLE '+policies[0]['target']+' IN SHARE ROW EXCLUSIVE MODE')
            for policy in policies:self._safe_write(c,conn,policy)
            # Lock and validate every original row BEFORE the first UPDATE.
            self._check_grid_rows(conn,plans,confirm=True)
            for item in plans:
                params=item['parameters']
                kind=item.get('kind','update')
                with conn.cursor() as cur:
                    cur.execute(params[kind+'Sql'],params[kind+'Params'])
                    # Rows were locked and verified above, so anything but exactly one row means rollback.
                    allowed=(0,1) if kind=='update' else (1,)
                    if cur.rowcount not in allowed:raise ValueError('변경 대상이 한 행이 아니어서 전체를 롤백했습니다.')
            try:conn.commit()
            except Exception as e:raise ValueError('커밋 결과를 확인하지 못했습니다. 자동 재실행하지 말고 실제 DB 상태를 먼저 확인하세요.') from e
        return {'affectedRows':len(plans)}

    def script_items(self,cid,text):
        """None for a single statement; otherwise every statement checked by the normal policy (DDL is listed, never run)."""
        c=self.config(cid);dialect='mysql' if c['engine']=='mariadb' else 'postgres'
        if len(text.encode('utf-8'))>MAX_SCRIPT_BYTES:raise ValueError('SQL 스크립트는 2MB까지 실행할 수 있습니다.')
        try:trees=[t for t in sqlglot.parse(text,read=dialect) if t is not None]
        except Exception:return None
        if len(trees)<2:return None
        if len(trees)>MAX_SCRIPT_STATEMENTS:raise ValueError('SQL 스크립트는 1,000문장까지 실행할 수 있습니다.')
        items=[]
        for index,tree in enumerate(trees,1):
            sql=tree.sql(dialect=dialect)
            if isinstance(tree,(exp.Create,exp.Comment,exp.Drop,exp.Alter,exp.TruncateTable)) or (c['engine']=='mariadb' and MODIFY.match(sql)):
                items.append({'index':index,'kind':'skipped','sql':sql,'reason':'조회·데이터 변경과 섞인 DDL은 실행하지 않습니다. DDL만 모아 따로 실행하세요'});continue
            try:p=self.policy(cid,sql)
            except ValueError as error:raise ValueError(str(index)+'번째 문장: '+str(error)) from None
            items.append({'index':index,'kind':'read' if p['kind']=='read' else 'write','sql':p['sql'],'policy':p})
        if all(x['kind']=='skipped' for x in items):
            # A script of only DDL statements runs as one ordered structure-change preview.
            if len(items)>MAX_DDL_STATEMENTS:raise ValueError('DDL은 한 번에 '+str(MAX_DDL_STATEMENTS)+'문장까지 실행할 수 있습니다.')
            for item in items:
                try:p=self.policy(cid,item['sql'])
                except ValueError as error:raise ValueError(str(item['index'])+'번째 문장: '+str(error)) from None
                item.update(kind='ddl',sql=p['sql'],policy=p);item.pop('reason')
            return items
        if sum(x['kind']=='read' for x in items)>MAX_SCRIPT_READS:raise ValueError('조회 문장은 한 번에 20개까지 실행할 수 있습니다.')
        if not any(x['kind']!='skipped' for x in items):raise ValueError('실행할 수 있는 문장이 없습니다. DDL(CREATE 등)은 한 문장씩 실행하세요.')
        return items

    def script_preview(self,cid,items):
        c=self.config(cid)
        if not c.get('allowWrites'):raise ValueError('연결 설정에서 데이터 변경을 허용해야 합니다.')
        plans=[];rows=[];total=0
        with session(c,self.store.password(cid)) as conn:
            self._runtime(cid,c,conn)
            for item in items:
                if item['kind']!='write':continue
                p=item['policy'];self._safe_write(c,conn,p)
                if p['kind']=='insert':count,digest=p['rowCount'],None
                else:
                    r=fetch(conn,p['preview'],limit=101)
                    if len(r['rows'])>100:raise ValueError(str(item['index'])+'번째 문장의 변경 대상이 100행을 초과합니다. WHERE 범위를 줄이세요.')
                    count,digest=len(r['rows']),fingerprint(r['rows'])
                total+=count
                if total>MAX_SCRIPT_ROWS:raise ValueError('스크립트 전체 변경 행은 1,000행까지입니다. 파일을 나누어 실행하세요.')
                plans.append({'index':item['index'],'sql':p['sql'],'fingerprint':digest})
                rows.append([item['index'],WRITE_LABELS[p['kind']],p['target'],count,p['sql'][:300]+('…' if len(p['sql'])>300 else '')])
        production=self._confirm_name(c) is not None
        sql=';\n'.join(plan['sql'] for plan in plans)
        token=self.pending.add(cid,c['revision'],{'sql':sql,'scriptPlans':plans,'requireName':c['name'] if production else None})
        return {'token':token,'sql':sql,'kind':'script','rowCount':total,'statementCount':len(plans),'requiresConfirmName':production,
                'columns':['#','종류','대상','행 수','SQL'],'rows':rows,'expiresAt':(datetime.now(timezone.utc)+timedelta(seconds=300)).isoformat(),
                'notice':'아직 DB에 반영하지 않았습니다. 확인하면 '+str(len(plans))+'개 변경 문장을 순서대로 한 트랜잭션으로 적용합니다. 하나라도 실패하면 전체를 롤백합니다. 각 문장의 대상은 스크립트 실행 전 데이터 기준입니다.'}

    def _confirm_script(self,cid,c,payload):
        plans=payload['scriptPlans'];policies=[self.policy(cid,plan['sql']) for plan in plans]
        with session(c,self.store.password(cid),readonly=False) as conn:
            self._runtime(cid,c,conn)
            if c['engine']=='postgres':
                with conn.cursor() as cur:
                    for target in sorted({p['target'] for p in policies}):cur.execute('LOCK TABLE '+target+' IN SHARE ROW EXCLUSIVE MODE')
            for p in policies:self._safe_write(c,conn,p)
            # Lock and recheck every UPDATE/DELETE target before the first write.
            for plan,p in zip(plans,policies):
                if p['kind']=='insert':continue
                r=fetch(conn,p['preview']+' FOR UPDATE',limit=101)
                if len(r['rows'])>100 or fingerprint(r['rows'])!=plan['fingerprint']:
                    raise ValueError(str(plan['index'])+'번째 문장: 미리보기 이후 대상 데이터가 바뀌었습니다. 다시 미리보기 하세요.')
            total=0
            for plan,p in zip(plans,policies):
                with conn.cursor() as cur:
                    cur.execute(p['sql']);count=cur.rowcount
                if count<0 or count>100:raise ValueError(str(plan['index'])+'번째 문장의 변경 행 수가 허용 범위를 벗어나 전체를 롤백했습니다.')
                total+=count
            try:conn.commit()
            except Exception as e:raise ValueError('커밋 결과를 확인하지 못했습니다. 자동 재실행하지 말고 실제 DB 상태를 먼저 확인하세요.') from e
        return {'affectedRows':total,'statements':len(plans)}

    def cell_preview(self,cid,data):
        sql,expected=self.cell_edits.update(self.config(cid),data)
        return self.preview(cid,sql,expected_row=expected)
    def preview(self,cid,sql,expected_row=None):
        c=self.config(cid)
        if not c.get('allowWrites'): raise ValueError('연결 설정에서 데이터 변경을 허용해야 합니다.')
        p=self.policy(cid,sql)
        if p['kind']=='read':raise ValueError('조회는 실행 버튼을 사용하세요.')
        if p['kind']=='ddl':return self._ddl_preview(cid,c,p)
        with session(c,self.store.password(cid)) as conn:
            self._runtime(cid,c,conn)
            self._safe_write(c,conn,p)
            parameters=expected_row.get('parameters') if expected_row else None
            if parameters:r=fetch(conn,parameters['previewSql'],parameters['previewParams'],limit=101)
            else:r={'columns':p['columns'],'rows':p['rows'],'rowCount':p['rowCount']} if p['kind']=='insert' else fetch(conn,p['preview'],limit=101)
        if len(r['rows'])>100:raise ValueError('변경 대상이 100행을 초과합니다. WHERE 범위를 줄이세요.')
        if expected_row is not None and (r['columns']!=expected_row['columns'] or len(r['rows'])!=1
                or row_fingerprint(r['rows'][0])!=row_fingerprint(expected_row['row'])):
            raise ValueError('조회 이후 대상 데이터가 바뀌었습니다. 다시 조회한 뒤 편집하세요.')
        payload={'sql':p['sql'],'fingerprint':fingerprint(r['rows']),'requireName':self._confirm_name(c)}
        if expected_row is not None:
            payload['cellColumns']=list(expected_row['columns'])
            payload['cellFingerprint']=row_fingerprint(r['rows'][0])
            payload['cellParameters']=parameters
        token=self.pending.add(cid,c['revision'],payload)
        return {**r,'token':token,'sql':p['sql'],'kind':p['kind'],'requiresConfirmName':self._confirm_name(c) is not None,'expiresAt':(datetime.now(timezone.utc)+timedelta(seconds=300)).isoformat(),
                'notice':'아직 변경하지 않았습니다. 적용 시 대상을 재확인합니다. INSERT 기본값과 자동 생성 키는 실행 시 결정됩니다.'}
    def ddl_script_preview(self,cid,items):
        c=self.config(cid)
        if not c.get('allowWrites'):raise ValueError('연결 설정에서 데이터 변경을 허용해야 합니다.')
        return self._ddl_preview(cid,c,[item['policy'] for item in items])
    def _ddl_preview(self,cid,c,policies):
        if not isinstance(policies,list):policies=[policies]
        multi=len(policies)>1;rows=[]
        with session(c,self.store.password(cid)) as conn:
            self._runtime(cid,c,conn)
            for index,p in enumerate(policies,1):
                for target in p['objects']:
                    count='-'
                    if p['action'] in ('TRUNCATE','DROP TABLE'):
                        try:count=fetch(conn,'SELECT COUNT(*) FROM '+target,limit=1)['rows'][0][0]
                        except Exception:
                            conn.rollback();count='확인 불가(없는 테이블일 수 있음)'
                    rows.append([index,p['action'],target,count,p['sql'][:300]] if multi else [p['action'],target,count])
        sqls=[p['sql'] for p in policies];sql=';\n'.join(sqls)
        token=self.pending.add(cid,c['revision'],{'sql':sql,'ddl':sqls,'requireName':self._confirm_name(c)})
        wipe=any(p['action'] in ('TRUNCATE','DROP TABLE') for p in policies)
        lost=' 테이블의 데이터가 모두 사라지며 되돌릴 수 없습니다.' if wipe else ' 삭제하거나 형식을 바꾼 컬럼의 데이터는 되돌릴 수 없습니다.' if any(p['destructive'] for p in policies) else ''
        auto=(' MariaDB는 DDL을 문장마다 즉시 커밋합니다. 중간 문장이 실패하면 앞 문장은 이미 적용된 상태로 남습니다.' if multi else ' MariaDB는 DDL을 즉시 커밋하므로 실행 뒤 롤백할 수 없습니다.') if c['engine']=='mariadb' else (' 모든 문장을 한 트랜잭션으로 실행하고 하나라도 실패하면 전체를 롤백합니다.' if multi else '')
        return {'token':token,'sql':sql,'kind':'ddl','action':str(len(sqls))+'개 문장' if multi else policies[0]['action'],'statementCount':len(sqls),
                'destructive':any(p['destructive'] for p in policies),'columns':['#','작업','대상','현재 행 수','SQL'] if multi else ['작업','대상','현재 행 수'],
                'rows':rows,'rowCount':len(rows),'requiresConfirmName':self._confirm_name(c) is not None,
                'expiresAt':(datetime.now(timezone.utc)+timedelta(seconds=300)).isoformat(),
                'notice':'아직 실행하지 않았습니다. 구조 변경(DDL)은 확인하면 '+('순서대로 ' if multi else '')+'실행합니다.'+lost+auto}
    def dump_password(self,cid,password):
        # The dialog value wins; an empty one falls back to the saved/in-memory password.
        if password is not None and not isinstance(password,str):raise ValueError('비밀번호를 확인하세요.')
        return password or self.store.password(cid) or ''
    def dump(self,cid,schema,password):
        c=self.config(cid);password=self.dump_password(cid,password);dumps.check_scope(c,schema)
        self.test_config(c,password)
        return dumps.dump(c,password,schema)
    def restore_preview(self,cid,schema,path,name,password):
        c=self.config(cid)
        if not c.get('allowWrites'):raise ValueError('연결 설정에서 데이터 변경을 허용해야 복원할 수 있습니다.')
        dumps.tool(c['engine'],'restore');password=self.dump_password(cid,password);info=dumps.summary(c,schema,path)
        version=str(self.test_config(c,password).get('version') or '');major=re.match(r'\D*(\d+)',version)
        # The password stays in this in-memory approval only (5 minutes), never in history.
        token=self.pending.add(cid,c['revision'],{'sql':'[덤프 복원] '+name+' → '+schema,'restore':{'schema':schema,'path':path,'password':password,'serverMajor':int(major[1]) if major else None},'requireName':self._confirm_name(c)})
        replace=(' 덤프에 들어 있는 같은 이름의 테이블은 지우고 다시 만듭니다(기존 데이터 삭제).' if c['engine']=='mariadb'
                 else ' 덤프에 들어 있는 같은 이름의 객체는 지우고 다시 만듭니다(기존 데이터 삭제). 한 트랜잭션으로 실행해 실패하면 전체를 롤백합니다.')
        return {'token':token,'sql':'-- '+name+' ('+format(info['size'],',')+' bytes) → '+schema,'kind':'restore','action':'덤프 복원','destructive':True,
                'columns':['항목','개수'],'rows':info['rows'],'rowCount':len(info['rows']),'requiresConfirmName':self._confirm_name(c) is not None,
                'expiresAt':(datetime.now(timezone.utc)+timedelta(seconds=300)).isoformat(),
                'notice':'아직 복원하지 않았습니다. 확인하면 '+schema+'에 덤프를 실행합니다.'+replace+(' MariaDB는 실행한 문장을 롤백할 수 없습니다.' if c['engine']=='mariadb' else '')}
    def confirm(self,cid,token,confirm_name=None):
        c=self.config(cid)
        with self.pending.lock:item=self.pending.items.get(token)
        # Production changes need the connection name typed; a wrong name keeps the preview usable.
        if item and item[0]==cid and item[3].get('requireName') is not None and confirm_name!=item[3]['requireName']:
            raise ValueError('운영 DB입니다. 적용하려면 연결 이름을 정확히 입력하세요.')
        payload=self.pending.take(token,cid,c['revision'])
        if not c.get('allowWrites'):raise ValueError('이 연결은 변경이 비활성화되어 있습니다.')
        if 'gridPlans' in payload:return self._confirm_grid(cid,c,payload)
        if 'scriptPlans' in payload:return self._confirm_script(cid,c,payload)
        if 'restore' in payload:
            r=payload['restore']
            try:return dumps.restore(c,r['password'],r['schema'],r['path'],r.get('serverMajor'))
            finally:
                with contextlib.suppress(OSError):os.unlink(r['path'])
        if payload.get('ddl'):
            policies=[self.policy(cid,sql) for sql in payload['ddl']]
            if any(x['kind']!='ddl' for x in policies):raise ValueError('미리보기와 다른 SQL입니다. 다시 미리보기 하세요.')
            with session(c,self.store.password(cid),readonly=False) as conn:
                self._runtime(cid,c,conn)
                for index,x in enumerate(policies,1):
                    try:
                        with conn.cursor() as cur:cur.execute(x['sql'])
                    except Exception as e:
                        if len(policies)>1 and c['engine']=='mariadb' and index>1:
                            raise ValueError(str(index)+'번째 문장에서 실패했습니다. 앞의 '+str(index-1)+'개 문장은 이미 적용되었습니다(MariaDB DDL은 되돌릴 수 없음). 스키마를 새로고침해 상태를 확인하세요: '+str(e)) from e
                        if len(policies)>1:raise ValueError(str(index)+'번째 문장에서 실패해 전체를 롤백했습니다: '+str(e)) from e
                        raise
                try:conn.commit()
                except Exception as e:raise ValueError('커밋 결과를 확인하지 못했습니다. 자동 재실행하지 말고 실제 DB 상태를 먼저 확인하세요.') from e
            return {'affectedRows':0,'ddl':True,'action':policies[0]['action'] if len(policies)==1 else str(len(policies))+'개 문장','statements':len(policies)}
        p=self.policy(cid,payload['sql'])
        with session(c,self.store.password(cid),readonly=False) as conn:
            self._runtime(cid,c,conn)
            if c['engine']=='postgres':
                with conn.cursor() as cur:cur.execute('LOCK TABLE '+p['target']+' IN SHARE ROW EXCLUSIVE MODE')
            self._safe_write(c,conn,p)
            if p['kind']!='insert':
                parameters=payload.get('cellParameters')
                r=(fetch(conn,parameters['previewSql']+' FOR UPDATE',parameters['previewParams'],limit=101) if parameters
                   else fetch(conn,p['preview']+' FOR UPDATE',limit=101))
                if len(r['rows'])>100 or fingerprint(r['rows'])!=payload['fingerprint'] or (
                        'cellColumns' in payload and (len(r['rows'])!=1 or r['columns']!=payload['cellColumns']
                            or row_fingerprint(r['rows'][0])!=payload['cellFingerprint'])):
                    raise ValueError('미리보기 이후 대상 데이터가 바뀌었습니다. 다시 미리보기 하세요.')
            with conn.cursor() as cur:
                parameters=payload.get('cellParameters')
                if parameters:cur.execute(parameters['updateSql'],parameters['updateParams'])
                else:cur.execute(p['sql'])
                count=cur.rowcount
                if count<0 or count>100:raise ValueError('변경 행 수가 허용 범위를 벗어나 롤백했습니다.')
            try: conn.commit()
            except Exception as e:
                raise ValueError('커밋 결과를 확인하지 못했습니다. 자동 재실행하지 말고 실제 DB 상태를 먼저 확인하세요.') from e
        return {'affectedRows':count}
