from memory_fixture import MemoryCase
from dbworkbench.documents import Documents

class DocumentTests(MemoryCase):
    def setUp(self):
        super().setUp();self.docs=Documents(self.store,self.memory)
    def preview(self,**change):
        data=dict(connectionRevision=self.config['revision'],title='팀 스키마',body='# 소속\n현재 소속은 user_company에서 조회한다.',tables=[{'schema':'main','name':'user_company','columns':['user_id']}]);data.update(change)
        return self.docs.preview(self.cid,data)
    def approve(self,draft):
        return self.docs.accept(self.cid,dict(previewId=draft['id'],connectionRevision=self.config['revision'],reviewed=True))
    def test_preview_does_not_activate_and_accept_is_idempotent(self):
        draft=self.preview();self.assertEqual(self.docs.active(self.cid),[])
        with self.assertRaises(ValueError):self.docs.accept(self.cid,dict(previewId=draft['id'],connectionRevision=self.config['revision']))
        saved=self.approve(draft);self.assertEqual(saved,self.approve(draft))
        self.assertEqual(self.docs.active(self.cid)[0]['body'],draft['body'])
    def test_changed_knowledge_invalidates_preview(self):
        draft=self.preview();self.memory.accept(self.cid,self.approval(self.proposed()))
        with self.assertRaises(ValueError):self.approve(draft)
        draft=self.preview();self.assertTrue(draft['comparisons'])
        self.approve(draft)
    def test_credentials_scope_and_identity_rejected(self):
        for change in ({'body':'password=unsafe'},{'tables':[{'schema':'other','name':'users','columns':[]}]}):
            with self.assertRaises(ValueError):self.preview(**change)
        self.approve(self.preview());self.store.save_connection({'id':self.cid,'host':'other'})
        self.assertEqual(self.docs.active(self.cid),[])
    def test_share_reimport_and_disable(self):
        saved=self.approve(self.preview())
        exported=self.docs.export(self.cid,saved['id'])
        self.assertIn('# 소속',exported['body']);self.assertNotIn('host',exported['body'])
        result=self.docs.inspect(exported['body']);self.assertEqual(result['tables'][0]['name'],'user_company')
        self.docs.disable(self.cid,dict(id=saved['id'],revision=saved['revision'],connectionRevision=self.config['revision']))
        self.assertEqual(self.docs.active(self.cid),[])
    def test_retrieval_excludes_pending_disabled_and_changed_schema(self):
        from dbworkbench.knowledge import Knowledge
        knowledge=Knowledge(self.store,memory=self.memory);knowledge.documents=self.docs
        draft=self.preview(body='소속 user_company '+('가'*12000)+' 마지막 예외조건')
        self.assertNotIn('마지막 예외조건',knowledge.context(self.cid,'소속')['text'])
        saved=self.approve(draft)
        context=knowledge.context(self.cid,'소속');self.assertIn('마지막 예외조건',context['text']);self.assertIn('document:'+saved['id'],context['sources'])
        self.store.write(self.cid,'schema',{'tables':[]})
        self.assertNotIn('마지막 예외조건',knowledge.context(self.cid,'소속')['text'])
    def test_note_changes_stale_preview_and_content_tampering_ignored(self):
        draft=self.preview();self.store.save_note(self.cid,'추가 규칙','개인 노트')
        with self.assertRaises(ValueError):self.approve(draft)
        draft=self.preview();self.docs.accept(self.cid,dict(previewId=draft['id'],connectionRevision=self.config['revision'],reviewed=True,body='tampered'))
        self.assertEqual(self.docs.active(self.cid)[0]['body'],draft['body'])
    def test_cross_connection_and_symlink_rejected(self):
        draft=self.preview();other=self.store.save_connection({'name':'다른 DB','engine':'postgres','host':'localhost','port':5432,'database':'test','user':'test','allowedSchemas':['main']})
        with self.assertRaises(ValueError):self.docs.accept(other['id'],dict(previewId=draft['id'],connectionRevision=other['revision'],reviewed=True))
        saved=self.approve(draft);path=self.memory._version_path(self.cid,saved['id'],1)
        path.unlink();path.symlink_to('/private/tmp/missing-document')
        self.assertEqual(self.docs.active(self.cid),[])
        self.assertEqual(self.docs.status(self.cid)[0]['state'],'stale')
    def test_analysis_body_participates_in_review_and_stale_check(self):
        class Analysis:
            body='user_company 현재 소속은 별도 조건 필요'
            def documents(self,cid,valid_only=False):return [{'title':'기존 자동 분석','body':self.body}]
        analysis=Analysis();self.docs.analysis=analysis
        draft=self.preview();self.assertTrue(any(c['kind']=='analysis' for c in draft['comparisons']))
        analysis.body='user_company 변경된 예외'
        with self.assertRaises(ValueError):self.approve(draft)
