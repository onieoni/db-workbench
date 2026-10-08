import json,threading,urllib.request,urllib.error,uuid
from memory_fixture import MemoryCase,RAW,DECISION
from dbworkbench.server import make_server

class MemoryHTTPTests(MemoryCase):
    def test_http_approval_requires_revision_and_never_exposes_internal_metadata(self):
        server=make_server(self.store.root,0);server.app.memory_jobs.enabled=False
        threading.Thread(target=server.serve_forever,daemon=True).start()
        self.addCleanup(server.server_close);self.addCleanup(server.shutdown)
        rid=str(uuid.uuid4());item=server.app.memory.stage(self.cid,rid,[RAW],[{'role':'user','requestId':rid,'text':RAW['evidence'][0]['quote']}])[0]
        item=server.app.memory.set_decision(self.cid,item['id'],DECISION)
        def post(action,payload):
            request=urllib.request.Request('http://127.0.0.1:'+str(server.server_port)+'/api/connections/'+self.cid+'/memory-'+action,data=json.dumps(payload).encode(),headers={'X-DB-Workbench':'1','Content-Type':'application/json'})
            with urllib.request.urlopen(request) as response:return json.load(response)
        with self.assertRaises(urllib.error.HTTPError):post('accept',{'candidateId':item['id']})
        saved=post('accept',self.approval(item));self.assertEqual(post('accept',self.approval(item)),saved)
        status=post('status',{});self.assertEqual(len(status['memories']),1)
        self.assertFalse(any(key in json.dumps(status) for key in ('fingerprints','bodyHash','identity')))
        self.assertEqual(post('document',{'memoryId':saved['memoryId']})['body'],RAW['body'])
