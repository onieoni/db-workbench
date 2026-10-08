"""Bounded observation metadata. Never stores document bodies, SQL or result rows."""
import hashlib
from sqlglot import exp
from sqlglot.optimizer.scope import traverse_scope


class Retrieval:
    def __init__(self):self.items={}
    def candidate(self,ident,kind,title,body,reason='budget'):
        self.items[ident]={'id':ident,'kind':kind,'title':title[:200],
            'version':hashlib.sha256(body.encode('utf-8')).hexdigest(),
            'status':'omitted','reason':reason,'chars':0}
    def include(self,ident,chars,partial=False):
        item=self.items[ident];item.update(status='included',reason='excerpt' if partial else 'whole')
        item['chars']+=chars
    def snapshot(self):
        items=sorted(self.items.values(),key=lambda i:i['status']!='included')
        return {'sources':items[:80],'unlistedCount':max(0,len(items)-80),
                'candidateCount':len(items),'includedCount':sum(i['status']=='included' for i in items)}


def tables(tree):
    """Physical references in validated SQL; CTE aliases are not DB tables."""
    found=set()
    try:
        if isinstance(tree,exp.Query):
            for scope in traverse_scope(tree):
                for _,source in scope.selected_sources.values():
                    if isinstance(source,exp.Table):found.add((source.db,source.name))
        else:
            found={(t.db,t.name) for t in tree.find_all(exp.Table)}
    except Exception:
        # An observation failure must not change execution of already validated SQL.
        return []
    return [{'schema':schema,'name':name} for schema,name in sorted(found)[:64]]
