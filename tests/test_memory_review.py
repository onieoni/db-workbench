import time
from memory_fixture import MemoryCase,DECISION,RAW
from dbworkbench.memory_jobs import MemoryJobs
from dbworkbench.memory_review import needs_review,parse_review

class ReviewTests(MemoryCase):
    def test_only_ambiguous_candidates_are_reviewed(self):
        self.assertFalse(needs_review(DECISION))
        self.assertTrue(needs_review(dict(DECISION,grounded=.4)))
        self.assertFalse(needs_review(dict(DECISION,choice='temporary',relevant=.1)))
        self.assertTrue(needs_review(dict(DECISION,choice='uncertain')))
    def test_unrecognized_target_and_unsupported_numbers_fail(self):
        raw=dict(choice='update',confidence=.9,grounded=.9,relevant=.9,targetId='invented',question=None)
        with self.assertRaises(ValueError):parse_review(raw,[],'codex')
        raw.update(choice='new',targetId=None,confidence=True)
        with self.assertRaises(ValueError):parse_review(raw,[],'codex')
    def test_review_can_propose_but_never_approve(self):
        calls=[]
        def reviewer(candidate,existing):calls.append(candidate);return dict(DECISION,model='codex-cli-default',policyVersion='memory-review-v1')
        jobs=MemoryJobs(self.memory,lambda *a:dict(DECISION,grounded=.4),enabled=True,reviewer=reviewer);self.addCleanup(jobs.close)
        item=self.stage();jobs.enqueue(self.cid,[item['id']])
        for _ in range(200):
            if not jobs.pending:break
            time.sleep(.01)
        result=self.memory.status(self.cid)['candidates'][0]
        self.assertEqual(result['state'],'proposed');self.assertEqual(len(calls),1)
        self.assertEqual(result['primaryDecision']['grounded'],.4);self.assertEqual(self.memory.active(self.cid),[])
    def test_review_failure_keeps_original_and_manual_path(self):
        def fail(*args):raise RuntimeError('private response')
        jobs=MemoryJobs(self.memory,lambda *a:dict(DECISION,grounded=.4),enabled=True,reviewer=fail);self.addCleanup(jobs.close)
        item=self.stage();jobs.enqueue(self.cid,[item['id']])
        for _ in range(200):
            if not jobs.pending:break
            time.sleep(.01)
        result=self.memory.status(self.cid)['candidates'][0]
        self.assertEqual(result['state'],'uncertain');self.assertEqual(result['reviewStatus'],'failed')
        self.assertNotIn('private response',str(result))
    def test_cli_payload_is_minimal_and_provider_matches_conversation(self):
        import json
        from unittest.mock import patch
        from dbworkbench.memory_review import review
        raw=dict(choice='uncertain',confidence=.4,grounded=.4,relevant=.4,targetId=None,question='이 관계는 항상 적용되나요?')
        with patch('dbworkbench.memory_review.structured_cli',return_value=json.dumps({'structured_output':raw})) as cli:
            result=review(dict(RAW,provider='claude',rows=['ROW_SECRET'],password='DB_SECRET'),[])
        self.assertEqual(cli.call_args.args[0],'claude')
        self.assertNotIn('SECRET',cli.call_args.args[1])
        self.assertEqual(result['clarification'],raw['question'])
    def test_question_is_explicit_context_and_does_not_approve(self):
        from dbworkbench.server import App
        app=App(self.store.root);self.addCleanup(app.memory_jobs.close)
        item=self.proposed(decision=dict(DECISION,choice='uncertain',clarification='항상 적용되나요?'))
        self.store.write(self.cid,'messages',[{'role':'user','requestId':item['requestId'],'conversationId':item['requestId'],'conversationRootRequestId':item['requestId'],'text':'소속 관계를 설명합니다.'}])
        result=app.action(self.cid,'memory-question',self.approval(item))
        self.assertEqual(result,app.action(self.cid,'memory-question',self.approval(item)))
        messages=self.store.read(self.cid,'messages',[])
        self.assertEqual(messages[-1]['role'],'assistant');self.assertIn('항상 적용되나요?',messages[-1]['text'])
        self.assertEqual(messages[-1]['conversationId'],item['requestId']);self.assertEqual(self.memory.active(self.cid),[])
    def test_stale_review_result_cannot_overwrite_user_edit(self):
        import threading
        started=threading.Event();release=threading.Event()
        def reviewer(*args):started.set();release.wait(2);return DECISION
        jobs=MemoryJobs(self.memory,lambda *a:dict(DECISION,grounded=.4),enabled=True,reviewer=reviewer);self.addCleanup(jobs.close)
        item=self.stage();jobs.enqueue(self.cid,[item['id']]);self.assertTrue(started.wait(2))
        current=self.memory.status(self.cid)['candidates'][0]
        self.memory.dismiss(self.cid,self.approval(current));release.set()
        for _ in range(200):
            if not jobs.pending:break
            time.sleep(.01)
        self.assertEqual(self.memory.status(self.cid)['candidates'][0]['state'],'dismissed')
