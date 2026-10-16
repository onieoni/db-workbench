"""Read-only schema comparison from collected snapshots (schema JSON + DDL text); never queries a database."""
import difflib
import re

MAX_DIFF_LINES=400


def _strip_scope(text,scope):
    # PostgreSQL DDL names the schema; drop it so the same table in differently named schemas compares equal.
    return re.sub(r'(?<![\w"`])(?:"'+re.escape(scope.replace('"','""'))+r'"|`'+re.escape(scope)+r'`|'+re.escape(scope)+r')\.(?=["`\w])','',text)


def side(label,engine,scope,schema,snapshot,collected_at=None):
    """One side of a comparison: table name → {'ddl', 'table'} for the tables of `scope`."""
    tables={}
    for t in (schema or {}).get('tables',[]):
        if t.get('schema')==scope:tables[t['name']]={'table':t}
    for key,item in ((snapshot or {}).get('tables') or {}).items():
        schema_name,_,name=key.partition('.')
        if schema_name==scope and item.get('ddl'):tables.setdefault(name,{})['ddl']=_strip_scope(item['ddl'],scope)
    return {'label':label,'engine':engine,'scope':scope,'collectedAt':collected_at or (snapshot or {}).get('collectedAt') or (schema or {}).get('collectedAt'),'tables':tables}


def _columns(before,after):
    details=[]
    left={c['name']:c for c in before.get('columns',[])};right={c['name']:c for c in after.get('columns',[])}
    for name in left:
        if name not in right:details.append('컬럼 '+name+': 오른쪽에 없음')
    for name in right:
        if name not in left:details.append('컬럼 '+name+': 왼쪽에 없음')
    for name in left.keys()&right.keys():
        a,b=left[name],right[name]
        for field,label in (('type','타입'),('nullable','NULL 허용'),('default','기본값'),('comment','주석')):
            x=(a.get('columnType') or a.get('type')) if field=='type' else a.get(field)
            y=(b.get('columnType') or b.get('type')) if field=='type' else b.get(field)
            if field in ('default','comment'):x,y=x or None,y or None
            if x!=y:details.append('컬럼 '+name+' '+label+': '+str(x)+' → '+str(y))
    if (before.get('primaryKey') or [])!=(after.get('primaryKey') or []):
        details.append('기본키: '+(', '.join(before.get('primaryKey') or []) or '없음')+' → '+(', '.join(after.get('primaryKey') or []) or '없음'))
    a={row.get('index_name') for row in before.get('indexes',[])};b={row.get('index_name') for row in after.get('indexes',[])}
    details+=['인덱스 '+n+': 오른쪽에 없음' for n in sorted(a-b)]+['인덱스 '+n+': 왼쪽에 없음' for n in sorted(b-a)]
    return sorted(details,key=lambda d:(not d.startswith('컬럼'),d))


def compare(left,right):
    names_left,names_right=set(left['tables']),set(right['tables'])
    changed=[];same=0
    for name in sorted(names_left&names_right):
        a,b=left['tables'][name],right['tables'][name]
        details=_columns(a['table'],b['table']) if 'table' in a and 'table' in b else []
        diff=''
        if a.get('ddl') and b.get('ddl') and a['ddl']!=b['ddl'] and left['engine']==right['engine']:
            lines=list(difflib.unified_diff(a['ddl'].splitlines(),b['ddl'].splitlines(),left['label'],right['label'],lineterm='',n=2))
            diff='\n'.join(lines[:MAX_DIFF_LINES])+('\n… (생략)' if len(lines)>MAX_DIFF_LINES else '')
        if details or diff:changed.append({'table':name,'details':details or ['DDL 문장만 다릅니다(아래 차이 참고).'],'diff':diff})
        else:same+=1
    return {'left':{k:left[k] for k in ('label','scope','collectedAt','engine')},'right':{k:right[k] for k in ('label','scope','collectedAt','engine')},
            'onlyLeft':sorted(names_left-names_right),'onlyRight':sorted(names_right-names_left),'changed':changed,'same':same,
            'crossEngine':left['engine']!=right['engine']}
