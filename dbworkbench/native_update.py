"""Bounded native release staging. Installation belongs exclusively to the native host."""
from dataclasses import dataclass
import os
from pathlib import Path, PurePosixPath
import plistlib
import posixpath
import re
import shutil
import stat
import subprocess
import unicodedata
import zipfile

MAX_EXPANDED = 2 * 1024**3
MAX_ENTRIES = 50000
APP = 'DB Workbench.app'

@dataclass(frozen=True)
class NativeTarget:
    arch: str
    macos: tuple

    def __post_init__(self):
        if self.arch not in ('arm64', 'x86_64') or not self.macos or any(type(x) is not int or x < 0 for x in self.macos):
            raise ValueError('지원하지 않는 Mac 환경입니다.')


def validate_archive(archive):
    with zipfile.ZipFile(archive) as bundle:
        entries = bundle.infolist()
        if not entries or len(entries) > MAX_ENTRIES or sum(i.file_size for i in entries) > MAX_EXPANDED:
            raise ValueError('업데이트 압축 크기가 허용 범위를 넘었습니다.')
        paths = {}; links = set()
        for entry in entries:
            name = entry.filename.rstrip('/')
            parts = name.split('/')
            kind = stat.S_IFMT(entry.external_attr >> 16)
            if (parts[0] != APP or any(p in ('', '.', '..') for p in parts) or '\\' in name
                    or any(ord(c) < 32 for c in name) or entry.flag_bits & 1
                    or kind not in (0, stat.S_IFREG, stat.S_IFDIR, stat.S_IFLNK)):
                raise ValueError('안전하지 않은 업데이트 압축 경로입니다.')
            key = unicodedata.normalize('NFC', name).casefold()
            if key in paths:
                raise ValueError('중복 업데이트 경로입니다.')
            paths[key] = name
            if kind == stat.S_IFLNK:
                if entry.file_size > 4096: raise ValueError('업데이트 링크가 너무 깁니다.')
                target = bundle.read(entry).decode('utf-8')
                resolved = posixpath.normpath(posixpath.join(posixpath.dirname(name), target))
                if target.startswith('/') or '\\' in target or not resolved.startswith(APP + '/'):
                    raise ValueError('앱 외부를 가리키는 업데이트 링크입니다.')
                links.add(key)
        for key in paths:
            if any(str(parent) in links for parent in PurePosixPath(key).parents):
                raise ValueError('링크 아래에 압축 파일을 쓸 수 없습니다.')


def validate_bundle(app, version, target):
    app = Path(app)
    root = app.resolve()
    if app.is_symlink(): raise ValueError('앱 경로가 링크입니다.')
    for directory, directories, files in os.walk(app, followlinks=False):
        for name in directories + files:
            path = Path(directory) / name
            if path.is_symlink():
                try: path.resolve(strict=True).relative_to(root)
                except (ValueError, OSError, RuntimeError): raise ValueError('앱 외부 또는 잘못된 링크입니다.') from None
    try:
        info = plistlib.loads((app / 'Contents/Info.plist').read_bytes())
        minimum = info['LSMinimumSystemVersion']
        if not re.fullmatch(r'\d+(?:\.\d+){0,2}', minimum): raise ValueError()
        floor = tuple(map(int, minimum.split('.')))
        if (info['CFBundleIdentifier'] != 'com.onieoni.dbworkbench'
                or info['CFBundleShortVersionString'] != version
                or info['CFBundleExecutable'] != 'DBWorkbench'
                or (floor + (0,)*3)[:3] > (target.macos + (0,)*3)[:3]): raise ValueError()
    except (KeyError, TypeError, ValueError, OSError, plistlib.InvalidFileException):
        raise ValueError('앱 버전, 식별자 또는 macOS 호환성을 확인하세요.') from None
    for command in (['/usr/bin/lipo', '-archs', str(app/'Contents/MacOS/DBWorkbench')],
                    ['/usr/bin/codesign', '--verify', '--deep', '--strict', str(app)]):
        result = subprocess.run(command, capture_output=True, text=True, timeout=60)
        if result.returncode or (command[0].endswith('lipo') and target.arch not in result.stdout.split()):
            raise ValueError('앱 아키텍처 또는 코드 서명 검증에 실패했습니다.')


def prepare_native(updates, version, directory):
    directory = Path(directory)
    output = directory / 'extracted'
    output.mkdir(mode=0o700)
    try:
        archive = updates.download_native(version, directory)
        validate_archive(archive)
        with zipfile.ZipFile(archive) as bundle:
            for entry in bundle.infolist():
                destination = output / entry.filename
                mode = entry.external_attr >> 16
                destination.parent.mkdir(parents=True, exist_ok=True)
                if entry.is_dir(): destination.mkdir(exist_ok=True)
                elif stat.S_ISLNK(mode): destination.symlink_to(bundle.read(entry).decode('utf-8'))
                else:
                    with bundle.open(entry) as source, destination.open('xb') as dest:
                        shutil.copyfileobj(source, dest, length=1024*1024)
                    destination.chmod(0o755 if mode & 0o111 else 0o644)
        app = output / APP
        validate_bundle(app, version, updates.native_target)
        return app
    except Exception:
        shutil.rmtree(output)
        raise
