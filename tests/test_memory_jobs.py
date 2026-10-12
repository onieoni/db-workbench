import threading,time
from memory_fixture import MemoryCase,DECISION
from dbworkbench.memory_jobs import MemoryJobs
from dbworkbench.providers import parse_output

class MemoryJobsTests(MemoryCase):
    def test_graceful_close_waits_for_active_evaluator_cleanup(self):
        started=threading.Event();release=threading.Event();cleaned=threading.Event();closed=threading.Event()
        def evaluate(*args):
            started.set();release.wait(3);cleaned.set();return DECISION
        jobs=MemoryJobs(self.memory,evaluate,enabled=True)
        self.addCleanup(release.set);self.addCleanup(jobs.close)
        item=self.stage();jobs.enqueue(self.cid,[item['id']]);self.assertTrue(started.wait(2))
        def close():
            jobs.close(wait=True);closed.set()
        worker=threading.Thread(target=close,daemon=True);worker.start()
        self.assertFalse(closed.wait(.1));release.set();worker.join(3)
        self.assertTrue(closed.is_set());self.assertTrue(cleaned.is_set())
    def test_disabled_never_calls_evaluator(self):
        calls=[]; jobs=MemoryJobs(self.memory,lambda *a:calls.append(a));self.addCleanup(jobs.close)
        item=self.stage();jobs.enqueue(self.cid,[item['id']])
        self.assertEqual(calls,[])
        self.assertEqual(self.memory.status(self.cid)['candidates'][0]['state'],'awaiting_manual_review')
    def test_slow_result_cannot_cross_connection_revision(self):
        started=threading.Event();release=threading.Event()
        def evaluate(*a):started.set();release.wait(3);return DECISION
        jobs=MemoryJobs(self.memory,evaluate,enabled=True);self.addCleanup(jobs.close)
        item=self.stage();jobs.enqueue(self.cid,[item['id']]);self.assertTrue(started.wait(2))
        self.store.save_connection({'id':self.cid,'host':'other'})
        self.assertEqual(self.memory.active(self.cid),[]);release.set()
        for _ in range(100):
            if not jobs.pending:break
            time.sleep(.01)
        self.assertEqual(self.memory.status(self.cid)['candidates'][0]['state'],'stale')
    def test_optional_malformed_candidate_preserves_sql(self):
        result=parse_output('codex','{"text":"ok","sql":"SELECT 1","memoryCandidates":"invalid"}')
        self.assertEqual(result['sql'],'SELECT 1');self.assertEqual(result['memoryCandidates'],[])
        self.assertTrue(result['memoryWarning'])
    def test_relevant_ninth_memory_is_available_to_classifier(self):
        import copy
        from memory_fixture import RAW
        for index in range(9):
            raw=copy.deepcopy(RAW);raw['title']='업무'+str(index);raw['body']='고유규칙'+str(index)
            self.memory.accept(self.cid,self.approval(self.proposed(raw)))
        received=[];done=threading.Event()
        def evaluate(candidate,existing):received.extend(existing);done.set();return DECISION
        raw=copy.deepcopy(RAW);raw['title']='고유규칙8';raw['body']='고유규칙8 정정'
        jobs=MemoryJobs(self.memory,evaluate,enabled=True);self.addCleanup(jobs.close)
        item=self.stage(raw);jobs.enqueue(self.cid,[item['id']]);self.assertTrue(done.wait(2))
        self.assertTrue(any(m['body']=='고유규칙8' for m in received))
    def test_shutdown_does_not_publish_late_decision(self):
        started=threading.Event();release=threading.Event()
        def evaluate(*args):started.set();release.wait(2);return DECISION
        jobs=MemoryJobs(self.memory,evaluate,enabled=True)
        item=self.stage();jobs.enqueue(self.cid,[item['id']]);self.assertTrue(started.wait(2))
        jobs.close();release.set()
        for thread in jobs.threads:thread.join(2)
        self.assertEqual(self.memory.status(self.cid)['candidates'][0]['state'],'evaluating')
        replacement=MemoryJobs(self.memory,evaluate);replacement.recover(self.cid);replacement.close()
        self.assertEqual(self.memory.status(self.cid)['candidates'][0]['state'],'failed')
