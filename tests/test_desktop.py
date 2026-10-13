"""Desktop lifecycle tests use temporary state and loopback HTTP only."""
import json
import os
from pathlib import Path
import selectors
import signal
import socket
import subprocess
import sys
import tempfile
import threading
import unittest
import urllib.error
import urllib.request


class DesktopTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name) / 'private-state'

    def test_prepare_update_rejects_shared_or_linked_directory(self):
        from dbworkbench.desktop import prepare_update
        self.root.mkdir(mode=0o755)
        with self.assertRaises(ValueError): prepare_update('0.2.0', str(self.root))
        self.root.chmod(0o700)
        link = Path(self.temp.name) / 'link'; link.symlink_to(self.root)
        with self.assertRaises(ValueError): prepare_update('0.2.0', str(link))

    def test_prepare_accepts_native_temporary_parent_alias(self):
        # Foundation uses /var/... while Python resolves it to /private/var/....
        # A private real leaf under a parent alias must work; a symlink leaf stays rejected.
        from unittest.mock import patch
        from dbworkbench.desktop import prepare_update
        from dbworkbench.native_update import NativeTarget
        real = Path(self.temp.name) / 'real'; real.mkdir()
        self.root = real / 'transaction'; self.root.mkdir(mode=0o700)
        alias = Path(self.temp.name) / 'alias'; alias.symlink_to(real, target_is_directory=True)
        with patch('dbworkbench.desktop.native_target', return_value=NativeTarget('arm64',(14,0))), \
             patch('dbworkbench.updates.Updates.check'), patch('dbworkbench.native_update.prepare_native') as prepare:
            prepare_update('0.2.1', str(alias / 'transaction'))
            self.assertEqual(prepare.call_args.args[2], self.root.resolve())

    def test_analysis_close_waits_for_owned_process_cleanup(self):
        from unittest.mock import patch
        from dbworkbench.server import App
        app = App(self.root)
        connection = app.store.save_connection({'host':'localhost','database':'fixture','allowedSchemas':['fixture']})
        entered=threading.Event();release=threading.Event();closed=threading.Event();children=[]
        def schema(_):
            child=subprocess.Popen([sys.executable,'-c','import time; time.sleep(30)'])
            children.append(child);entered.set()
            try:release.wait(3)
            finally:child.terminate();child.wait(timeout=3)
        with patch.object(app.db,'schema',schema):
            app.analysis.start(connection['id'],{'scopes':['fixture']})
            self.assertTrue(entered.wait(2))
            def close():
                app.analysis.close();closed.set()
            worker=threading.Thread(target=close,daemon=True);worker.start()
            try:
                self.assertFalse(closed.wait(.1));release.set();worker.join(4)
                self.assertTrue(closed.is_set())
                self.assertIsNotNone(children[0].poll())
                with self.assertRaises(ValueError):app.analysis.start(connection['id'],{'scopes':['fixture']})
            finally:release.set();app.memory_jobs.close()

    def start(self, module='dbworkbench.desktop', root=None):
        executable = os.environ.get('DBW_DESKTOP_EXECUTABLE') if module == 'dbworkbench.desktop' else None
        command = [executable] if executable else [sys.executable, '-m', module]
        process = subprocess.Popen(
            command + ['--data-dir', str(root or self.root), '--port', '0'],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            cwd=self.temp.name if executable else None,
            env=dict(os.environ, PATH='/usr/bin:/bin') if executable else None,
        )
        def cleanup():
            if process.poll() is None:
                process.terminate()
                try:
                    process.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait(timeout=5)
            for stream in (process.stdin, process.stdout, process.stderr):
                stream.close()
        self.addCleanup(cleanup)
        return process

    def ready(self, process):
        with selectors.DefaultSelector() as selector:
            selector.register(process.stdout, selectors.EVENT_READ)
            self.assertTrue(selector.select(timeout=15), 'Backend did not announce readiness')
        line = process.stdout.readline()
        self.assertTrue(line, 'Backend exited before announcing readiness')
        result = json.loads(line)
        self.assertEqual(result['status'], 'ready', result)
        self.assertTrue(result['url'].startswith('http://127.0.0.1:'))
        return result['url']

    def test_serves_assets_preserves_http_guards_and_exits_with_parent(self):
        process = self.start()
        url = self.ready(process)
        with urllib.request.urlopen(url, timeout=5) as response:
            self.assertIn(b'DB Workbench', response.read())
        request = urllib.request.Request(url + '/api/state', headers={'X-DB-Workbench': '1'})
        with urllib.request.urlopen(request, timeout=5) as response:
            self.assertEqual(json.load(response)['connections'], [])
        for headers in ({}, {'X-DB-Workbench': '1', 'Origin': 'https://example.org'},
                        {'X-DB-Workbench': '1', 'Host': 'example.org'}):
            with self.assertRaises(urllib.error.HTTPError) as error:
                urllib.request.urlopen(urllib.request.Request(url + '/api/state', headers=headers), timeout=5)
            self.assertEqual(error.exception.code, 403)
        self.assertEqual(self.root.stat().st_mode & 0o777, 0o700)
        process.stdin.close()
        self.assertEqual(process.wait(timeout=10), 0)
        with self.assertRaises(urllib.error.URLError):
            urllib.request.urlopen(url, timeout=1)
        self.ready(self.start())  # Closed process releases the state lock.

    def test_duplicate_desktop_and_source_launch_cannot_share_state(self):
        self.ready(self.start())
        for module in ('dbworkbench.desktop', 'dbworkbench'):
            with self.subTest(module=module):
                duplicate = self.start(module)
                duplicate.stdin.close()
                self.assertNotEqual(duplicate.wait(timeout=10), 0)
                self.assertIn(b'already_running', duplicate.stderr.read() + duplicate.stdout.read())

    def test_sigterm_releases_listener_and_state_lock(self):
        process = self.start()
        self.ready(process)
        process.send_signal(signal.SIGTERM)
        self.assertEqual(process.wait(timeout=10), 0)
        self.ready(self.start())

    def test_idle_and_partial_http_clients_cannot_hold_app_open(self):
        process = self.start()
        url = self.ready(process)
        port = int(url.rsplit(':', 1)[1])
        for request in (b'', b'GET / HTTP/1.1\r\n',
                        b'POST /api/connections HTTP/1.1\r\nHost: 127.0.0.1:' + str(port).encode()
                        + b'\r\nX-DB-Workbench: 1\r\nContent-Type: application/json\r\nContent-Length: 100\r\n\r\n{'):
            client = socket.create_connection(('127.0.0.1', port), timeout=5)
            self.addCleanup(client.close)
            client.sendall(request)
        # Ensure the server has accepted traffic before closing its lifetime pipe.
        with urllib.request.urlopen(url, timeout=5) as response:
            self.assertEqual(response.status, 200)
        process.stdin.close()
        self.assertEqual(process.wait(timeout=9), 0)

    @unittest.skipUnless(os.environ.get('DBW_DESKTOP_EXECUTABLE'), 'Requires the built macOS app')
    def test_packaged_drivers_dialects_keychain_and_tls_roots(self):
        result = subprocess.run([os.environ['DBW_DESKTOP_EXECUTABLE'], '--diagnose'],
                                cwd=self.temp.name, env={'PATH': '/usr/bin:/bin'},
                                capture_output=True, text=True, timeout=15)
        self.assertEqual(result.returncode, 0, result.stderr)
        report = json.loads(result.stdout)
        self.assertGreater(report['caCertificates'], 0)
        self.assertEqual(report['postgresDriver'], 'binary')
        self.assertEqual(report['sqlDialects'], ['mysql', 'postgres'])

    def test_symlink_state_and_symlink_lock_are_rejected(self):
        target = Path(self.temp.name) / 'target'
        target.mkdir()
        self.root.symlink_to(target, target_is_directory=True)
        process = self.start()
        process.stdin.close()
        self.assertNotEqual(process.wait(timeout=10), 0)
        self.assertEqual(list(target.iterdir()), [])
        self.root.unlink()
        self.root.mkdir()
        sentinel = target / 'sentinel'
        sentinel.write_text('unchanged')
        (self.root / '.instance.lock').symlink_to(sentinel)
        process = self.start()
        process.stdin.close()
        self.assertNotEqual(process.wait(timeout=10), 0)
        self.assertEqual(sentinel.read_text(), 'unchanged')


if __name__ == '__main__':
    unittest.main()
