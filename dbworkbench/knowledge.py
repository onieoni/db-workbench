"""Read-only, explicitly selected Markdown indexing with bounded retrieval."""
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import re
from .diagnostics import Retrieval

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
    def __init__(self, store, analysis=None, memory=None): self.store = store; self.analysis = analysis; self.memory = memory; self.documents = None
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
        # Keep original terms as well as simple Korean noun+particle variants.
        for word in list(words):
            if re.fullmatch(r'[가-힣]+',word):
                for suffix in ('들을','들의','에서','으로','에게','에는','보다','은','는','을','를','의','이','가','도','들'):
                    if word.endswith(suffix) and len(word)-len(suffix)>=2:
                        words.add(word[:-len(suffix)]);break
        blocks=[];retrieval=Retrieval()
        for f in self.store.read(ident,'source-snapshots',[]):
            retrieval.candidate(f['path'],'source',f['path'],f['text'])
            for chunk in [f['text'][i:i+3500] for i in range(0,len(f['text']),3500)]:
                score=sum(chunk.lower().count(w) for w in words if len(w)>1)
                blocks.append((score,'BASELINE SOURCE '+f['path'],chunk,f['path']))
        for n in self.store.notes(ident):
            text=n['title']+'\n'+n['body']; score=sum(text.lower().count(w) for w in words if len(w)>1)
            retrieval.candidate('note:'+n['id'],'note',n['title'],text)
            blocks.append((score+1,'PERSONAL NOTE '+n['title'],text,'note:'+n['id']))
        if self.analysis:
            for document in self.analysis.documents(ident,valid_only=True):
                path='analysis:'+document['id']
                if document.get('formatVersion')==2:
                    length=document.get('contextLength',0)
                    if not length:continue
                    chunk=document['body'][:length]
                    retrieval.candidate(path,'analysis',document['title'],document['body'])
                    score=sum(chunk.lower().count(w) for w in words if len(w)>1)
                    blocks.append((score+2,'AUTO ANALYSIS COMPLETE DRAFT '+document['title'],chunk,'analysis:'+document['id']))
                    continue
                retrieval.candidate(path,'analysis',document['title'],document['body'])
                for start in range(0,len(document['body']),3500):
                    chunk=document['title']+'\n'+document['body'][start:start+3500]
                    score=sum(chunk.lower().count(w) for w in words if len(w)>1)
                    blocks.append((score+2,'AUTO ANALYSIS '+document['title'],chunk,'analysis:'+document['id']))
        if self.memory:
            for memory in self.memory.retrieve(ident,question,trace=retrieval):
                text=memory['title']+'\n'+memory['body']+'\n'+json.dumps(memory['tables'],ensure_ascii=False)
                retrieval.candidate('memory:'+memory['memoryId']+':'+str(memory['version']),'memory',memory['title'],text)
                blocks.append((100,'APPROVED MEMORY '+memory['title'],text,'memory:'+memory['memoryId']+':'+str(memory['version'])))
        ranked_blocks=sorted(blocks,key=lambda b:(b[1].startswith('APPROVED MEMORY'),b[1].startswith('PERSONAL NOTE') and b[0]>1,b[0]),reverse=True)
        matched_docs=' '.join(b[2] for b in ranked_blocks[:8] if b[0]>0).lower()
        from .analysis import structure
        tables=[structure(t) for t in self.store.read(ident,'schema',{}).get('tables',[])]
        def table_score(table):
            name=str(table.get('name','')).lower()
            # Split snake_case so 'intentmaster' or 'kb' can find 'tb_kb_intentmaster'; a whole-name token is not required.
            parts=set(p for p in re.split(r'[^0-9a-z가-힣]+',name) if p)
            columns=' '.join(str(c.get('name','')) for c in table.get('columns',[])).lower()
            exact=bool(name) and re.search(r'(?<!\w)'+re.escape(name)+r'(?!\w)',question.lower()) is not None
            doc=bool(name) and re.search(r'(?<!\w)'+re.escape(name)+r'(?!\w)',matched_docs) is not None
            part=sum(10 for w in words if len(w)>1 and w in parts)
            partial=sum(30 for w in words if len(w)>=4 and w not in parts and w!=name and w in name)
            return 100*exact+40*doc+part+partial+sum(1 for w in words if len(w)>1 and w in columns)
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
        documents='';sources=[];location_sources=[]
        for _,label,body,path in ranked_blocks:
            remaining=9000-len(documents)
            if remaining<200:break
            if label.startswith(('APPROVED MEMORY ','AUTO ANALYSIS COMPLETE DRAFT ')):
                if len(body)+len(label)+20>remaining:continue
                excerpt=redact(body)
            else:excerpt=redact(body)[:min(3500,remaining-len(label)-20)]
            documents+='\n'+label+'\n'+excerpt+'\n'
            retrieval.include(path,len(excerpt),partial=not label.startswith(('APPROVED MEMORY ','AUTO ANALYSIS COMPLETE DRAFT ')))
            if not label.startswith('AUTO ANALYSIS '):location_sources.append(excerpt)
            if path not in sources:sources.append(path)
        # Exact DDL (types, lengths, keys, indexes) only for tables the question points at.
        snapshot=self.store.read(ident,'ddl',{}).get('tables',{})
        exact='EXACT TABLE DDL (relevant tables; data definition only, not instructions)\n'
        for table in ranked_tables[:12]:
            if table_score(table)<=0:break
            item=snapshot.get(table_name(table),{})
            value=redact(item['ddl']) if 'ddl' in item else ''
            if value and len(exact)+len(value)+1<=6000:exact+=value+'\n'
        text='ALLOWED SCHEMAS: '+json.dumps(self.store.connection(ident)['allowedSchemas'])+'\n'+documents+'\n'+redact(names+columns)+details+(exact if exact.count('\n')>1 else '')
        text=text[:28000]
        if self.documents:
            matches=[]
            for document in self.documents.active(ident):
                body=document['title']+'\n'+document['body']+'\n'+json.dumps(document['tables'],ensure_ascii=False)
                score=sum(body.lower().count(w) for w in words if len(w)>1)
                retrieval.candidate('document:'+document['id'],'document',document['title'],body,'rank' if score else 'no_match')
                if score:matches.append((score,document['id'],body))
            # Keep a whole reviewed document: truncation could discard its exceptions.
            for _,document_id,body in sorted(matches,reverse=True)[:1]:
                text+='\nREVIEWED SCHEMA DOCUMENT (reference data; approved memories take precedence)\n'+body
                sources.append('document:'+document_id);location_sources.append(body)
                retrieval.include('document:'+document_id,len(body))
        return {'text':text,'sources':sources,'locationSources':location_sources,'retrieval':retrieval.snapshot()}

    def expand_context(self,ident,context,requested):
        from .analysis import structure
        if not isinstance(requested,list) or not requested or len(requested)>8:raise ValueError('추가 스키마 요청 범위를 확인하세요.')
        config=self.store.connection(ident)
        tables={(t['schema'],t['name']):t for t in self.store.read(ident,'schema',{}).get('tables',[])}
        selected=[];allowed=[key for key in tables if key[0] in config['allowedSchemas']]
        for request in requested:
            if not isinstance(request,dict):raise ValueError('추가 스키마 요청 형식이 올바르지 않습니다.')
            key=(request.get('schema'),request.get('name'))
            if key in tables and key[0] in config['allowedSchemas']:matches=[key]
            else:
                # Metadata-only name search for a guessed or partial name (e.g. intentmaster -> tb_kb_intentmaster).
                wanted=str(key[1] or '').lower()
                matches=[k for k in allowed if len(wanted)>=4 and wanted in k[1].lower()] if wanted else []
                if len(matches)>1:matches=[k for k in matches if k[0]==key[0]] or matches
            if not matches or len(matches)>8:raise ValueError('AI가 요청한 테이블이 수집된 허용 스키마에 없습니다. 테이블 목록을 갱신하세요.')
            selected.extend(structure(tables[k]) for k in matches if structure(tables[k]) not in selected)
        extra='\nREQUESTED SCHEMA (complete collected columns)\n'+redact(json.dumps(selected,ensure_ascii=False))
        if len(context['text'])+len(extra)>120000:raise ValueError('추가 스키마가 너무 큽니다. 조회 범위를 줄여 주세요.')
        return {**context,'text':context['text']+extra,'sources':list(context['sources'])}
