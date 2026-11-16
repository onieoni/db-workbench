import tempfile
import os
import unittest
from unittest.mock import patch
from pathlib import Path


class MacPackageTests(unittest.TestCase):
    def test_deployment_versions_ignore_library_version_numbers(self):
        from tools.build_macos import deployment_versions
        commands = '''Load command 0
          cmd LC_ID_DYLIB
          current version 999.0.0
Load command 1
          cmd LC_BUILD_VERSION
          platform 1
          minos 26.0
          sdk 26.5
Load command 2
          cmd LC_VERSION_MIN_MACOSX
          version 11.0
          sdk 12.0
'''
        self.assertEqual(deployment_versions(commands), [(26, 0), (11, 0)])
    def test_codesign_uses_a_fixed_identity_when_configured(self):
        from tools.build_macos import codesign_args
        with patch.dict(os.environ, {}, clear=False):
            os.environ.pop('DBW_CODESIGN_IDENTITY', None); os.environ.pop('DBW_CODESIGN_KEYCHAIN', None)
            self.assertEqual(codesign_args(), ['codesign', '--force', '--sign', '-'], 'ad-hoc without a configured identity')
        self.assertEqual(codesign_args('DB Workbench Code Signing', '/tmp/k.keychain-db'),
                         ['codesign', '--force', '--sign', 'DB Workbench Code Signing', '--keychain', '/tmp/k.keychain-db'])
        with patch.dict(os.environ, {'DBW_CODESIGN_IDENTITY': ' ABC123 ', 'DBW_CODESIGN_KEYCHAIN': ''}):
            self.assertEqual(codesign_args(), ['codesign', '--force', '--sign', 'ABC123'])

    def test_assets_exclude_local_state_and_documents(self):
        from tools.build_macos import stage_assets
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory) / 'source'
            static = root / 'dbworkbench/static'
            static.mkdir(parents=True)
            for name in ('index.html', 'app.js', 'style.css', 'sql-completion.js', 'editor-completion.js',
                         'conversation.js', 'result-grid.js', 'updates.js', 'memory.js', 'documents.js', 'diagnostics.js', 'er-diagram.js', 'worksheets.js', 'editor-highlight.js', 'theme-boot.js', 'dialects.json', 'ui/index.html', 'ui/app.js'):
                (static / name).parent.mkdir(exist_ok=True)
                (static / name).write_text('synthetic asset')
            for name in ('credentials.json', 'notes.md', '.env', 'connections.json'):
                (static / name).write_text('private data')
            output = Path(directory) / 'staged'
            stage_assets(root, output)
            staged = [p for p in output.rglob('*') if p.is_file()]
            self.assertEqual(len(staged), 18)
            self.assertEqual((output / 'dialects.json').read_text(), 'synthetic asset')
            self.assertTrue((output / 'result-grid.js').is_file())
            self.assertTrue((output / 'ui/app.js').is_file())
            self.assertFalse(any(p.read_text() == 'private data' for p in staged))

    def test_symlink_assets_are_rejected_before_copy(self):
        from tools.build_macos import stage_assets
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory) / 'source'
            static = root / 'dbworkbench/static'
            static.mkdir(parents=True)
            secret = Path(directory) / 'private'; secret.write_text('private')
            (static / 'index.html').symlink_to(secret)
            output = Path(directory) / 'staged'
            with self.assertRaises(ValueError):
                stage_assets(root, output)
            self.assertFalse(output.exists())
