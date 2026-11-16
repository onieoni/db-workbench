"""Loopback-only browser API. CLI proposes; this process owns database execution."""
import contextlib
import json
import mimetypes
import os
import re
from pathlib import Path
import threading
import time
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlsplit
from .store import Store
from .tunnel import kube_discover
from .knowledge import Knowledge, redact
from .database import Database, now
from . import providers, requests, location, exports, imports, dumps, schema_compare
from .analysis import Analysis
from .updates import Updates
from .dialects import connection_profile
from .sql_policy import format_sql
from .lookup_workflow import KnowledgeLookups, Lookups, migration_request, script_request
from .progress import Progress
from .documents import Documents
from .memory import MemoryStore
from .memory_jobs import MemoryJobs, AUTO_SUGGEST_ENABLED
from .jev import JevClient, JevUnavailable
from .memory_review import review as review_memory

STATIC=Path(__file__).parent/'static'
DEFAULT_SOURCE='/Users/selee/dev/davinci-ragllm-documents/src_docs'

class App:
    def __init__(self,root):
        self.store=Store(root); self.db=Database(self.store); self.uploads={}; self.analysis=Analysis(self); self.knowledge=Knowledge(self.store,self.analysis)
        self.locks={}; self.lock=threading.Lock(); self.updates=Updates(); self.progress=Progress(); self.lookups=Lookups(self); self.knowledge_lookups=KnowledgeLookups(self)
        self.jev=JevClient()
        def secrets():
            try:return self.jev.secret_values()
            except JevUnavailable:return []
        self.memory=MemoryStore(self.store,secrets)
        self.knowledge.memory=self.memory
        self.documents=Documents(self.store,self.memory,self.analysis)
        self.knowledge.documents=self.documents
        self.memory_jobs=MemoryJobs(self.memory,self.jev.evaluate,enabled=AUTO_SUGGEST_ENABLED,reviewer=review_memory)
        for config in self.store.connections():self.memory_jobs.recover(config['id'])
    def connection_lock(self,cid):
        with self.lock:return self.locks.setdefault(cid,threading.RLock())
    def test_connection(self,data):
        password=str(data.get('password',''))
        try:
            config,password,_=self.store.prepare_connection(data,for_test=True)
            return self.db.test_config(config,password)
        except Exception as error:
            message=str(error)
            if password:message=message.replace(password,'[REDACTED]')
            raise ValueError(self.safe_error(data.get('id'),message)) from None
    def detail(self,cid):
        s=self.store
        self.memory_jobs.recover(cid)
        return {'connection':s.connection(cid),'worksheets':s.read(cid,'worksheets',None),'notes':s.notes(cid),'sources':s.read(cid,'sources',{}),
                'schema':s.read(cid,'schema',{}),'catalog':s.read(cid,'catalog',{}),'messages':s.read(cid,'messages',[]),'history':s.read(cid,'history',[]),'requests':s.read(cid,'requests',[]),'analysis':self.analysis.status(cid),'memory':self.memory.status(cid),'knowledgeLookup':self.knowledge_lookups.status(cid),'ddl':self.ddl_summary(cid),'documents':self.documents.status(cid),'dialect':connection_profile(s.connection(cid),s.read(cid,'dialect-runtime',{}))}
    def ddl_summary(self,cid):
        snap=self.store.read(cid,'ddl',{});tables=snap.get('tables',{})
        return {'collectedAt':snap.get('collectedAt'),'count':sum('ddl' in v for v in tables.values()),'errors':sum('error' in v for v in tables.values()),
                'changes':snap.get('changes',{'added':[],'changed':[],'removed':[]}),'truncated':snap.get('truncated',False)}
    def audit(self,cid,kind,sql,status,**extra):
        with self.store.lock:
            entries=self.store.read(cid,'history',[])
            entries.append({'at':now(),'kind':kind,'sql':sql,'status':status,'connectionRevision':self.store.connection(cid)['revision'],**extra})
            self.store.write(cid,'history',entries[-1000:])
    def message(self,cid,message):
        with self.store.lock:
            entries=self.store.read(cid,'messages',[]); entries.append(message); self.store.write(cid,'messages',entries[-200:])
    def message_outcome(self,cid,request_id,status,row_count=None,error=None):
        with self.store.lock:
            messages=self.store.read(cid,'messages',[])
            for message in messages:
                if message.get('requestId')==request_id and message.get('role')=='assistant':
                    message['executionStatus']=status
                    if row_count is not None:message['rowCount']=row_count
                    if error:message['executionError']=error
            self.store.write(cid,'messages',messages)
    def view_context(self,cid,value):
        if value is None:return ''
        c=self.store.connection(cid)
        if not isinstance(value,dict) or value.get('connectionId')!=cid or value.get('revision')!=c['revision']:
            raise ValueError('현재 조회 화면의 연결 설정이 일치하지 않습니다. 다시 조회하세요.')
        sql=value.get('sql')
        if not isinstance(sql,str) or not sql.strip() or len(sql)>20000:
            raise ValueError('현재 조회 화면의 SQL을 확인하세요.')
        policy=self.db.policy(cid,sql)
        if policy['kind']!='read':raise ValueError('현재 화면 문맥에는 조회 SQL만 사용할 수 있습니다.')
        return policy['sql']
    def action(self,cid,action,data):
        s=self.store
        if action.startswith('documents-'):
            operation=action[len('documents-'):]
            if operation=='inspect':return self.documents.inspect(data.get('body'))
            if operation=='export':return self.documents.export(cid,data.get('id'))
            if operation=='status':return self.documents.status(cid)
            if operation in ('preview','accept','disable'):return getattr(self.documents,operation)(cid,data)
            raise ValueError('지원하지 않는 문서 작업입니다.')
        if action.startswith('memory-'):
            if action=='memory-status':
                self.memory_jobs.recover(cid)
                return self.memory.status(cid)
            if action=='memory-question':
                with s.lock:
                    item=self.memory._candidate(cid,self.memory._manifest(cid),data,False)
                    if item['state']!='uncertain' or not item.get('clarification'):raise ValueError('확인할 기억 질문이 없습니다.')
                    messages=s.read(cid,'messages',[])
                    prior=next((m for m in messages if m.get('memoryCandidateId')==item['id'] and m.get('memoryCandidateRevision')==item['revision']),None)
                    if prior:return {'requestId':prior['requestId']}
                    source=next((m for m in messages if m.get('requestId')==item['requestId'] and m.get('role')=='user'),None)
                    if not source:raise ValueError('관련 대화가 만료되었습니다. 조건을 포함해 새 질문을 입력하세요.')
                    rid=str(uuid.uuid4())
                    self.message(cid,{'role':'assistant','kind':'answer','requestId':rid,'conversationId':source.get('conversationId') or item['requestId'],
                        'conversationRootRequestId':source.get('conversationRootRequestId') or item['requestId'],
                        'memoryCandidateId':item['id'],'memoryCandidateRevision':item['revision'],'at':now(),
                        'text':'아직 저장하지 않은 기억 후보: '+item['body']+'\n확인 질문: '+item['clarification']})
                    return {'requestId':rid}
            if action=='memory-document':return self.memory.document(cid,data.get('memoryId'),data.get('version'))
            operations={'memory-feedback':'feedback','memory-feedback-update':'feedback_update','memory-accept':'accept','memory-edit':'edit','memory-dismiss':'dismiss','memory-revert':'revert','memory-review':'review','memory-deactivate':'deactivate'}
            if action in operations:return getattr(self.memory,operations[action])(cid,data)
            if action=='memory-retry':
                with s.lock:
                    item=self.memory._candidate(cid,self.memory._manifest(cid),data,False)
                    if item['state'] not in {'failed','uncertain','awaiting_manual_review','temporary'}:raise ValueError('다시 판정할 후보가 아닙니다.')
                self.memory_jobs.retry(cid,item['id'])
                return {'ok':True}
            raise LookupError('기억 API를 찾지 못했습니다.')
        if action=='format':return {'sql':format_sql(data.get('sql'),s.connection(cid)['engine'])}
        if action=='discover-scopes':return self.db.discover_scopes(cid)
        if action=='select-scopes':
            c=s.connection(cid); scopes=data.get('schemas')
            known=set(s.read(cid,'catalog',{}).get('schemas',[]))|set(c['allowedSchemas'])
            if not isinstance(scopes,list) or any(not isinstance(scope,str) or scope not in known for scope in scopes):
                raise ValueError('DB 목록을 불러온 뒤 사용할 DB/스키마를 선택하세요.')
            if len(scopes)!=len(set(scopes)):raise ValueError('중복 DB/스키마 선택입니다.')
            if scopes==c['allowedSchemas']:return c
            return s.save_connection({'id':cid,'allowedSchemas':scopes})
        if action in ('execute','replay'):
            result=self.progress.run(cid,data.get('progressId'),lambda:getattr(requests,action)(self,cid,data))
            if data.get('progressId'):result['progress']=self.progress.status(cid,data['progressId'])
            return result
        if action=='browse':
            return getattr(requests,action)(self,cid,data)
        if action=='script-file':
            return self.progress.run(cid,data.get('progressId'),lambda:requests.script_file(self,cid,data))
        if action=='analysis-defer':return self.analysis.defer(cid,data)
        if action=='analysis-interview':return self.analysis.interview(cid,data)
        if action=='analysis-interview-skip':return self.analysis.skip(cid,data)
        if action=='analysis-start':return self.analysis.start(cid,data)
        if action=='analysis-status':return self.analysis.status(cid)
        if action=='schema-chat':
            # A free-form schema question starts its own knowledge conversation (no data queries; answers become
            # DB 기억 candidates to approve), shown on the 스키마 분석 screen.
            question=data.get('question')
            if not isinstance(question,str) or not 1<=len(question.strip())<=10000:raise ValueError('스키마 질문을 1~10,000자로 입력하세요.')
            rid=str(uuid.uuid4())
            self.message(cid,{'role':'assistant','kind':'schema_chat','requestId':rid,'conversationId':rid,'at':now(),
                              'text':'스키마 대화 · 테이블 의미·관계·업무 규칙을 함께 정리합니다. 확인한 내용은 DB 기억 후보로 제안되며 승인한 것만 사용합니다.'})
            return {**self.action(cid,'knowledge-chat',{'contextRequestId':rid,'question':question.strip(),'provider':data.get('provider','codex')}),'requestId':rid}
        if action=='schema-document':return self.schema_document(cid)
        if action=='analysis-cancel':return self.analysis.cancel(cid)
        if action=='analysis-document':
            document=next((d for d in self.analysis.documents(cid) if d['id']==data.get('id')),None)
            if document is None:raise ValueError('분석 문서를 찾을 수 없습니다.')
            return {'title':document['title'],'body':document['body']}
        if action=='worksheets':s.write(cid,'worksheets',worksheets(data));return {'saved':True}
        if action=='test':return self.db.test(cid)
        if action=='restore-preview':
            item=self.uploads.pop(data.get('upload',''),None)
            if not item or item[0]!=cid:raise ValueError('업로드한 덤프 파일을 찾지 못했습니다. 다시 선택하세요.')
            try:return self.db.restore_preview(cid,item[3],item[1],item[2],data.get('password'))
            except Exception:
                with contextlib.suppress(OSError):os.unlink(item[1])
                raise
        if action=='schema':return self.db.schema(cid)
        if action=='ddl':
            schema,table=data.get('schema'),data.get('table')
            if not isinstance(schema,str) or not isinstance(table,str) or schema not in s.connection(cid)['allowedSchemas']:raise ValueError('허용된 스키마의 테이블만 볼 수 있습니다.')
            snap=s.read(cid,'ddl',{});key=schema+'.'+table;item=snap.get('tables',{}).get(key)
            if not item:raise ValueError('DDL이 아직 수집되지 않았습니다. 탐색기에서 테이블 목록을 갱신하세요.')
            if 'error' in item:raise ValueError(item['error'])
            changes=snap.get('changes',{})
            return {'ddl':item['ddl'],'collectedAt':snap.get('collectedAt'),'changed':key in changes.get('changed',[]),'added':key in changes.get('added',[])}
        if action=='schema-compare':
            c=s.connection(cid);scope=data.get('scope');target=data.get('target')
            if not isinstance(scope,str) or scope not in c['allowedSchemas'] or not isinstance(target,dict):raise ValueError('비교할 DB/스키마를 확인하세요.')
            snap=s.read(cid,'ddl',{})
            left=schema_compare.side(c['name']+' · '+scope,c['engine'],scope,s.read(cid,'schema',{}),snap)
            if target.get('previous'):
                old=snap.get('previous')
                if not old:raise ValueError('지난 수집과 달라진 기록이 없습니다. 구조가 바뀐 뒤 탐색기에서 다시 수집하면 비교할 수 있습니다.')
                right=schema_compare.side(c['name']+' · '+scope+' (지난 수집)',c['engine'],scope,None,old)
                return schema_compare.compare(right,left)
            other=s.connection(target.get('connection'));other_scope=target.get('scope')
            if not isinstance(other_scope,str) or other_scope not in other['allowedSchemas']:raise ValueError('비교 대상의 DB/스키마를 확인하세요.')
            other_schema=s.read(other['id'],'schema',{})
            if not other_schema.get('collectedAt'):raise ValueError(other['name']+' 연결의 구조가 아직 수집되지 않았습니다. 탐색기에서 그 연결을 펼쳐 테이블 목록을 불러오세요.')
            right=schema_compare.side(other['name']+' · '+other_scope,other['engine'],other_scope,other_schema,s.read(other['id'],'ddl',{}))
            return schema_compare.compare(left,right)
        if action=='sources':return self.knowledge.index_sources(cid)
        if action=='notes':return s.save_note(cid,data.get('title',''),data.get('body',''),data.get('id'))
        if action=='clear-chat':s.write(cid,'messages',[]);return {'ok':True}
        if action=='knowledge-lookup-permission':return self.knowledge_lookups.set_always(cid,data.get('always'))
        if action=='knowledge-chat':
            if not isinstance(data.get('contextRequestId'),str):raise ValueError('이어갈 기억 질문을 확인하세요.')
            return self.action(cid,'chat',{'question':data.get('question'),'provider':data.get('provider','codex'),'executeRead':False,'requestId':str(uuid.uuid4()),
                                           'contextRequestId':data['contextRequestId'],'viewContext':None,'knowledgeMode':True})
        if action=='knowledge-lookup':
            decision=data.get('decision')
            if decision not in ('once','always','deny'):raise ValueError('조회 허용 여부를 선택하세요.')
            request_id=data.get('requestId')
            item=self.knowledge_lookups.take(cid,request_id)
            if decision=='deny':
                message={'role':'assistant','kind':'answer','text':'조회하지 않았습니다. 필요한 내용을 직접 알려주시면 이어서 확인하겠습니다.','at':now(),
                         'requestId':str(uuid.uuid4()),'conversationId':item['conversation']}
                self.message(cid,message);return {'message':message}
            if decision=='always':self.knowledge_lookups.set_always(cid,True)
            if item['binding']!=self.lookups.binding(cid):raise ValueError('DB 구조가 변경되었습니다. 질문을 다시 보내 주세요.')
            self.knowledge_lookups.count(cid,item['conversation'])
            found=self.lookups.run(cid,item['sql'])
            self.lookups.remember(cid,item['conversation'],(self.lookups.get(cid,item['conversation'])+[found])[-2:],item['binding'])
            response=self.action(cid,'knowledge-chat',{'contextRequestId':request_id,'question':'허용한 조회 결과를 확인하고 이어서 답해주세요.','provider':data.get('provider','codex')})
            response['lookupResult']={'table':found['table'],'columns':found['columns'],'rows':found['rows'],'tooMany':found['tooMany']}
            return response
        if action=='chat':
            question=data.get('question','')
            if not isinstance(question,str) or not question.strip() or len(question)>10000:raise ValueError('질문을 1~10,000자로 입력하세요.')
            question=self.safe_text(cid,question)
            c=s.connection(cid)
            knowledge=data.get('knowledgeMode') is True;lookup_request=None
            if not c['allowedSchemas']:raise ValueError('왼쪽 탐색기에서 조회할 DB/스키마를 먼저 선택하세요.')
            self.progress.stage('knowledge')
            if c.get('sourceRoot'):self.knowledge.index_sources(cid)
            view_sql=self.view_context(cid,data.get('viewContext'))
            messages=s.read(cid,'messages',[])
            anchor=data.get('contextRequestId')
            history=[]
            inherited=[]
            conversation_id=str(uuid.uuid4())
            root_request=data.get('requestId')
            if anchor is not None:
                if not isinstance(anchor,str) or not anchor:
                    raise ValueError('이어갈 요청을 확인하세요.')
                source=next((m for m in messages if m.get('requestId')==anchor),None)
                if source is None:raise ValueError('이어갈 대화를 찾지 못했습니다. 새 요청을 시작하세요.')
                conversation_id=source.get('conversationId') or anchor
                root_request=source.get('conversationRootRequestId')
                root_message=next((m for m in messages if m.get('requestId')==root_request and m.get('role')=='user'),None)
                if root_request and root_message is None:
                    raise ValueError('대화의 처음 조건이 만료되었습니다. 필요한 조건을 포함한 새 요청을 시작하세요.')
                cutoff=data.get('contextBeforeRequestId')
                if cutoff is not None:
                    index=next((i for i,m in enumerate(messages) if m.get('requestId')==cutoff and m.get('role')=='user'),None)
                    if index is None or (messages[index].get('conversationId') or cutoff)!=conversation_id:
                        raise ValueError('재실행할 당시의 대화를 찾지 못했습니다. 조건을 포함한 새 요청을 시작하세요.')
                    messages=messages[:index]
                history=[m for m in messages if (m.get('conversationId') or m.get('requestId'))==conversation_id]
                history=(root_message or {}).get('inheritedHistory',[])+history
                if cutoff is not None:
                    # Replay starts a branch. Future replies inherit only the
                    # original context, never abandoned later turns.
                    inherited=[{key:self.safe_text(cid,value) for key,value in m.items()}
                               for m in providers.history_context(history)]
                    conversation_id=str(uuid.uuid4())
                    root_request=data.get('requestId')
            interview_id=next((m.get('analysisQuestionId') or m.get('interviewQuestionId') for m in history if m.get('analysisQuestionId') or m.get('interviewQuestionId')),None)
            if interview_id:self.analysis.question(cid,interview_id)
            recent='\n'.join(str(m.get(key) or '')[:4000] for m in history for key in ('text','sql','viewSql'))
            context=self.knowledge.context(cid,question+'\n'+view_sql+'\n'+recent[:40000])
            self.progress.observe('retrieval',context.get('retrieval',{}))
            context['text']+='\nCONNECTION DIALECT FACTS (unknown settings must not be assumed):\n'+self.safe_text(cid,json.dumps(connection_profile(c,s.read(cid,'dialect-runtime',{})),ensure_ascii=False))
            exporting=script_request(question,history)
            if exporting:context['text']+='\nOUTPUT MODE: return a table-by-table exportPlan, not a SQL string-building query. Do not propose a write operation.'
            migrating=exporting and migration_request(question,history)
            if migrating:context['text']+=' This is a migration file request: plan the source rows per table; the app adds each table DDL and never applies anything.'
            if view_sql:context['text']+='\nCURRENT VIEW (SQL only; no result rows; context is not authorization to change all rows)\n'+redact(view_sql)
            request_id=data.get('requestId')
            user_message={'role':'user','text':question,'at':now(),'requestId':request_id,'conversationId':conversation_id,'conversationRootRequestId':root_request,'viewSql':view_sql}
            if interview_id:user_message['interviewQuestionId']=interview_id
            if inherited:user_message['inheritedHistory']=inherited
            self.message(cid,user_message)
            evidence=[{'requestId':m['requestId'],'text':self.safe_text(cid,m['text'])} for m in history if m.get('role')=='user' and m.get('requestId')]
            evidence.append({'requestId':'CURRENT','text':self.safe_text(cid,question)})
            try:
                evidence_rows=[] if interview_id else self.lookups.get(cid,conversation_id)
                binding=self.lookups.binding(cid);seen=set();lookup_count=0;lookup_choices=None
                for attempt in range(4):
                    self.progress.stage('model')
                    proposal=providers.propose(data.get('provider','codex'),question,self.lookups.context(context,evidence_rows),history,c['engine'],memory_evidence=evidence,interview=bool(interview_id),knowledge=knowledge)
                    if interview_id:
                        if proposal.get('sql'):proposal['text']='업무 확인 대화에서는 SQL을 실행하지 않습니다. 조회하려면 아래 입력창에서 새 요청을 시작하세요.'
                        proposal={**proposal,'sql':None,'tables':[],'location':None,'lookup':False,'exportPlan':None};break
                    exports.validate_contract(proposal)
                    if knowledge:proposal['exportPlan']=None
                    if proposal.get('exportPlan'):break
                    if proposal.get('lookup') and knowledge and not self.knowledge_lookups.auto(cid,conversation_id):
                        # Pause for the user's decision; the read runs only after approval.
                        if not proposal.get('sql'):raise ValueError('확인할 조회를 받지 못했습니다. 질문을 구체적으로 알려주세요.')
                        lookup_request={'sql':self.safe_text(cid,proposal['sql']),'canAlways':self.knowledge_lookups.status(cid)['canAlways']}
                        proposal={'text':'제가 한번 찾아보겠습니다. '+str(proposal.get('text') or ''),'sql':None};break
                    if proposal.get('lookup'):
                        if lookup_count>=2 or attempt==3:
                            proposal={'text':'중간 확인 한도에 도달했습니다. 대상 이름이나 ID를 더 구체적으로 알려주세요.','sql':None};break
                        sql=proposal.get('sql')
                        if not sql or sql in seen:raise ValueError('같은 중간 조회를 반복했습니다. 대상이나 조건을 구체적으로 알려주세요.')
                        if binding!=self.lookups.binding(cid):raise ValueError('DB 구조가 변경되었습니다. 새 질문으로 다시 확인하세요.')
                        seen.add(sql);lookup_count+=1;self.progress.stage('lookup')
                        if knowledge:self.knowledge_lookups.count(cid,conversation_id)
                        found=self.lookups.run(cid,sql);evidence_rows=(evidence_rows+[found])[-2:]
                        self.lookups.remember(cid,conversation_id,evidence_rows,binding)
                        if not knowledge and (found['tooMany'] or len(found['rows'])!=1):
                            if found['tooMany']:clarification='일치하는 대상이 10개를 초과합니다. 이름·별칭 조건을 더 구체적으로 알려주세요.'
                            elif not found['rows']:clarification='일치하는 대상을 찾지 못했습니다. 이름·별칭이나 ID를 확인해 주세요.'
                            else:
                                lookup_choices={'columns':found['columns'],'rows':found['rows']}
                                clarification='여러 후보를 찾았습니다. 아래 임시 후보 목록에서 사용할 대상의 ID나 정확한 이름을 알려주세요.'
                            proposal={'text':clarification,'sql':None};break
                        continue
                    if exporting and proposal.get('sql'):
                        if self.db.policy(cid,proposal['sql'])['kind']!='read':
                            raise requests.RejectedProposal('INSERT 문장 생성 요청에는 DB 변경을 실행하지 않습니다. 테이블별 추출 계획이 필요합니다.',self.safe_text(cid,proposal['sql']))
                        if attempt==3:raise ValueError('테이블별 추출 계획을 받지 못했습니다. 범위를 구체적으로 알려주세요.')
                        context={**context,'text':context['text']+'\nThe previous final SQL was not executed. Return exportPlan with per-table SELECT * queries; do not generate INSERT strings in SQL.'}
                        continue
                    if proposal.get('sql') or not proposal.get('tables'):break
                    if attempt==3:
                        proposal={'text':'상세 스키마 확인 한도에 도달했습니다. 조회 범위를 더 구체적으로 알려주세요.','sql':None};break
                    self.progress.stage('schema')
                    context=self.knowledge.expand_context(cid,context,proposal['tables'])
                    self.progress.observe('schemaExpanded',proposal['tables'])
                if binding!=self.lookups.binding(cid):raise ValueError('DB 구조가 변경되었습니다. 새 질문으로 다시 확인하세요.')
                self.progress.stage('validation')
                if proposal.get('exportPlan'):
                    if not exporting:raise ValueError('INSERT 추출을 요청한 경우에만 추출 계획을 실행합니다.')
                    output=exports.run(self,cid,proposal['exportPlan'],migration=migrating)
                    message={'role':'assistant','kind':'export','sql':None,'text':(str(len(output['export']['tables']))+'개 테이블의 DDL과 '+str(output['result']['rowCount'])+'행의 INSERT로 마이그레이션용 SQL 파일을 만들었습니다. 어떤 DB에도 적용하지 않았습니다. 파일을 내려받아 대상 DB에서 검토 후 실행하세요.' if migrating else str(len(output['export']['tables']))+'개 테이블에서 '+str(output['result']['rowCount'])+'행의 INSERT 문장을 생성했습니다. DB에 적용하지 않았습니다.'),
                             'sources':context['sources'],'at':now(),'requestId':request_id,'conversationId':conversation_id,'exportTables':output['export']['tables']}
                    self.message(cid,message)
                    self.audit(cid,'export','','success',tables=output['export']['tables'],rowCount=output['result']['rowCount'])
                    return {'message':message,**output}
                if knowledge and proposal.get('sql'):
                    proposal={**proposal,'sql':None,'text':str(proposal.get('text') or '')+'\n(데이터 조회는 데이터 조회 탭에서 새 요청으로 실행하세요.)'}
                proposal=location.prepare(proposal,question,history,context,s.read(cid,'schema',{}),c['engine'])
                sql=proposal.get('sql')
                try:
                    p=self.db.policy(cid,sql) if sql else None
                    if p and p['kind']!='read' and script_request(question,history):
                        raise ValueError('INSERT 문장 생성 요청에는 DB 변경을 실행하지 않습니다. 테이블별 추출 계획이 필요합니다.')
                except ValueError as error:
                    raise requests.RejectedProposal(str(error),self.safe_text(cid,sql)) from error
                message={'role':'assistant','text':proposal['text'],'sql':p['sql'] if p else None,
                         'kind':('select' if p['kind']=='read' else p['kind']) if p else 'answer','sources':context['sources'],'at':now(),'requestId':request_id,'conversationId':conversation_id,
                         'provider':data.get('provider','codex')}
                if interview_id:message['interviewQuestionId']=interview_id
                if lookup_request:
                    message.update(kind='lookup-request',lookupSql=lookup_request['sql'],canAlways=lookup_request['canAlways'])
                    self.knowledge_lookups.ask(cid,request_id,conversation_id,lookup_request['sql'],binding)
                if request_id and proposal.get('memoryCandidates'):
                    try:
                        candidates=self.memory.stage(cid,request_id,proposal['memoryCandidates'],history+[user_message],provider=data.get('provider','codex'))
                        self.memory_jobs.enqueue(cid,[item['id'] for item in candidates])
                    except Exception:
                        message['memoryWarning']='기억 후보를 준비하지 못했습니다. 조회 결과에는 영향이 없습니다.'
                elif proposal.get('memoryWarning'):message['memoryWarning']=proposal['memoryWarning']
                self.message(cid,message); response={'message':message}
                if lookup_choices:response['lookupChoices']=lookup_choices
                if p and p['kind']=='read' and data.get('executeRead',True):
                    response['result']=self.action(cid,'query',{'sql':p['sql']})
                return response
            except Exception as e:
                failure={'role':'assistant','text':'요청을 처리하지 못했습니다: '+self.safe_error(cid,e),'at':now(),'requestId':request_id,'conversationId':conversation_id,'executionStatus':'error'}
                if isinstance(e,requests.RejectedProposal):failure['sql']=e.sql
                self.message(cid,failure)
                raise
        sql='' if action in ('cell-preview','grid-preview') else data.get('sql','')
        try:
            if action=='query':result=self.db.query(cid,sql,**{key:data[key] for key in ('offset','sort','filter') if key in data})
            elif action=='explain':result=self.db.explain(cid,sql)
            elif action=='count':result=self.db.count(cid,sql,data.get('filter'))
            elif action=='preview':result=self.db.preview(cid,sql)
            elif action=='import-preview':
                # The file becomes one literal INSERT that takes the ordinary preview → confirm path (≤100 rows).
                sql=imports.insert_sql(s,cid,data);result=self.db.preview(cid,sql)
            elif action=='grid-preview':
                result=self.db.grid_preview(cid,data);sql=result['sql']
            elif action=='ddl-script-preview':
                result=self.db.ddl_script_preview(cid,data['items']);sql=result['sql']
            elif action=='script-preview':
                result=self.db.script_preview(cid,data['items']);sql=result['sql']
            elif action=='cell-preview':
                result=self.db.cell_preview(cid,data);sql=result['sql']
            elif action=='confirm':
                # Record the exact approved statement without exposing the token.
                with self.db.pending.lock:
                    pending=self.db.pending.items.get(data.get('token',''))
                    sql=pending[3]['sql'] if pending and pending[0]==cid else ''
                    conversation_id=pending[3].get('conversationId') if pending and pending[0]==cid else None
                self.audit(cid,action,sql,'pending')
                result=self.db.confirm(cid,data.get('token',''),data.get('confirmName'))
            else:raise LookupError('API를 찾지 못했습니다.')
            try: self.audit(cid,action,sql,'success',rowCount=result.get('affectedRows',result.get('rowCount')))
            except Exception:
                result['auditWarning']='작업은 완료됐지만 실행 기록 저장에 실패했습니다. 같은 변경을 다시 실행하지 마세요.'
            if action=='confirm':
                # Confirmation remains owned by the server; never put approval tokens or rows in dialogue.
                with contextlib.suppress(Exception):
                    self.message(cid,{'conversationId':conversation_id,'role':'assistant','kind':'operation','executionStatus':'applied',
                                      'text':'사용자가 미리보기를 확인하여 변경을 적용했습니다. 영향받은 행: '+str(result.get('affectedRows',0)),
                                      'sql':sql,'at':now()})
            return result
        except Exception as e:
            with contextlib.suppress(Exception):self.audit(cid,action,sql,'error',error=self.safe_error(cid,e))
            raise
    def export_stream(self,cid,data):
        sql=data.get('sql','');stats={}
        if not isinstance(sql,str):raise ValueError('내보낼 조회 SQL을 확인하세요.')
        chunks=self.db.export(cid,sql,data.get('format'),data.get('sort'),data.get('filter'),stats)
        try:first=next(chunks)
        except Exception as e:
            with contextlib.suppress(Exception):self.audit(cid,'export-stream',sql,'error',error=self.safe_error(cid,e))
            raise
        def audited():
            try:
                yield first;yield from chunks
                with contextlib.suppress(Exception):self.audit(cid,'export-stream',sql,'success',rowCount=stats.get('rows',0))
            except Exception as e:
                with contextlib.suppress(Exception):self.audit(cid,'export-stream',sql,'error',error=self.safe_error(cid,e),rowCount=stats.get('rows',0))
                raise
            except GeneratorExit:
                # The browser stopped reading (closed or navigated away) before the end.
                with contextlib.suppress(Exception):self.audit(cid,'export-stream',sql,'error',error='다운로드가 중간에 끊겼습니다.',rowCount=stats.get('rows',0))
                raise
            finally:chunks.close()
        return audited()
    def dump_stream(self,cid,data):
        schema=data.get('schema')
        if not isinstance(schema,str):raise ValueError('백업할 DB/스키마를 확인하세요.')
        chunks=self.db.dump(cid,schema,data.get('password'))
        try:first=next(chunks,b'')
        except Exception as e:
            with contextlib.suppress(Exception):self.audit(cid,'dump',schema,'error',error=self.safe_error(cid,e))
            raise
        def audited():
            try:
                yield first;yield from chunks
                with contextlib.suppress(Exception):self.audit(cid,'dump',schema,'success')
            except Exception as e:
                with contextlib.suppress(Exception):self.audit(cid,'dump',schema,'error',error=self.safe_error(cid,e))
                raise
            finally:chunks.close()
        return audited()
    def restore_upload(self,cid,schema,name,size,read):
        """Store an uploaded dump in the app data folder (0600); stale uploads are removed."""
        if not isinstance(name,str) or not name or len(name)>200:raise ValueError('덤프 파일 이름을 확인하세요.')
        if not 0<size<=dumps.MAX_RESTORE_BYTES:raise ValueError('복원할 덤프 파일은 1GB 이하여야 합니다.')
        folder=self.store.root/'restore-uploads';folder.mkdir(mode=0o700,exist_ok=True)
        for old in folder.iterdir():
            with contextlib.suppress(OSError):
                if old.stat().st_mtime<time.time()-3600:old.unlink()
        upload=uuid.uuid4().hex;path=folder/upload
        with open(os.open(str(path),os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600),'wb') as f:
            left=size
            while left:
                chunk=read(min(left,dumps.CHUNK))
                if not chunk:raise ValueError('파일 전송이 중간에 끊겼습니다.')
                f.write(chunk);left-=len(chunk)
        self.uploads[upload]=(cid,str(path),name,schema)
        return {'upload':upload}
    def schema_document(self,cid):
        """One Markdown file: the current analysis documents per schema plus the approved DB 기억 (read-only export)."""
        c=self.store.connection(cid);docs=self.analysis.documents(cid);memories=self.memory.active(cid)
        lines=['# '+(c['name'] or c['host'])+' 스키마 정리 문서','','- 생성: '+now(),'- 범위: '+', '.join(c['allowedSchemas']),'']
        for scope in sorted({d['scope'] for d in docs}):
            lines+=['## '+scope,'']
            for d in sorted((d for d in docs if d['scope']==scope),key=lambda d:d['title']):lines+=[d['body'].strip(),'']
        if memories:
            lines+=['## 확인한 업무 지식 (DB 기억)','']
            for m in memories:lines+=['### '+str(m.get('title') or '기억'),'',m['body'].strip(),'']
        if not docs and not memories:lines+=['아직 분석 문서나 승인한 기억이 없습니다.','']
        return {'filename':re.sub(r'[^\w.-]+','_',(c['name'] or 'db'))+'-schema.md','markdown':'\n'.join(lines)}
    def safe_text(self,cid,text):
        text=str(text)
        # Drivers do not normally include passwords, but do not rely on that.
        password=self.store._passwords.get(cid,'')
        if password:text=text.replace(password,'[REDACTED]')
        with contextlib.suppress(JevUnavailable):
            for secret in self.jev.secret_values():text=text.replace(secret,'[REDACTED]')
        return redact(text)
    def safe_error(self,cid,error):
        return self.safe_text(cid,error)[:1500]

MAX_WORKSHEETS=20
MAX_WORKSHEET_TEXT=200000
def worksheets(data):
    """Validated editor tabs for one connection: [{id,title,text}] and the active id (personal app data, like history)."""
    tabs=data.get('tabs')
    if not isinstance(tabs,list) or not 1<=len(tabs)<=MAX_WORKSHEETS:raise ValueError('편집기 탭은 1~20개까지 저장할 수 있습니다.')
    clean=[]
    for tab in tabs:
        if not isinstance(tab,dict):raise ValueError('편집기 탭 형식을 확인하세요.')
        ident,title,text=tab.get('id'),tab.get('title'),tab.get('text')
        if not isinstance(ident,str) or not 1<=len(ident)<=40 or not isinstance(title,str) or not 1<=len(title.strip())<=60 or not isinstance(text,str):raise ValueError('편집기 탭 형식을 확인하세요.')
        if len(text)>MAX_WORKSHEET_TEXT:raise ValueError('편집기 탭 하나는 200,000자까지 저장할 수 있습니다.')
        clean.append({'id':ident,'title':title.strip(),'text':text})
    if len({t['id'] for t in clean})!=len(clean):raise ValueError('편집기 탭 id가 중복됩니다.')
    active=data.get('active')
    return {'tabs':clean,'active':active if any(t['id']==active for t in clean) else clean[0]['id']}

class Handler(BaseHTTPRequestHandler):
    server_version='DBWorkbench/0.1'
    def log_message(self,*args):pass
    def respond(self,status,body,content_type='application/json; charset=utf-8',filename=None):
        if not isinstance(body,bytes):body=json.dumps(body,ensure_ascii=False,default=str).encode()
        self.send_response(status);
        if filename:self.send_header('Content-Disposition','attachment; filename="'+filename+'"')
        self.send_header('Content-Type',content_type);self.send_header('Content-Length',str(len(body)))
        self.send_header('Cache-Control','no-store');self.send_header('X-Content-Type-Options','nosniff')
        self.send_header('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
        self.end_headers()
        try:self.wfile.write(body)
        except (BrokenPipeError,ConnectionResetError):pass
    def stream(self,chunks,content_type):
        # Chunked HTTP/1.1: a failure after the headers ends the connection without the final empty chunk, so the
        # browser sees an interrupted download instead of a silently truncated file.
        self.protocol_version='HTTP/1.1';self.close_connection=True
        self.send_response(200);self.send_header('Content-Type',content_type);self.send_header('Transfer-Encoding','chunked')
        self.send_header('Connection','close');self.send_header('Cache-Control','no-store');self.send_header('X-Content-Type-Options','nosniff')
        self.end_headers()
        try:
            for chunk in chunks:
                if chunk:self.wfile.write(b'%x\r\n%s\r\n'%(len(chunk),chunk))
            self.wfile.write(b'0\r\n\r\n')
        except Exception:pass  # Already audited by the export; the response is unfinished on purpose.
        finally:chunks.close()
    def permitted(self):
        port=self.server.server_port
        allowed={f'127.0.0.1:{port}',f'localhost:{port}'}
        if self.headers.get('Host') not in allowed:return False
        origin=self.headers.get('Origin')
        return not origin or origin in {'http://'+h for h in allowed}
    def handle_request(self):
        cid=None
        try:
            if not self.permitted():self.respond(403,{'error':'허용하지 않은 Host 또는 Origin입니다.'});return
            path=urlsplit(self.path).path
            if path.startswith('/api/'):
                if self.headers.get('X-DB-Workbench')!='1':self.respond(403,{'error':'앱 화면에서 요청하세요.'});return
                data={}
                upload=path.endswith('/restore-upload') and self.command=='POST'
                if upload:
                    # Raw file body (up to 1GB); the custom header above already proves it came from the app page.
                    if self.headers.get('Content-Type')!='application/octet-stream':raise ValueError('파일 요청 형식을 확인하세요.')
                    query=parse_qs(urlsplit(self.path).query);parts=path.strip('/').split('/');a=self.server.app
                    if len(parts)!=4 or parts[:2]!=['api','connections']:raise LookupError('API를 찾지 못했습니다.')
                    cid=parts[2];a.store.connection(cid)
                    self.respond(200,a.restore_upload(cid,query.get('schema',[''])[0],query.get('name',[''])[0],int(self.headers.get('Content-Length','0')),self.rfile.read));return
                if self.command=='POST':
                    if not self.headers.get('Content-Type','').startswith('application/json'):raise ValueError('JSON 요청이 필요합니다.')
                    n=int(self.headers.get('Content-Length','0'))
                    if not 0<n<=1048576:raise ValueError('요청 크기는 1MB 이하여야 합니다.')
                    data=json.loads(self.rfile.read(n))
                    if not isinstance(data,dict):raise ValueError('JSON 객체가 필요합니다.')
                a=self.server.app
                if path=='/api/updates' and self.command=='GET':self.respond(200,a.updates.status());return
                if path=='/api/updates/check' and self.command=='POST':
                    if type(data.get('force',False)) is not bool:raise ValueError('확인 옵션을 확인하세요.')
                    self.respond(200,a.updates.check(force=data.get('force',False)));return
                if path=='/api/updates/download' and self.command=='POST':
                    filename,body=a.updates.download(data.get('version'))
                    self.respond(200,body,'application/zip',filename=filename);return
                if path=='/api/state' and self.command=='GET':
                    self.respond(200,{'connections':a.store.connections(),'providers':providers.available(),'providerCatalog':providers.catalog(),'defaultSource':DEFAULT_SOURCE,'preferences':a.store.preferences()});return
                if path=='/api/connections/test' and self.command=='POST':
                    with a.connection_lock(data.get('id','new')): result=a.test_connection(data)
                    self.respond(200,result);return
                if path=='/api/connections' and self.command=='POST':
                    with a.connection_lock(data.get('id','new')): result=a.store.save_connection(data)
                    self.respond(200,result);return
                if path=='/api/kubernetes' and self.command=='POST':
                    if any(not isinstance(data.get(key,''),str) for key in ('context','namespace')):raise ValueError('Kubernetes 조회 조건을 확인하세요.')
                    self.respond(200,kube_discover(data.get('context',''),data.get('namespace','')));return
                if path=='/api/preferences' and self.command=='POST':
                    self.respond(200,a.store.save_preferences(data));return
                if path=='/api/connections/order' and self.command=='POST':
                    self.respond(200,{'connections':a.store.reorder_connections(data.get('ids'))});return
                parts=path.strip('/').split('/')
                if len(parts) in (3,4) and parts[:2]==['api','connections']:
                    cid=parts[2]
                    if len(parts)==4 and parts[3]=='request-progress' and self.command=='POST':
                        # Progress reads must not wait behind the executing request's connection lock.
                        a.store.connection(cid)
                        self.respond(200,a.progress.status(cid,data.get('progressId')));return
                    if len(parts)==4 and parts[3]=='cancel-query' and self.command=='POST':
                        # Cancel must not wait behind the running query's connection lock.
                        a.store.connection(cid)
                        self.respond(200,a.db.cancel(cid));return
                    if len(parts)==4 and parts[3]=='dump-stream' and self.command=='POST':
                        with a.connection_lock(cid):
                            a.store.connection(cid);self.stream(a.dump_stream(cid,data),'application/octet-stream')
                        return
                    if len(parts)==4 and parts[3]=='export-stream' and self.command=='POST':
                        with a.connection_lock(cid):
                            a.store.connection(cid)
                            self.stream(a.export_stream(cid,data),'text/csv; charset=utf-8' if data.get('format')=='csv' else 'application/json; charset=utf-8')
                        return
                    with a.connection_lock(cid):
                        a.store.connection(cid)
                        if len(parts)==3 and self.command=='GET':result=a.detail(cid)
                        elif len(parts)==3 and self.command=='DELETE':a.store.delete_connection(cid);result={'ok':True}
                        elif len(parts)==4 and self.command=='POST':result=a.action(cid,parts[3],data)
                        else:raise LookupError('API를 찾지 못했습니다.')
                    self.respond(200,result);return
                raise LookupError('API를 찾지 못했습니다.')
            if self.command!='GET':raise LookupError('페이지를 찾지 못했습니다.')
            asset={'/':'index.html','/static/app.js':'app.js','/static/result-grid.js':'result-grid.js','/static/sql-completion.js':'sql-completion.js','/static/editor-completion.js':'editor-completion.js','/static/style.css':'style.css','/static/conversation.js':'conversation.js','/static/updates.js':'updates.js','/static/memory.js':'memory.js','/static/documents.js':'documents.js','/static/diagnostics.js':'diagnostics.js','/static/er-diagram.js':'er-diagram.js','/static/worksheets.js':'worksheets.js','/static/editor-highlight.js':'editor-highlight.js','/static/theme-boot.js':'theme-boot.js'}.get(path)
            # React UI (docs/superpowers/plans/2026-11-16-react-ui.md): built by `npm run build` in frontend/ and
            # opened only with DB_WORKBENCH_UI=react until it replaces the page above.
            if path=='/' and os.environ.get('DB_WORKBENCH_UI')=='react':asset='ui/index.html'
            elif path=='/static/ui/app.js':asset='ui/app.js'
            if not asset:raise LookupError('페이지를 찾지 못했습니다.')
            file=STATIC/asset
            if not file.is_file():raise LookupError('화면 파일이 없습니다. frontend에서 npm run build를 실행하세요.')
            self.respond(200,file.read_bytes(),(mimetypes.guess_type(file.name)[0] or 'text/plain')+'; charset=utf-8')
        except requests.RequestError as e:self.respond(400,{'error':self.server.app.safe_error(cid,e),'inputType':e.input_type})
        except LookupError as e:self.respond(404,{'error':str(e)})
        except (ValueError,TypeError,KeyError) as e:self.respond(400,{'error':self.server.app.safe_error(cid,e)})
        except Exception as e:self.respond(400,{'error':self.server.app.safe_error(cid,e)})
    do_GET=handle_request
    do_POST=handle_request
    do_DELETE=handle_request

class WorkbenchServer(ThreadingHTTPServer):
    def server_close(self):
        super().server_close()
        if hasattr(self,'app'):self.app.memory_jobs.close()

def make_server(root,port=8765):
    server=WorkbenchServer(('127.0.0.1',port),Handler);server.daemon_threads=True;server.app=App(root);return server
