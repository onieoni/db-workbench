import hashlib
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

class NativePublishTests(unittest.TestCase):
    def test_checks_assets_before_upload_and_sets_minimum_os_label(self):
        from tools.publish_native_assets import publish
        with tempfile.TemporaryDirectory() as temp:
            root=Path(temp);name='DB-Workbench-0.2.0-macos-arm64.zip'
            (root/name).write_bytes(b'native')
            (root/(name+'.json')).write_text(json.dumps({'version':'0.2.0','architecture':'arm64','minimumMacOS':'14.0'}))
            (root/(name+'.sha256')).write_text(hashlib.sha256(b'native').hexdigest()+'  '+name+'\n')
            with patch('tools.publish_native_assets.subprocess.run') as run:
                publish('v0.2.0',root)
                self.assertIn(str(root/name)+'#macOS >= 14.0',run.call_args.args[0])
            (root/name).write_bytes(b'corrupt')
            with patch('tools.publish_native_assets.subprocess.run') as run, self.assertRaises(ValueError):
                publish('v0.2.0',root)
            run.assert_not_called()
