"""Transient stages and bounded request observations; no prompts, SQL or result rows."""
import copy
import threading
import time
import uuid

STAGES={'received':'질문과 입력 유형 확인','lookup':'작업에 필요한 대상 확인 조회','knowledge':'관련 스키마·문서 준비','model':'AI 응답 대기','schema':'추가 스키마 확인','validation':'SQL 안전성 검증','query':'데이터 조회','preview':'변경 미리보기 준비','done':'처리 완료','error':'처리 실패'}
STAGES.update(export_read='테이블별 추출 데이터 조회',export_serialize='INSERT 문장 생성')

class Progress:
    def __init__(self):self.lock=threading.RLock();self.local=threading.local();self.items={}
    def _key(self,cid,token):
        if not isinstance(token,str):raise ValueError('진행 요청 ID를 확인하세요.')
        try:valid=str(uuid.UUID(token))==token
        except (ValueError,AttributeError):valid=False
        if not valid:raise ValueError('진행 요청 ID를 확인하세요.')
        return cid,token
    def stage(self,stage):
        item=getattr(self.local,'item',None)
        if item is None:return
        with self.lock:
            at=time.monotonic()
            if item['stage']:
                item['phases'][item['stage']]['seconds']+=at-item['changedAt']
            item['changedAt']=at;item['stage']=stage
            phase=item['phases'].setdefault(stage,{'seconds':0,'count':0});phase['count']+=1
            item['steps'].append({'stage':stage,'label':STAGES[stage]});item['steps']=item['steps'][-16:]
    def observe(self,name,value):
        if name not in ('retrieval','tables','lookupTables','schemaExpanded'):raise ValueError('Unknown observation')
        item=getattr(self.local,'item',None)
        if item is not None:
            if name=='schemaExpanded':value=(item['observations'].get(name,[])+value)[-24:]
            if name=='lookupTables':value=(item['observations'].get(name,[])+value)[-2:]
            item['observations'][name]=copy.deepcopy(value)
    def diagnostics(self):
        item=getattr(self.local,'item',None)
        if item is None:return {}
        at=time.monotonic();phases=copy.deepcopy(item['phases'])
        phases[item['stage']]['seconds']+=at-item['changedAt']
        return {'version':1,'totalMs':round((at-item['at'])*1000),'lastStage':item['stage'],
                'modelCalls':phases.get('model',{}).get('count',0),
                'phases':{key:{'ms':round(value['seconds']*1000),'count':value['count']} for key,value in phases.items()},
                **copy.deepcopy(item['observations'])}
    def run(self,cid,token,operation):
        key=self._key(cid,token) if token is not None else None
        with self.lock:
            cutoff=time.monotonic()-600
            self.items={k:v for k,v in self.items.items() if v['at']>cutoff or v['stage'] not in ('done','error')}
            if key is not None and key in self.items:raise ValueError('이미 사용된 진행 요청 ID입니다.')
            if key is not None and len(self.items)>=256:raise ValueError('진행 요청이 많습니다. 잠시 후 다시 시도하세요.')
            item={'at':time.monotonic(),'stage':None,'steps':[],'phases':{},'observations':{}}
            if key is not None:self.items[key]=item
        previous=getattr(self.local,'item',None);self.local.item=item;self.stage('received')
        try:
            result=operation();self.stage('done');return result
        except Exception:
            self.stage('error');raise
        finally:self.local.item=previous
    def status(self,cid,token):
        key=self._key(cid,token)
        with self.lock:
            item=self.items.get(key)
            return {'stage':item['stage'],'steps':copy.deepcopy(item['steps'])} if item else {'stage':'waiting','steps':[]}
