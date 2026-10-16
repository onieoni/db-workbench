"""Result paging re-runs the same validated read and skips rows; real policy and SQLite."""
import contextlib
import sqlite3
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from dbworkbench.server import App
from test_transactions import Connection

class PagingTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup)
        self.path=Path(self.temp.name)/'data.db'
        with sqlite3.connect(self.path) as c:
            c.execute('CREATE TABLE n (id INTEGER PRIMARY KEY)');c.executemany('INSERT INTO n VALUES (?)',[(i,) for i in range(1,1203)])
        self.app=App(Path(self.temp.name)/'state')
        self.cid=self.app.store.save_connection(dict(host='localhost',engine='mariadb',database='main'))['id']
        self.app.store.write(self.cid,'schema',{'tables':[{'schema':'main','name':'n','primaryKey':['id'],'columns':[{'name':'id','type':'integer'}]}]})
        @contextlib.contextmanager
        def session(config,password,readonly=True):
            conn=Connection(self.path);conn.raw.execute('PRAGMA query_only=ON')
            try:yield conn
            finally:conn.raw.rollback();conn.raw.close()
        p=patch('dbworkbench.database.session',session);p.start();self.addCleanup(p.stop)

    def page(self,offset):return self.app.action(self.cid,'query',{'sql':'SELECT id FROM main.n ORDER BY id','offset':offset})

    def test_pages_of_500_until_the_end(self):
        first,second,last=self.page(0),self.page(500),self.page(1000)
        self.assertEqual((first['rows'][0][0],first['rows'][-1][0],first['truncated']),(1,500,True))
        self.assertEqual((second['rows'][0][0],second['rows'][-1][0],second['truncated'],second['offset']),(501,1000,True,500))
        self.assertEqual((last['rows'][0][0],last['rows'][-1][0],last['truncated'],last['rowCount']),(1001,1202,False,202))
        self.assertEqual(self.page(1500)['rows'],[])

    def test_stored_first_page_cap_is_dropped_but_user_limit_kept(self):
        capped=self.app.action(self.cid,'query',{'sql':'SELECT id FROM main.n ORDER BY id LIMIT 501','offset':500})
        self.assertEqual((capped['rows'][0][0],capped['rows'][-1][0],capped['truncated']),(501,1000,True))
        limited=self.app.action(self.cid,'query',{'sql':'SELECT id FROM main.n ORDER BY id LIMIT 700','offset':500})
        self.assertEqual((limited['rows'][0][0],limited['rows'][-1][0],limited['truncated']),(501,700,False))

    def test_execute_returns_uncapped_page_sql_for_typed_sql(self):
        response=self.app.action(self.cid,'execute',{'input':'SELECT id FROM main.n ORDER BY id','inputType':'sql'})
        self.assertIn('501',response['sql']);self.assertEqual(response['pageSql'],'SELECT id FROM main.n ORDER BY id')

    def test_plain_single_table_reads_report_their_source_table(self):
        self.assertEqual(self.page(0)['source'],{'schema':'main','table':'n'})
        for sql in ('SELECT id AS x FROM main.n','SELECT COUNT(*) FROM main.n','SELECT a.id FROM main.n a JOIN main.n b ON a.id=b.id'):
            with self.subTest(sql=sql):self.assertNotIn('source',self.app.action(self.cid,'query',{'sql':sql}))

    def test_invalid_offsets_and_writes_rejected(self):
        for offset in (-500,250,'500',True,100500):
            with self.subTest(offset=offset),self.assertRaisesRegex(ValueError,'500행 단위'):self.page(offset)
        with self.assertRaises(ValueError):self.app.action(self.cid,'query',{'sql':'DELETE FROM main.n WHERE id=1','offset':500})

    def sorted(self,sql,sort,offset=0):return self.app.action(self.cid,'query',{'sql':sql,'offset':offset,'sort':sort})

    def test_sort_replaces_order_across_all_rows_and_pages(self):
        desc=self.sorted('SELECT id FROM main.n ORDER BY id',{'column':1,'desc':True})
        self.assertEqual((desc['rows'][0][0],desc['rows'][-1][0],desc['truncated']),(1202,703,True))
        second=self.sorted('SELECT id FROM main.n',{'column':1,'desc':True},500)
        self.assertEqual((second['rows'][0][0],second['offset']),(702,500))
        asc=self.sorted('SELECT id FROM main.n ORDER BY id DESC',{'column':1,'desc':False})
        self.assertEqual(asc['rows'][0][0],1)

    def test_sort_keeps_user_limit_and_works_on_union(self):
        top=self.sorted('SELECT id FROM main.n LIMIT 3',{'column':1,'desc':True})
        self.assertEqual([r[0] for r in top['rows']],[1202,1201,1200])
        union=self.sorted('SELECT id FROM main.n WHERE id<3 UNION SELECT id FROM main.n WHERE id>1200',{'column':1,'desc':True})
        self.assertEqual([r[0] for r in union['rows']],[1202,1201,2,1])

    def test_invalid_sort_rejected(self):
        for sort in ({'column':0,'desc':True},{'column':'1','desc':True},{'column':1,'desc':'yes'},{'column':True,'desc':False},
                     {'column':1},{'column':1,'desc':True,'sql':'x'},[1],'1 DESC; DROP TABLE n'):
            with self.subTest(sort=sort),self.assertRaisesRegex(ValueError,'정렬 조건'):self.sorted('SELECT id FROM main.n',sort)

    def filtered(self,sql,condition,**extra):return self.app.action(self.cid,'query',{'sql':sql,'filter':condition,**extra})

    def test_filter_searches_whole_table_and_combines_with_sort_and_paging(self):
        r=self.filtered('SELECT id FROM main.n ORDER BY id','id > 1000')
        self.assertEqual((r['rows'][0][0],r['rows'][-1][0],r['truncated']),(1001,1202,False))
        r=self.filtered('SELECT id FROM main.n ORDER BY id','id > 1000 OR id = 3',sort={'column':1,'desc':True})
        self.assertEqual([r['rows'][0][0],r['rows'][-1][0]],[1202,3])
        r=self.filtered('SELECT id FROM main.n ORDER BY id','id > 100',offset=500)
        self.assertEqual((r['rows'][0][0],r['offset']),(601,500))
        # A stored first-page cap is dropped so the filter is not limited to the first 501 rows; WHERE is ANDed.
        r=self.filtered('SELECT id FROM main.n WHERE id < 10 OR id > 1100 ORDER BY id LIMIT 501','id > 5')
        self.assertEqual([x[0] for x in r['rows']][:5],[6,7,8,9,1101]);self.assertEqual(r['rowCount'],106)

    def test_filter_uses_result_names_for_computed_columns(self):
        r=self.filtered('SELECT id, id * 2 AS twice FROM main.n','twice = 10')
        self.assertEqual(r['rows'],[[5,10]])
        self.assertIn('dbw_filtered',r['viewSql']);self.assertNotIn('viewSql',self.page(0))
        # The filtered SQL is itself a valid read for follow-up question context.
        self.assertIn('twice = 10',self.app.view_context(self.cid,{'connectionId':self.cid,'revision':self.app.store.connection(self.cid)['revision'],'sql':r['viewSql']}))

    def test_filter_is_one_validated_expression(self):
        for condition in ('1=1) UNION SELECT 1','id=1; DELETE FROM main.n','SELECT 1','','x'*2001,'id IN (SELECT id FROM secret.t)','SLEEP(5) = 0'):
            with self.subTest(condition=condition),self.assertRaises(ValueError):self.filtered('SELECT id FROM main.n',condition)
        self.assertEqual(len(self.page(0)['rows']),500,'rejected filters leave plain reads untouched')

if __name__=='__main__':unittest.main()
