"""Transient operation labels only; no prompts, SQL, results, or model reasoning."""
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
        key=getattr(self.local,'key',None)
        if key is None:return
        with self.lock:
            item=self.items.get(key)
            if item is not None:
                item['stage']=stage;item['steps'].append({'stage':stage,'label':STAGES[stage]});item['steps']=item['steps'][-16:]
    def run(self,cid,token,operation):
        if token is None:return operation()
        key=self._key(cid,token)
        with self.lock:
            cutoff=time.monotonic()-600
            self.items={k:v for k,v in self.items.items() if v['at']>cutoff or v['stage'] not in ('done','error')}
            if key in self.items:raise ValueError('이미 사용된 진행 요청 ID입니다.')
            if len(self.items)>=256:raise ValueError('진행 요청이 많습니다. 잠시 후 다시 시도하세요.')
            self.items[key]={'at':time.monotonic(),'stage':'received','steps':[]}
        self.local.key=key;self.stage('received')
        try:
            result=operation();self.stage('done');return result
        except Exception:
            self.stage('error');raise
        finally:self.local.key=None
    def status(self,cid,token):
        key=self._key(cid,token)
        with self.lock:
            item=self.items.get(key)
            return {'stage':item['stage'],'steps':copy.deepcopy(item['steps'])} if item else {'stage':'waiting','steps':[]}
