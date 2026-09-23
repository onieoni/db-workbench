"""Read-only, explicitly selected Markdown indexing with bounded retrieval."""
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import re

EXCLUDED = {'.git', 'archive', 'archives', '_archive', 'doc-templates', 'template', 'templates', 'node_modules', '.venv'}

def redact(text):
    text = re.sub(r'-----BEGIN [^-]*PRIVATE KEY-----.*?-----END [^-]*PRIVATE KEY-----', '[REDACTED PRIVATE KEY]', str(text), flags=re.S)
    keys = r'(?:password|passwd|pwd|api[_-]?key|secret|client[_-]?secret|access[_-]?token|refresh[_-]?token|token|authorization)'
    # Horizontal whitespace only: an empty credential field must not consume the next line.
    assignment = r'(?i)(?<![\w-])(["\'`*]*' + keys + r'["\'`*]*[ \t]*[=:][ \t]*)'
    quoted = assignment + r'("(?:\\.|[^"\r\n])*"|\'(?:\\.|[^\'\r\n])*\')'
    text = re.sub(quoted, lambda m: m.group(1) + m.group(2)[0] + '[REDACTED]' + m.group(2)[-1], text)
    # Include the full Bearer/Basic value and whitespace-containing unquoted secrets.
    bare = assignment + r'([^"\'\r\n,;|}][^\r\n,;|}]*)'
    text = re.sub(bare, lambda m: m.group(1) + ('[REDACTED]' if m.group(2).strip() else m.group(2)), text)
    table = r'(?im)(\|[ \t]*[`*]*' + keys + r'[`*]*[ \t]*\|)[^|\r\n]+'
    text = re.sub(table, lambda m: m.group(1) + ' [REDACTED] ', text)
    text = re.sub(r'(?i)([a-z][a-z0-9+.-]*://[^\s:/]+:)[^\s@]+@',r'\1[REDACTED]@',text)
    text = re.sub(r'\b(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9_]{20,}|AKIA[A-Z0-9]{16})\b','[REDACTED]',text)
    return text

class Knowledge:
    def __init__(self, store): self.store = store
    def index_sources(self, ident):
        c = self.store.connection(ident)
        prior = self.store.read(ident,'sources',{})
        old = {f['path']:f['hash'] for f in prior.get('files',[])}
        files = []; snapshots = []; total = 0
        if c.get('sourceRoot') and c.get('sourcePaths'):
            root = Path(c['sourceRoot'])
            if root.is_symlink() or not root.is_dir(): raise ValueError('Source root is unavailable')
            root = root.resolve(); candidates = set()
            for selection in c['sourcePaths']:
                selected = root/selection
                try: rel = selected.relative_to(root)
                except ValueError: raise ValueError('Source path outside root')
                if any((root.joinpath(*rel.parts[:i+1])).is_symlink() for i in range(len(rel.parts))): continue
                if selected.is_file(): candidates.add(selected)
                elif selected.is_dir():
                    for directory, dirs, names in os.walk(str(selected),followlinks=False):
                        dirs[:] = [d for d in dirs if d.lower() not in EXCLUDED and not (Path(directory)/d).is_symlink()]
                        for name in names:
                            if name.lower().endswith('.md'): candidates.add(Path(directory)/name)
                if len(candidates)>5000: raise ValueError('Select fewer source files (maximum 5000)')
            for p in sorted(candidates):
                rel = p.relative_to(root)
                if p.suffix.lower()!='.md' or p.is_symlink() or any(x.lower() in EXCLUDED for x in rel.parts): continue
                if root not in p.resolve().parents: continue
                fd = os.open(str(p),os.O_RDONLY | getattr(os,'O_NOFOLLOW',0))
                try:
                    with os.fdopen(fd,'rb') as f: raw=f.read(1_000_001)
                except Exception:
                    raise
                if len(raw)>1_000_000: continue
                total += len(raw)
                if total > 20_000_000: raise ValueError('Selected sources exceed 20 MB')
                path = rel.as_posix(); digest = hashlib.sha256(raw).hexdigest()
                files.append({'path':path,'hash':digest})
                snapshots.append({'path':path,'text':redact(raw.decode('utf-8',errors='replace'))})
        current = {f['path']:f['hash'] for f in files}
        result = {'files':files,'changed':[p for p,h in current.items() if old.get(p)!=h],
                  'removed':sorted(set(old)-set(current)),'indexedAt':datetime.now(timezone.utc).isoformat()}
        self.store.write(ident,'source-snapshots',snapshots)
        self.store.write(ident,'sources',result)
        return result
    def context(self, ident, question):
        words=set(re.findall(r'\w+',question.lower()))
        blocks=[]
        for f in self.store.read(ident,'source-snapshots',[]):
            for chunk in [f['text'][i:i+3500] for i in range(0,len(f['text']),3500)]:
                score=sum(chunk.lower().count(w) for w in words if len(w)>1)
                blocks.append((score,'BASELINE SOURCE '+f['path'],chunk,f['path']))
        for n in self.store.notes(ident):
            text=n['title']+'\n'+n['body']; score=sum(text.lower().count(w) for w in words if len(w)>1)
            blocks.append((score+1,'PERSONAL NOTE '+n['title'],text,'note:'+n['id']))
        ranked_blocks=sorted(blocks,key=lambda b:b[0],reverse=True)
        matched_docs=' '.join(b[2] for b in ranked_blocks[:8] if b[0]>0).lower()
        tables=self.store.read(ident,'schema',{}).get('tables',[])
        def table_score(table):
            name=str(table.get('name','')).lower()
            names=set(re.findall(r'\w+',name))
            columns=' '.join(str(c.get('name','')) for c in table.get('columns',[])).lower()
            exact=bool(name) and re.search(r'(?<!\w)'+re.escape(name)+r'(?!\w)',question.lower()) is not None
            doc=bool(name) and re.search(r'(?<!\w)'+re.escape(name)+r'(?!\w)',matched_docs) is not None
            return 100*exact+40*doc+sum(5 for w in words if len(w)>1 and w in names)+sum(1 for w in words if len(w)>1 and w in columns)
        ranked_tables=sorted(tables,key=table_score,reverse=True)
        def table_name(table): return str(table.get('schema',''))+'.'+str(table.get('name',''))
        # Include a compact discovery index, then spend detail budget on relevant tables.
        names='SCHEMA TABLE INDEX (names only)\n'
        for table in ranked_tables:
            line=table_name(table)+'\n'
            if len(names)+len(line)>5000:
                names+='[Additional table names omitted: index budget]\n'; break
            names+=line
        columns='SCHEMA COLUMN INDEX (column names, possibly abbreviated)\n'
        per_table=max(35,min(500,6000//max(1,len(tables))))
        for table in ranked_tables:
            label=table_name(table)+': '
            value=','.join(str(c.get('name','')) for c in table.get('columns',[]))
            line=label+value[:per_table]+(' …' if len(value)>per_table else '')+'\n'
            if len(columns)+len(line)>6000:
                columns+='[Additional column entries omitted: index budget]\n'; break
            columns+=line
        details='SCHEMA DETAILS (ranked by question and matching documents)\n'
        for table in ranked_tables:
            value=redact(json.dumps(table,ensure_ascii=False,separators=(',',':')))
            remaining=10000-len(details)
            if remaining<150: break
            if len(value)+1<=remaining: details+=value+'\n'
            elif len(details)<200:
                # A single exceptionally wide table still contributes its most relevant columns.
                reduced=dict(table)
                reduced['columns']=sorted(table.get('columns',[]),key=lambda c:sum(w in str(c.get('name','')).lower() for w in words),reverse=True)
                while reduced['columns'] and len(json.dumps(reduced,ensure_ascii=False))>remaining-100: reduced['columns'].pop()
                value=redact(json.dumps(reduced,ensure_ascii=False,separators=(',',':')))
                if len(value)<remaining-80: details+=value+'\n[Some columns omitted: detail budget]\n'
            else: continue
        text='ALLOWED SCHEMAS: '+json.dumps(self.store.connection(ident)['allowedSchemas'])+'\n'+redact(names+columns)+details
        sources=[]
        for _,label,body,path in ranked_blocks:
            remaining=28000-len(text)
            if remaining<200: break
            text+='\n'+label+'\n'+redact(body)[:min(3500,remaining-100)]+'\n'
            if path not in sources: sources.append(path)
        return {'text':text[:28000],'sources':sources}
