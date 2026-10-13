"""Upload already verified native assets to an existing draft release (CI only)."""
import hashlib
import json
from pathlib import Path
import re
import subprocess
import sys


def publish(tag, root):
    if not re.fullmatch(r'v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)', tag):
        raise ValueError('Invalid release tag')
    root = Path(root)
    name = 'DB-Workbench-' + tag[1:] + '-macos-arm64.zip'
    archive = root/name; checksum = root/(name+'.sha256'); metadata = root/(name+'.json')
    if any(p.is_symlink() or not p.is_file() for p in (archive,checksum,metadata)):
        raise ValueError('Missing native release assets')
    info = json.loads(metadata.read_text())
    minimum = info.get('minimumMacOS','')
    if (info.get('version') != tag[1:] or info.get('architecture') != 'arm64'
            or not re.fullmatch(r'\d+(?:\.\d+){0,2}',minimum)):
        raise ValueError('Invalid native metadata')
    if checksum.read_text().strip() != hashlib.sha256(archive.read_bytes()).hexdigest()+'  '+name:
        raise ValueError('Native archive checksum mismatch')
    subprocess.run(['gh','release','upload',tag,str(archive)+'#macOS >= '+minimum,str(checksum)],check=True)

if __name__ == '__main__': publish(sys.argv[1],Path(sys.argv[2]))
