"""Conservative SQL subset. Server read-only transactions remain the final read boundary."""
import re
import sqlglot
from sqlglot import exp

from .dialects import profile, functions

def read_function_examples(engine):
    return tuple(profile(engine)['examples'])

def literal(node):
    return isinstance(node,(exp.Literal,exp.Null,exp.Boolean)) or (isinstance(node,exp.Neg) and isinstance(node.this,exp.Literal) and not node.this.is_string)

def update_value(node, engine):
    if literal(node):return True
    if isinstance(node,exp.CurrentTimestamp):
        args=[] if node.this is None else [node.this]
    elif engine=='mariadb' and isinstance(node,exp.Anonymous) and node.name.upper()=='NOW':
        args=node.expressions
    else:return False
    if not args:return True
    # SQLGlot's PostgreSQL renderer drops timestamp precision; do not silently change it.
    return engine=='mariadb' and len(args)==1 and isinstance(args[0],exp.Literal) and not args[0].is_string and args[0].this in tuple('0123456')

def predicate(node):
    if isinstance(node,(exp.Paren,exp.Not)): return predicate(node.this)
    if isinstance(node,(exp.And,exp.Or)): return predicate(node.this) and predicate(node.expression)
    if isinstance(node,(exp.EQ,exp.NEQ,exp.GT,exp.GTE,exp.LT,exp.LTE,exp.Like,exp.Is)):
        return isinstance(node.this,exp.Column) and literal(node.expression)
    if isinstance(node,exp.In): return isinstance(node.this,exp.Column) and bool(node.expressions) and all(literal(n) for n in node.expressions) and not node.args.get('query')
    if isinstance(node,exp.Between): return isinstance(node.this,exp.Column) and literal(node.args['low']) and literal(node.args['high'])
    return False

# Structure changes the app may run after an explicit preview: tables, indexes and views only.
DDL_KINDS={'Create':{'TABLE','INDEX','VIEW'},'Drop':{'TABLE','INDEX','VIEW'},'Alter':{'TABLE'},'Comment':{'TABLE','COLUMN'}}
# Value generators allowed in column DEFAULT/ON UPDATE besides the read allowlist.
DEFAULT_FUNCTIONS={'CURRENT_TIMESTAMP','CURRENT_DATE','CURRENT_TIME','LOCALTIMESTAMP','NOW','UUID','GEN_RANDOM_UUID','NEXTVAL','UUID_SHORT','SYS_GUID'}
DDL_REFUSED='지원하는 DDL은 테이블·인덱스·뷰의 CREATE/ALTER/DROP, TRUNCATE, COMMENT입니다. DB·스키마·함수·프로시저·트리거·사용자 변경은 앱에서 실행하지 않습니다.'

def ddl_action(tree):
    """'CREATE TABLE', 'TRUNCATE', … for supported DDL; None for non-DDL; raises for other DDL."""
    if isinstance(tree,exp.TruncateTable):return 'TRUNCATE'
    name=type(tree).__name__
    if name not in DDL_KINDS:return None
    kind=str(tree.args.get('kind') or '').upper()
    if kind not in DDL_KINDS[name]:raise ValueError(DDL_REFUSED)
    return name.upper()+' '+kind

def ddl_nodes(tree):
    """Table/view/index nodes a DDL statement acts on (the table for CREATE INDEX)."""
    if isinstance(tree,exp.TruncateTable):nodes=list(tree.expressions)
    elif isinstance(tree,exp.Create) and str(tree.args.get('kind')).upper()=='INDEX':nodes=[tree.this.args.get('table')]
    else:nodes=[tree.this.this if isinstance(tree.this,exp.Schema) else tree.this]
    return [n for n in nodes if isinstance(n,exp.Table)]

def ddl_targets(tree,dialect):
    return [n.sql(dialect=dialect) for n in ddl_nodes(tree)]

# sqlglot has no MariaDB MODIFY COLUMN: the column definition is validated as ADD COLUMN and re-rendered.
MODIFY=re.compile(r'(?is)^\s*ALTER\s+TABLE\s+(.+?)\s+MODIFY\s+(?:COLUMN\s+)?(.+?)\s*;?\s*$')

def render(tree,dialect):
    if tree.meta.get('modify'):return 'ALTER TABLE '+tree.this.sql(dialect=dialect)+' MODIFY COLUMN '+tree.args['actions'][0].sql(dialect=dialect)
    return tree.sql(dialect=dialect)

def analyze(sql, engine, schemas=None, row_cap=501):
    if engine=='mariadb' and isinstance(sql,str) and len(sql)<=20000 and MODIFY.match(sql):
        m=MODIFY.match(sql);p=analyze('ALTER TABLE '+m[1]+' ADD COLUMN '+m[2],engine,schemas,row_cap)
        actions=p['tree'].args.get('actions') or []
        if p['kind']!='ddl' or len(actions)!=1 or not isinstance(actions[0],exp.ColumnDef):raise ValueError('MODIFY COLUMN은 한 문장에 컬럼 하나만 바꿀 수 있습니다.')
        p['tree'].meta['modify']=True
        return {**p,'destructive':True,'sql':render(p['tree'],'mysql')}
    dialect=profile(engine)['parser']
    if engine not in ('mariadb','postgres') or not isinstance(sql,str) or not sql.strip() or len(sql)>20000:
        raise ValueError('SQL과 DB 종류를 확인하세요. SQL은 20,000자까지 지원합니다.')
    if re.search(r'/\*\s*[!+]|\bINTO\s+(?:OUTFILE|DUMPFILE)\b',sql,re.I):
        raise ValueError('파일 출력 또는 실행형 주석은 지원하지 않습니다.')
    try: statements=sqlglot.parse(sql,read=dialect)
    except Exception as e: raise ValueError('SQL 구문을 해석하지 못했습니다: '+str(e)[:200])
    if len(statements)!=1 or statements[0] is None: raise ValueError('한 번에 SQL 한 문장만 실행할 수 있습니다.')
    tree=statements[0];allowed_functions=functions(engine);ddl=ddl_action(tree)
    for node in tree.walk():
        if isinstance(node,(exp.Into,exp.Lock,exp.Command,exp.Parameter,exp.SessionParameter)):
            raise ValueError('잠금·변수·외부 동작이 포함된 SQL은 지원하지 않습니다.')
        if isinstance(node,exp.Dot) and any(isinstance(n,exp.Func) for n in node.walk()):
            raise ValueError('스키마 지정 함수는 지원하지 않습니다.')
        # SQLGlot models logical/conditional syntax as Func subclasses; operands are still
        # visited by tree.walk() and must pass the normal safety checks.
        # Column defaults/generated expressions in DDL (e.g. CURRENT_TIMESTAMP, gen_random_uuid()) are not reads; a
        # SELECT inside DDL (CREATE TABLE … AS SELECT, a view body) still gets the full read checks.
        if ddl and isinstance(node,exp.Func) and node.find_ancestor(exp.ColumnConstraint,exp.ColumnDef):
            name=node.name.upper() if isinstance(node,exp.Anonymous) else node.sql_name().upper()
            if name not in allowed_functions and name not in DEFAULT_FUNCTIONS:raise ValueError('컬럼 기본값에 지원하지 않는 함수입니다: '+name)
            continue
        if isinstance(node,exp.Func) and not isinstance(node,(exp.And,exp.Or,exp.Case,exp.Exists)):
            name=node.name.upper() if isinstance(node,exp.Anonymous) else node.sql_name().upper()
            if name not in allowed_functions: raise ValueError('지원하지 않는 함수입니다: '+name)
        if isinstance(node,exp.Table):
            if not isinstance(node.this,exp.Identifier) or node.catalog: raise ValueError('지원하지 않는 테이블 참조입니다.')
            if schemas is not None and node.db and node.db not in schemas: raise ValueError('연결에 허용하지 않은 DB/스키마입니다: '+node.db)
        node.comments=None
    if ddl:
        if any(isinstance(n,(exp.Insert,exp.Update,exp.Delete)) for n in tree.walk()):raise ValueError('DDL 안에 데이터 변경을 포함할 수 없습니다.')
        destructive=isinstance(tree,(exp.Drop,exp.TruncateTable)) or any(isinstance(n,exp.Drop) for n in tree.walk())
        return {'kind':'ddl','action':ddl,'destructive':destructive,'objects':ddl_targets(tree,dialect),'sql':render(tree,dialect),'tree':tree}
    if isinstance(tree,(exp.Select,exp.Union,exp.Intersect,exp.Except)):
        if any(isinstance(n,(exp.Insert,exp.Update,exp.Delete,exp.Create,exp.Drop)) for n in tree.walk()):
            raise ValueError('조회 안에 데이터 변경을 포함할 수 없습니다.')
        if engine == 'postgres':
            # PostgreSQL only offers round(value, decimals) for numeric. Normalize
            # even column/CTE arguments whose runtime types are unknown here.
            # Operands have already passed the complete safety walk above.
            for rounding in tree.find_all(exp.Round):
                if rounding.args.get('decimals') is not None:
                    value = rounding.this
                    if not (isinstance(value, exp.Cast) and value.args['to'].this == exp.DataType.Type.DECIMAL):
                        rounding.set('this', exp.Cast(this=value.copy(), to=exp.DataType.build('DECIMAL')))
        limit=tree.args.get('limit')
        # row_cap is 501 for the first page; paging raises it to offset+501 and skips rows while fetching.
        # None (row count, streamed export) leaves the row count to the caller's own bound.
        if row_cap is None: pass
        elif limit is None: tree=tree.limit(row_cap)
        else:
            val=limit.expression
            if not isinstance(val,exp.Literal) or val.is_string or not val.this.isdigit(): raise ValueError('LIMIT은 정수여야 합니다.')
            if int(val.this)>row_cap: tree=tree.limit(row_cap)
        return {'kind':'read','sql':tree.sql(dialect=dialect),'tree':tree}
    if not isinstance(tree,(exp.Insert,exp.Update,exp.Delete)): raise ValueError('SELECT 또는 단일 테이블 INSERT/UPDATE/DELETE만 지원합니다.')
    if any(tree.args.get(k) for k in ('with_','with','returning','from_','from','using','joins','order','limit','conflict','ignore')):
        raise ValueError('복합 변경 구문은 지원하지 않습니다.')
    tables=list(tree.find_all(exp.Table))
    if len(tables)!=1 or tables[0].args.get('joins') or tables[0].args.get('alias'):
        raise ValueError('변경은 별칭 없는 단일 테이블만 지원합니다.')
    table=tables[0]
    result={'kind':tree.key,'table':table.name,'schema':table.db,'target':table.sql(dialect=dialect),'sql':tree.sql(dialect=dialect),'tree':tree}
    if isinstance(tree,exp.Insert):
        values=tree.expression
        if not isinstance(tree.this,exp.Schema) or not isinstance(values,exp.Values) or not 1<=len(values.expressions)<=100:
            raise ValueError('INSERT는 컬럼을 명시한 VALUES 형식으로 최대 100행까지 지원합니다.')
        columns=[n.name for n in tree.this.expressions]
        if len(set(columns))!=len(columns): raise ValueError('중복 INSERT 컬럼입니다.')
        if any(not isinstance(row,exp.Tuple) or len(row.expressions)!=len(columns) or not all(literal(n) for n in row.expressions) for row in values.expressions):
            raise ValueError('INSERT에는 리터럴 값만 사용할 수 있습니다.')
        result.update(rowCount=len(values.expressions),columns=columns,rows=[[n.sql(dialect=dialect) for n in row.expressions] for row in values.expressions])
    else:
        where=tree.args.get('where')
        if where is None or not predicate(where.this): raise ValueError('변경에는 컬럼과 고정값을 비교하는 WHERE 조건이 필요합니다.')
        if isinstance(tree,exp.Update) and any(not isinstance(n,exp.EQ) or not isinstance(n.this,exp.Column) or not update_value(n.expression,engine) for n in tree.expressions):
            raise ValueError('UPDATE는 고정값 또는 현재 시각(NOW(), CURRENT_TIMESTAMP) 대입만 지원합니다. 소수 초 정밀도 0~6은 MariaDB에서 지원합니다.')
        preview=exp.select('*').from_(table.copy()).where(where.this.copy()).limit(101)
        result['preview']=preview.sql(dialect=dialect)
    return result


def format_sql(sql, engine):
    """Pretty-print the composer's SQL in the engine dialect (formatting only: nothing is validated or run).
    SQLGlot normalizes some spelling (e.g. != to <>, IFNULL to COALESCE, -- comments to /* */); a comment it
    would drop makes the whole format fail so the user's text is never silently lost."""
    dialect=profile(engine)['parser']
    if not isinstance(sql,str) or not sql.strip() or len(sql)>200000:raise ValueError('정렬할 SQL을 입력하세요. 200,000자까지 지원합니다.')
    try:
        statements=[s for s in sqlglot.parse(sql,read=dialect) if s is not None]
        comments=[c.strip() for token in sqlglot.tokenize(sql,read=dialect) for c in token.comments]
    except Exception as e:
        where=(getattr(e,'errors',None) or [{}])[0]
        detail=' ({}행 {}열)'.format(where['line'],where['col']) if where.get('line') else ''
        raise ValueError('SQL로 해석하지 못해 정렬하지 않았습니다'+detail+'. 입력은 그대로 두었습니다.') from e
    if not statements:raise ValueError('정렬할 SQL 문장이 없습니다.')
    text=';\n\n'.join(s.sql(dialect=dialect,pretty=True,indent=2) for s in statements)
    if sql.rstrip().endswith(';'):text+=';'
    if any(c and c not in text for c in comments):raise ValueError('주석 위치를 보존할 수 없어 정렬하지 않았습니다.')
    return text
