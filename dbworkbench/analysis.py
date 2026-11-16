"""Structure-only analysis, immutable Markdown generations, and background jobs."""
from collections import defaultdict
from datetime import datetime, timezone
import hashlib
import json
import os
import re
import shutil
import threading
import uuid
from . import providers
from . import analysis_quality


def digest(value):
    return hashlib.sha256(json.dumps(value,ensure_ascii=False,sort_keys=True).encode()).hexdigest()


def structure(table):
    # Do not transmit defaults, sample values, credentials, or raw index expressions.
    return {'schema':table['schema'],'name':table['name'],
            'columns':[{**{k:c.get(k) for k in ('name','type','nullable')},**{k:c[k] for k in ('characterSet','collation') if c.get(k) is not None}} for c in table.get('columns',[])],
            'primaryKey':table.get('primaryKey',[]),'foreignKeys':table.get('foreignKeys',[])}


def identity(config):
    # k8s joins the identity only when used, so existing analyses of direct connections keep their identity.
    keys=('engine','host','port','database','user','ssh','tls','caFile')+(('k8s',) if config.get('k8s',{}).get('enabled') else ())
    return digest({k:config.get(k) for k in keys})


def scope_hash(tables,scope):
    return digest(sorted((structure(t) for t in tables if t['schema']==scope),key=lambda t:t['name']))


def relations(tables):
    columns=defaultdict(list)
    for t in tables:
        for c in t['columns']:
            columns[c['name']].append({'table':t['schema']+'.'+t['name'],'type':c['type']})
    result=[]
    common={'id','name','status','type','created_at','updated_at','created_by','updated_by','use_yn','del_yn'}
    for name,targets in sorted(columns.items()):
        if len(targets)<2:continue
        notes=[]
        if len({t['type'] for t in targets})>1:notes.append('타입 차이: 조인 전 형식과 값 범위 확인 필요')
        if name.lower() in common:notes.append('공통 관리 컬럼: 이름만으로 같은 업무 대상을 의미하지 않을 수 있음')
        if len(targets)>2:notes.append('연결 후보가 여러 개: 중복 행과 조인 대상 확인 필요')
        result.append({'column':name,'targets':targets,'basis':'같은 컬럼명에 따른 기본 연관 후보','notes':notes})
    return result


def prompt_relations(items,names,budget=20000):
    output=[];used=2
    for item in items:
        local=[t for t in item['targets'] if t['table'] in names]
        if not local:continue
        others=[t for t in item['targets'] if t['table'] not in names]
        entry={**item,'targets':local+others[:max(0,12-len(local))],
               'targetCount':len(item['targets']),'targetsAbbreviated':len(item['targets'])>12}
        size=len(json.dumps(entry,ensure_ascii=False))
        if used+size>budget:
            output.append({'note':'추가 관계 후보는 프롬프트 길이 제한으로 생략했습니다. 전체 구조를 추측하지 마세요.'});break
        output.append(entry);used+=size+1
    return output


def batches(tables):
    batch=[];size=0
    for table in tables:
        length=len(json.dumps(table,ensure_ascii=False))
        if batch and (len(batch)>=4 or size+length>60000):
            yield batch;batch=[];size=0
        batch.append(table);size+=length
    if batch:yield batch


def relation_text(items):
    lines=['## 관계와 특이점','같은 컬럼명을 기본 연관 후보로 사용합니다. 데이터 행을 확인한 관계가 아니며, 조인 방향·카디널리티·유일성은 확정하지 않았습니다.']
    used=0
    for r in items:
        if used>90000:
            lines.append('추가 관계는 문서 길이 제한으로 생략했습니다. 상세 스키마와 개인 노트로 확인하세요.');break
        lines.append('- `'+r['column'].replace('`','\\`')+'`: '+', '.join(t['table']+' ('+str(t['type'])+')' for t in r['targets'][:80])+' — '+r['basis'])
        if len(r['targets'])>80:lines.append('  - 총 '+str(len(r['targets']))+'개 테이블 중 80개만 표시합니다.')
        used+=len(lines[-1])+sum(len(t['table'])+len(str(t['type']))+5 for t in r['targets'][:80])
        for note in r['notes']:lines.append('  - '+note)
    if not items:lines.append('같은 컬럼명으로 연결되는 후보가 없습니다. 다른 이름의 관계는 개인 노트로 보완하세요.')
    return '\n'.join(lines)


def build(app,cid,scopes,provider,progress=None,expected_revision=None,stop=None):
    from .knowledge import redact
    config=app.store.connection(cid)
    if expected_revision and config['revision']!=expected_revision:raise ValueError('분석 시작 후 연결 설정이 변경되었습니다.')
    if not isinstance(scopes,list) or not scopes or any(s not in config['allowedSchemas'] for s in scopes):
        raise ValueError('분석할 허용 스키마를 선택하세요.')
    scopes=list(dict.fromkeys(scopes))
    snapshot=app.store.read(cid,'schema',{})
    tables=[structure(t) for t in snapshot.get('tables',[]) if t['schema'] in scopes]
    if not tables:raise ValueError('분석할 테이블이 없습니다. 스키마 범위와 DB 권한을 확인하세요.')
    if len(tables)>500:raise ValueError('한 번에 500개 이하의 테이블을 포함하는 범위를 선택하세요.')
    if any(len(json.dumps(t,ensure_ascii=False))>50000 for t in tables):raise ValueError('매우 큰 테이블은 현재 자동 분석 범위를 초과합니다.')
    links=relations(tables);descriptions={}
    # Small batches avoid overflowing a CLI prompt while keeping progress observable.
    offset=0;groups=list(batches(tables))
    for number,batch in enumerate(groups,1):
        names={t['schema']+'.'+t['name'] for t in batch}
        if progress:progress(offset,len(tables),'AI 분석 '+str(number)+'/'+str(len(groups))+' 묶음',sorted(names))
        relevant=prompt_relations(links,names)
        result=providers.describe_tables(provider,batch,relevant,config['engine'],stop=stop)
        if set(result)!=names:raise ValueError('AI 분석 응답에 테이블 설명이 누락되거나 범위 밖 테이블이 있습니다.')
        descriptions.update(result);offset+=len(batch)
    if progress:progress(len(tables),len(tables),'문서 작성',[])
    at=datetime.now(timezone.utc).isoformat();generation=str(uuid.uuid4())
    parent=app.analysis.directory(cid);folder=parent/generation
    folder.mkdir(mode=0o700)
    files=[];interviews=[];published=False
    try:
        for scope in scopes:
            scoped=[t for t in tables if t['schema']==scope]
            if not scoped:continue
            summary='# '+scope+' 자동 분석\n\n분석 시각: '+at+'\n\n'+relation_text([r for r in links if any(v['table'].startswith(scope+'.') for v in r['targets'])])
            documents=[(scope,'스키마 관계 요약',summary,None,0,'')]
            for t in scoped:
                key=t['schema']+'.'+t['name'];info=descriptions[key]
                related=[r for r in links if any(v['table']==key for v in r['targets'])]
                body=app.safe_text(cid,analysis_quality.guidance(t,info,at,provider,snapshot.get('collectedAt')));context_length=len(body)
                if context_length>analysis_quality.MAX_CONTEXT:
                    raise ValueError('분석 안내가 너무 깁니다. 규칙과 예외를 함께 간결하게 작성한 뒤 다시 분석하세요.')
                for number,question in enumerate(analysis_quality.questions(info)):
                    question=app.safe_text(cid,question).strip()
                    if '[REDACTED' in question:continue
                    interviews.append({'id':digest([generation,key,number]),'scope':scope,'table':t['name'],'question':question})
                body+='\n\n구조 지문: '+digest(t)+'\n\n'+analysis_quality.verified_relations(t)+'\n\n'+relation_text(related)+'\n\n## 실제 수집 구조\n```json\n'+json.dumps(t,ensure_ascii=False,indent=2)+'\n```\n'
                documents.append((scope,key,body,t['name'],context_length,app.safe_text(cid,str(info.get('summary') or ''))[:600]))
            for s,title,body,table,context_length,brief in documents:
                file_id=digest([s,table]);filename=file_id+'.md'
                with os.fdopen(os.open(str(folder/filename),os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600),'w') as handle:
                    handle.write(redact(body));handle.flush();os.fsync(handle.fileno())
                files.append({'id':file_id,'scope':s,'table':table,'title':title,'generation':generation,'filename':filename,'formatVersion':analysis_quality.VERSION,'contextLength':context_length,**({'summary':redact(brief)} if brief else {})})
        # Publish only a complete generation and revalidate the connection/snapshot.
        with app.connection_lock(cid):
            if progress:progress(len(tables),len(tables),'게시 전 검증',[])
            current=app.store.connection(cid)
            if current['revision']!=config['revision']:raise ValueError('분석 중 연결 설정이 변경되었습니다. 다시 분석하세요.')
            latest=app.store.read(cid,'schema',{}).get('tables',[])
            if any(scope_hash(latest,s)!=scope_hash(tables,s) for s in scopes):raise ValueError('분석 중 스키마가 변경되었습니다. 다시 분석하세요.')
            manifest=app.store.read(cid,'analysis',{'scopes':{}})
            for s in scopes:
                manifest['scopes'][s]={'formatVersion':analysis_quality.VERSION,'at':at,'provider':provider,'identity':identity(config),'schemaHash':scope_hash(tables,s),'dependencies':{scope:scope_hash(tables,scope) for scope in scopes},'files':[f for f in files if f['scope']==s],'interviews':[q for q in interviews if q['scope']==s]}
            app.store.write(cid,'analysis',manifest)
            published=True
        return app.analysis.status(cid)
    except Exception:
        if not published:shutil.rmtree(folder)
        raise


class Analysis:
    def __init__(self,app):self.app=app;self.jobs={};self.lock=threading.Lock();self.workers={};self.stops={};self.closed=False
    def directory(self,cid):
        self.app.store._id(cid);self.app.store.connection(cid)
        parent=self.app.store.root/cid
        if parent.is_symlink():raise ValueError('분석 저장 경로가 올바르지 않습니다.')
        parent.mkdir(exist_ok=True,mode=0o700)
        path=parent/'generated'
        if path.is_symlink():raise ValueError('분석 저장 경로가 올바르지 않습니다.')
        path.mkdir(exist_ok=True,mode=0o700);return path
    def status(self,cid):
        config=self.app.store.connection(cid);tables=self.app.store.read(cid,'schema',{}).get('tables',[])
        manifest=self.app.store.read(cid,'analysis',{'scopes':{}});scopes=[]
        for name,value in manifest['scopes'].items():
            if name not in config['allowedSchemas']:continue
            dependencies=value.get('dependencies',{name:value['schemaHash']})
            stale=value['identity']!=identity(config) or any(scope not in config['allowedSchemas'] or expected!=scope_hash(tables,scope) for scope,expected in dependencies.items())
            scopes.append({'name':name,'at':value['at'],'provider':value['provider'],'stale':stale,'needsQualityUpdate':value.get('formatVersion',1)<analysis_quality.VERSION,'files':[{k:f[k] for k in ('id','title','table','summary') if k in f} for f in value['files']]})
        with self.lock:job=dict(self.jobs.get(cid,{'state':'idle'}))
        messages=self.app.store.read(cid,'messages',[]);interviews=[];skipped=set(self.app.store.read(cid,'analysis-interview-skips',[]))
        for scope in scopes:
            if scope['stale']:continue
            for question in manifest['scopes'][scope['name']].get('interviews',[]):
                root=next((m for m in messages if m.get('analysisQuestionId')==question['id']),None)
                answers=[m.get('text','')[:300] for m in messages if root and m.get('role')=='user' and m.get('conversationId')==root['requestId']]
                interviews.append({**question,'answered':bool(answers),'answers':answers[-3:],'skipped':question['id'] in skipped,'requestId':root['requestId'] if root else None})
        key=digest([analysis_quality.VERSION,identity(config),sorted(config['allowedSchemas']),[scope_hash(tables,s) for s in sorted(config['allowedSchemas'])]])
        valid={s['name'] for s in scopes if not s['stale'] and not s['needsQualityUpdate']}
        needed=not config['allowedSchemas'] or any(s not in valid for s in config['allowedSchemas'])
        deferred=self.app.store.read(cid,'analysis-guidance',{}).get('deferredKey')==key
        return {'scopes':scopes,'job':job,'interviews':interviews,'runs':list(reversed(self.app.store.read(cid,'analysis-runs',[])))[:20],
                'guidance':{'key':key,'show':needed and not deferred and job['state']!='running','needsScopes':not bool(config['allowedSchemas'])}}
    def defer(self,cid,data):
        if data.get('connectionRevision')!=self.app.store.connection(cid)['revision']:raise ValueError('DB 설정이 변경되었습니다.')
        current=self.status(cid)
        if data.get('key')!=current['guidance']['key']:raise ValueError('스키마가 변경되었습니다. 안내를 다시 확인하세요.')
        self.app.store.write(cid,'analysis-guidance',{'deferredKey':data['key']})
        return self.status(cid)
    def question(self,cid,ident):
        question=next((q for q in self.status(cid)['interviews'] if q['id']==ident),None)
        if not question:raise ValueError('분석이나 스키마가 변경되었습니다. 현재 확인 질문을 선택하세요.')
        return question
    def skip(self,cid,data):
        """Hide (or bring back) an AI confirmation question the user judged unimportant; nothing is learned from it."""
        with self.app.store.lock:
            if data.get('connectionRevision')!=self.app.store.connection(cid)['revision']:raise ValueError('DB 설정이 변경되었습니다.')
            question=self.question(cid,data.get('id'))
            skips=[i for i in self.app.store.read(cid,'analysis-interview-skips',[]) if i!=question['id']]
            if data.get('skip',True):skips.append(question['id'])
            self.app.store.write(cid,'analysis-interview-skips',skips[-1000:])
        return self.status(cid)
    def interview(self,cid,data):
        with self.app.store.lock:
            if data.get('connectionRevision')!=self.app.store.connection(cid)['revision']:raise ValueError('DB 설정이 변경되었습니다.')
            question=self.question(cid,data.get('id'))
            if question['requestId']:return {'requestId':question['requestId']}
            rid=str(uuid.uuid4())
            self.app.message(cid,{'role':'assistant','kind':'schema_interview','requestId':rid,'conversationId':rid,
                'analysisQuestionId':question['id'],'at':datetime.now(timezone.utc).isoformat(),
                'text':'스키마 업무 확인 · '+question['scope']+'.'+question['table']+'\n'+question['question']+'\n모르거나 지금 확인하기 어려우면 건너뛰어도 됩니다. 답변의 지식은 별도 승인 후 기억합니다.'})
            return {'requestId':rid}

    def documents(self,cid,valid_only=False):
        status=self.status(cid);valid={s['name'] for s in status['scopes'] if not valid_only or not s['stale']}
        manifest=self.app.store.read(cid,'analysis',{'scopes':{}});out=[]
        if not valid:return out
        parent=self.directory(cid)
        for scope,record in manifest['scopes'].items():
            if scope not in valid:continue
            for f in record['files']:
                if not re.fullmatch(r'[a-f0-9]{64}\.md',f['filename']):raise ValueError('잘못된 분석 문서 경로')
                self.app.store._id(f['generation'])
                folder=parent/f['generation'];path=folder/f['filename']
                if folder.is_symlink() or path.is_symlink():raise ValueError('잘못된 분석 문서 경로')
                if path.stat().st_size>1_000_000:raise ValueError('분석 문서가 너무 큽니다.')
                out.append({**f,'body':path.read_text(encoding='utf-8')})
        return out
    def start(self,cid,data):
        c=self.app.store.connection(cid);scopes=data.get('scopes');provider=data.get('provider','codex')
        if not isinstance(scopes,list) or not scopes or any(s not in c['allowedSchemas'] for s in scopes):raise ValueError('분석할 스키마를 선택하세요.')
        if provider not in providers.PROVIDERS:raise ValueError('사용할 AI 모델을 선택하세요.')
        with self.lock:
            if self.closed:raise ValueError('분석 작업자가 종료되었습니다.')
            if self.jobs.get(cid,{}).get('state')=='running':raise ValueError('이미 분석 중입니다.')
            self.jobs[cid]={'state':'running','done':0,'total':0,'phase':'스키마 수집','current':[],'startedAt':datetime.now(timezone.utc).isoformat(),'cancel':False}
            self.stops[cid]=threading.Event()
            worker=threading.Thread(target=self._run,args=(cid,scopes,provider,c['revision']),daemon=True)
            self.workers[cid]=worker;worker.start()
        return self.status(cid)
    def close(self):
        with self.lock:
            self.closed=True
            for job in self.jobs.values():job['cancel']=True
            for stop in self.stops.values():stop.set()
            workers=list(self.workers.values())
        for worker in workers:worker.join()
    def cancel(self,cid):
        with self.lock:
            job=self.jobs.get(cid)
            if job and job['state']=='running':
                job['cancel']=True
                if cid in self.stops:self.stops[cid].set()
        return self.status(cid)
    def _run(self,cid,scopes,provider,revision):
        try:
            with self.app.connection_lock(cid):
                if self.app.store.connection(cid)['revision']!=revision:raise ValueError('연결 설정이 변경되었습니다.')
                self.app.db.schema(cid)
            def progress(done,total,phase='문서 작성',current=()):
                with self.lock:
                    job=self.jobs[cid]
                    if job['cancel']:raise InterruptedError('분석을 중지했습니다. 기존 문서는 유지됩니다.')
                    job.update(done=done,total=total,phase=phase,current=list(current)[:8])
            with self.lock:stop=self.stops.get(cid)
            progress(0,0,'스키마 구조 확인')
            build(self.app,cid,scopes,provider,progress,revision,stop)
            with self.lock:self.jobs[cid].update(state='success',phase='완료',current=[])
        except Exception as error:
            with self.lock:self.jobs[cid].update(state='cancelled' if isinstance(error,InterruptedError) else 'error',current=[],error=self.app.safe_error(cid,error))
        finally:
            # Run history for the 스키마 분석 screen (newest 50); never blocks or fails the run itself.
            try:
                with self.lock:job=dict(self.jobs.get(cid,{}))
                with self.app.store.lock:
                    runs=self.app.store.read(cid,'analysis-runs',[])
                    runs.append({'at':datetime.now(timezone.utc).isoformat(),'scopes':scopes,'provider':provider,'state':job.get('state'),'tables':job.get('total') or 0,**({'error':job['error']} if job.get('error') else {})})
                    self.app.store.write(cid,'analysis-runs',runs[-50:])
            except Exception:pass
            with self.lock:
                if self.workers.get(cid) is threading.current_thread():self.workers.pop(cid,None);self.stops.pop(cid,None)
