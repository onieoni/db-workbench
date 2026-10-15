"""Read-only table export plans and application-owned INSERT serialization."""
import re
import math
import time
from datetime import date, datetime, time as daytime, timedelta
from decimal import Decimal
from uuid import UUID
from pymysql.converters import escape_string
import sqlglot
from sqlglot import exp
from sqlglot.optimizer.normalize_identifiers import normalize_identifiers
from .cell_edits import STRINGS, INTEGERS, NUMBERS, BOOLEANS
MAX_TABLES=16
MAX_ROWS=500
MAX_BYTES=2*1024*1024
SCHEMA={'type':['array','null'],'minItems':1,'maxItems':MAX_TABLES,'items':{'type':'object','additionalProperties':False,
        'properties':{key:{'type':'string'} for key in ('schema','table','sql')},'required':['schema','table','sql']}}
PROMPT=('For requests to extract existing data as INSERT statements, return exportPlan with sql null, lookup false and tables []. '
        'exportPlan is an ordered array (parents before dependents where known), at most 16 {schema,table,sql} objects. '
        'Each sql must be SELECT * or SELECT alias.* from exactly that fully qualified physical table, '
        'with WHERE conditions grounded in the requested scope and documented relationships. Use EXISTS or IN subqueries for related tables. '
        'No outer JOIN, UNION, CTE, aggregation, computed projections, LIMIT or OFFSET. '
        'The app reads complete writable rows and produces INSERT text locally; never build INSERT strings with CONCAT/QUOTE/UNION. '
        'Use lookup to resolve missing identifiers first; ask for table structure through tables when needed. '
        'Never infer all related tables should be exported; check documented inclusion/exclusion and ask if unclear. '
        'For other requests, return exportPlan null. Export is not permission to write. ')

def validate_contract(proposal):
    plan=proposal.get('exportPlan')
    if plan is None:return
    if not isinstance(plan,list) or not 1<=len(plan)<=MAX_TABLES or any(not isinstance(p,dict) or set(p)!={'schema','table','sql'} or any(not isinstance(v,str) or not v.strip() or len(v)>20000 for v in p.values()) for p in plan):
        raise ValueError('추출 계획 형식이 올바르지 않습니다. 최대 16개 테이블의 조회 계획이 필요합니다.')
    if proposal.get('sql') or proposal.get('lookup') or proposal.get('tables') or proposal.get('location'):
        raise ValueError('추출 계획은 다른 SQL·중간 조회·스키마 요청과 함께 실행할 수 없습니다.')

def quoted(name,engine):
    mark='`' if engine=='mariadb' else '"'
    return mark+name.replace(mark,mark+mark)+mark

def literal(value,kind,engine):
    kind=kind.lower()
    binary={'binary','varbinary','tinyblob','blob','mediumblob','longblob','bytea'}
    supported=STRINGS|INTEGERS|NUMBERS|BOOLEANS|binary|{'json','jsonb','enum','set','year','bit','bit varying'}
    if kind not in supported:raise ValueError('추출에서 지원하지 않는 컬럼 자료형입니다: '+kind)
    if value is None:return 'NULL'
    if isinstance(value,bool):return 'TRUE' if value else 'FALSE'
    if isinstance(value,int):return str(value)
    if isinstance(value,Decimal):
        if not value.is_finite():raise ValueError('유한하지 않은 숫자는 추출할 수 없습니다.')
        return str(value)
    if isinstance(value,float):
        if not math.isfinite(value):raise ValueError('유한하지 않은 숫자는 추출할 수 없습니다.')
        return repr(value)
    if isinstance(value,(bytes,bytearray,memoryview)):
        raw=bytes(value)
        if kind=='bit':return "b'"+''.join(format(b,'08b') for b in raw)+"'"
        if kind not in binary:raise ValueError('이 자료형의 바이너리 값은 추출할 수 없습니다.')
        return "X'"+raw.hex()+"'" if engine=='mariadb' else "decode('"+raw.hex()+"', 'hex')"
    if isinstance(value,timedelta):
        if engine!='mariadb' or kind!='time':raise ValueError('이 시간 간격 형식은 추출할 수 없습니다.')
        micros=(value.days*86400+value.seconds)*1000000+value.microseconds
        sign='-' if micros<0 else '';seconds,micro=divmod(abs(micros),1000000);hours,seconds=divmod(seconds,3600);minutes,seconds=divmod(seconds,60)
        value=f'{sign}{hours:02}:{minutes:02}:{seconds:02}.{micro:06}'
    if isinstance(value,(date,datetime,daytime,UUID)):value=str(value)
    if not isinstance(value,str):raise ValueError('이 값 형식은 손실 없이 추출할 수 없습니다.')
    if engine=='mariadb':return "'"+escape_string(value)+"'"
    if '\0' in value:raise ValueError('PostgreSQL 문자열에는 NUL을 포함할 수 없습니다.')
    return "E'"+value.replace('\\','\\\\').replace("'","''")+"'"

def prepare(app,cid,plan):
    validate_contract({'exportPlan':plan})
    c=app.store.connection(cid);engine=c['engine'];dialect='mysql' if engine=='mariadb' else 'postgres'
    known={(t['schema'],t['name']):t for t in app.store.read(cid,'schema',{}).get('tables',[])}
    seen=set();prepared=[]
    for item in plan:
        key=item['schema'],item['table']
        if key in seen or key not in known or key[0] not in c['allowedSchemas']:raise ValueError('추출 대상이 중복되거나 수집한 허용 스키마에 없습니다.')
        seen.add(key);policy=app.db.policy(cid,item['sql']);tree=normalize_identifiers(policy['tree'].copy(),dialect=dialect)
        if sqlglot.parse_one(item['sql'],read=dialect).args.get('limit'):raise ValueError('추출 계획의 LIMIT은 지원하지 않습니다.')
        tree.set('limit',None)  # Replace only the policy's implicit display cap with the export-wide cap.
        if policy['kind']!='read' or not isinstance(tree,exp.Select) or any(value for name,value in tree.args.items() if name not in {'expressions','from_','from','where','order'}):
            raise ValueError('추출은 LIMIT·UNION·집계·JOIN 없는 대상 테이블 SELECT *만 지원합니다.')
        source=(tree.args.get('from_') or tree.args.get('from'))
        target=source.this if source else None
        if not isinstance(target,exp.Table) or (target.db,target.name)!=key or any(value for name,value in target.args.items() if name not in {'this','db','alias'}):
            raise ValueError('추출 SELECT의 원본 테이블이 대상과 일치하지 않습니다.')
        if target.args.get('alias') and target.args['alias'].args.get('columns'):
            raise ValueError('추출 테이블 별칭에서 컬럼 이름을 바꿀 수 없습니다.')
        expressions=tree.expressions
        if len(expressions)!=1:raise ValueError('추출에는 대상 테이블의 모든 컬럼(*)이 필요합니다.')
        star=expressions[0]
        if not isinstance(star,exp.Star):
            if not isinstance(star,exp.Column) or not star.is_star or star.table!=target.alias_or_name or star.db or star.catalog:raise ValueError('추출에는 대상 테이블의 모든 컬럼(*)이 필요합니다.')
            star=star.this
        if any(star.args.values()):raise ValueError('추출 컬럼 제외·치환은 지원하지 않습니다.')
        for table in tree.find_all(exp.Table):
            if not table.db or (table.db,table.name) not in known or table.db not in c['allowedSchemas']:raise ValueError('추출 관계 조회도 수집한 허용 스키마의 테이블만 사용할 수 있습니다.')
        # Bind exact quoted names in every engine, including source aliases.
        for identifier in tree.find_all(exp.Identifier):identifier.set('quoted',True)
        prepared.append({'schema':key[0],'table':key[1],'tree':tree,'meta':known[key],'sql':tree.sql(dialect=dialect)})
    return c,prepared

def run(app,cid,plan,migration=False):
    from . import database
    c,prepared=prepare(app,cid,plan);binding=app.lookups.binding(cid);engine=c['engine'];dialect='mysql' if engine=='mariadb' else 'postgres'
    from .diagnostics import tables
    references=[ref for item in prepared for ref in tables(item['tree'])]
    app.progress.observe('tables',[dict(schema=s,name=n) for s,n in sorted({(r['schema'],r['name']) for r in references})][:64])
    header='-- DB Workbench '+engine+' data export. No database changes were applied.\n-- Review target schema, constraints, row order and sequence state before applying.\n'
    if engine=='mariadb':header+='-- Requires normal string escaping: NO_BACKSLASH_ESCAPES must be disabled on the destination.\n'
    started=time.monotonic();rows=[];summary=[];used=len(header.encode('utf-8'))
    def check():
        if time.monotonic()-started>60:raise ValueError('추출 시간이 60초를 초과했습니다. 범위를 줄여 주세요.')
        if binding!=app.lookups.binding(cid):raise ValueError('추출 중 DB 연결이나 구조가 바뀌었습니다. 다시 요청하세요.')
    app.progress.stage('export_read')
    try:
        with database.session(c,app.store.password(cid),readonly=True,consistent=True) as conn:
            app.db._runtime(cid,c,conn)
            # Revalidate every target before reading any row. Never trust cached generated-column flags.
            for item in prepared:
                check()
                identity='identity_generation, NULL AS extra' if engine=='postgres' else 'NULL AS identity_generation, extra'
                columns=database.records(conn,'/* dbworkbench export columns */ SELECT column_name,data_type,is_generated,'+identity+' FROM information_schema.columns WHERE table_schema=%s AND table_name=%s ORDER BY ordinal_position',(item['schema'],item['table']))
                expected=[(col['name'],col['type']) for col in item['meta']['columns']]
                if [(col['column_name'],col['data_type']) for col in columns]!=expected:raise ValueError('추출 대상 컬럼 구조가 변경됐습니다. 테이블 목록을 갱신하세요.')
                if any(col.get('is_generated') not in ('NEVER','ALWAYS') for col in columns):raise ValueError('생성 컬럼 정보를 확인하지 못했습니다.')
                item['columns']=[col for col in columns if col['is_generated']=='NEVER']
                if not item['columns']:raise ValueError('추출할 일반 컬럼이 없습니다.')
            for item in prepared:
                check();app.progress.stage('export_read')
                tree=item['tree'].copy();target=(tree.args.get('from_') or tree.args.get('from')).this
                expressions=[]
                for col in item['columns']:
                    value=exp.column(col['column_name'],table=target.alias_or_name,quoted=True)
                    if engine=='postgres' and col['data_type'] in ('json','jsonb'):
                        value=exp.alias_(exp.Cast(this=value,to=exp.DataType.build('TEXT')),col['column_name'],quoted=True)
                    expressions.append(value)
                tree.set('expressions',expressions);tree=tree.limit(MAX_ROWS-len(rows)+1)
                result=database.fetch(conn,tree.sql(dialect=dialect),limit=MAX_ROWS-len(rows)+1)
                if result['columns']!=[col['column_name'] for col in item['columns']]:raise ValueError('추출 결과 컬럼이 계획과 다릅니다.')
                if len(rows)+len(result['rows'])>MAX_ROWS:raise ValueError('추출이 총 '+str(MAX_ROWS)+'행을 초과했습니다. 범위를 줄여 주세요. 부분 파일은 생성하지 않았습니다.')
                check();app.progress.stage('export_serialize')
                target_name=quoted(item['schema'],engine)+'.'+quoted(item['table'],engine)
                names=', '.join(quoted(col['column_name'],engine) for col in item['columns'])
                override=' OVERRIDING SYSTEM VALUE' if engine=='postgres' and any(col.get('identity_generation')=='ALWAYS' for col in item['columns']) else ''
                for row in result['rows']:
                    if len(row)!=len(item['columns']):raise ValueError('추출 결과 행 형식이 다릅니다.')
                    if engine=='mariadb' and any('auto_increment' in str(col.get('extra','')).lower() and value==0 for col,value in zip(item['columns'],row)):
                        raise ValueError('AUTO_INCREMENT 값 0은 대상 DB에서 다른 ID로 바뀔 수 있어 추출하지 않았습니다.')
                    values=', '.join(literal(value,col['data_type'],engine) for col,value in zip(item['columns'],row))
                    statement='INSERT INTO '+target_name+' ('+names+')'+override+' VALUES ('+values+');'
                    used+=len(statement.encode('utf-8'))+1
                    if used>MAX_BYTES:raise ValueError('추출 파일 크기 한도를 초과했습니다. 범위를 줄여 주세요.')
                    rows.append([item['schema']+'.'+item['table'],statement])
                summary.append({'schema':item['schema'],'table':item['table'],'rowCount':len(result['rows']),'sql':item['sql']})
            check()
    except ValueError:raise
    except Exception:raise ValueError('테이블별 추출 조회에 실패했습니다. 조회 조건·자료형·DB 상태를 확인하세요. 부분 파일은 생성하지 않았습니다.') from None
    if migration:
        header,ddl_rows=migration_header(app,cid,c,prepared)
        if len((header+'\n'.join(r[1] for r in ddl_rows+rows)).encode('utf-8'))>MAX_BYTES:raise ValueError('마이그레이션 파일 크기 한도를 초과했습니다. 범위를 줄여 주세요.')
        rows=ddl_rows+rows
    script=header+('\n'.join(row[1] for row in rows)+'\n' if rows else '')
    return {'result':{'columns':['table','sql' if migration else 'insert_sql'],'rows':rows,'rowCount':len(rows)-(len(ddl_rows) if migration else 0),'truncated':False},
            'export':{'script':script,'filename':'db-workbench-migration.sql' if migration else 'db-workbench-export.sql','tables':summary,'engine':engine,'migration':migration}}


def migration_ddl(text,schema,engine):
    """Make stored DDL idempotent and qualified with the source schema, matching the INSERT statements."""
    text=text.rstrip().rstrip(';')
    if engine=='mariadb':
        # SHOW CREATE TABLE omits the database; qualify it like the INSERTs below.
        text=re.sub(r'^CREATE TABLE ','CREATE TABLE IF NOT EXISTS '+quoted(schema,engine)+'.',text,count=1)
        return text+';'
    text=re.sub(r'^CREATE TABLE ','CREATE TABLE IF NOT EXISTS ',text,count=1)
    return re.sub(r'^CREATE (UNIQUE )?INDEX ',lambda m:'CREATE '+(m.group(1) or '')+'INDEX IF NOT EXISTS ',text,flags=re.M)+(';' if not text.endswith(';') else '')


def migration_header(app,cid,c,prepared):
    snapshot=app.store.read(cid,'ddl',{});tables=snapshot.get('tables',{});engine=c['engine'];ddl_rows=[];seen=set()
    for item in prepared:
        key=item['schema']+'.'+item['table']
        if key in seen:continue
        seen.add(key);entry=tables.get(key,{})
        if 'ddl' not in entry:raise ValueError(key+' 테이블의 DDL이 없습니다. 탐색기에서 테이블 목록을 갱신(↻)한 뒤 다시 요청하세요.')
        ddl_rows.append([key,migration_ddl(entry['ddl'],item['schema'],engine)])
    schemas=sorted({item['schema'] for item in prepared})
    header=('-- DB Workbench migration file ('+engine+' source). Nothing was applied to any database.\n'
            '-- Contents: CREATE TABLE IF NOT EXISTS for each table (DDL collected '+str(snapshot.get('collectedAt'))+'), then INSERT rows.\n'
            '-- Source schema(s): '+', '.join(schemas)+'. If the target uses another schema/database name, replace it before running.\n'
            '-- Review before running on the target: engine and version differences (this DDL is '+engine+' syntax), existing tables and rows,\n'
            '--   foreign key order, triggers, AUTO_INCREMENT/sequence values and character sets.\n')
    if engine=='mariadb':header+='-- Requires normal string escaping: NO_BACKSLASH_ESCAPES must be disabled on the destination.\n'
    return header,ddl_rows
