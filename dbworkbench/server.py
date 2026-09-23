"""Loopback-only browser API. CLI proposes; this process owns database execution."""
import contextlib
import json
import mimetypes
import os
from pathlib import Path
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit
from .store import Store
from .knowledge import Knowledge, redact
from .database import Database, now
from . import providers

STATIC=Path(__file__).parent/'static'
DEFAULT_SOURCE='/Users/selee/dev/davinci-ragllm-documents/src_docs'

class App:
    def __init__(self,root):
        self.store=Store(root); self.knowledge=Knowledge(self.store); self.db=Database(self.store)
        self.locks={}; self.lock=threading.Lock()
    def connection_lock(self,cid):
        with self.lock:return self.locks.setdefault(cid,threading.RLock())
    def detail(self,cid):
        s=self.store
        return {'connection':s.connection(cid),'notes':s.notes(cid),'sources':s.read(cid,'sources',{}),
                'schema':s.read(cid,'schema',{}),'messages':s.read(cid,'messages',[]),'history':s.read(cid,'history',[])}
    def audit(self,cid,kind,sql,status,**extra):
        with self.store.lock:
            entries=self.store.read(cid,'history',[])
            entries.append({'at':now(),'kind':kind,'sql':sql,'status':status,'connectionRevision':self.store.connection(cid)['revision'],**extra})
            self.store.write(cid,'history',entries[-1000:])
    def message(self,cid,message):
        with self.store.lock:
            entries=self.store.read(cid,'messages',[]); entries.append(message); self.store.write(cid,'messages',entries[-200:])
    def action(self,cid,action,data):
        s=self.store
        if action=='test':return self.db.test(cid)
        if action=='schema':return self.db.schema(cid)
        if action=='sources':return self.knowledge.index_sources(cid)
        if action=='notes':return s.save_note(cid,data.get('title',''),data.get('body',''),data.get('id'))
        if action=='clear-chat':s.write(cid,'messages',[]);return {'ok':True}
        if action=='chat':
            question=data.get('question','')
            if not isinstance(question,str) or not question.strip() or len(question)>10000:raise ValueError('질문을 1~10,000자로 입력하세요.')
            c=s.connection(cid)
            if c.get('sourceRoot'):self.knowledge.index_sources(cid)
            context=self.knowledge.context(cid,question)
            history=s.read(cid,'messages',[])
            self.message(cid,{'role':'user','text':question,'at':now()})
            try:
                proposal=providers.propose(data.get('provider','codex'),question,context,history,c['engine'])
                sql=proposal.get('sql')
                p=self.db.policy(cid,sql) if sql else None
                message={'role':'assistant','text':proposal['text'],'sql':p['sql'] if p else None,
                         'kind':('select' if p['kind']=='read' else p['kind']) if p else 'answer','sources':context['sources'],'at':now()}
                self.message(cid,message); response={'message':message}
                if p and p['kind']=='read':
                    response['result']=self.action(cid,'query',{'sql':p['sql']})
                return response
            except Exception as e:
                self.message(cid,{'role':'assistant','text':'요청을 처리하지 못했습니다: '+self.safe_error(cid,e),'at':now()})
                raise
        sql=data.get('sql','')
        try:
            if action=='query':result=self.db.query(cid,sql)
            elif action=='preview':result=self.db.preview(cid,sql)
            elif action=='confirm':
                # Record the exact approved statement without exposing the token.
                with self.db.pending.lock:
                    pending=self.db.pending.items.get(data.get('token',''));sql=pending[3]['sql'] if pending and pending[0]==cid else ''
                self.audit(cid,action,sql,'pending')
                result=self.db.confirm(cid,data.get('token',''))
            else:raise LookupError('API를 찾지 못했습니다.')
            try: self.audit(cid,action,sql,'success',rowCount=result.get('affectedRows',result.get('rowCount')))
            except Exception:
                result['auditWarning']='작업은 완료됐지만 실행 기록 저장에 실패했습니다. 같은 변경을 다시 실행하지 마세요.'
            return result
        except Exception as e:
            with contextlib.suppress(Exception):self.audit(cid,action,sql,'error',error=self.safe_error(cid,e))
            raise
    def safe_error(self,cid,error):
        text=str(error)[:1500]
        # Drivers do not normally include passwords, but do not rely on that.
        password=self.store._passwords.get(cid,'')
        if password:text=text.replace(password,'[REDACTED]')
        return redact(text)

class Handler(BaseHTTPRequestHandler):
    server_version='DBWorkbench/0.1'
    def log_message(self,*args):pass
    def respond(self,status,body,content_type='application/json; charset=utf-8'):
        if not isinstance(body,bytes):body=json.dumps(body,ensure_ascii=False,default=str).encode()
        self.send_response(status);self.send_header('Content-Type',content_type);self.send_header('Content-Length',str(len(body)))
        self.send_header('Cache-Control','no-store');self.send_header('X-Content-Type-Options','nosniff')
        self.send_header('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
        self.end_headers()
        try:self.wfile.write(body)
        except (BrokenPipeError,ConnectionResetError):pass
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
                if self.command=='POST':
                    if not self.headers.get('Content-Type','').startswith('application/json'):raise ValueError('JSON 요청이 필요합니다.')
                    n=int(self.headers.get('Content-Length','0'))
                    if not 0<n<=1048576:raise ValueError('요청 크기는 1MB 이하여야 합니다.')
                    data=json.loads(self.rfile.read(n))
                    if not isinstance(data,dict):raise ValueError('JSON 객체가 필요합니다.')
                a=self.server.app
                if path=='/api/state' and self.command=='GET':
                    self.respond(200,{'connections':a.store.connections(),'providers':providers.available(),'defaultSource':DEFAULT_SOURCE});return
                if path=='/api/connections' and self.command=='POST':
                    with a.connection_lock(data.get('id','new')): result=a.store.save_connection(data)
                    self.respond(200,result);return
                parts=path.strip('/').split('/')
                if len(parts) in (3,4) and parts[:2]==['api','connections']:
                    cid=parts[2]
                    with a.connection_lock(cid):
                        a.store.connection(cid)
                        if len(parts)==3 and self.command=='GET':result=a.detail(cid)
                        elif len(parts)==3 and self.command=='DELETE':a.store.delete_connection(cid);result={'ok':True}
                        elif len(parts)==4 and self.command=='POST':result=a.action(cid,parts[3],data)
                        else:raise LookupError('API를 찾지 못했습니다.')
                    self.respond(200,result);return
                raise LookupError('API를 찾지 못했습니다.')
            if self.command!='GET':raise LookupError('페이지를 찾지 못했습니다.')
            asset={'/':'index.html','/static/app.js':'app.js','/static/style.css':'style.css'}.get(path)
            if not asset:raise LookupError('페이지를 찾지 못했습니다.')
            file=STATIC/asset
            self.respond(200,file.read_bytes(),(mimetypes.guess_type(file.name)[0] or 'text/plain')+'; charset=utf-8')
        except LookupError as e:self.respond(404,{'error':str(e)})
        except (ValueError,TypeError,KeyError) as e:self.respond(400,{'error':self.server.app.safe_error(cid,e)})
        except Exception as e:self.respond(400,{'error':self.server.app.safe_error(cid,e)})
    do_GET=handle_request
    do_POST=handle_request
    do_DELETE=handle_request

def make_server(root,port=8765):
    server=ThreadingHTTPServer(('127.0.0.1',port),Handler);server.daemon_threads=True;server.app=App(root);return server
