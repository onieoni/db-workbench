import hashlib,shutil,subprocess,sys,tempfile,unittest,zipfile
from pathlib import Path
from tools.package_release import build,ROOT
from dbworkbench.version import __version__

class PackageTests(unittest.TestCase):
    def test_allowlist_checksum_and_runnable_archive(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory)/'source';root.mkdir()
            shutil.copytree(ROOT/'dbworkbench',root/'dbworkbench')
            for name in ('README.md','start.command','requirements.txt','requirements.lock'):shutil.copyfile(ROOT/name,root/name)
            (root/'dbworkbench/static/ui').mkdir(parents=True,exist_ok=True)
            for name in ('index.html','app.js'):(root/'dbworkbench/static/ui'/name).write_text('built UI')
            (root/'dbworkbench'/'secret.json').write_text('not distributable')
            (root/'.env').write_text('not distributable')
            (root/'.netrc').write_text('synthetic secret')
            (root/'dbworkbench'/'memory').mkdir()
            (root/'dbworkbench'/'memory'/'1.md').write_text('private memory')
            (root/'dbworkbench'/'memory-manifest.json').write_text('{}')
            (root/'config.json').write_text('not distributable')
            archive=build(root,Path(directory)/'dist','v'+__version__)
            self.assertEqual((archive.parent/'SHA256SUMS').read_text().strip(),hashlib.sha256(archive.read_bytes()).hexdigest()+'  '+archive.name)
            with zipfile.ZipFile(archive) as z:
                self.assertTrue(any(n.endswith('/static/ui/app.js') for n in z.namelist()))
                self.assertTrue(any(n.endswith('/static/ui/index.html') for n in z.namelist()))
                self.assertFalse(any('/memory/' in n or '.netrc' in n or 'memory-manifest' in n for n in z.namelist()))
                self.assertTrue(any(n.endswith('/static/dialects.json') for n in z.namelist()))
                self.assertFalse(any((n.endswith('.json') and not n.endswith('/static/dialects.json')) or '/.env' in n or '__pycache__' in n for n in z.namelist()))
                z.extractall(Path(directory)/'unpacked')
            result=subprocess.run([sys.executable,'-m','dbworkbench','--help'],cwd=Path(directory)/'unpacked'/archive.stem,capture_output=True,text=True)
            self.assertEqual(result.returncode,0,result.stderr)
    def test_tag_mismatch_missing_ui_and_source_symlink_rejected(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);(root/'dbworkbench').mkdir()
            shutil.copyfile(ROOT/'dbworkbench/version.py',root/'dbworkbench/version.py')
            with self.assertRaises(ValueError):build(root,root/'dist','v99.0.0')
            with self.assertRaisesRegex(ValueError,'npm run build'):build(root,root/'dist','v'+__version__)
            (root/'dbworkbench/static/ui').mkdir(parents=True)
            for name in ('index.html','app.js'):(root/'dbworkbench/static/ui'/name).write_text('built UI')
            (root/'README.md').symlink_to(ROOT/'README.md')
            with self.assertRaises(ValueError):build(root,root/'dist','v'+__version__)
