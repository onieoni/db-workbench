from memory_fixture import MemoryCase

class FeedbackTests(MemoryCase):
    def data(self,item):
        return dict(connectionRevision=self.config['revision'],candidateId=item['id'],candidateRevision=item['revision'],requestId=item['requestId'],category='missed',expected='이 관계는 다음 조회에도 사용해야 합니다.')
    def test_records_decision_without_approving_memory(self):
        item=self.proposed();saved=self.memory.feedback(self.cid,self.data(item))
        self.assertEqual(saved['decision']['model'],'jev-1.13.0')
        self.assertEqual(saved['status'],'open');self.assertEqual(self.memory.active(self.cid),[])
        self.assertEqual(self.memory.feedback(self.cid,self.data(item))['id'],saved['id'])
        self.assertEqual(self.memory.status(self.cid)['feedback'][0]['expected'],self.data(item)['expected'])
    def test_stale_foreign_and_secret_feedback_rejected(self):
        item=self.proposed();data=self.data(item)
        for change in ({'candidateRevision':'old'},{'requestId':'wrong'},{'expected':'password=unsafe'},{'category':'unknown'}):
            with self.assertRaises(ValueError):self.memory.feedback(self.cid,dict(data,**change))
        other=self.store.save_connection(dict(host='elsewhere',database='main'))
        with self.assertRaises(ValueError):self.memory.feedback(other['id'],dict(data,connectionRevision=other['revision']))
    def test_missing_candidate_request_and_status_history(self):
        import uuid
        rid=str(uuid.uuid4());self.store.write(self.cid,'messages',[{'role':'user','requestId':rid,'text':'private source not copied'}])
        saved=self.memory.feedback(self.cid,dict(connectionRevision=self.config['revision'],requestId=rid,category='missed',expected='기억 후보가 필요합니다.'))
        self.assertNotIn('private source',str(saved))
        updated=self.memory.feedback_update(self.cid,dict(connectionRevision=self.config['revision'],feedbackId=saved['id'],feedbackRevision=saved['revision'],status='resolved',note='회귀 테스트로 확인했습니다.'))
        self.assertEqual(updated['status'],'resolved');self.assertEqual(len(updated['history']),2)
        with self.assertRaises(ValueError):self.memory.feedback_update(self.cid,dict(connectionRevision=self.config['revision'],feedbackId=saved['id'],feedbackRevision=saved['revision'],status='open',note='다시 확인'))
    def test_accepted_candidate_keeps_saved_memory_version(self):
        item=self.proposed();saved=self.memory.accept(self.cid,self.approval(item))
        feedback=self.memory.feedback(self.cid,self.data(item))
        self.assertEqual(feedback['memoryId'],saved['memoryId']);self.assertEqual(feedback['version'],saved['version'])
