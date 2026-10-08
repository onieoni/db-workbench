import copy,json,tempfile,unittest,urllib.error
from pathlib import Path
from unittest.mock import patch
from dbworkbench.jev import JevClient,JevUnavailable,build_request,parse_decision
from memory_fixture import RAW

def response():
    return {'model':'jev-1.13.0','answers':{'classification':{'type':'choice','choice':'new','confidence':.95,'probabilities':{'new':.96,'temporary':.01,'duplicate':.01,'update':.01,'uncertain':.01}},'grounded':{'type':'noul','noul':.99},'relevant':{'type':'noul','noul':.99}},'usage':{'input_tokens':100,'output_tokens':20}}
class JevTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.addCleanup(self.tmp.cleanup)
        self.path=Path(self.tmp.name)/'.netrc';self.path.write_text('machine api.typesafe.ai login api password PRIVATE_SENTINEL\n');self.path.chmod(0o600)
        self.calls=[]
    def transport(self,request,**kwargs):self.calls.append(request);return response()
    def client(self,transport=None):return JevClient(self.path,transport or self.transport)
    def test_exact_host_and_minimum_payload(self):
        raw=dict(RAW,rows=[['ROW_SECRET']],password='OTHER_SECRET',token='APPROVAL_SECRET')
        answer=self.client().evaluate(raw,[]);self.assertEqual(answer['choice'],'new')
        req=self.calls[0];self.assertEqual(req.full_url,'https://api.typesafe.ai/v1/systemone')
        self.assertEqual(req.get_header('Authorization'),'Bearer PRIVATE_SENTINEL')
        self.assertNotIn('SECRET',req.data.decode());self.assertNotIn('PRIVATE_SENTINEL',json.dumps(answer))
    def test_no_default_or_other_key_fallback(self):
        self.path.write_text('default login api password OTHER_KEY\nmachine elsewhere login api password OTHER_KEY\n')
        with self.assertRaises(JevUnavailable):self.client().evaluate(RAW,[])
        self.assertEqual(self.calls,[])
    def test_network_errors_do_not_leak_key(self):
        def fail(*a,**kw):raise RuntimeError('PRIVATE_SENTINEL')
        with self.assertRaises(JevUnavailable) as caught:self.client(fail).evaluate(RAW,[])
        self.assertNotIn('PRIVATE_SENTINEL',str(caught.exception))
    def test_key_in_candidate_rejected_before_network(self):
        with self.assertRaises(JevUnavailable):self.client().evaluate(dict(RAW,body='PRIVATE_SENTINEL'),[])
        self.assertEqual(self.calls,[])
    def test_retry_is_bounded_and_401_not_retried(self):
        for code,count in [(429,2),(529,2),(401,1),(422,1),(302,1)]:
            calls=[]
            def fail(*a,**kw):calls.append(1);raise urllib.error.HTTPError('https://api.typesafe.ai',code,'PRIVATE_SENTINEL',{},None)
            with patch('dbworkbench.jev.time.sleep'),self.assertRaises(JevUnavailable):self.client(fail).evaluate(RAW,[])
            self.assertEqual(len(calls),count)
    def test_malformed_scores_model_and_target_rejected(self):
        for key,value in [('confidence',True),('confidence',float('nan')),('choice','unknown')]:
            data=response();data['answers']['classification'][key]=value
            with self.assertRaises(JevUnavailable):parse_decision(data,[])
        data=response();data['model']='unverified-model'
        with self.assertRaises(JevUnavailable):parse_decision(data,[])
        data=response();data['answers']['classification']['choice']='update'
        self.assertEqual(parse_decision(data,[])['choice'],'uncertain')
    def test_memory_comparison_is_bounded(self):
        records=[{'id':str(i),'version':1,'title':'t','body':'b','tables':[],'credential':'SECRET'} for i in range(20)]
        payload=build_request(RAW,records)
        self.assertEqual(len(payload['state']['existing']),8)
        self.assertNotIn('SECRET',json.dumps(payload))
    def test_low_confidence_target_never_updates(self):
        record={'id':'known','version':1,'title':'rule','body':'rule','tables':[]}
        data=response();data['answers']['classification']['choice']='update'
        data['answers']['target']={'type':'choice','choice':'known','confidence':.1,'probabilities':{'known':.1,'none':.9}}
        self.assertEqual(parse_decision(data,[record])['choice'],'uncertain')
    def test_wrapped_timeout_gets_only_one_retry(self):
        calls=[]
        def fail(*a,**kw):calls.append(1);raise urllib.error.URLError(TimeoutError())
        with patch('dbworkbench.jev.time.sleep'),self.assertRaises(JevUnavailable):self.client(fail).evaluate(RAW,[])
        self.assertEqual(len(calls),2)
    def test_transport_bounds_and_invalid_json(self):
        import io,urllib.request
        from dbworkbench.jev import transport,NoRedirect
        self.assertIsNone(NoRedirect().redirect_request(None,None,302,'',{},'https://other'))
        with self.assertRaises(JevUnavailable):transport(urllib.request.Request('https://other'),timeout=1,max_bytes=20)
        for body in (b'x'*21,b'not json'):
            with patch('dbworkbench.jev.urllib.request.build_opener') as opener:
                opener.return_value.open.return_value=io.BytesIO(body)
                with self.assertRaises((ValueError,JevUnavailable)):transport(urllib.request.Request('https://api.typesafe.ai/v1/systemone'),timeout=1,max_bytes=20)
