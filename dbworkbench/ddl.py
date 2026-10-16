"""Per-table DDL snapshots, read-only: exact MariaDB SHOW CREATE TABLE, PostgreSQL rebuilt from the catalog."""
import hashlib
import re

MAX_TABLES=2000


def _mariadb_ident(name):return '`'+str(name).replace('`','``')+'`'
def _pg_ident(name):return '"'+str(name).replace('"','""')+'"'
def _pg_literal(text):return "'"+str(text).replace("'","''")+"'"


def mariadb_ddl(conn,records,schema,table):
    rows=records(conn,'SHOW CREATE TABLE '+_mariadb_ident(schema)+'.'+_mariadb_ident(table))
    if not rows or 'create table' not in rows[0]:raise ValueError('SHOW CREATE TABLE 결과가 없습니다.')
    # The counter changes with every insert; drop it so the snapshot only changes when the structure does.
    return re.sub(r'\s+AUTO_INCREMENT=\d+','',rows[0]['create table'])


def build_postgres(schema,table,columns,constraints,indexes,comment):
    name=_pg_ident(schema)+'.'+_pg_ident(table)
    lines=[]
    for col in columns:
        line='    '+_pg_ident(col['attname'])+' '+col['type']
        if col.get('generated')=='s':line+=' GENERATED ALWAYS AS ('+str(col['default'])+') STORED'
        elif col.get('identity') in ('a','d'):line+=' GENERATED '+('ALWAYS' if col['identity']=='a' else 'BY DEFAULT')+' AS IDENTITY'
        elif col.get('default') is not None:line+=' DEFAULT '+str(col['default'])
        if col.get('notnull'):line+=' NOT NULL'
        lines.append(line)
    order={'p':0,'u':1,'c':2,'f':3,'x':4}
    for con in sorted(constraints,key=lambda c:(order.get(c['contype'],9),c['conname'])):
        lines.append('    CONSTRAINT '+_pg_ident(con['conname'])+' '+con['def'])
    parts=['CREATE TABLE '+name+' (\n'+',\n'.join(lines)+'\n);']
    parts+=[index['def']+';' for index in indexes]
    if comment:parts.append('COMMENT ON TABLE '+name+' IS '+_pg_literal(comment)+';')
    parts+=['COMMENT ON COLUMN '+name+'.'+_pg_ident(col['attname'])+' IS '+_pg_literal(col['comment'])+';' for col in columns if col.get('comment')]
    return '\n'.join(parts)


def postgres_ddl(conn,records,schema,table):
    rel=_pg_ident(schema)+'.'+_pg_ident(table)
    columns=records(conn,'''SELECT a.attname,pg_catalog.format_type(a.atttypid,a.atttypmod) AS type,a.attnotnull AS notnull,
        pg_catalog.pg_get_expr(d.adbin,d.adrelid) AS default,a.attidentity AS identity,a.attgenerated AS generated,
        pg_catalog.col_description(a.attrelid,a.attnum) AS comment
        FROM pg_catalog.pg_attribute a LEFT JOIN pg_catalog.pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum
        WHERE a.attrelid=%s::regclass AND a.attnum>0 AND NOT a.attisdropped ORDER BY a.attnum''',(rel,))
    if not columns:raise ValueError('컬럼 정보를 찾지 못했습니다.')
    constraints=records(conn,'''SELECT conname,contype,pg_catalog.pg_get_constraintdef(oid,true) AS def
        FROM pg_catalog.pg_constraint WHERE conrelid=%s::regclass''',(rel,))
    indexes=records(conn,'''SELECT pg_catalog.pg_get_indexdef(i.indexrelid) AS def FROM pg_catalog.pg_index i
        WHERE i.indrelid=%s::regclass AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint c WHERE c.conindid=i.indexrelid AND c.conrelid=i.indrelid)
        ORDER BY 1''',(rel,))
    comment=records(conn,"SELECT pg_catalog.obj_description(%s::regclass,'pg_class') AS comment",(rel,))
    return build_postgres(schema,table,columns,constraints,indexes,comment[0]['comment'] if comment else None)


def collect(conn,engine,records,tables):
    """One failing table is recorded and never breaks the rest of the schema collection."""
    reader=mariadb_ddl if engine=='mariadb' else postgres_ddl
    output={}
    for t in tables[:MAX_TABLES]:
        key=t['schema']+'.'+t['name']
        # PostgreSQL aborts the transaction on any error, so each table runs inside its own savepoint.
        if engine!='mariadb':
            with conn.cursor() as cur:cur.execute('SAVEPOINT dbw_ddl')
        try:
            text=reader(conn,records,t['schema'],t['name'])
            output[key]={'ddl':text,'hash':hashlib.sha256(text.encode()).hexdigest()}
        except Exception as error:
            output[key]={'error':'DDL을 읽지 못했습니다: '+str(error)[:300]}
            if engine!='mariadb':
                with conn.cursor() as cur:cur.execute('ROLLBACK TO SAVEPOINT dbw_ddl')
    return output


def snapshot(previous,collected,at,total):
    before=previous.get('tables',{}) if isinstance(previous,dict) else {}
    had=bool(before)
    changes={'added':sorted(k for k in collected if k not in before) if had else [],
             'changed':sorted(k for k,v in collected.items() if k in before and v.get('hash') and before[k].get('hash') and v['hash']!=before[k]['hash']),
             'removed':sorted(k for k in before if k not in collected)}
    # Keep the structure from before the last change so "지난 수집과 비교" can show what changed.
    if had and any(changes.values()):previous={'collectedAt':previous.get('collectedAt'),'tables':before}
    else:previous=previous.get('previous') if isinstance(previous,dict) else None
    return {'collectedAt':at,'tables':collected,'changes':changes,'truncated':total>MAX_TABLES,**({'previous':previous} if previous else {})}
