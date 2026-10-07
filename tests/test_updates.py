import hashlib,json,subprocess,tempfile,unittest
from pathlib import Path
from unittest.mock import patch
from dbworkbench.updates import Updates

def release(version='0.2.0'):
    return {'tag_name':'v'+version,'draft':False,'prerelease':False,'body':'변경 내용 <script>test</script>',
            'assets':[{'name':'db-workbench-'+version+'.zip','size':100,'state':'uploaded'},{'name':'SHA256SUMS','size':200,'state':'uploaded'}]}

class UpdateTests(unittest.TestCase):
    def setUp(self):
        p=patch('dbworkbench.updates.shutil.which',return_value='/usr/bin/gh');p.start();self.addCleanup(p.stop)
    def test_private_release_and_numeric_versions(self):
        for current,latest,status in [('0.9.0','0.10.0','available'),('1.0.0','0.10.0','current'),('0.2.0','0.2.0','current')]:
            with self.subTest(current=current),patch('dbworkbench.updates.subprocess.run',return_value=subprocess.CompletedProcess([],0,json.dumps(release(latest)),'')) as run:
                result=Updates(current=current).check()
                self.assertEqual(result['status'],status)
                self.assertEqual(result['releaseUrl'],'https://github.com/onieoni/db-workbench/releases/tag/v'+latest)
                self.assertNotIn('token',json.dumps(result).lower())
                self.assertEqual(run.call_args.args[0][1:3],['api','repos/onieoni/db-workbench/releases/latest'])
    def test_errors_do_not_expose_cli_stderr_or_claim_current(self):
        with patch('dbworkbench.updates.subprocess.run',return_value=subprocess.CompletedProcess([],1,'','SECRET_TOKEN')):
            result=Updates().check()
        self.assertEqual(result['status'],'unavailable');self.assertNotIn('SECRET_TOKEN',json.dumps(result))
    def test_missing_cli_and_timeout(self):
        with patch('dbworkbench.updates.shutil.which',return_value=None):self.assertEqual(Updates().check()['status'],'unavailable')
        with patch('dbworkbench.updates.subprocess.run',side_effect=subprocess.TimeoutExpired('gh',15)):
            self.assertEqual(Updates().check()['status'],'unavailable')
    def test_incomplete_unstable_malformed_and_oversized_release_rejected(self):
        for value in [release('../bad'),{**release(),'draft':True},{**release(),'prerelease':True},{**release(),'assets':[]},{**release(),'tag_name':'v01.2.3'},[],{**release(),'assets':[{'name':'db-workbench-0.2.0.zip','size':1000000000},{'name':'SHA256SUMS','size':1}]}]:
            with self.subTest(value=value),patch('dbworkbench.updates.subprocess.run',return_value=subprocess.CompletedProcess([],0,json.dumps(value),'')):
                self.assertEqual(Updates().check()['status'],'unavailable')
    def test_cache_and_manual_throttle(self):
        with patch('dbworkbench.updates.subprocess.run',return_value=subprocess.CompletedProcess([],0,json.dumps(release()),'')) as run:
            updater=Updates();updater.check();updater.check();updater.check(force=True)
            self.assertEqual(run.call_count,1)
    def test_download_is_verified_and_does_not_install(self):
        data=b'synthetic archive';name='db-workbench-0.2.0.zip'
        def run(args,**kwargs):
            if args[1]=='api':return subprocess.CompletedProcess(args,0,json.dumps(release()),'')
            directory=Path(args[args.index('--dir')+1]);(directory/name).write_bytes(data)
            (directory/'SHA256SUMS').write_text(hashlib.sha256(data).hexdigest()+'  '+name+'\n')
            return subprocess.CompletedProcess(args,0,'','')
        with patch('dbworkbench.updates.subprocess.run',side_effect=run):
            updater=Updates(current='0.1.0');updater.check();filename,body=updater.download('0.2.0')
            self.assertEqual((filename,body),(name,data))
            with self.assertRaises(ValueError):updater.download('../other')
    def test_checksum_mismatch_and_failed_download(self):
        def run(args,**kwargs):
            if args[1]=='api':return subprocess.CompletedProcess(args,0,json.dumps(release()),'')
            directory=Path(args[args.index('--dir')+1]);(directory/'db-workbench-0.2.0.zip').write_bytes(b'changed')
            (directory/'SHA256SUMS').write_text('0'*64+'  db-workbench-0.2.0.zip\n')
            return subprocess.CompletedProcess(args,0,'','')
        with patch('dbworkbench.updates.subprocess.run',side_effect=run):
            updater=Updates();updater.check()
            with self.assertRaisesRegex(ValueError,'무결성'):updater.download('0.2.0')
        with patch('dbworkbench.updates.subprocess.run',return_value=subprocess.CompletedProcess([],1,'','SECRET_TOKEN')):
            with self.assertRaises(ValueError) as err:updater.download('0.2.0')
            self.assertNotIn('SECRET_TOKEN',str(err.exception))
