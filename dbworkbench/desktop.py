"""Native host protocol: announce a loopback URL, stop when the parent's pipe closes."""
import argparse
import json
import os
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


def main():
    parser = argparse.ArgumentParser(description='DB Workbench desktop backend')
    parser.add_argument('--port', type=int, default=0)
    parser.add_argument('--data-dir', default=os.environ.get('DB_WORKBENCH_HOME', str(Path.home() / '.db-workbench')))
    parser.add_argument('--diagnose', action='store_true', help='Check bundled drivers and TLS trust roots without a DB connection')
    args = parser.parse_args()
    configure_tls()
    if args.diagnose:
        return diagnose()
    stopped = threading.Event()
    signal.signal(signal.SIGTERM, lambda *_: stopped.set())
    signal.signal(signal.SIGINT, lambda *_: stopped.set())
    try:
        with instance_lock(args.data_dir) as root:
            server = make_server(root, args.port)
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
