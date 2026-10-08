"""Conservative SQL subset. Server read-only transactions remain the final read boundary."""
import re
import sqlglot
from sqlglot import exp

SAFE_FUNCTIONS = {'COUNT','SUM','AVG','MIN','MAX','COALESCE','IF','IFNULL','NULLIF',
 'CONCAT','CONCAT_WS','LOWER','UPPER','LENGTH','CHAR_LENGTH','TRIM','LTRIM','RTRIM',
 'SUBSTRING','REPLACE','ABS','ROUND','CEIL','CEILING','FLOOR','MOD','CAST','TRY_CAST',
 # Pure numeric built-ins used by Haversine radius queries in both dialects.
 'ASIN','ACOS','ATAN2','PI','SIN','COS','RADIANS','SQRT','POWER',
 'DATE','DATE_TRUNC','DATE_ADD','DATE_SUB','DATEDIFF','DATE_DIFF','EXTRACT','YEAR','MONTH','DAY',
 'CURRENT_DATE','CURRENT_TIMESTAMP','CURRENT_TIME','NOW','TIME_TO_STR','STR_TO_TIME',
 'ROW_NUMBER','RANK','DENSE_RANK','LAG','LEAD','FIRST_VALUE','LAST_VALUE','GREATEST','LEAST',
 # SQLGlot normalizes PostgreSQL STRING_AGG/BOOL_AND/BOOL_OR to these names.
 'GROUP_CONCAT','ARRAY_AGG','LOGICAL_AND','LOGICAL_OR'}

ENGINE_FUNCTIONS={'mariadb':{'QUOTE'},'postgres':{'QUOTE_LITERAL','QUOTE_NULLABLE'}}

def read_function_examples(engine):
    """Dialect-specific expressions shared with the AI prompt and policy tests."""
    common = ('COUNT(*)', 'MIN(price)', 'MAX(price)', 'ROUND(AVG(price), 2)',
              'COALESCE(price, 0)', 'NULLIF(price, 0)',
              'ASIN(LEAST(1, SQRT(POWER(SIN(RADIANS(angle)), 2))))', 'COS(RADIANS(angle))',
              'ACOS(GREATEST(-1, LEAST(1, cosine_value)))', 'ATAN2(y, x)', 'PI()',
              'CASE WHEN price IS NOT NULL THEN price ELSE 0 END',
              'ROW_NUMBER() OVER (PARTITION BY product_id ORDER BY price DESC)')
    if engine == 'mariadb':
        return common + ("QUOTE(name)", "GROUP_CONCAT(DISTINCT name ORDER BY name SEPARATOR ', ')",)
    if engine == 'postgres':
        return common + ("QUOTE_NULLABLE(name)", "QUOTE_LITERAL(name)", "STRING_AGG(DISTINCT name, ', ' ORDER BY name)",
                         'ARRAY_AGG(price ORDER BY price)', 'BOOL_AND(price > 0)', 'BOOL_OR(price > 0)')
    raise ValueError('Unsupported DB engine')

def literal(node):
    return isinstance(node,(exp.Literal,exp.Null,exp.Boolean)) or (isinstance(node,exp.Neg) and isinstance(node.this,exp.Literal) and not node.this.is_string)

def predicate(node):
    if isinstance(node,(exp.Paren,exp.Not)): return predicate(node.this)
    if isinstance(node,(exp.And,exp.Or)): return predicate(node.this) and predicate(node.expression)
    if isinstance(node,(exp.EQ,exp.NEQ,exp.GT,exp.GTE,exp.LT,exp.LTE,exp.Like,exp.Is)):
        return isinstance(node.this,exp.Column) and literal(node.expression)
    if isinstance(node,exp.In): return isinstance(node.this,exp.Column) and bool(node.expressions) and all(literal(n) for n in node.expressions) and not node.args.get('query')
    if isinstance(node,exp.Between): return isinstance(node.this,exp.Column) and literal(node.args['low']) and literal(node.args['high'])
    return False

def analyze(sql, engine, schemas=None):
    dialect='mysql' if engine=='mariadb' else 'postgres'
    if engine not in ('mariadb','postgres') or not isinstance(sql,str) or not sql.strip() or len(sql)>20000:
        raise ValueError('SQL과 DB 종류를 확인하세요. SQL은 20,000자까지 지원합니다.')
    if re.search(r'/\*\s*[!+]|\bINTO\s+(?:OUTFILE|DUMPFILE)\b',sql,re.I):
        raise ValueError('파일 출력 또는 실행형 주석은 지원하지 않습니다.')
    try: statements=sqlglot.parse(sql,read=dialect)
    except Exception as e: raise ValueError('SQL 구문을 해석하지 못했습니다: '+str(e)[:200])
    if len(statements)!=1 or statements[0] is None: raise ValueError('한 번에 SQL 한 문장만 실행할 수 있습니다.')
    tree=statements[0]
    for node in tree.walk():
        if isinstance(node,(exp.Into,exp.Lock,exp.Command,exp.Parameter,exp.SessionParameter)):
            raise ValueError('잠금·변수·외부 동작이 포함된 SQL은 지원하지 않습니다.')
        if isinstance(node,exp.Dot) and any(isinstance(n,exp.Func) for n in node.walk()):
            raise ValueError('스키마 지정 함수는 지원하지 않습니다.')
        # SQLGlot models logical/conditional syntax as Func subclasses; operands are still
        # visited by tree.walk() and must pass the normal safety checks.
        if isinstance(node,exp.Func) and not isinstance(node,(exp.And,exp.Or,exp.Case,exp.Exists)):
            name=node.name.upper() if isinstance(node,exp.Anonymous) else node.sql_name().upper()
            if name not in SAFE_FUNCTIONS | ENGINE_FUNCTIONS[engine]: raise ValueError('지원하지 않는 함수입니다: '+name)
        if isinstance(node,exp.Table):
            if not isinstance(node.this,exp.Identifier) or node.catalog: raise ValueError('지원하지 않는 테이블 참조입니다.')
            if schemas is not None and node.db and node.db not in schemas: raise ValueError('연결에 허용하지 않은 DB/스키마입니다: '+node.db)
        node.comments=None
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
        if limit is None: tree=tree.limit(501)
        else:
            val=limit.expression
            if not isinstance(val,exp.Literal) or val.is_string or not val.this.isdigit(): raise ValueError('LIMIT은 정수여야 합니다.')
            if int(val.this)>501: tree=tree.limit(501)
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
        if isinstance(tree,exp.Update) and any(not isinstance(n,exp.EQ) or not isinstance(n.this,exp.Column) or not literal(n.expression) for n in tree.expressions):
            raise ValueError('UPDATE는 고정값 대입만 지원합니다.')
        preview=exp.select('*').from_(table.copy()).where(where.this.copy()).limit(101)
        result['preview']=preview.sql(dialect=dialect)
    return result
