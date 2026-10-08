"""Explicitly reviewed, connection-scoped Markdown imports (source files are never opened)."""
import copy
import json
import re
import uuid
from .analysis import digest, identity

PREFIX='<!-- dbworkbench-schema '

class Documents:
    def __init__(self,store,memory,analysis=None):self.store=store;self.memory=memory;self.analysis=analysis
    def _manifest(self,cid):return self.store.read(cid,'documents',{'drafts':{},'items':{}})
    def _check(self,cid,data):
        if data.get('connectionRevision')!=self.store.connection(cid)['revision']:raise ValueError('DB 설정이 변경되었습니다. 다시 확인하세요.')
    def _body(self,cid,item):
        path=self.memory._version_path(cid,item['id'],1)
        if path.is_symlink() or path.stat().st_size>140000:raise ValueError('문서 파일을 확인하세요.')
        body=path.read_text(encoding='utf-8')
        if digest(body)!=item['bodyHash']:raise ValueError('문서 파일이 변경되었습니다.')
        return self.memory._clean(cid,body,32000)
    def active(self,cid):
        with self.store.lock:
            result=[]
            for item in self._manifest(cid)['items'].values():
                if not item.get('disabled') and self.memory._valid(cid,item):
                    try:result.append({**item,'body':self._body(cid,item)})
                    except (ValueError,OSError,UnicodeError):continue
            return result
    def status(self,cid):
        with self.store.lock:
            result=[]
            active={item['id'] for item in self.active(cid)}
            for item in self._manifest(cid)['items'].values():
                state='disabled' if item.get('disabled') else ('active' if item['id'] in active else 'stale')
                result.append({k:v for k,v in dict(item,state=state).items() if k not in {'identity','fingerprints','bodyHash'}})
            return result
    def _knowledge(self,cid):
        return {'memories':self.memory.active(cid),'documents':self.active(cid),'notes':self.store.notes(cid),'sources':self.store.read(cid,'source-snapshots',[]),'analysis':self.analysis.documents(cid,valid_only=True) if self.analysis else []}
    def preview(self,cid,data):
        with self.store.lock:
            self._check(cid,data)
            title=self.memory._clean(cid,data.get('title'),200);body=self.memory._clean(cid,data.get('body'),32000)
            tables,hashes=self.memory._tables(cid,data.get('tables'))
            knowledge=self._knowledge(cid);keys={(t['schema'],t['name']) for t in tables}
            comparisons=[]
            for category in ('memories','documents','notes'):
                for entry in knowledge[category]:
                    if category=='notes' or any((t['schema'],t['name']) in keys for t in entry.get('tables',[])):
                        comparisons.append({'title':entry['title'],'body':entry['body'],'kind':category})
            # Include selected repository text in the review instead of silently accepting contradictions.
            for source in knowledge['sources']:
                # Relevant excerpts are labelled as such; repository snapshots may total 20MB.
                chunks=[source['text'][start:start+3500] for start in range(0,len(source['text']),3500)]
                for chunk in chunks:
                    if any(name.lower() in chunk.lower() for _,name in keys):
                        comparisons.append({'title':source['path']+' (관련 발췌)','body':chunk,'kind':'source'})
            for source in knowledge['analysis']:
                if any(name.lower() in source['body'].lower() for _,name in keys):
                    comparisons.append({'title':source['title'],'body':source['body'],'kind':'analysis'})
            item=dict(id=str(uuid.uuid4()),revision=str(uuid.uuid4()),title=title,body=body,tables=tables,identity=identity(self.store.connection(cid)),fingerprints=hashes,baseline=digest(knowledge),connectionRevision=data['connectionRevision'])
            manifest=self._manifest(cid);manifest['drafts'][item['id']]=item
            manifest['drafts']=dict(list(manifest['drafts'].items())[-20:]);self.store.write(cid,'documents',manifest)
            return {k:v for k,v in dict(item,comparisons=comparisons).items() if k not in {'identity','fingerprints','baseline'}}
    def accept(self,cid,data):
        with self.store.lock:
            self._check(cid,data)
            if data.get('reviewed') is not True:raise ValueError('기존 지식과 문서 내용을 대조한 뒤 확인해 주세요.')
            manifest=self._manifest(cid);key=data.get('previewId');item=manifest['drafts'].get(key)
            if not item or item['connectionRevision']!=data['connectionRevision'] or not self.memory._valid(cid,item):raise ValueError('검토 문서 또는 DB가 변경되었습니다. 다시 대조하세요.')
            if key in manifest['items']:return copy.deepcopy(manifest['items'][key])
            if item['baseline']!=digest(self._knowledge(cid)):raise ValueError('기존 지식이 변경되었습니다. 다시 대조하세요.')
            if len(manifest['items'])>=100:raise ValueError('DB당 최대 100개 문서를 보관할 수 있습니다.')
            body=self.memory._clean(cid,item['body'],32000)
            saved={k:v for k,v in item.items() if k not in {'body','baseline'}};saved['bodyHash']=digest(body)
            self.memory._write_version(cid,key,1,body)
            manifest['items'][key]=saved;self.store.write(cid,'documents',manifest)
            return copy.deepcopy(saved)
    def disable(self,cid,data):
        with self.store.lock:
            self._check(cid,data);manifest=self._manifest(cid);item=manifest['items'].get(data.get('id'))
            if not item or item['revision']!=data.get('revision'):raise ValueError('문서가 변경되었습니다. 다시 확인하세요.')
            item['disabled']=True;item['revision']=str(uuid.uuid4());self.store.write(cid,'documents',manifest)
            return self.status(cid)
    def export(self,cid,ident):
        with self.store.lock:
            item=self._manifest(cid)['items'].get(ident)
            if not item:raise ValueError('문서를 찾지 못했습니다.')
            metadata=json.dumps({'title':item['title'],'tables':item['tables']},ensure_ascii=False).replace('--','\\u002d\\u002d')
            return {'filename':'schema-knowledge.md','body':PREFIX+metadata+' -->\n'+self._body(cid,item)}
    def inspect(self,body):
        if not isinstance(body,str) or len(body)>35000 or '\x00' in body:raise ValueError('32,000자 이내의 Markdown 문서를 선택하세요.')
        if body.startswith(PREFIX):
            match=re.match(r'^<!-- dbworkbench-schema (.*?) -->\n',body)
            if not match:raise ValueError('공유 문서 정보가 올바르지 않습니다.')
            try:meta=json.loads(match[1])
            except ValueError:raise ValueError('공유 문서 정보가 올바르지 않습니다.') from None
            if not isinstance(meta,dict):raise ValueError('공유 문서 정보가 올바르지 않습니다.')
            return {'title':meta.get('title',''),'tables':meta.get('tables',[]),'body':body[match.end():]}
        return {'title':'','tables':[],'body':body}
