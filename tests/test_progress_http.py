import json
import threading
import urllib.request
import uuid
from unittest.mock import patch
from memory_fixture import MemoryCase
from dbworkbench.server import make_server

class ProgressHTTPTests(MemoryCase):
    def test_progress_is_readable_while_execute_holds_connection_lock(self):
        server=make_server(self.store.root,0);threading.Thread(target=server.serve_forever,daemon=True).start()
        self.addCleanup(server.server_close);self.addCleanup(server.shutdown)
        ready=threading.Event();finish=threading.Event();token=str(uuid.uuid4());results=[]
        def post(action,payload):
            request=urllib.request.Request('http://127.0.0.1:'+str(server.server_port)+'/api/connections/'+self.cid+'/'+action,data=json.dumps(payload).encode(),headers={'X-DB-Workbench':'1','Content-Type':'application/json'})
            with urllib.request.urlopen(request,timeout=2) as response:return json.load(response)
        def execute(app,cid,data):
            app.progress.stage('model');ready.set();finish.wait(3);return {'inputType':'natural'}
        with patch('dbworkbench.server.requests.execute',side_effect=execute):
            worker=threading.Thread(target=lambda:results.append(post('execute',{'progressId':token})));worker.start()
            try:
                self.assertTrue(ready.wait(1));self.assertEqual(post('request-progress',{'progressId':token})['stage'],'model')
            finally:finish.set();worker.join()
        self.assertEqual(results[0]['progress']['stage'],'done')
        replay_token=str(uuid.uuid4())
        with patch('dbworkbench.server.requests.replay',side_effect=execute):
            replay=post('replay',{'progressId':replay_token})
        self.assertEqual([s['stage'] for s in replay['progress']['steps']],['received','model','done'])
