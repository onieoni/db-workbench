from memory_fixture import MemoryCase
from dbworkbench.knowledge import Knowledge
from dbworkbench.server import App

class MemoryWorkflowTests(MemoryCase):
    def test_only_relevant_approved_memory_reaches_new_question(self):
        knowledge=Knowledge(self.store,memory=self.memory)
        item=self.proposed()
        self.assertNotIn(item['body'],knowledge.context(self.cid,'현재 소속')['text'])
        saved=self.memory.accept(self.cid,self.approval(item))
        result=knowledge.context(self.cid,'현재 소속 알려줘')
        self.assertIn(item['body'],result['text'])
        self.assertIn('memory:'+saved['memoryId']+':1',result['sources'])
        self.assertNotIn(item['body'],knowledge.context(self.cid,'결제 금액')['text'])
        self.store.save_connection({'id':self.cid,'host':'different'})
        self.assertNotIn(item['body'],knowledge.context(self.cid,'현재 소속')['text'])
    def test_api_requires_review_and_revision_then_approves(self):
        app=App(self.store.root);app.memory_jobs.enabled=False;self.addCleanup(app.memory_jobs.close)
        item=self.stage();app.memory_jobs.enqueue(self.cid,[item['id']])
        item=app.action(self.cid,'memory-status',{})['candidates'][0]
        with self.assertRaises(ValueError):app.action(self.cid,'memory-accept',self.approval(item))
        reviewed=app.action(self.cid,'memory-review',self.approval(item))
        with self.assertRaises(ValueError):app.action(self.cid,'memory-accept',self.approval(item))
        saved=app.action(self.cid,'memory-accept',self.approval(reviewed))
        doc=app.action(self.cid,'memory-document',{'memoryId':saved['memoryId']})
        self.assertEqual(doc['body'],item['body']);self.assertNotIn('identity',doc)
    def test_deactivate_preserves_history_and_rejects_stale_restore(self):
        item=self.proposed();saved=self.memory.accept(self.cid,self.approval(item))
        payload={'memoryId':saved['memoryId'],'expectedVersion':1,'connectionRevision':self.config['revision']}
        self.memory.deactivate(self.cid,payload)
        self.assertEqual(self.memory.active(self.cid),[])
        self.assertEqual(self.memory.document(self.cid,saved['memoryId'],1)['body'],item['body'])
        with self.assertRaises(ValueError):self.memory.revert(self.cid,dict(payload,restoreVersion=1))
        restored=self.memory.revert(self.cid,dict(payload,expectedVersion=2,restoreVersion=1))
        self.assertEqual(restored['version'],3);self.assertEqual(len(self.memory.active(self.cid)),1)
    def test_approved_rule_never_loses_its_trailing_exception(self):
        import copy
        from memory_fixture import RAW
        raw=copy.deepcopy(RAW);raw['body']='현재 소속 규칙. '+('상세 설명. '*520)+' 단, 탈퇴 사용자는 제외한다.'
        item=self.proposed(raw);self.memory.accept(self.cid,self.approval(item))
        result=Knowledge(self.store,memory=self.memory).context(self.cid,'현재 소속')
        self.assertIn('단, 탈퇴 사용자는 제외한다.',result['text'])
