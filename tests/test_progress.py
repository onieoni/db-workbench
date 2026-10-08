import threading
import unittest
import uuid
from dbworkbench.progress import Progress

class ProgressTests(unittest.TestCase):
    def test_live_stages_are_nonblocking_scoped_and_terminal(self):
        tracker=Progress();token=str(uuid.uuid4());ready=threading.Event();finish=threading.Event()
        def work():tracker.stage('model');ready.set();finish.wait(2);tracker.stage('validation');return 3
        thread=threading.Thread(target=lambda:tracker.run('db',token,work));thread.start()
        try:
            self.assertTrue(ready.wait(1));self.assertEqual(tracker.status('db',token)['stage'],'model')
            self.assertEqual(tracker.status('other',token)['steps'],[])
        finally:finish.set();thread.join()
        self.assertEqual([s['stage'] for s in tracker.status('db',token)['steps']],['received','model','validation','done'])
        with self.assertRaises(ValueError):tracker.run('db',token,lambda:None)
    def test_failure_does_not_expose_input_or_error_and_resets_thread(self):
        tracker=Progress();token=str(uuid.uuid4())
        with self.assertRaises(ValueError):tracker.run('db',token,lambda:(_ for _ in ()).throw(ValueError('private SQL')))
        tracker.stage('query');status=tracker.status('db',token)
        self.assertEqual(status['stage'],'error');self.assertNotIn('private',str(status))
        with self.assertRaises(ValueError):tracker.status('db','invalid')
