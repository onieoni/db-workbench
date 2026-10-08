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
        app=App(self.store.root);self.addCleanup(app.memory_jobs.close)
        item=self.stage();app.memory_jobs.enqueue(self.cid,[item['id']])
        item=app.action(self.cid,'memory-status',{})['candidates'][0]
        with self.assertRaises(ValueError):app.action(self.cid,'memory-accept',self.approval(item))
        reviewed=app.action(self.cid,'memory-review',self.approval(item))
        with self.assertRaises(ValueError):app.action(self.cid,'memory-accept',self.approval(item))
        saved=app.action(self.cid,'memory-accept',self.approval(reviewed))
        doc=app.action(self.cid,'memory-document',{'memoryId':saved['memoryId']})
        self.assertEqual(doc['body'],item['body']);self.assertNotIn('identity',doc)
