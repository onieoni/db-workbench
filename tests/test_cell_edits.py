"""Offline grid edit transactions: real SQLite, with vendor SQL/metadata boundaries."""
import contextlib
import copy
import json
import sqlite3
import tempfile
import unittest
from decimal import Decimal
from pathlib import Path
from unittest.mock import patch
import sqlglot
from dbworkbench.cell_edits import CellEdits, value_literal
from dbworkbench.server import App


class Cursor:
    def __init__(self,raw,engine):self.raw=raw;self.engine=engine
    def __enter__(self):return self
    def __exit__(self,*_):self.raw.close()
    def execute(self,sql,params=None):
        if sql.startswith('/* dbworkbench runtime */'):
            sql=("SELECT '10.11-fixture' AS version, '' AS sqlMode, 'utf8mb4' AS characterSet, 'utf8mb4_general_ci' AS collation" if self.engine=='mariadb' else "SELECT '17-fixture' AS version, 'on' AS standardConformingStrings, 'UTF8' AS characterSet, 'C' AS collation")
            return self.raw.execute(sql)
        if sql.startswith('LOCK TABLE '):return  # PostgreSQL-specific locking boundary.
        sql=sql.removesuffix(' FOR UPDATE')
        if params is not None:
            # SQLite fixture adapts vendor DBAPI placeholders; values stay bound.
            sql=sql.replace('%s','?').replace('%%','%')
            params=[str(value) if isinstance(value,Decimal) else value for value in params]
        sql=sqlglot.transpile(sql,read='mysql' if self.engine=='mariadb' else 'postgres',write='sqlite')[0]
        return self.raw.execute(sql,params or ())
    @property
    def description(self):return self.raw.description
    @property
    def rowcount(self):return self.raw.rowcount
    def fetchmany(self,n):return self.raw.fetchmany(n)


class Connection:
    def __init__(self,path,engine):
        self.raw=sqlite3.connect(path,detect_types=sqlite3.PARSE_DECLTYPES);self.engine=engine
    def cursor(self):return Cursor(self.raw.cursor(),self.engine)
    def commit(self):self.raw.commit()


class CellEditTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.file=Path(self.tmp.name)/'data.db'
        sqlite3.register_converter('DECIMAL_TEXT',lambda value:Decimal(value.decode()))
        self.tenant="acme'\\edge"
        with sqlite3.connect(self.file) as conn:
            conn.execute('CREATE TABLE items (tenant TEXT NOT NULL,id INTEGER NOT NULL,status TEXT NOT NULL,qty INTEGER,amount DECIMAL_TEXT,enabled BOOLEAN,optional TEXT,payload BLOB,created TEXT,PRIMARY KEY (tenant,id))')
            conn.executemany('INSERT INTO items VALUES (?,?,?,?,?,?,?,?,?)',[
                (self.tenant,9007199254740993,'old',5,'12345678901234567890.123456789012345678',1,None,b'abc','2026-10-01'),
                ('other',9007199254740993,'untouched',6,'2.50',0,'value',b'xyz','2026-10-02')])
        self.app=App(Path(self.tmp.name)/'state');self.db=self.app.db;self.store=self.app.store
        self.c=self.store.save_connection({'host':'localhost','engine':'mariadb','database':'main','allowWrites':True})
        self.cid=self.c['id']
        self.columns=[dict(name=name,type=kind,nullable=nullable) for name,kind,nullable in [
            ('tenant','text',False),('id','bigint',False),('status','text',False),('qty','bigint',True),
            ('amount','numeric',True),('enabled','boolean',True),('optional','text',True),('payload','blob',True),('created','date',True)]]
        self.metadata={'tables':[dict(schema='main',name='items',columns=self.columns,primaryKey=['tenant','id'])]}
        self.store.write(self.cid,'schema',self.metadata)
        @contextlib.contextmanager
        def session(config,password,readonly=True):
            conn=Connection(self.file,config['engine'])
            if readonly:conn.raw.execute('PRAGMA query_only=ON')
            try:yield conn
            finally:conn.raw.rollback();conn.raw.close()
        self.patcher=patch('dbworkbench.database.session',session);self.patcher.start();self.addCleanup(self.patcher.stop)
        self.safe=patch.object(self.db,'_safe_write',return_value=None);self.safe_mock=self.safe.start();self.addCleanup(self.safe.stop)
        self.addCleanup(self.tmp.cleanup)

    def query(self,sql='SELECT * FROM main.items ORDER BY status'):
        return self.db.query(self.cid,sql)
    def data(self,result=None,**changes):
        result=result or self.query()
        return dict(editToken=result['edit']['token'],rowIndex=0,column='status',value='changed',isNull=False,**changes)
    def preview(self,result=None,**changes):
        data=self.data(result);data.update(changes)
        return self.db.cell_preview(self.cid,data)
    def rows(self):
        with sqlite3.connect(self.file) as conn:return conn.execute('SELECT tenant,id,status,qty,optional,enabled FROM items ORDER BY status').fetchall()

    def test_preview_never_writes_confirm_changes_one_cell_and_token_is_one_use(self):
        result=self.query();before=self.rows();preview=self.preview(result)
        self.assertEqual(self.rows(),before)
        self.assertEqual(preview['rowCount'],1);self.assertEqual(preview['kind'],'update')
        self.assertEqual(self.db.confirm(self.cid,preview['token']),{'affectedRows':1})
        self.assertEqual(self.rows()[0],(self.tenant,9007199254740993,'changed',5,None,1))
        self.assertEqual(self.rows()[1][2],'untouched')
        self.assertEqual(self.safe_mock.call_count,2)
        with self.assertRaises(ValueError):self.db.confirm(self.cid,preview['token'])

    def test_exact_values_are_aligned_all_columns_and_supported_pk_and_other_columns_editable(self):
        result=self.query();edit=result['edit']
        self.assertEqual(edit['schema'],'main');self.assertEqual(edit['table'],'items')
        self.assertEqual(edit['values'][0][1],'9007199254740993')
        self.assertEqual(edit['values'][0][4],'12345678901234567890.123456789012345678')
        self.assertIsNone(edit['values'][0][6])
        self.assertEqual(len(edit['values'][0]),len(result['columns']))
        self.assertEqual([col['name'] for col in edit['columns']],['tenant','id','status','qty','amount','enabled','optional','created'])
        self.assertTrue(all(value is None or isinstance(value,str) for row in edit['values'] for value in row))
        preview=self.preview(result,column='amount',value='12345678901234567890.987654321098765432')
        self.assertIn('12345678901234567890.987654321098765432',preview['sql'])

    def test_composite_text_pk_and_hostile_value_are_quoted_literals(self):
        hostile="x'; DELETE FROM main.items; -- \\ end"
        preview=self.preview(value=hostile)
        self.assertIn('`tenant`',preview['sql']);self.assertIn('`id`',preview['sql'])
        self.db.confirm(self.cid,preview['token'])
        with sqlite3.connect(self.file) as conn:
            self.assertEqual(conn.execute('SELECT status FROM items WHERE tenant=?',(self.tenant,)).fetchone()[0],hostile)
            self.assertEqual(conn.execute('SELECT COUNT(*) FROM items').fetchone()[0],2)

    def test_null_integer_boolean_and_date_values(self):
        for column,value,is_null,expected in [('optional','',False,''),('optional','ignored',True,None),('qty','9007199254740995',False,9007199254740995),('enabled','false',False,0),('created','2026-12-31',False,'2026-12-31')]:
            with self.subTest(column=column,value=value):
                preview=self.preview(column=column,value=value,isNull=is_null)
                self.db.confirm(self.cid,preview['token'])
                with sqlite3.connect(self.file) as conn:self.assertEqual(conn.execute('SELECT '+column+' FROM items WHERE tenant=?',(self.tenant,)).fetchone()[0],expected)
        with self.assertRaises(ValueError):self.preview(column='status',isNull=True)

    def test_type_validation_and_pk_unsupported_edits_never_issue_approval(self):
        result=self.query()
        for changes in [dict(column='qty',value='1.5'),dict(column='qty',value='1e3'),dict(column='amount',value='NaN'),dict(column='amount',value='Infinity'),dict(column='amount',value='1;DELETE'),dict(column='enabled',value='1'),dict(column='payload',value='hex'),dict(column='missing'),dict(value=123),dict(isNull='false'),dict(value='x'*10001)]:
            with self.subTest(changes=changes):
                with self.assertRaises(ValueError):self.preview(result,**changes)
        self.assertFalse(self.db.pending.items)

    def test_snapshot_tokens_missing_invalid_expired_wrong_connection_and_revision(self):
        result=self.query();data=self.data(result)
        for token in [None,'',{},'invalid','x'*129]:
            with self.subTest(token=token):
                with self.assertRaises(ValueError):self.db.cell_preview(self.cid,{**data,'editToken':token})
        other=self.store.save_connection({'host':'localhost','engine':'mariadb','database':'main','allowWrites':True})
        with self.assertRaises(ValueError):self.db.cell_preview(other['id'],data)
        # An invalid foreign attempt cannot consume the legitimate snapshot.
        self.assertEqual(self.db.cell_preview(self.cid,data)['rowCount'],1)
        with patch('dbworkbench.cell_edits.time.time',return_value=10**12):
            with self.assertRaises(ValueError):self.db.cell_preview(self.cid,data)
        self.store.save_connection({'id':self.cid,'name':'revised'})
        with self.assertRaises(ValueError):self.db.cell_preview(self.cid,data)

    def test_snapshot_reusable_before_write_and_memory_bounded(self):
        result=self.query();first=self.preview(result);second=self.preview(result)
        self.assertNotEqual(first['token'],second['token'])
        self.db.cell_edits.limit=2
        self.query();self.query()
        self.assertEqual(len(self.db.cell_edits.items),2)
        with self.assertRaises(ValueError):self.preview(result)

    def test_snapshot_rows_never_exceed_visible_500_and_indices_are_strict(self):
        with sqlite3.connect(self.file) as conn:
            conn.executemany('INSERT INTO items VALUES (?,?,?,?,?,?,?,?,?)',[('bulk',i,'more',1,'1',1,None,b'a','date') for i in range(501)])
        result=self.query('SELECT * FROM main.items ORDER BY id')
        self.assertEqual(len(result['rows']),500);self.assertEqual(len(result['edit']['values']),500)
        for row_index in [-1,500,501,True,'0',None,0.5]:
            with self.subTest(row_index=row_index):
                with self.assertRaises(ValueError):self.preview(result,rowIndex=row_index)

    def test_server_ignores_forged_target_pk_sql_and_original_values(self):
        preview=self.preview(sql='DELETE FROM main.items',table='other',schema='secret',pk={'id':0},original='forged')
        self.assertIn('UPDATE `main`.`items`',preview['sql']);self.assertEqual(preview['rowCount'],1)

    def test_readonly_has_no_edit_and_rejects_existing_snapshot(self):
        result=self.query();self.store.save_connection({'id':self.cid,'allowWrites':False})
        self.assertNotIn('edit',self.query())
        with self.assertRaises(ValueError):self.preview(result)

    def test_missing_stale_metadata_pk_and_unsupported_types_are_readonly(self):
        for metadata in [{},{'tables':[]},{'tables':[{**self.metadata['tables'][0],'primaryKey':[]}]},
                         {'tables':[{**self.metadata['tables'][0],'primaryKey':['missing']}]},
                         {'tables':[{**self.metadata['tables'][0],'columns':self.columns[:-1]}]},
                         {'tables':[{**self.metadata['tables'][0],'columns':[{**col,'type':'json'} for col in self.columns]}]}]:
            with self.subTest(metadata=metadata):
                self.store.write(self.cid,'schema',metadata)
                self.assertNotIn('edit',self.query())
        with patch.object(self.store,'read',side_effect=OSError('missing metadata')):
            self.assertNotIn('edit',self.query())

    def test_only_single_table_raw_star_is_editable(self):
        self.assertIn('edit',self.query('SELECT i.* FROM main.items i ORDER BY status'))
        self.assertIn('edit',self.query("SELECT * FROM main.items WHERE status='old' LIMIT 1"))
        # Result filters keep single-table reads editable (the condition joins their own WHERE).
        filtered=self.db.query(self.cid,'SELECT * FROM main.items ORDER BY status',filter="status = 'old'")
        self.assertIn('edit',filtered);self.assertEqual([row[2] for row in filtered['rows']],['old'])
        for sql in ['SELECT id,status FROM main.items','SELECT *,qty+1 AS calc FROM main.items','SELECT DISTINCT * FROM main.items',
                    'SELECT i.* FROM main.items i JOIN main.items j ON i.id=j.id',
                    'SELECT * FROM main.items WHERE EXISTS (SELECT 1 FROM main.items)',
                    'WITH x AS (SELECT * FROM main.items) SELECT * FROM x',
                    'SELECT * FROM (SELECT * FROM main.items) i',
                    'SELECT * FROM main.items UNION ALL SELECT * FROM main.items',
                    'SELECT tenant,COUNT(*) FROM main.items GROUP BY tenant']:
            with self.subTest(sql=sql):self.assertNotIn('edit',self.query(sql))
        before=len(self.db.cell_edits.items)
        with self.assertRaises(Exception):self.query('SELECT * FROM main.missing')
        self.assertEqual(len(self.db.cell_edits.items),before)

    def test_read_to_preview_conflicts_issue_no_approval(self):
        for statement in ["UPDATE items SET qty=99 WHERE status='old'","DELETE FROM items WHERE status='old'"]:
            with self.subTest(statement=statement):
                result=self.query()
                with sqlite3.connect(self.file) as conn:conn.execute(statement)
                with self.assertRaisesRegex(ValueError,'조회 이후'):self.preview(result)
        self.assertFalse(self.db.pending.items)

    def test_preview_to_confirm_conflict_does_not_overwrite_external_change(self):
        preview=self.preview()
        with sqlite3.connect(self.file) as conn:conn.execute("UPDATE items SET status='external' WHERE status='old'")
        with self.assertRaisesRegex(ValueError,'미리보기 이후'):self.db.confirm(self.cid,preview['token'])
        self.assertEqual(self.rows()[0][2],'external')

    def test_full_column_layout_change_prevents_preview(self):
        result=self.query()
        with sqlite3.connect(self.file) as conn:conn.execute('ALTER TABLE items ADD COLUMN extra TEXT')
        with self.assertRaisesRegex(ValueError,'조회 이후'):self.preview(result)

    def test_full_column_layout_change_prevents_confirm(self):
        preview=self.preview()
        with sqlite3.connect(self.file) as conn:conn.execute('ALTER TABLE items RENAME COLUMN created TO renamed')
        with self.assertRaisesRegex(ValueError,'미리보기 이후'):self.db.confirm(self.cid,preview['token'])

    def test_duplicate_pk_metadata_target_must_resolve_exactly_one_row(self):
        metadata=copy.deepcopy(self.metadata);metadata['tables'][0]['primaryKey']=['id'];self.store.write(self.cid,'schema',metadata)
        result=self.query()
        with self.assertRaisesRegex(ValueError,'조회 이후'):self.preview(result)
        self.assertFalse(self.db.pending.items)

    def test_postgres_dialect_and_flat_app_preview_audit_never_persists_edit_tokens(self):
        self.c=self.store.save_connection({'id':self.cid,'engine':'postgres','allowedSchemas':['main']})
        self.store.write(self.cid,'schema',self.metadata)
        response=self.app.action(self.cid,'execute',{'input':'SELECT * FROM main.items ORDER BY status','inputType':'sql'})
        result=response['result'];token=result['edit']['token']
        preview=self.app.action(self.cid,'cell-preview',{**self.data(result),'sql':'FORGED CLIENT SQL'})
        self.assertIn('UPDATE "main"."items"',preview['sql'])
        self.assertEqual(self.app.action(self.cid,'confirm',{'token':preview['token']}),{'affectedRows':1})
        serialized=json.dumps(self.store.read(self.cid,'history',[]))+json.dumps(self.store.read(self.cid,'requests',[]))
        self.assertNotIn(token,serialized);self.assertNotIn(preview['token'],serialized);self.assertNotIn('FORGED CLIENT SQL',serialized)
        entries=self.store.read(self.cid,'history',[])
        self.assertTrue(any(entry['kind']=='cell-preview' and entry['sql']==preview['sql'] and entry['status']=='success' for entry in entries))

    def test_driver_value_type_change_prevents_confirm_even_when_text_is_identical(self):
        preview=self.preview()
        sqlite3.register_converter('DECIMAL_TEXT',lambda value:value.decode())
        with self.assertRaisesRegex(ValueError,'미리보기 이후'):self.db.confirm(self.cid,preview['token'])
        self.assertEqual(self.rows()[0][2],'old')

    def test_binary_driver_values_do_not_disable_other_editable_columns(self):
        result=self.query();result.pop('edit')
        result['rows'][0][7]=memoryview(b'abc')
        self.db.cell_edits.attach(self.c,'SELECT * FROM main.items',result,self.metadata)
        self.assertIn('edit',result)
        self.assertNotIn('payload',[col['name'] for col in result['edit']['columns']])
        self.assertEqual(self.preview(result)['rowCount'],1)

    def test_cell_statements_bind_values_independently_of_vendor_literal_modes(self):
        for engine in ('mariadb','postgres'):
            with self.subTest(engine=engine):
                self.c=self.store.save_connection({'id':self.cid,'engine':engine,'allowedSchemas':['main']})
                self.store.write(self.cid,'schema',self.metadata)
                result=self.query();new_value="back\\slash'quote; -- end"
                preview=self.preview(result,value=new_value)
                payload=self.db.pending.items[preview['token']][3]
                bound=payload['cellParameters']
                self.assertEqual(bound['updateParams'][0],new_value)
                self.assertNotIn(new_value,bound['updateSql'])
                self.assertEqual(bound['previewParams'],[self.tenant,9007199254740993])
                self.assertNotIn(self.tenant,bound['previewSql'])
                self.assertIn('%s',bound['updateSql'])
                self.db.confirm(self.cid,preview['token'])
                with sqlite3.connect(self.file) as conn:
                    self.assertEqual(conn.execute('SELECT status FROM items WHERE tenant=?',(self.tenant,)).fetchone()[0],new_value)
                    conn.execute("UPDATE items SET status='old' WHERE tenant=?",(self.tenant,))

    def test_preview_safety_policy_is_still_enforced(self):
        with patch.object(self.db,'_safe_write',side_effect=ValueError('FK not allowed')):
            with self.assertRaisesRegex(ValueError,'FK not allowed'):self.preview()
        self.assertFalse(self.db.pending.items)


    def test_generated_column_excluded_from_editable_fields(self):
        self.metadata['tables'][0]['columns'][2]['generated']=True
        self.store.write(self.cid,'schema',self.metadata)
        r=self.query()
        self.assertNotIn('status',[c['name'] for c in r['edit']['columns']])
        with self.assertRaises(ValueError):self.batch([self.change(0,'status','x')],r)

    def batch(self,changes,result=None):
        result=result or self.query()
        return self.app.action(self.cid,'grid-preview',{'editToken':result['edit']['token'],'changes':changes})

    def change(self,row,column,value,is_null=False):
        return dict(rowIndex=row,column=column,value=value,isNull=is_null)

    def test_batch_pk_and_other_cells_preview_then_atomic_confirm(self):
        for engine in ('mariadb','postgres'):
            with self.subTest(engine=engine):
                self.store.save_connection({'id':self.cid,'engine':engine,'allowedSchemas':['main']})
                self.store.write(self.cid,'schema',self.metadata)
                before=self.rows()
                p=self.batch([self.change(0,'id','9007199254740995'),self.change(0,'status','edited'),self.change(1,'optional','')])
                self.assertEqual(self.rows(),before)
                self.assertEqual(p['rowCount'],2)
                self.assertEqual(len(p['changes']),3)
                self.assertEqual(self.app.action(self.cid,'confirm',{'token':p['token']})['affectedRows'],2)
                after=self.rows();self.assertEqual(after[0][1:3],(9007199254740995,'edited'));self.assertEqual(after[1][4],'')
                with self.assertRaises(ValueError):self.db.confirm(self.cid,p['token'])
                with sqlite3.connect(self.file) as conn:conn.execute('UPDATE items SET id=?,status=? WHERE tenant=?',(9007199254740993,'old',self.tenant))

    def ops(self,changes=(),deletes=(),inserts=(),result=None):
        result=result or self.query()
        return self.app.action(self.cid,'grid-preview',{'editToken':result['edit']['token'],'changes':list(changes),'deletes':list(deletes),'inserts':list(inserts)})

    def new_row(self,**values):
        return {'values':[dict(column=k,value=v,isNull=False) for k,v in values.items()]}

    def test_delete_insert_and_update_preview_then_one_transaction(self):
        for engine in ('mariadb','postgres'):
            with self.subTest(engine=engine):
                self.store.save_connection({'id':self.cid,'engine':engine,'allowedSchemas':['main']})
                self.store.write(self.cid,'schema',self.metadata)
                before=self.rows()
                p=self.ops([self.change(0,'status','edited')],[1],[self.new_row(tenant='new',id='7',status='fresh')])
                self.assertEqual(self.rows(),before,'preview never writes')
                self.assertEqual(p['rowCount'],3);self.assertIn('DELETE FROM',p['sql']);self.assertIn('INSERT INTO',p['sql'])
                self.assertIn(['새 행 1','status','','fresh'],p['rows']);self.assertTrue(any(r[3]=='삭제' for r in p['rows']))
                self.assertEqual(self.app.action(self.cid,'confirm',{'token':p['token']})['affectedRows'],3)
                after={(r[0],r[1]):r[2] for r in self.rows()}
                self.assertEqual(after,{(self.tenant,9007199254740993):'edited',('new',7):'fresh'})
                with sqlite3.connect(self.file) as conn:
                    conn.execute("DELETE FROM items WHERE tenant='new'");conn.execute("UPDATE items SET status='old' WHERE tenant=?",(self.tenant,))
                    conn.execute("INSERT INTO items VALUES ('other',9007199254740993,'untouched',6,'2.50',0,'value',X'78797A','2026-10-02')")

    def test_production_change_previews_require_the_connection_name(self):
        # Cell edit, grid row operations (add/duplicate/delete) and typed SQL previews all ask for the name.
        self.assertFalse(self.preview()['requiresConfirmName'], 'development needs no name')
        name=self.store.save_connection({'id':self.cid,'environment':'production','name':'운영 주문 DB'})['name']
        previews={'cell':lambda:self.preview(),'grid':lambda:self.ops(inserts=[self.new_row(tenant='new',id='7',status='fresh')]),
                  'sql':lambda:self.app.action(self.cid,'preview',{'sql':"UPDATE main.items SET qty=8 WHERE tenant='other'"})}
        for kind,make in previews.items():
            with self.subTest(kind=kind):
                before=self.rows();p=make();self.assertTrue(p['requiresConfirmName'])
                for wrong in (None,'운영','운영 주문 db'):
                    with self.assertRaisesRegex(ValueError,'연결 이름'):self.db.confirm(self.cid,p['token'],wrong)
                self.assertEqual(self.rows(),before,'a wrong name writes nothing and keeps the preview usable')
                self.db.confirm(self.cid,p['token'],name);self.assertNotEqual(self.rows(),before)

    def test_delete_rechecks_row_and_insert_failure_rolls_back_delete(self):
        p=self.ops(deletes=[1])
        with sqlite3.connect(self.file) as conn:conn.execute("UPDATE items SET qty=9 WHERE tenant='other'")
        with self.assertRaisesRegex(ValueError,'미리보기 이후'):self.db.confirm(self.cid,p['token'])
        self.assertEqual(len(self.rows()),2)
        # status is NOT NULL and omitted: the DB rejects the insert and the earlier delete is rolled back.
        p=self.ops(deletes=[0],inserts=[self.new_row(tenant='new',id='8')])
        with self.assertRaises(Exception):self.db.confirm(self.cid,p['token'])
        self.assertEqual(len(self.rows()),2)

    def test_row_operations_reject_invalid_requests_before_approval(self):
        r=self.query()
        cases=[dict(deletes=[0],inserts=[self.new_row(tenant='other',id='9007199254740993',status='x')]),
               dict(inserts=[self.new_row(tenant='a',id='1',status='x'),self.new_row(tenant='a',id='1',status='y')]),
               dict(changes=[self.change(0,'status','x')],deletes=[0]),dict(deletes=[0,0]),dict(deletes=[5]),dict(deletes=[True]),
               dict(inserts=[{'values':[]}]),dict(inserts=[self.new_row(payload='x')]),dict(inserts=[self.new_row(id='abc')]),
               dict(inserts=[{'values':[dict(column='status',value='a',isNull=False),dict(column='status',value='b',isNull=False)]}]),
               dict(inserts=[self.new_row(status='x')]*101)]
        for case in cases:
            with self.subTest(case=str(case)[:80]),self.assertRaises(ValueError):self.ops(result=r,**case)
        self.assertFalse(self.db.pending.items)

    def test_batch_late_constraint_failure_rolls_back_earlier_row(self):
        with sqlite3.connect(self.file) as conn:conn.execute('CREATE UNIQUE INDEX unique_status ON items(status)')
        before=self.rows();p=self.batch([self.change(0,'status','same'),self.change(1,'status','same')])
        with self.assertRaises(Exception):self.db.confirm(self.cid,p['token'])
        self.assertEqual(self.rows(),before)

    def test_batch_conflict_in_second_row_prevents_all_writes(self):
        p=self.batch([self.change(0,'status','first'),self.change(1,'status','second')])
        with sqlite3.connect(self.file) as conn:conn.execute("UPDATE items SET qty=9 WHERE tenant='other'")
        with self.assertRaisesRegex(ValueError,'미리보기 이후'):self.db.confirm(self.cid,p['token'])
        self.assertEqual(self.rows()[0][2],'old')

    def test_batch_duplicate_or_swapped_keys_rejected_before_approval(self):
        for changes in ([self.change(0,'tenant','other')],
                        [self.change(0,'tenant','new'),self.change(1,'tenant','new')],
                        [self.change(0,'tenant','other'),self.change(1,'tenant',self.tenant)]):
            with self.subTest(changes=changes):
                with self.assertRaises(ValueError):self.batch(changes)
        self.assertFalse(self.db.pending.items)

    def test_batch_rejects_stale_and_invalid_requests_and_no_tokens_in_audit(self):
        r=self.query()
        for changes in ([],[self.change(True,'qty','1')],[self.change(0,'qty','1'),self.change(0,'qty','2')],[self.change(0,'payload','a')],[self.change(0,'qty','1')]*1001):
            with self.assertRaises(ValueError):self.batch(changes,r)
        with sqlite3.connect(self.file) as conn:conn.execute("UPDATE items SET qty=8 WHERE tenant='other'")
        with self.assertRaisesRegex(ValueError,'조회 이후'):self.batch([self.change(1,'status','x')],r)
        p=self.batch([self.change(0,'optional','',True),self.change(1,'status',"x'; DELETE FROM main.items; --")])
        self.db.confirm(self.cid,p['token'])
        history=json.dumps(self.store.read(self.cid,'history',[]))
        self.assertNotIn(r['edit']['token'],history);self.assertNotIn(p['token'],history)
        self.assertEqual(len(self.rows()),2)

    def test_batch_connection_revision_and_safety_rechecked(self):
        p=self.batch([self.change(0,'qty','10')]);before=self.rows()
        with patch.object(self.db,'_safe_write',side_effect=ValueError('FK not allowed')):
            with self.assertRaisesRegex(ValueError,'FK not allowed'):self.db.confirm(self.cid,p['token'])
        self.assertEqual(self.rows(),before)
        p=self.batch([self.change(0,'qty','10')]);self.store.save_connection({'id':self.cid,'name':'changed'})
        with self.assertRaises(ValueError):self.db.confirm(self.cid,p['token'])
        self.assertEqual(self.rows(),before)


if __name__=='__main__':unittest.main()
