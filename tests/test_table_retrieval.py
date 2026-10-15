"""Schema table index ranking: partial names such as 'intentmaster' must find 'tb_kb_intentmaster'."""
import tempfile
import unittest
from pathlib import Path
from dbworkbench.server import App

class TableRetrievalTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup)
        self.app=App(Path(self.temp.name)/'state')
        self.cid=self.app.store.save_connection(dict(host='localhost',engine='mariadb',database='dv_chatbot',allowedSchemas=['dv_chatbot','dv_nlu']))['id']
        # Enough tables across schemas to overflow the 5,000-character name index, target sorted last.
        tables=[{'schema':schema,'name':'tb_cs_component_%s_%03d'%(schema,i),'primaryKey':['id'],'columns':[{'name':'id','type':'int'}]}
                for schema in ('dv_chatbot','dv_common','dv_datamart','dv_external') for i in range(60)]
        tables.append({'schema':'dv_nlu','name':'tb_kb_intentmaster','primaryKey':['intent_id'],'columns':[{'name':'intent_id','type':'int'},{'name':'intent_name','type':'varchar'}]})
        self.app.store.write(self.cid,'schema',{'tables':tables})

    def index(self,question):
        text=self.app.knowledge.context(self.cid,question)['text']
        return text[text.index('SCHEMA TABLE INDEX'):text.index('SCHEMA COLUMN INDEX')],text

    def test_partial_table_name_is_ranked_into_the_index_and_details(self):
        names,text=self.index('intentmaster 100건 정도로 뽑아줘')
        self.assertIn('[Additional table names omitted: index budget]',names,'fixture must overflow the budget')
        self.assertIn('dv_nlu.tb_kb_intentmaster',names)
        self.assertLess(names.index('dv_nlu.tb_kb_intentmaster'),200,'ranked first')
        self.assertIn('"name":"tb_kb_intentmaster"',text[text.index('SCHEMA DETAILS'):])

    def test_name_parts_and_short_words(self):
        names,_=self.index('kb intent 테이블')
        self.assertLess(names.index('dv_nlu.tb_kb_intentmaster'),200)
        names,_=self.index('id 값')
        self.assertIn('SCHEMA TABLE INDEX',names)

    def test_guessed_table_name_resolves_by_metadata_search(self):
        context=self.app.knowledge.expand_context(self.cid,{'text':'','sources':[]},[{'schema':'dv_nlu','name':'intentmaster'}])
        self.assertIn('tb_kb_intentmaster',context['text'])
        context=self.app.knowledge.expand_context(self.cid,{'text':'','sources':[]},[{'schema':'other','name':'INTENTMASTER'}])
        self.assertIn('tb_kb_intentmaster',context['text'])
        for bad in ({'schema':'dv_nlu','name':'nothing_like_it'},{'schema':'dv_nlu','name':'kb'},{'schema':'dv_chatbot','name':'component'}):
            with self.subTest(bad=bad),self.assertRaises(ValueError):self.app.knowledge.expand_context(self.cid,{'text':'','sources':[]},[bad])

if __name__=='__main__':unittest.main()
