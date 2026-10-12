"""Bounded background classification; never grants approval or runs SQL."""
import threading
from .memory_review import needs_review

AUTO_SUGGEST_ENABLED = True  # memory-v1 / jev-1.13.0: 2026-10-08 synthetic holdout gate passed.

class MemoryJobs:
    def __init__(self, memory_store, evaluator, enabled=False, reviewer=None):
        self.memory = memory_store; self.evaluator = evaluator; self.enabled = enabled; self.reviewer = reviewer
        self.condition = threading.Condition(); self.pending = []; self.active = set()
        self.threads = []; self.closed = False; self.recovered = set()

    def recover(self, cid):
        with self.condition:
            if cid in self.recovered:return
            with self.memory.store.lock:
                for item in self.memory.status(cid)['candidates']:
                    if item['state'] in {'queued', 'evaluating'}:
                        self.memory.set_state(cid,item['id'],'failed','interrupted')
            self.recovered.add(cid)

    def enqueue(self, cid, candidate_ids):
        with self.condition:
            self.recovered.add(cid)
            for ident in candidate_ids:
                item = next((c for c in self.memory.status(cid)['candidates'] if c['id']==ident), None)
                if not item or item['state']!='queued':continue
                if not self.enabled:
                    self.memory.set_state(cid,ident,'awaiting_manual_review','quality_gate')
                else:self._queue(cid,ident)

    def retry(self, cid, candidate_id):
        with self.condition:self._queue(cid,candidate_id)

    def _queue(self, cid, ident):
        if self.closed:raise ValueError('기억 작업자가 종료되었습니다.')
        if (cid,ident) in self.pending:return
        if len(self.pending)>=30:
            self.memory.set_state(cid,ident,'failed','queue_full');return
        self.memory.set_state(cid,ident,'queued')
        self.pending.append((cid,ident))
        if not self.threads:
            for _ in range(2):
                thread=threading.Thread(target=self._run,daemon=True);self.threads.append(thread);thread.start()
        self.condition.notify_all()

    def _run(self):
        while True:
            with self.condition:
                self.condition.wait_for(lambda:self.closed or any(c not in self.active for c,_ in self.pending))
                if self.closed:return
                cid,ident=next(pair for pair in self.pending if pair[0] not in self.active)
                self.active.add(cid)
            revision=None
            try:
                with self.memory.store.lock:
                    current=self.memory._manifest(cid)['candidates'].get(ident)
                    if not current or current['state']!='queued':continue
                    item=self.memory.set_state(cid,ident,'evaluating');revision=item['revision']
                    existing=[{**m,'id':m['memoryId']} for m in self.memory.retrieve(cid,item['title']+' '+item['body'])]
                decision=self.evaluator(item,existing)
                if self.reviewer and needs_review(decision):
                    primary=dict(decision)
                    with self.memory.store.lock:
                        current=self.memory._manifest(cid)['candidates'].get(ident)
                        if self.closed or not current or current['revision']!=revision or not self.memory._valid(cid,current) or current['connectionRevision']!=self.memory.store.connection(cid)['revision']:continue
                    try:
                        decision=dict(self.reviewer(item,existing),primaryDecision=primary,reviewStatus='completed')
                    except Exception:
                        decision=dict(primary,primaryDecision=primary,reviewStatus='failed')
                with self.condition:
                    if not self.closed:self.memory.set_decision(cid,ident,decision,expected_revision=revision)
            except Exception:
                with self.memory.store.lock:
                    item=self.memory._manifest(cid)['candidates'].get(ident)
                    if item and item['revision']==revision:
                        self.memory.set_state(cid,ident,'failed','classification_unavailable')
            finally:
                with self.condition:
                    self.active.discard(cid)
                    if (cid,ident) in self.pending:self.pending.remove((cid,ident))
                    self.condition.notify_all()

    def close(self,wait=False):
        with self.condition:
            self.closed=True;self.condition.notify_all()
        # Desktop shutdown waits for bounded network calls and subprocess cleanup.
        if wait:
            for thread in self.threads:thread.join()
