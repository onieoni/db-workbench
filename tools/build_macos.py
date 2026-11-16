"""Build a self-contained native macOS app and a drag-to-Applications disk image.

Run with a dedicated venv containing tools/macos/requirements-build.lock.
Only explicit web assets and imported application code enter the bundle.
"""
import argparse
import hashlib
import json
from importlib import metadata
import os
from pathlib import Path
import platform
import plistlib
import re
import shutil
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]
ASSETS = ('index.html', 'app.js', 'style.css', 'sql-completion.js', 'editor-completion.js',
          'conversation.js', 'result-grid.js', 'updates.js', 'memory.js', 'documents.js', 'diagnostics.js', 'er-diagram.js', 'worksheets.js', 'editor-highlight.js', 'theme-boot.js', 'dialects.json',
          'ui/index.html', 'ui/app.js')  # ui/: `npm run build` in frontend/


def stage_assets(root, output):
    sources = [root / 'dbworkbench/static' / name for name in ASSETS]
    for source in sources:
        if (not source.is_file() or source.is_symlink()
                or any((root / parent).is_symlink() for parent in source.relative_to(root).parents)):
            raise ValueError('App assets must be regular files: ' + source.name)
    output.mkdir(parents=True)
    for name, source in zip(ASSETS, sources):
        (output / name).parent.mkdir(exist_ok=True)
        shutil.copyfile(source, output / name)


BUNDLE_ID = 'com.onieoni.dbworkbench'


def codesign_args(identity=None, keychain=None):
    """codesign flags for a fixed identity (DBW_CODESIGN_IDENTITY: certificate name or SHA-1), else ad-hoc.

    A fixed self-signed certificate gives every build the same designated requirement (identifier +
    certificate leaf). It has no Apple Team ID, so Keychain items stay bound to the build hash and macOS asks
    once per update; only Developer ID signing avoids that. It does not make the app trusted by Gatekeeper.
    """
    identity = identity if identity is not None else os.environ.get('DBW_CODESIGN_IDENTITY', '').strip()
    keychain = keychain if keychain is not None else os.environ.get('DBW_CODESIGN_KEYCHAIN', '').strip()
    args = ['codesign', '--force', '--sign', identity or '-']
    if identity and keychain:
        args += ['--keychain', keychain]
    return args


def sign(path, identifier=None):
    run(codesign_args() + (['--identifier', identifier] if identifier else []) + [path])


def run(args, **kwargs):
    subprocess.run([str(arg) for arg in args], check=True, **kwargs)


def deployment_versions(load_commands):
    versions = []
    for block in load_commands.split('Load command '):
        if 'cmd LC_BUILD_VERSION\n' in block:
            match = re.search(r'\bminos (\d+(?:\.\d+){0,2})', block)
        elif 'cmd LC_VERSION_MIN_MACOSX\n' in block:
            match = re.search(r'\bversion (\d+(?:\.\d+){0,2})', block)
        else:
            continue
        if match:
            versions.append(tuple(int(part) for part in match[1].split('.')))
    return versions


def minimum_macos(app, arch):
    minimum = (14, 0)
    magic = {b'\xfe\xed\xfa\xce', b'\xce\xfa\xed\xfe', b'\xfe\xed\xfa\xcf',
             b'\xcf\xfa\xed\xfe', b'\xca\xfe\xba\xbe', b'\xbe\xba\xfe\xca'}
    for path in app.rglob('*'):
        if not path.is_file() or path.is_symlink():
            continue
        with path.open('rb') as file:
            if file.read(4) not in magic:
                continue
        commands = subprocess.check_output(['otool', '-arch', arch, '-l', str(path)], text=True)
        versions = deployment_versions(commands)
        if not versions:
            raise ValueError('Cannot verify macOS deployment target: ' + str(path))
        minimum = max(minimum, *versions)
    return '.'.join(str(part) for part in minimum)


def build(output, app_only=False):
    if sys.platform != 'darwin':
        raise ValueError('Build on macOS using a native Python installation')
    arch = platform.machine()
    if arch not in ('arm64', 'x86_64'):
        raise ValueError('Unsupported Mac architecture')
    version = re.search(r"^__version__ = '([0-9]+\.[0-9]+\.[0-9]+)'$",
                        (ROOT / 'dbworkbench/version.py').read_text(), re.M)[1]
    output = output.resolve(); output.mkdir(parents=True, exist_ok=True)
    work = ROOT / 'build/macos'; work.mkdir(parents=True, exist_ok=True)
    env = dict(os.environ, PYINSTALLER_CONFIG_DIR=str(work / 'pyinstaller-cache'))
    with tempfile.TemporaryDirectory(prefix='package-', dir=work) as temporary:
        stage = Path(temporary)
        assets = stage / 'assets'; stage_assets(ROOT, assets)
        run([sys.executable, '-m', 'PyInstaller', '--noconfirm', '--clean', '--onedir',
             '--name', 'db-workbench-server', '--target-arch', arch, '--paths', ROOT,
             '--distpath', stage / 'frozen', '--workpath', stage / 'work', '--specpath', stage,
             '--add-data', str(assets) + ':dbworkbench/static',
             '--collect-submodules', 'sqlglot', '--collect-all', 'psycopg_binary',
             '--hidden-import', 'keyring.backends.macOS', ROOT / 'tools/macos/backend.py'], cwd=ROOT, env=env)
        app = stage / 'DB Workbench.app'
        contents = app / 'Contents'; resources = contents / 'Resources'; binary = contents / 'MacOS'
        resources.mkdir(parents=True); binary.mkdir()
        shutil.copytree(stage / 'frozen/db-workbench-server', resources / 'backend', symlinks=True)
        run(['xcrun', 'swiftc', '-module-cache-path', work / 'swift-cache', '-target', arch + '-apple-macos14.0',
             '-O', '-framework', 'AppKit', '-framework', 'WebKit',
             ROOT / 'tools/macos/UpdateCore.swift', ROOT / 'tools/macos/NativeUpdates.swift',
             ROOT / 'tools/macos/App.swift', ROOT / 'tools/macos/main.swift', '-o', binary / 'DBWorkbench'])
        run(['xcrun', 'swiftc', '-module-cache-path', work / 'swift-cache', '-target', arch + '-apple-macos14.0',
             '-O', '-framework', 'AppKit', ROOT / 'tools/macos/UpdateCore.swift',
             ROOT / 'tools/macos/UpdateHelper.swift', '-o', resources / 'UpdateHelper'])
        sign(resources / 'UpdateHelper', BUNDLE_ID + '.updatehelper')
        # The backend process reads saved DB passwords from the Keychain, so it needs the stable identity too.
        sign(resources / 'backend/db-workbench-server', BUNDLE_ID + '.backend')
        iconset = stage / 'AppIcon.iconset'
        run(['xcrun', 'swift', '-module-cache-path', work / 'swift-cache', ROOT / 'tools/macos/icon.swift', iconset])
        run(['iconutil', '-c', 'icns', iconset, '-o', resources / 'AppIcon.icns'])
        minimum = minimum_macos(app, arch)
        info = {'CFBundleName': 'DB Workbench', 'CFBundleDisplayName': 'DB Workbench',
                'CFBundleIdentifier': BUNDLE_ID, 'CFBundleExecutable': 'DBWorkbench',
                'CFBundlePackageType': 'APPL', 'CFBundleShortVersionString': version,
                'CFBundleVersion': version, 'CFBundleIconFile': 'AppIcon', 'LSMinimumSystemVersion': minimum,
                'NSHighResolutionCapable': True, 'NSPrincipalClass': 'NSApplication',
                'NSAppTransportSecurity': {'NSAllowsLocalNetworking': True},
                'NSHumanReadableCopyright': 'DB Workbench — local desktop build'}
        (contents / 'Info.plist').write_bytes(plistlib.dumps(info))
        installation = (ROOT / 'tools/macos/INSTALL.txt').read_text().replace('@ARCH@', arch).replace('@MIN_MACOS@', minimum)
        (resources / 'INSTALL.txt').write_text(installation)
        (resources / 'BUILD-INFO.txt').write_text('Version: ' + version + '\nArchitecture: ' + arch
            + '\nMinimum macOS: ' + minimum + '\nPython: ' + platform.python_version()
            + '\nSigning: ' + ('fixed self-signed certificate (' + os.environ['DBW_CODESIGN_IDENTITY'].strip() + ')'
                                if os.environ.get('DBW_CODESIGN_IDENTITY', '').strip() else 'ad-hoc') + '; not notarized\n')
        notices = ['DB Workbench bundles Python and the following third-party packages.\n']
        for dist in sorted(metadata.distributions(), key=lambda d: d.metadata['Name'].lower()):
            if dist.metadata['Name'].lower() in {'pip', 'pyinstaller', 'pyinstaller-hooks-contrib', 'altgraph', 'macholib', 'packaging', 'setuptools'}:
                continue
            notices.append('\n' + dist.metadata['Name'] + ' ' + dist.version + '\n')
            for file in dist.files or ():
                if 'license' in file.name.lower() or 'copying' in file.name.lower():
                    notices.append(dist.locate_file(file).read_text(errors='replace'))
        python_license = Path(sys.base_prefix) / 'LICENSE.txt'
        if python_license.is_file():
            notices.append('\nPython\n' + python_license.read_text())
        (resources / 'THIRD_PARTY_NOTICES.txt').write_text('\n'.join(notices))
        # PyInstaller signs its Mach-O dependencies. Seal the assembled app last.
        sign(app)
        run(['codesign', '--verify', '--deep', '--strict', app])
        destination = output / app.name
        if destination.exists():
            raise ValueError('Output app already exists; use a new output directory: ' + str(destination))
        shutil.copytree(app, destination, symlinks=True)
        archive = output / ('DB-Workbench-' + version + '-macos-' + arch + '.zip')
        if archive.exists():
            raise ValueError('Output update archive already exists')
        # No AppleDouble/resource-fork sidecars: the signed bundle uses ordinary files.
        run(['ditto', '-c', '-k', '--norsrc', '--keepParent', destination, archive])
        digest = hashlib.sha256(archive.read_bytes()).hexdigest()
        (output / (archive.name + '.json')).write_text(json.dumps({'minimumMacOS':minimum,'architecture':arch,'version':version}))
        (output / (archive.name + '.sha256')).write_text(digest + '  ' + archive.name + '\n')
        if app_only:
            return destination
        image_root = stage / 'image'; image_root.mkdir()
        shutil.copytree(app, image_root / app.name, symlinks=True)
        (image_root / 'Applications').symlink_to('/Applications')
        (image_root / '설치 안내.txt').write_text(installation)
        dmg = output / ('DB-Workbench-' + version + '-macos-' + arch + '.dmg')
        if dmg.exists():
            raise ValueError('Output disk image already exists')
        run(['hdiutil', 'create', '-volname', 'DB Workbench', '-srcfolder', image_root,
             '-format', 'UDZO', '-fs', 'HFS+', dmg])
        run(['hdiutil', 'verify', dmg])
        digest = hashlib.sha256(dmg.read_bytes()).hexdigest()
        (output / (dmg.name + '.sha256')).write_text(digest + '  ' + dmg.name + '\n')
        return dmg


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, default=ROOT / 'dist/macos')
    parser.add_argument('--app-only', action='store_true')
    args = parser.parse_args()
    print(build(args.output, args.app_only))
