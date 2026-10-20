"""Dump backup/restore through stub vendor tools: no password on argv, 0600 option file, scope and file checks."""
import json
import os
import stat
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from dbworkbench import dumps
from dbworkbench.store import Store
from dbworkbench.database import Database

STUB='''#!%s
import json,os,sys,stat
args=sys.argv[1:];info={'argv':args,'pgpassword':os.environ.get('PGPASSWORD')}
for a in args:
    if a.startswith('--defaults-extra-file='):
        p=a.split('=',1)[1];info['mode']=oct(stat.S_IMODE(os.stat(p).st_mode));info['options']=open(p).read()
if '--version' in args:print(os.path.basename(sys.argv[0])+' (PostgreSQL) '+os.environ.get('STUB_VERSION','16.4'));sys.exit(0)
if '--file=-' in args:
    print('' if os.environ.get('STUB_NORESTRICT') else '\\\\restrict abc');print('SET transaction_timeout = 0;');print('CREATE TABLE app.t (id int);');sys.exit(0)
if os.environ.get('STUB_FAIL'):sys.stderr.write('denied for '+os.environ.get('STUB_FAIL'));sys.exit(2)
if '--list' in args:print('1; 1259 16390 TABLE app items owner\\n4; 2606 1 CONSTRAINT app items items_pkey owner\\n2; 0 0 TABLE DATA app items owner\\n3; 1259 1 TABLE other x owner');sys.exit(0)
if not sys.stdin.isatty():
    data=sys.stdin.buffer.read();info['stdin']=len(data)
open(os.environ['STUB_LOG'],'a').write(json.dumps(info)+'\\n')
sys.stdout.write('-- dump\\n'*5)
'''

class DumpTools(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.bin=Path(self.tmp.name)/'bin';self.bin.mkdir();self.log=Path(self.tmp.name)/'log'
        for name in ('mariadb-dump','mariadb','pg_dump','pg_restore','psql'):
            p=self.bin/name;p.write_text(STUB%sys.executable);p.chmod(0o700)
        self.env=patch.dict(os.environ,{'PATH':'/nonexistent','STUB_LOG':str(self.log)});self.env.start()
        self.dirs=patch.object(dumps,'SEARCH_DIRS',[str(self.bin)]);self.dirs.start()
    def tearDown(self):self.dirs.stop();self.env.stop();self.tmp.cleanup()
    def calls(self):return [json.loads(l) for l in self.log.read_text().splitlines()]
    def config(self,engine='mariadb',**extra):
        return {'engine':engine,'host':'db.local','port':3306 if engine=='mariadb' else 5432,'user':'u','database':'app','name':'개발 DB','allowedSchemas':['app'],**extra}

    def test_mariadb_dump_keeps_password_in_private_option_file(self):
        out=b''.join(dumps.dump(self.config(),'p"w\\x','app'))
        self.assertEqual(out,b'-- dump\n'*5);call=self.calls()[0]
        self.assertNotIn('p"w\\x',' '.join(call['argv']));self.assertEqual(call['mode'],'0o600')
        self.assertIn('password="p\\"w\\\\x"',call['options']);self.assertIn('host="db.local"',call['options'])
        self.assertEqual(call['argv'][-1],'app');self.assertIn('--single-transaction',call['argv'])
        self.assertIn('[client-mariadb]\nskip-ssl',call['options'],'TLS-off connections must not hit the MariaDB 11.4+ TLS default')
        self.assertFalse(Path(call['argv'][0].split('=',1)[1]).exists(),'option file is removed afterwards')

    def test_postgres_dump_uses_env_password_and_custom_format(self):
        b''.join(dumps.dump(self.config('postgres'),'secret','app'));call=self.calls()[0]
        self.assertEqual(call['pgpassword'],'secret');self.assertNotIn('secret',' '.join(call['argv']))
        self.assertIn('--format=custom',call['argv']);self.assertIn('--schema=app',call['argv'])

    def test_failure_is_reported_without_password_and_scope_is_checked(self):
        with patch.dict(os.environ,{'STUB_FAIL':'secret'}),self.assertRaises(ValueError) as e:b''.join(dumps.dump(self.config('postgres'),'secret','app'))
        self.assertIn('[REDACTED]',str(e.exception));self.assertNotIn('secret',str(e.exception))
        with self.assertRaisesRegex(ValueError,'허용한'):next(dumps.dump(self.config(),'x','mysql'))

    def test_missing_tool_names_install_command(self):
        with patch.object(dumps,'SEARCH_DIRS',[]),self.assertRaisesRegex(ValueError,'brew install libpq'):dumps.tool('postgres','dump')

    def test_mariadb_restore_file_checks_and_run(self):
        f=Path(self.tmp.name)/'d.sql';f.write_bytes(b'DROP TABLE IF EXISTS `a`;\nCREATE TABLE `a` (id int);\nINSERT INTO `a` VALUES (1);\n')
        self.assertEqual(dumps.summary(self.config(),'app',str(f))['rows'],[['DROP TABLE',1],['CREATE TABLE',1],['INSERT',1]])
        for bad in (b'USE `other`;\n',b'CREATE DATABASE x;\n',b"LOAD DATA LOCAL INFILE '/etc/passwd' INTO TABLE a;\n",b'\\! rm -rf /\n',b'system ls\n'):
            g=Path(self.tmp.name)/'bad.sql';g.write_bytes(b'SELECT 1;\n'+bad)
            with self.assertRaises(ValueError,msg=bad):dumps.summary(self.config(),'app',str(g))
        dumps.restore(self.config(),'pw',  'app',str(f));call=self.calls()[0]
        self.assertIn('--sandbox',call['argv']);self.assertIn('--database=app',call['argv']);self.assertEqual(call['stdin'],f.stat().st_size)

    def test_postgres_restore_requires_archive_with_schema(self):
        plain=Path(self.tmp.name)/'d.sql';plain.write_text('SELECT 1;')
        with self.assertRaisesRegex(ValueError,'사용자 지정 형식'):dumps.summary(self.config('postgres'),'app',str(plain))
        archive=Path(self.tmp.name)/'d.dump';archive.write_bytes(b'PGDMP rest')
        self.assertEqual(dumps.summary(self.config('postgres'),'app',str(archive))['rows'],[['CONSTRAINT',1],['TABLE',1],['TABLE DATA',1]])
        dumps.restore(self.config('postgres'),'pw','app',str(archive));call=self.calls()[0]
        self.assertEqual(call['argv'][-1],str(archive));self.assertIn('--single-transaction',call['argv']);self.assertEqual(call['pgpassword'],'pw')

    def test_new_pg_restore_against_old_server_goes_through_psql_without_transaction_timeout(self):
        archive=Path(self.tmp.name)/'d.dump';archive.write_bytes(b'PGDMP rest')
        with patch.dict(os.environ,{'STUB_VERSION':'18.6'}):
            dumps.restore(self.config('postgres'),'pw','app',str(archive),server_major=16)
            [call]=self.calls();self.assertEqual(call['argv'][-2:],['--single-transaction','--dbname=app'])
            self.assertEqual(call['stdin'],len(b'\\restrict abc\nCREATE TABLE app.t (id int);\n'),'only the transaction_timeout line is dropped')
            with patch.dict(os.environ,{'STUB_NORESTRICT':'1'}),self.assertRaisesRegex(ValueError,'restrict'):
                dumps.restore(self.config('postgres'),'pw','app',str(archive),server_major=16)
            dumps.restore(self.config('postgres'),'pw','app',str(archive),server_major=17)
            self.assertIn('--clean',self.calls()[-1]['argv'],'same-or-newer servers use pg_restore directly')

class RestoreFlow(unittest.TestCase):
    def test_preview_holds_password_and_confirm_needs_production_name_then_removes_file(self):
        with tempfile.TemporaryDirectory() as tmp:
            store=Store(Path(tmp)/'state');db=Database(store)
            cid=store.save_connection({'host':'localhost','engine':'mariadb','database':'app','name':'운영','environment':'production','allowWrites':True})['id']
            f=Path(tmp)/'up';f.write_bytes(b'CREATE TABLE a (id int);\n')
            with patch.object(db,'test_config',return_value={'version':'10.11.9-MariaDB'}),patch.object(dumps,'tool'),patch.object(dumps,'restore',return_value={'affectedRows':0,'restored':True}) as run:
                p=db.restore_preview(cid,'app',str(f),'d.sql','dummy-secret-value')
                self.assertEqual((p['kind'],p['requiresConfirmName']),('restore',True));self.assertNotIn('dummy-secret-value',json.dumps(p))
                with self.assertRaisesRegex(ValueError,'연결 이름'):db.confirm(cid,p['token'],'x')
                self.assertEqual(db.confirm(cid,p['token'],'운영'),{'affectedRows':0,'restored':True})
                self.assertEqual(run.call_args.args[1:],('dummy-secret-value','app',str(f),10));self.assertFalse(f.exists())
            readonly=store.save_connection({'host':'localhost','engine':'mariadb','database':'app','allowWrites':False})['id']
            with self.assertRaisesRegex(ValueError,'변경을 허용'):db.restore_preview(readonly,'app',str(f),'d.sql','pw')

if __name__=='__main__':unittest.main()

class UploadHttp(unittest.TestCase):
    def test_upload_needs_app_header_and_octet_stream_and_is_private(self):
        import threading,urllib.request,urllib.error
        from dbworkbench.server import make_server
        with tempfile.TemporaryDirectory() as tmp:
            server=make_server(tmp,0);threading.Thread(target=server.serve_forever,daemon=True).start()
            try:
                url='http://127.0.0.1:'+str(server.server_port)
                post=lambda path,body,headers:urllib.request.urlopen(urllib.request.Request(url+path,data=body,headers=headers))
                cid=json.load(post('/api/connections',json.dumps({'host':'localhost','database':'app'}).encode(),{'X-DB-Workbench':'1','Content-Type':'application/json'}))['id']
                path='/api/connections/'+cid+'/restore-upload?schema=app&name=d.sql'
                for headers in ({'Content-Type':'application/octet-stream'},{'X-DB-Workbench':'1','Content-Type':'text/plain'}):
                    with self.assertRaises(urllib.error.HTTPError,msg=headers):post(path,b'x',headers)
                upload=json.load(post(path,b'CREATE TABLE a (id int);\n',{'X-DB-Workbench':'1','Content-Type':'application/octet-stream'}))['upload']
                stored=Path(server.app.uploads[upload][1]);self.assertEqual(stat.S_IMODE(stored.stat().st_mode),0o600);self.assertEqual(stored.read_bytes(),b'CREATE TABLE a (id int);\n')
                with self.assertRaises(urllib.error.HTTPError):post('/api/connections/'+cid+'/restore-preview',json.dumps({'upload':'nope'}).encode(),{'X-DB-Workbench':'1','Content-Type':'application/json'})
            finally:server.shutdown();server.server_close()
