import threading,time
from memory_fixture import MemoryCase,DECISION
from dbworkbench.memory_jobs import MemoryJobs
from dbworkbench.providers import parse_output

class MemoryJobsTests(MemoryCase):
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
