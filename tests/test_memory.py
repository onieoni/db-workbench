import copy
from pathlib import Path
from unittest.mock import patch
from memory_fixture import MemoryCase,RAW,DECISION

class MemoryTests(MemoryCase):
    def test_only_approved_is_active_and_duplicate_click_is_idempotent(self):
        item=self.proposed();self.assertEqual(self.memory.active(self.cid),[])
        data=self.approval(item);saved=self.memory.accept(self.cid,data)
        self.assertEqual([m['body'] for m in self.memory.active(self.cid)],[RAW['body']])
        self.assertEqual(self.memory.accept(self.cid,data),saved)
        self.assertEqual(self.memory.document(self.cid,saved['memoryId'])['body'],RAW['body'])
    def test_edit_invalidates_old_approval_and_saves_exact_text(self):
        item=self.proposed();old=self.approval(item)
        changed=self.memory.edit(self.cid,dict(old,title=item['title'],body='사용자 확인으로 수정한 설명',tables=item['tables']))
        with self.assertRaises(ValueError):self.memory.accept(self.cid,old)
        self.memory.accept(self.cid,self.approval(changed))
        self.assertEqual(self.memory.active(self.cid)[0]['body'],'사용자 확인으로 수정한 설명')
    def test_stale_connection_and_structure_block_approval(self):
        item=self.proposed();data=self.approval(item)
        self.store.save_connection(dict(id=self.cid,host='other'))
        with self.assertRaises(ValueError):self.memory.accept(self.cid,data)
        self.assertEqual(self.memory.active(self.cid),[])
    def test_name_change_keeps_memory_but_schema_change_excludes_it(self):
        self.memory.accept(self.cid,self.approval(self.proposed()))
        self.store.save_connection(dict(id=self.cid,name='renamed'))
        self.assertEqual(len(self.memory.active(self.cid)),1)
        schema=self.store.read(self.cid,'schema',{});schema['tables'][0]['columns'][0]['type']='text'
        self.store.write(self.cid,'schema',schema)
        self.assertEqual(self.memory.active(self.cid),[])
        self.assertTrue(self.memory.status(self.cid)['memories'][0]['needsReview'])
    def test_update_revert_and_stale_target(self):
        first=self.memory.accept(self.cid,self.approval(self.proposed()))
        raw=copy.deepcopy(RAW);raw['body']='현재 소속을 user_company에서 사용자별로 조회한다.'
        dec=dict(DECISION,choice='update',targetId=first['memoryId'],targetVersion=first['version'])
        item=self.proposed(raw,dec);saved=self.memory.accept(self.cid,self.approval(item))
        self.assertEqual(saved['version'],2)
        reverted=self.memory.revert(self.cid,dict(memoryId=first['memoryId'],expectedVersion=2,restoreVersion=1,connectionRevision=self.store.connection(self.cid)['revision']))
        self.assertEqual(reverted['version'],3);self.assertEqual(self.memory.active(self.cid)[0]['body'],RAW['body'])
        with self.assertRaises(ValueError):self.memory.revert(self.cid,dict(memoryId=first['memoryId'],expectedVersion=2,restoreVersion=1,connectionRevision=self.store.connection(self.cid)['revision']))
    def test_failed_manifest_write_does_not_activate_version(self):
        item=self.proposed()
        with patch.object(self.store,'write',side_effect=OSError('disk full')):
            with self.assertRaises(OSError):self.memory.accept(self.cid,self.approval(item))
        self.assertEqual(self.memory.active(self.cid),[])
        self.memory.accept(self.cid,self.approval(item));self.assertEqual(len(self.memory.active(self.cid)),1)
    def test_forged_evidence_scope_and_secret_rejected(self):
        for field,value in [('evidence',[{'requestId':'other','quote':'current'}]),('tables',[{'schema':'secret','name':'users','columns':[]}]),('body','password=do-not-store')]:
            raw=copy.deepcopy(RAW);raw[field]=value
            with self.subTest(field=field),self.assertRaises(ValueError):self.stage(raw)
        self.store._passwords[self.cid]='literal-runtime-secret'
        raw=copy.deepcopy(RAW);raw['body']='literal-runtime-secret'
        with self.assertRaises(ValueError):self.stage(raw)
        self.assertNotIn('literal-runtime-secret',''.join(p.read_text() for p in Path(self.tmp.name).rglob('*.json')))
    def test_rejected_and_duplicate_proposals_not_repeated(self):
        item=self.proposed();self.memory.dismiss(self.cid,self.approval(item))
        self.assertEqual(self.stage()['state'],'dismissed')
    def test_grounding_is_not_implied_by_quote_match(self):
        raw=copy.deepcopy(RAW);raw['body']+=' 항상 is_active=1로 필터한다.'
        item=self.proposed(raw,dict(DECISION,grounded=.1))
        self.assertEqual(item['state'],'uncertain')
        with self.assertRaises(ValueError):self.memory.accept(self.cid,self.approval(item))
    def test_foreign_connection_and_symlink_blocked(self):
        item=self.proposed();other=self.store.save_connection(dict(host='localhost',engine='mariadb',database='main'))
        with self.assertRaises(ValueError):self.memory.accept(other['id'],self.approval(item))
        folder=self.store.root/self.cid/'memory';folder.symlink_to(Path(self.tmp.name))
        with self.assertRaises(ValueError):self.memory.accept(self.cid,self.approval(item))
