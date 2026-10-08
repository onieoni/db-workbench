import copy
import tempfile
import unittest
import uuid
from pathlib import Path
from dbworkbench.store import Store
from dbworkbench.memory import MemoryStore

RAW = {'title':'사용자 현재 소속','body':'현재 소속 회사는 user_company에서 조회한다.',
       'kind':'data_location','tables':[{'schema':'main','name':'user_company','columns':['user_id']}],
       'evidence':[{'requestId':'CURRENT','quote':'현재 소속은 user_company에서 조회해'}]}
DECISION = dict(choice='new',confidence=.95,grounded=.99,relevant=.99,targetId=None,targetVersion=None,model='jev-1.13.0',policyVersion='memory-v1')
class MemoryCase(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.addCleanup(self.tmp.cleanup)
        self.store=Store(Path(self.tmp.name)/'state')
        self.config=self.store.save_connection(dict(host='localhost',engine='mariadb',database='main'))
        self.cid=self.config['id'];self.memory=MemoryStore(self.store)
        self.store.write(self.cid,'schema',{'tables':[{'schema':'main','name':'user_company','columns':[{'name':'user_id','type':'integer'}],'primaryKey':[],'foreignKeys':[]}]})
    def stage(self,raw=None):
        raw=copy.deepcopy(raw or RAW);rid=str(uuid.uuid4())
        return self.memory.stage(self.cid,rid,[raw],[{'role':'user','requestId':rid,'text':raw['evidence'][0]['quote']}])[0]
    def proposed(self,raw=None,decision=None):
        item=self.stage(raw)
        return self.memory.set_decision(self.cid,item['id'],decision or DECISION)
    def approval(self,item):
        return dict(candidateId=item['id'],candidateRevision=item['revision'],connectionRevision=self.store.connection(self.cid)['revision'],targetId=item.get('targetId'),targetVersion=item.get('targetVersion'))
