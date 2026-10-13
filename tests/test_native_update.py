import hashlib
import json
import plistlib
import stat
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch
from dbworkbench.updates import Updates


class NativeUpdateTests(unittest.TestCase):
    def test_native_asset_selection_and_source_release_not_installable(self):
        from dbworkbench.native_update import NativeTarget
        target = NativeTarget('arm64', (26, 0))
        name = 'DB-Workbench-0.2.0-macos-arm64.zip'
        release = {'tag_name':'v0.2.0','draft':False,'prerelease':False,'assets':[
            {'name':n,'size':100,'state':'uploaded','label':'macOS >= 14.0'} for n in (name, name+'.sha256')]}
        with patch.object(Updates, '_run', return_value=json.dumps(release)):
            value = Updates(current='0.1.0', native_target=target).check()
            self.assertTrue(value['installable'])
        release['assets'][0]['label']='macOS >= 99.0'
        with patch.object(Updates, '_run', return_value=json.dumps(release)):
            self.assertFalse(Updates(current='0.1.0', native_target=target).check()['installable'])
        release['assets'][0]['label']='macOS >= 14.0'
        release['assets'][0]['name'] = 'db-workbench-0.2.0.zip'
        with patch.object(Updates, '_run', return_value=json.dumps(release)):
            self.assertFalse(Updates(current='0.1.0', native_target=target).check()['installable'])

    def test_archive_paths_links_and_duplicates(self):
        from dbworkbench.native_update import validate_archive
        cases = [[('../outside', b'x', False)], [('/absolute', b'x', False)],
                 [('DB Workbench.app/../outside', b'x', False)],
                 [('DB Workbench.app/link', b'../../outside', True)],
                 [('DB Workbench.app/link', b'Contents', True), ('DB Workbench.app/link/file', b'x', False)],
                 [('DB Workbench.app/A', b'x', False), ('DB Workbench.app/a', b'y', False)]]
        with tempfile.TemporaryDirectory() as temp:
            archive = Path(temp)/'update.zip'
            for entries in cases:
                with zipfile.ZipFile(archive,'w') as out:
                    for name, body, link in entries:
                        info=zipfile.ZipInfo(name);info.create_system=3
                        info.external_attr=((stat.S_IFLNK|0o777) if link else (stat.S_IFREG|0o644))<<16
                        out.writestr(info, body)
                with self.subTest(entries=entries), self.assertRaises(ValueError):validate_archive(archive)
            with zipfile.ZipFile(archive,'w') as out:
                out.writestr('DB Workbench.app/Contents/Info.plist', b'ok')
            validate_archive(archive)
            with patch('dbworkbench.native_update.MAX_EXPANDED',1), self.assertRaises(ValueError):validate_archive(archive)

    def test_bundle_identity_version_os_and_links(self):
        from dbworkbench.native_update import NativeTarget, validate_bundle
        with tempfile.TemporaryDirectory() as temp:
            app=Path(temp)/'DB Workbench.app';contents=app/'Contents';(contents/'MacOS').mkdir(parents=True)
            (contents/'MacOS/DBWorkbench').write_bytes(b'fixture')
            info={'CFBundleIdentifier':'com.onieoni.dbworkbench','CFBundleShortVersionString':'0.2.0',
                  'CFBundleExecutable':'DBWorkbench','LSMinimumSystemVersion':'14.0'}
            def save(): (contents/'Info.plist').write_bytes(plistlib.dumps(info))
            save()
            with patch('dbworkbench.native_update.subprocess.run') as run:
                run.return_value.returncode=0;run.return_value.stdout='arm64'
                validate_bundle(app,'0.2.0',NativeTarget('arm64',(26,0)))
                info['LSMinimumSystemVersion']='99.0';save()
                with self.assertRaises(ValueError):validate_bundle(app,'0.2.0',NativeTarget('arm64',(26,0)))
                info['LSMinimumSystemVersion']='14.0';info['CFBundleIdentifier']='wrong';save()
                with self.assertRaises(ValueError):validate_bundle(app,'0.2.0',NativeTarget('arm64',(26,0)))
                info['CFBundleIdentifier']='com.onieoni.dbworkbench';save()
                (contents/'escape').symlink_to('/tmp')
                with self.assertRaises(ValueError):validate_bundle(app,'0.2.0',NativeTarget('arm64',(26,0)))

    def test_native_download_checksum_and_newer_only(self):
        from dbworkbench.native_update import NativeTarget
        updater=Updates(current='0.1.0',native_target=NativeTarget('arm64',(26,0)))
        updater.value={'latestVersion':'0.2.0','status':'available'}
        name='DB-Workbench-0.2.0-macos-arm64.zip'
        def download(args, **kwargs):
            root=Path(args[args.index('--dir')+1]);(root/name).write_bytes(b'archive')
            (root/(name+'.sha256')).write_text(hashlib.sha256(b'archive').hexdigest()+'  '+name+'\n')
        with tempfile.TemporaryDirectory() as temp, patch.object(updater,'_run',side_effect=download):
            path=updater.download_native('0.2.0',Path(temp))
            self.assertEqual(path.read_bytes(),b'archive')
            with self.assertRaises(ValueError):updater.download_native('0.1.0',Path(temp))
            (Path(temp)/(name+'.sha256')).write_text('bad')
            with patch.object(updater,'_run'), self.assertRaises(ValueError):updater.download_native('0.2.0',Path(temp))
