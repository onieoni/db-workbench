"""Verify release ZIP using the same validation/extraction as the updater; no installation."""
import hashlib
import json
from pathlib import Path
import platform
import shutil
import sys
import tempfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from dbworkbench.native_update import NativeTarget, prepare_native


def verify(archive):
    archive = Path(archive).resolve()
    metadata = json.loads(archive.with_name(archive.name + '.json').read_text())
    target = NativeTarget(platform.machine(), tuple(map(int, platform.mac_ver()[0].split('.'))))
    class LocalArchive:
        native_target = target
        def download_native(self, version, directory):
            digest = hashlib.sha256(archive.read_bytes()).hexdigest()
            if archive.with_name(archive.name+'.sha256').read_text().strip() != digest+'  '+archive.name:
                raise ValueError('Native archive checksum mismatch')
            output = Path(directory)/archive.name;shutil.copyfile(archive, output);return output
    with tempfile.TemporaryDirectory(prefix='dbw-archive-check-') as root:
        prepare_native(LocalArchive(), metadata['version'], Path(root))
    print('Native archive extraction, metadata, architecture and signature passed')

if __name__ == '__main__': verify(sys.argv[1])
