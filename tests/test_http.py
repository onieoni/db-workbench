import json,tempfile,threading,unittest,urllib.request,urllib.error
from dbworkbench.server import make_server
class HTTPTests(unittest.TestCase):
 def setUp(self):
  self.tmp=tempfile.TemporaryDirectory(); self.server=make_server(self.tmp.name,0)
  threading.Thread(target=self.server.serve_forever,daemon=True).start()
  self.url='http://127.0.0.1:'+str(self.server.server_port)
 def tearDown(self):self.server.shutdown();self.server.server_close();self.tmp.cleanup()
 def request(self,path,data=None,headers=None):
  h={'X-DB-Workbench':'1','Content-Type':'application/json'};h.update(headers or {})
  r=urllib.request.Request(self.url+path,data=json.dumps(data).encode() if data is not None else None,headers=h)
  return urllib.request.urlopen(r)
 def test_round_trip_excludes_password_and_notes_separate(self):
  c=json.load(self.request('/api/connections',{'name':'test','host':'localhost','database':'test','user':'u','password':'secret'}))
  state=json.load(self.request('/api/state'));self.assertNotIn('secret',json.dumps(state));self.assertEqual(len(state['connections']),1)
  self.request('/api/connections/'+c['id']+'/notes',{'title':'Rule','body':'Only active rows'})
  d=json.load(self.request('/api/connections/'+c['id']));self.assertEqual(d['notes'][0]['body'],'Only active rows')
 def test_cross_origin_and_host_rejected(self):
  for headers in [{'Origin':'https://evil.example'},{'Host':'evil.example'},{'X-DB-Workbench':''}]:
   with self.subTest(headers=headers),self.assertRaises(urllib.error.HTTPError) as e:self.request('/api/state',headers=headers)
   self.assertEqual(e.exception.code,403)
 def test_react_ui_is_served_only_when_selected_and_only_allowlisted_files(self):
  import os
  from pathlib import Path
  from unittest.mock import patch
  static=Path(self.tmp.name)/'static';(static/'ui').mkdir(parents=True)
  (static/'index.html').write_text('legacy page');(static/'ui/index.html').write_text('react page')
  (static/'ui/app.js').write_text('react script');(static/'ui/secret.js').write_text('not served')
  with patch('dbworkbench.server.STATIC',static):
   with patch.dict(os.environ,{'DB_WORKBENCH_UI':''}):self.assertEqual(self.request('/').read(),b'legacy page')
   with patch.dict(os.environ,{'DB_WORKBENCH_UI':'react'}):
    page=self.request('/');self.assertEqual(page.read(),b'react page')
    self.assertIn("script-src 'self'",page.headers['Content-Security-Policy'])
   script=self.request('/static/ui/app.js');self.assertEqual(script.read(),b'react script')
   self.assertIn('javascript',script.headers['Content-Type'])
   for path in ('/static/ui/secret.js','/static/ui/index.html','/static/ui/../index.html'):
    with self.subTest(path=path),self.assertRaises(urllib.error.HTTPError) as e:self.request(path)
    self.assertEqual(e.exception.code,404)
   (static/'ui/app.js').unlink()
   with self.assertRaises(urllib.error.HTTPError) as e:self.request('/static/ui/app.js')
   self.assertEqual(e.exception.code,404)
 def test_read_does_not_accept_writes(self):
  c=json.load(self.request('/api/connections',{'host':'localhost','database':'test'}))
  with self.assertRaises(urllib.error.HTTPError) as e:self.request('/api/connections/'+c['id']+'/query',{'sql':'DELETE FROM t WHERE id=1'})
  self.assertEqual(e.exception.code,400)
 def test_sql_errors_include_server_classification_without_calling_ai(self):
  from unittest.mock import patch
  c=json.load(self.request('/api/connections',{'host':'localhost','database':'test'}))
  with patch('dbworkbench.providers.propose') as ai:
   for sql in ['-- comment\nUPDATE test.items SET value=ABS(3) WHERE id=1', 'WITH x AS (SELECT forbidden()) SELECT * FROM x', 'SELEC * FROM test.items']:
    with self.subTest(sql=sql),self.assertRaises(urllib.error.HTTPError) as e:self.request('/api/connections/'+c['id']+'/execute',{'input':sql})
    error=json.load(e.exception);self.assertEqual(error['inputType'],'sql');self.assertTrue(error['error'])
   ai.assert_not_called()
 def test_connection_order_persists_and_edit_keeps_position(self):
  ids=[json.load(self.request('/api/connections',{'name':n,'host':'localhost','database':'test'}))['id'] for n in 'abc']
  order=[ids[2],ids[0],ids[1]]
  self.assertEqual([c['id'] for c in json.load(self.request('/api/connections/order',{'ids':order}))['connections']],order)
  self.request('/api/connections',{'id':ids[0],'name':'renamed','host':'localhost','database':'test'})
  state=json.load(self.request('/api/state'));self.assertEqual([c['id'] for c in state['connections']],order);self.assertEqual(state['connections'][1]['name'],'renamed')
  for bad in [order[:2],[ids[0]]*3,order+['x'],'abc',None]:
   with self.subTest(bad=bad),self.assertRaises(urllib.error.HTTPError) as e:self.request('/api/connections/order',{'ids':bad})
   self.assertEqual(e.exception.code,400)
  self.assertEqual([c['id'] for c in json.load(self.request('/api/state'))['connections']],order)
 def test_default_provider_preference(self):
  self.request('/api/preferences',{'defaultProvider':'claude'});self.assertEqual(json.load(self.request('/api/state'))['preferences']['defaultProvider'],'claude')
  for bad in ['gpt','',None,1]:
   with self.subTest(bad=bad),self.assertRaises(urllib.error.HTTPError) as e:self.request('/api/preferences',{'defaultProvider':bad})
   self.assertEqual(e.exception.code,400)
 def test_sidebar_width_preference(self):
  self.assertEqual(json.load(self.request('/api/state'))['preferences'],{})
  self.request('/api/preferences',{'sidebarWidth':360});self.assertEqual(json.load(self.request('/api/state'))['preferences'],{'sidebarWidth':360})
  for bad in [100,700,'360',True,None]:
   with self.subTest(bad=bad),self.assertRaises(urllib.error.HTTPError) as e:self.request('/api/preferences',{'sidebarWidth':bad})
   self.assertEqual(e.exception.code,400)
  # Panel layout flags merge with the width; anything else is refused.
  self.request('/api/preferences',{'explorerCollapsed':True});self.request('/api/preferences',{'sidePanel':'history'})
  self.assertEqual(json.load(self.request('/api/state'))['preferences'],{'sidebarWidth':360,'explorerCollapsed':True,'sidePanel':'history'})
  self.request('/api/preferences',{'sidePanelWidth':480});self.assertEqual(json.load(self.request('/api/state'))['preferences']['sidePanelWidth'],480)
  for bad in [200,1000,'480',True]:
   with self.subTest(side=bad),self.assertRaises(urllib.error.HTTPError) as e:self.request('/api/preferences',{'sidePanelWidth':bad})
   self.assertEqual(e.exception.code,400)
  self.request('/api/preferences',{'sidePanel':None});self.assertIsNone(json.load(self.request('/api/state'))['preferences']['sidePanel'])
  for bad in [{'explorerCollapsed':'yes'},{'sidePanel':'chat'},{'password':'x'},{}]:
   with self.subTest(bad=bad),self.assertRaises(urllib.error.HTTPError) as e:self.request('/api/preferences',bad)
   self.assertEqual(e.exception.code,400)
 def test_unknown_routes_and_bad_json(self):
  with self.assertRaises(urllib.error.HTTPError) as e:self.request('/api/not-here')
  self.assertEqual(e.exception.code,404)

class AuditFailureTests(unittest.TestCase):
 def test_completed_write_stays_success_when_final_audit_fails(self):
  from dbworkbench.server import App
  from unittest.mock import patch
  with tempfile.TemporaryDirectory() as root:
   app=App(root);c=app.store.save_connection({'host':'localhost','database':'test'})
   effects=[]
   def commit(*args):effects.append('committed');return {'affectedRows':1}
   with patch.object(app.db,'confirm',commit),patch.object(app,'audit',side_effect=[None,OSError('disk full')]):
    result=app.action(c['id'],'confirm',{'token':'test'})
   self.assertEqual(effects,['committed']);self.assertEqual(result['affectedRows'],1);self.assertIn('auditWarning',result)
 def test_cannot_write_when_intent_cannot_be_recorded(self):
  from dbworkbench.server import App
  from unittest.mock import patch
  with tempfile.TemporaryDirectory() as root:
   app=App(root);c=app.store.save_connection({'host':'localhost','database':'test'})
   effects=[]
   with patch.object(app.db,'confirm',lambda *args: effects.append('committed')),patch.object(app,'audit',side_effect=OSError('disk full')):
    with self.assertRaises(OSError):app.action(c['id'],'confirm',{'token':'test'})
   self.assertEqual(effects,[])

class UpdateHTTPTests(HTTPTests):
 def test_update_routes_and_binary_download(self):
  from unittest.mock import patch
  self.assertEqual(json.load(self.request('/api/updates'))['status'],'unchecked')
  with patch.object(self.server.app.updates,'check',return_value={'currentVersion':'0.1.0','status':'current'}) as check:
   self.assertEqual(json.load(self.request('/api/updates/check',{'force':True}))['status'],'current');check.assert_called_once_with(force=True)
   with self.assertRaises(urllib.error.HTTPError):self.request('/api/updates/check',{'force':'true'})
  with patch.object(self.server.app.updates,'download',return_value=('db-workbench-0.2.0.zip',b'archive')):
   response=self.request('/api/updates/download',{'version':'0.2.0'})
   self.assertEqual(response.read(),b'archive');self.assertEqual(response.headers['Content-Type'],'application/zip')
   self.assertIn('db-workbench-0.2.0.zip',response.headers['Content-Disposition'])
 def test_update_routes_reject_cross_origin(self):
  for path in ('/api/updates/check','/api/updates/download'):
   with self.assertRaises(urllib.error.HTTPError) as error:self.request(path,{},headers={'Origin':'https://evil.example'})
   self.assertEqual(error.exception.code,403)
