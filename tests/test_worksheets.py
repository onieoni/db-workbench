"""Editor worksheets are stored per connection in app data and validated at the API boundary."""
import tempfile
import unittest
from pathlib import Path
from dbworkbench.server import App

class Worksheets(unittest.TestCase):
    def test_round_trip_per_connection_and_validation(self):
        with tempfile.TemporaryDirectory() as tmp:
            app=App(Path(tmp));a=app.store.save_connection({'host':'h','database':'d'})['id'];b=app.store.save_connection({'host':'h','database':'e'})['id']
            self.assertIsNone(app.detail(a)['worksheets'])
            app.action(a,'worksheets',{'tabs':[{'id':'1','title':' SQL 1 ','text':'SELECT 1;\n\n매출?'},{'id':'2','title':'메모','text':''}],'active':'2'})
            self.assertEqual(app.detail(a)['worksheets'],{'tabs':[{'id':'1','title':'SQL 1','text':'SELECT 1;\n\n매출?'},{'id':'2','title':'메모','text':''}],'active':'2'})
            self.assertIsNone(app.detail(b)['worksheets'],'tabs belong to one connection')
            app.action(a,'worksheets',{'tabs':[{'id':'1','title':'x','text':''}],'active':'gone'});self.assertEqual(app.detail(a)['worksheets']['active'],'1')
            for bad in ({'tabs':[]},{'tabs':[{'id':'1','title':'','text':''}]},{'tabs':[{'id':'1','title':'t','text':'x'*200001}]},
                        {'tabs':[{'id':'1','title':'t','text':''}]*2},{'tabs':[{'id':str(i),'title':'t','text':''} for i in range(21)]},{'tabs':'x'}):
                with self.assertRaises(ValueError):app.action(a,'worksheets',bad)

if __name__=='__main__':unittest.main()
