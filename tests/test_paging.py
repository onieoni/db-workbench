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

if __name__=='__main__':unittest.main()
