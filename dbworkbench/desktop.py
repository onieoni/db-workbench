"""Native host protocol: announce a loopback URL, stop when the parent's pipe closes."""
import argparse
import json
import os
import platform
import stat
from pathlib import Path
import signal
import sys
import threading

from .instance import instance_lock
from .server import Handler, make_server
from .version import __version__


class DesktopHandler(Handler):
    def setup(self):
        # Idle/partial browser requests must not keep the app alive during shutdown.
        self.request.settimeout(5)
        super().setup()


def configure_tls():
    if getattr(sys, 'frozen', False):
        import certifi
        # Preserve an explicitly configured corporate trust bundle.
        os.environ.setdefault('SSL_CERT_FILE', certifi.where())


def diagnose():
    """Offline installation check, safe to include in support reports."""
    import ssl
    import psycopg
    import pymysql
    from keyring.backends.macOS import Keyring
    import sqlglot
    for dialect in ('mysql', 'postgres'):
        sqlglot.parse_one('SELECT 1 AS ok', read=dialect)
    roots = ssl.create_default_context().cert_store_stats()['x509_ca']
    print(json.dumps({'version': __version__, 'caCertificates': roots,
                      'postgresDriver': psycopg.pq.__impl__, 'mariadbDriver': pymysql.__version__,
                      'keychainBackend': Keyring.__name__, 'sqlDialects': ['mysql', 'postgres']}))
    return 0 if roots > 0 else 1


def native_target():
    from .native_update import NativeTarget
    return NativeTarget(platform.machine(), tuple(map(int, platform.mac_ver()[0].split('.'))))


def prepare_update(version, directory):
    from .updates import Updates
    from .native_update import prepare_native
    root = Path(directory)
    attrs = root.lstat()
    if (not root.is_absolute() or root.is_symlink() or not stat.S_ISDIR(attrs.st_mode)
            or stat.S_IMODE(attrs.st_mode) != 0o700 or attrs.st_uid != os.getuid()
            or list(root.iterdir())):
        raise ValueError('비어 있는 개인 업데이트 폴더가 필요합니다.')
    # Foundation and pathlib use different spellings of macOS /var and /tmp.
    # Validate the actual private leaf first, then normalize parent aliases.
    root = root.resolve()
    updater = Updates(native_target=native_target())
    updater.check()
    prepare_native(updater, version, root)


def main():
    parser = argparse.ArgumentParser(description='DB Workbench desktop backend')
    parser.add_argument('--port', type=int, default=0)
    parser.add_argument('--data-dir', default=os.environ.get('DB_WORKBENCH_HOME', str(Path.home() / '.db-workbench')))
    parser.add_argument('--diagnose', action='store_true', help='Check bundled drivers and TLS trust roots without a DB connection')
    parser.add_argument('--prepare-update')
    parser.add_argument('--update-dir')
    args = parser.parse_args()
    configure_tls()
    if args.prepare_update:
        try:
            prepare_update(args.prepare_update, args.update_dir)
            print(json.dumps({'status':'prepared'}), flush=True)
            return 0
        except Exception:
            print(json.dumps({'status':'error', 'message':'업데이트 검증에 실패했습니다. gh 로그인, 디스크 공간과 Mac 호환성을 확인하세요.'}), flush=True)
            return 1
    if args.diagnose:
        return diagnose()
    stopped = threading.Event()
    signal.signal(signal.SIGTERM, lambda *_: stopped.set())
    signal.signal(signal.SIGINT, lambda *_: stopped.set())
    try:
        with instance_lock(args.data_dir) as root:
            server = make_server(root, args.port)
            if sys.platform == 'darwin' and getattr(sys, 'frozen', False):
                from .updates import Updates
                server.app.updates = Updates(native_target=native_target())
            server.RequestHandlerClass = DesktopHandler
            # Let in-flight requests finish before releasing the data lock.
            server.daemon_threads = False
            worker = threading.Thread(target=server.serve_forever, daemon=True)
            worker.start()
            def watch_parent():
                try:
                    # A buffered stdin reader can abort CPython finalization on SIGTERM.
                    while os.read(sys.stdin.fileno(), 1):
                        pass
                finally:
                    stopped.set()
            threading.Thread(target=watch_parent, daemon=True).start()
            try:
                print(json.dumps({'status': 'ready', 'url': 'http://127.0.0.1:' + str(server.server_port),
                                  'version': __version__}), flush=True)
                stopped.wait()
            finally:
                server.shutdown()
                server.server_close()
                server.app.analysis.close()
                server.app.memory_jobs.close(wait=True)
                worker.join()
    except Exception as error:
        # Native errors must never contain connection details, paths or credentials.
        code = 'already_running' if str(error).startswith('already_running:') else 'startup_failed'
        print(json.dumps({'status': 'error', 'code': code}), flush=True)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
