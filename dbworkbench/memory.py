"""User-approved, target-scoped Markdown memories. No model can approve a record."""
import copy
import json
import math
import os
from pathlib import Path
import re
import tempfile
import uuid
from .analysis import digest, identity, structure
from .database import now
from .knowledge import redact

KINDS={'table_role','data_location','relationship','code_meaning','business_rule'}
REVIEWABLE={'proposed','manual_review'}
DECISION_CHOICES={'new','temporary','duplicate','update','uncertain'}

def fresh(): return str(uuid.uuid4())

def public_candidate(item):
    keys=('id','revision','state','title','body','kind','tables','evidence','requestId','at','targetId','targetVersion','decision','saved','reason','connectionRevision','provider','primaryDecision','reviewStatus','clarification')
    return {k:copy.deepcopy(item[k]) for k in keys if k in item}

class MemoryStore:
    def __init__(self,store,secret_values=None):
        self.store=store;self.secret_values=secret_values or (lambda:[])
    def _manifest(self,cid):return self.store.read(cid,'memory-manifest',{'candidates':{},'memories':{}})
    def _save(self,cid,manifest):self.store.write(cid,'memory-manifest',manifest)
    def _clean(self,cid,value,limit):
        if not isinstance(value,str) or not value.strip() or len(value)>limit or '\x00' in value:
            raise ValueError('기억 내용의 형식이나 길이를 확인하세요.')
        secrets=list(self.store._passwords.values())+list(self.secret_values())
        if redact(value)!=value or any(secret and secret in value for secret in secrets):
            raise ValueError('민감정보는 기억에 저장할 수 없습니다.')
        return value.strip()
    def _tables(self,cid,refs):
        if not isinstance(refs,list) or not 1<=len(refs)<=8:raise ValueError('관련 테이블을 지정하세요.')
        config=self.store.connection(cid)
        tables={(t['schema'],t['name']):t for t in self.store.read(cid,'schema',{}).get('tables',[])}
        clean=[];fingerprints={}
        for ref in refs:
            if not isinstance(ref,dict) or set(ref)!={'schema','name','columns'}:raise ValueError('테이블 참조 형식을 확인하세요.')
            schema,name=ref['schema'],ref['name'];columns=ref['columns']
            if not isinstance(schema,str) or not isinstance(name,str) or schema not in config['allowedSchemas'] or (schema,name) not in tables:
                raise ValueError('현재 허용된 테이블을 선택하세요.')
            if not isinstance(columns,list) or len(columns)>32 or any(not isinstance(c,str) for c in columns):raise ValueError('컬럼 참조 형식을 확인하세요.')
            table=tables[(schema,name)]
            if not set(columns)<={c['name'] for c in table.get('columns',[])}:raise ValueError('현재 테이블에 없는 컬럼입니다.')
            clean.append({'schema':schema,'name':name,'columns':sorted(set(columns))})
            fingerprints[schema+'\x1f'+name]=digest(structure(table))
        return clean,fingerprints
    def _valid(self,cid,item):
        if item.get('identity')!=identity(self.store.connection(cid)):return False
        try:_,hashes=self._tables(cid,item['tables'])
        except ValueError:return False
        return hashes==item.get('fingerprints')
    def stage(self,cid,request_id,raw_candidates,user_messages,provider='codex'):
        if provider not in ('codex','claude'):raise ValueError('지원하지 않는 대화 모델입니다.')
        self.store._id(request_id)
        if not isinstance(raw_candidates,list) or len(raw_candidates)>3:raise ValueError('기억 후보는 최대 3개입니다.')
        with self.store.lock:
            config=self.store.connection(cid);manifest=self._manifest(cid);result=[]
            users={m['requestId']:m['text'] for m in user_messages if m.get('role')=='user' and m.get('requestId')}
            for raw in raw_candidates:
                if not isinstance(raw,dict) or set(raw)!={'title','body','kind','tables','evidence'} or raw['kind'] not in KINDS:raise ValueError('기억 후보 형식을 확인하세요.')
                title=self._clean(cid,raw['title'],200);body=self._clean(cid,raw['body'],4000)
                refs,hashes=self._tables(cid,raw['tables']);evidence=[]
                if not isinstance(raw['evidence'],list) or not 1<=len(raw['evidence'])<=3:raise ValueError('사용자 근거가 필요합니다.')
                for source in raw['evidence']:
                    if not isinstance(source,dict) or set(source)!={'requestId','quote'}:raise ValueError('사용자 근거 형식을 확인하세요.')
                    rid=request_id if source['requestId']=='CURRENT' else source['requestId']
                    quote=self._clean(cid,source['quote'],1000)
                    if not isinstance(rid,str) or rid not in users or quote not in users[rid]:raise ValueError('해당 대화의 사용자 발언을 확인하세요.')
                    evidence.append({'requestId':rid,'quote':quote})
                signature=digest({'identity':identity(config),'body':body,'tables':refs,'evidence':[e['quote'] for e in evidence]})
                existing=next((c for c in manifest['candidates'].values() if c['signature']==signature and c['state'] in {'dismissed','accepted','proposed','manual_review','queued','evaluating','awaiting_manual_review'} and self._valid(cid,c)),None)
                if existing:result.append(public_candidate(existing));continue
                item=dict(provider=provider,id=fresh(),revision=fresh(),state='queued',title=title,body=body,kind=raw['kind'],tables=refs,evidence=evidence,requestId=request_id,at=now(),identity=identity(config),fingerprints=hashes,signature=signature,connectionRevision=config['revision'],targetId=None,targetVersion=None)
                manifest['candidates'][item['id']]=item;result.append(public_candidate(item))
            # Bound pending/archive metadata; accepted documents have independent provenance.
            if len(manifest['candidates'])>500:
                removable=[k for k,v in manifest['candidates'].items() if v['state'] not in {'queued','evaluating','proposed','manual_review'}]
                for key in removable[:len(manifest['candidates'])-500]:manifest['candidates'].pop(key)
            self._save(cid,manifest);return result
    def _candidate(self,cid,manifest,data,check_state=True):
        config=self.store.connection(cid);item=manifest['candidates'].get(data.get('candidateId'))
        if not item or data.get('connectionRevision')!=config['revision'] or item['connectionRevision']!=config['revision'] or not self._valid(cid,item):raise ValueError('DB 또는 기억 후보가 변경되었습니다. 새로 확인하세요.')
        if data.get('candidateRevision')!=item['revision']:raise ValueError('기억 내용이 변경되었습니다. 새로 확인하세요.')
        if check_state and item['state'] not in REVIEWABLE:raise ValueError('먼저 기억 내용을 검토하세요.')
        return item
    def set_state(self,cid,candidate_id,state,reason=None):
        with self.store.lock:
            manifest=self._manifest(cid);item=manifest['candidates'].get(candidate_id)
            if not item:return None
            if item['state'] in {'accepted','dismissed'}:return public_candidate(item)
            item['state']=state;item['revision']=fresh()
            if reason:item['reason']=reason
            self._save(cid,manifest);return public_candidate(item)
    def set_decision(self,cid,candidate_id,decision,expected_revision=None):
        with self.store.lock:
            manifest=self._manifest(cid);item=manifest['candidates'].get(candidate_id)
            if not item:return None
            if expected_revision and item['revision']!=expected_revision:return public_candidate(item)
            if item['state'] in {'accepted','dismissed','manual_review'}:return public_candidate(item)
            if not self._valid(cid,item) or item['connectionRevision']!=self.store.connection(cid)['revision']:
                item['state']='stale'
            else:
                choice=decision.get('choice')
                if choice not in DECISION_CHOICES:raise ValueError('기억 분류 응답이 올바르지 않습니다.')
                for name in ('confidence','grounded','relevant'):
                    n=decision.get(name)
                    if type(n) not in (float,int) or not math.isfinite(n) or not 0<=n<=1:raise ValueError('기억 분류 점수가 올바르지 않습니다.')
                item['decision']={k:decision.get(k) for k in ('choice','confidence','grounded','relevant','model','policyVersion')}
                for key in ('primaryDecision','reviewStatus','clarification'):item.pop(key,None)
                if decision.get('primaryDecision'):
                    primary=decision['primaryDecision']
                    if primary.get('choice') not in DECISION_CHOICES:raise ValueError('최초 판정을 확인하세요.')
                    for key in ('confidence','grounded','relevant'):
                        value=primary.get(key)
                        if type(value) not in (int,float) or not math.isfinite(value) or not 0<=value<=1:raise ValueError('최초 판정 점수를 확인하세요.')
                    item['primaryDecision']={k:primary.get(k) for k in ('choice','confidence','grounded','relevant','model','policyVersion','targetId','targetVersion')}
                if decision.get('reviewStatus') in {'completed','failed'}:item['reviewStatus']=decision['reviewStatus']
                if decision.get('clarification'):item['clarification']=self._clean(cid,decision['clarification'],400)

                item['targetId']=None;item['targetVersion']=None
                if choice in {'update','duplicate'}:
                    target=manifest['memories'].get(decision.get('targetId'))
                    if not target or target.get('disabled') or target['activeVersion']!=decision.get('targetVersion') or not self._valid(cid,target['versions'][str(target['activeVersion'])]):choice='uncertain'
                    else:item['targetId']=decision['targetId'];item['targetVersion']=decision['targetVersion']
                if decision['confidence']<.75 or decision['grounded']<.8 or decision['relevant']<.8:choice='uncertain'
                item['state']='proposed' if choice in {'new','update'} else choice
            item['revision']=fresh();self._save(cid,manifest);return public_candidate(item)
    def _version_path(self,cid,memory_id,version):
        self.store._id(cid);self.store._id(memory_id)
        if type(version) is not int or version<1:raise ValueError('기억 버전을 확인하세요.')
        path=self.store.root/cid/'memory'/memory_id/(str(version)+'.md')
        for part in (self.store.root/cid,self.store.root/cid/'memory',path.parent,path):
            if part.is_symlink():raise ValueError('기억 경로는 심볼릭 링크일 수 없습니다.')
        return path
    def _write_version(self,cid,memory_id,version,body):
        path=self._version_path(cid,memory_id,version);path.parent.mkdir(parents=True,exist_ok=True,mode=0o700)
        fd,temp=tempfile.mkstemp(dir=str(path.parent),prefix='.memory-')
        try:
            with os.fdopen(fd,'w',encoding='utf-8') as f:f.write(body);f.flush();os.fsync(f.fileno())
            os.replace(temp,path)
        finally:
            if os.path.exists(temp):os.unlink(temp)
    def _read_version(self,cid,memory_id,version,meta):
        path=self._version_path(cid,memory_id,version)
        if not path.is_file() or path.stat().st_size>20000:raise ValueError('기억 파일을 확인하세요.')
        body=path.read_text(encoding='utf-8')
        if digest(body)!=meta['bodyHash']:raise ValueError('기억 파일이 외부에서 변경되었습니다. 다시 검토하세요.')
        return {**copy.deepcopy(meta),'body':body,'memoryId':memory_id,'version':version}
    def edit(self,cid,data):
        with self.store.lock:
            manifest=self._manifest(cid);item=self._candidate(cid,manifest,data)
            item['title']=self._clean(cid,data.get('title'),200);item['body']=self._clean(cid,data.get('body'),4000)
            item['tables'],item['fingerprints']=self._tables(cid,data.get('tables'))
            item['state']='manual_review';item['revision']=fresh();self._save(cid,manifest);return public_candidate(item)
    def review(self,cid,data):
        with self.store.lock:
            manifest=self._manifest(cid);item=self._candidate(cid,manifest,data,False)
            if item['state'] not in {'awaiting_manual_review','failed','uncertain','temporary'}:raise ValueError('수동 검토할 후보가 아닙니다.')
            item['state']='manual_review';item['revision']=fresh();self._save(cid,manifest);return public_candidate(item)
    def accept(self,cid,data):
        with self.store.lock:
            manifest=self._manifest(cid);item=self._candidate(cid,manifest,data,False)
            if item['state']=='accepted':
                if data.get('targetId')!=item.get('targetId') or data.get('targetVersion')!=item.get('targetVersion'):raise ValueError('대체할 기억을 확인하세요.')
                return copy.deepcopy(item['saved'])
            if item['state'] not in REVIEWABLE:raise ValueError('먼저 기억 내용을 검토하세요.')
            if data.get('targetId')!=item.get('targetId') or data.get('targetVersion')!=item.get('targetVersion'):raise ValueError('대체할 기억을 확인하세요.')
            self._clean(cid,item['body'],4000)
            mid=item.get('targetId') or fresh();record=manifest['memories'].get(mid,{'activeVersion':0,'versions':{}})
            if item.get('targetId') and (record.get('disabled') or record['activeVersion']!=item['targetVersion']):raise ValueError('기존 기억이 변경되었습니다. 다시 검토하세요.')
            version=record['activeVersion']+1
            meta={k:copy.deepcopy(item[k]) for k in ('title','kind','tables','evidence','identity','fingerprints','requestId')}
            meta.update(bodyHash=digest(item['body']),approvedAt=now(),previousVersion=record['activeVersion'])
            self._write_version(cid,mid,version,item['body'])
            record['versions'][str(version)]=meta;record['activeVersion']=version;manifest['memories'][mid]=record
            item['state']='accepted';item['saved']={'memoryId':mid,'version':version}
            self._save(cid,manifest);return copy.deepcopy(item['saved'])
    def dismiss(self,cid,data):
        with self.store.lock:
            manifest=self._manifest(cid);item=self._candidate(cid,manifest,data,False)
            if item['state']=='accepted':raise ValueError('저장된 기억은 버전에서 되돌리세요.')
            item['state']='dismissed';item['revision']=fresh();self._save(cid,manifest);return public_candidate(item)
    def document(self,cid,memory_id,version=None):
        with self.store.lock:
            self.store._id(memory_id);record=self._manifest(cid)['memories'].get(memory_id)
            if not record:raise ValueError('기억을 찾지 못했습니다.')
            version=record['activeVersion'] if version is None else version
            if type(version) is not int or str(version) not in record['versions']:raise ValueError('기억 버전을 확인하세요.')
            value=self._read_version(cid,memory_id,version,record['versions'][str(version)])
            return {k:v for k,v in value.items() if k not in {'identity','fingerprints','bodyHash'}}
    def revert(self,cid,data):
        with self.store.lock:
            config=self.store.connection(cid);manifest=self._manifest(cid);mid=data.get('memoryId');self.store._id(mid)
            record=manifest['memories'].get(mid)
            if not record or data.get('connectionRevision')!=config['revision'] or data.get('expectedVersion')!=record['activeVersion']:raise ValueError('기억 또는 DB가 변경되었습니다.')
            restore=data.get('restoreVersion')
            if type(restore) is not int or str(restore) not in record['versions']:raise ValueError('복구할 버전이 없습니다.')
            old=record['versions'][str(restore)]
            if not self._valid(cid,old):raise ValueError('현재 스키마에서 복구할 수 없습니다.')
            original=self._read_version(cid,mid,restore,old);self._clean(cid,original['body'],4000)
            version=record['activeVersion']+1;meta=copy.deepcopy(old);meta.update(approvedAt=now(),previousVersion=record['activeVersion'],restoredFrom=restore)
            self._write_version(cid,mid,version,original['body']);record['versions'][str(version)]=meta;record['activeVersion']=version
            record['disabled']=False
            self._save(cid,manifest);return {'memoryId':mid,'version':version}
    def deactivate(self,cid,data):
        with self.store.lock:
            manifest=self._manifest(cid);record=manifest['memories'].get(data.get('memoryId'))
            if not record or data.get('connectionRevision')!=self.store.connection(cid)['revision'] or data.get('expectedVersion')!=record['activeVersion']:raise ValueError('기억 또는 DB가 변경되었습니다.')
            old=record['activeVersion'];meta=copy.deepcopy(record['versions'][str(old)])
            original=self._read_version(cid,data['memoryId'],old,meta)
            version=old+1;meta.update(approvedAt=now(),previousVersion=old,deactivated=True)
            self._write_version(cid,data['memoryId'],version,original['body']);record['versions'][str(version)]=meta
            record['activeVersion']=version;record['disabled']=True;self._save(cid,manifest);return {'ok':True}
    def active(self,cid):
        with self.store.lock:
            result=[]
            for mid,record in self._manifest(cid)['memories'].items():
                if record.get('disabled'):continue
                version=record['activeVersion'];meta=record['versions'][str(version)]
                if not self._valid(cid,meta):continue
                try:result.append(self._read_version(cid,mid,version,meta))
                except ValueError:continue
            return result
    def retrieve(self,cid,question,limit=8,*,trace=None):
        words=set(re.findall(r'\w+',question.lower()))
        for word in list(words):
            if re.fullmatch(r'[가-힣]+',word):
                for suffix in ('들을','들의','에서','으로','에게','에는','보다','은','는','을','를','의','이','가','도','들'):
                    if word.endswith(suffix) and len(word)-len(suffix)>=2:
                        words.add(word[:-len(suffix)]);break
        ranked=[]
        for item in self.active(cid):
            text=(item['title']+' '+item['body']+' '+ ' '.join(t['schema']+'.'+t['name'] for t in item['tables'])).lower()
            score=sum(text.count(word) for word in words if len(word)>1)
            if trace is not None:
                trace.candidate('memory:'+item['memoryId']+':'+str(item['version']),'memory',item['title'],item['title']+'\n'+item['body']+'\n'+json.dumps(item['tables'],ensure_ascii=False),'rank' if score else 'no_match')
            if score:ranked.append((score,item))
        return [item for _,item in sorted(ranked,key=lambda pair:pair[0],reverse=True)[:min(8,limit)]]

    def status(self,cid):
        with self.store.lock:
            manifest=self._manifest(cid);candidates=[];memories=[];config=self.store.connection(cid)
            for item in manifest['candidates'].values():
                value=public_candidate(item)
                if item['state'] not in {'accepted','dismissed'} and (item['connectionRevision']!=config['revision'] or not self._valid(cid,item)):value['state']='stale'
                candidates.append(value)
            for mid,record in manifest['memories'].items():
                version=record['activeVersion'];meta=record['versions'][str(version)];valid=self._valid(cid,meta)
                try:self._read_version(cid,mid,version,meta)
                except ValueError:valid=False
                memories.append({'memoryId':mid,'version':version,'title':meta['title'],'tables':meta['tables'],'needsReview':not valid,'disabled':record.get('disabled',False),'versions':[int(v) for v in record['versions']]})
            return {'candidates':candidates[-100:],'memories':memories,'feedback':[{k:v for k,v in r.items() if k!='signature'} for r in self.store.read(cid,'memory-feedback',[])]}

    def feedback(self,cid,data):
        """Record an explicit user report, never promote it into query knowledge."""
        with self.store.lock:
            config=self.store.connection(cid)
            if data.get('connectionRevision')!=config['revision']:raise ValueError('DB 설정이 변경되었습니다. 다시 확인하세요.')
            category=data.get('category')
            if category not in {'missed','unnecessary','wrong_target','not_used','wrong_query'}:raise ValueError('피드백 유형을 선택하세요.')
            expected=self._clean(cid,data.get('expected'),2000)
            manifest=self._manifest(cid);source={};request_id=data.get('requestId')
            if data.get('candidateId'):
                candidate=self._candidate(cid,manifest,data,False)
                if request_id!=candidate['requestId']:raise ValueError('관련 요청이 일치하지 않습니다.')
                source={k:copy.deepcopy(candidate[k]) for k in ('title','body','state','decision','primaryDecision','reviewStatus','clarification','targetId','targetVersion') if k in candidate}
                source.update(candidateId=candidate['id'],candidateRevision=candidate['revision'])
                if candidate.get('saved'):source.update(copy.deepcopy(candidate['saved']))
            elif data.get('memoryId'):
                doc=self.document(cid,data['memoryId'],data.get('version'))
                if type(data.get('version')) is not int:raise ValueError('기억 버전을 선택하세요.')
                source={k:copy.deepcopy(doc[k]) for k in ('memoryId','version','title','body')}
                request_id=doc.get('requestId')
            elif not request_id or not any(m.get('requestId')==request_id for m in self.store.read(cid,'messages',[])):
                raise ValueError('관련 대화를 찾을 수 없습니다.')
            reports=self.store.read(cid,'memory-feedback',[])
            signature=digest({'connectionRevision':config['revision'],'requestId':request_id,'source':source,'category':category,'expected':expected})
            duplicate=next((r for r in reports if r['signature']==signature),None)
            if duplicate:return copy.deepcopy(duplicate)
            if len(reports)>=1000:raise ValueError('피드백 저장 한도에 도달했습니다. 기존 기록을 확인하세요.')
            report=dict(id=fresh(),revision=fresh(),at=now(),connectionRevision=config['revision'],requestId=request_id,category=category,expected=expected,status='open',history=[{'status':'open','at':now(),'note':''}],signature=signature,**source)
            request=next((r for r in self.store.read(cid,'requests',[]) if r['id']==request_id and r['connectionRevision']==config['revision']),None)
            if request and request.get('diagnostics'):report['diagnostics']=copy.deepcopy(request['diagnostics'])
            reports.append(report);self.store.write(cid,'memory-feedback',reports);return copy.deepcopy(report)

    def feedback_update(self,cid,data):
        with self.store.lock:
            if data.get('connectionRevision')!=self.store.connection(cid)['revision']:raise ValueError('DB 설정이 변경되었습니다.')
            reports=self.store.read(cid,'memory-feedback',[])
            report=next((r for r in reports if r['id']==data.get('feedbackId')),None)
            if not report or report['revision']!=data.get('feedbackRevision'):raise ValueError('피드백 기록이 변경되었습니다. 다시 확인하세요.')
            status=data.get('status')
            if status not in {'open','reviewing','resolved','deferred'}:raise ValueError('처리 상태를 확인하세요.')
            note=self._clean(cid,data.get('note'),2000)
            cause=data.get('cause','unknown')
            if cause not in {'unknown','knowledge','retrieval','planning','execution'}:raise ValueError('개선 원인을 확인하세요.')
            if len(report['history'])>=100:raise ValueError('처리 이력 한도에 도달했습니다.')
            report['status']=status;report['revision']=fresh();report['history'].append({'status':status,'at':now(),'note':note,'cause':cause})
            self.store.write(cid,'memory-feedback',reports);return copy.deepcopy(report)
