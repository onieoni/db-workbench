import base64
import hashlib
import stat
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from dbworkbench.ssh_host_keys import HostKeys


def public_key(byte):
    blob = b'\x00\x00\x00\x0bssh-ed25519\x00\x00\x00\x20' + byte * 32
    return b'ssh-ed25519 ' + base64.b64encode(blob)


class HostKeyTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.keys = HostKeys()
        self.path = self.keys.path = Path(tmp.name) / '.ssh' / 'known_hosts'
        self.address = {'host': 'Jump.Example', 'port': 2224}
        self.key = public_key(b'a')
        self.probes = []
        # Only the wire response is simulated. Use real OpenSSH to fingerprint and look up keys.
        run = subprocess.run
        def local(args, **kwargs):
            if args[0] == 'ssh-keyscan':
                self.probes.append(args)
                return subprocess.CompletedProcess(args, 0, b'ignored.example ' + self.key + b'\n', b'')
            self.assertEqual(args[0], 'ssh-keygen')
            return run(args, **kwargs)
        runner = patch('dbworkbench.ssh_host_keys.subprocess.run', side_effect=local)
        runner.start()
        self.addCleanup(runner.stop)

    def challenge(self):
        return dict(self.address, token=self.keys.check(self.address)['token'])

    def test_preview_does_not_write_then_confirm_pins_exact_key_once(self):
        preview = self.keys.check(self.address)
        self.assertFalse(self.path.parent.exists())
        self.assertEqual(set(preview), {'known', 'algorithm', 'fingerprint', 'token'})
        self.assertFalse(preview['known'])
        self.assertEqual(preview['algorithm'], 'ssh-ed25519')
        digest = hashlib.sha256(base64.b64decode(self.key.split()[1])).digest()
        self.assertEqual(preview['fingerprint'], 'SHA256:' + base64.b64encode(digest).decode().rstrip('='))
        self.assertEqual(self.probes[0][-1], 'jump.example')
        self.assertIn('2224', self.probes[0])
        approval = dict(self.address, token=preview['token'])
        self.assertTrue(self.keys.check(approval)['known'])
        self.assertEqual(stat.S_IMODE(self.path.parent.stat().st_mode), 0o700)
        self.assertEqual(stat.S_IMODE(self.path.stat().st_mode), 0o600)
        self.assertEqual(self.keys.check(self.address), {'known': True})
        self.assertEqual(len(self.probes), 2)
        with self.assertRaises(ValueError):
            self.keys.check(approval)
        self.assertEqual(self.path.read_bytes(), b'[jump.example]:2224 ' + self.key + b'\n')

    def test_default_port_preserves_unrelated_lines_and_recognizes_hashes(self):
        self.path.parent.mkdir()
        self.path.write_bytes(b'# user comment without newline')
        self.address['port'] = 22
        self.keys.check(self.challenge())
        self.assertEqual(self.path.read_bytes(), b'# user comment without newline\njump.example ' + self.key + b'\n')
        subprocess.run(['ssh-keygen', '-H', '-f', str(self.path)], capture_output=True, check=True)
        self.assertNotIn(b'jump.example', self.path.read_bytes())
        self.assertTrue(self.keys.check(self.address)['known'])
        self.assertFalse(self.keys.check(dict(self.address, port=2224))['known'])

    def test_never_offer_to_replace_existing_or_revoked_keys(self):
        self.path.parent.mkdir()
        for prefix in (b'', b'@revoked '):
            original = prefix + b'[jump.example]:2224 ' + public_key(b'b') + b'\n'
            self.path.write_bytes(original)
            self.assertEqual(self.keys.check(self.address), {'known': True})
            self.assertEqual(self.path.read_bytes(), original)
        self.assertEqual(self.probes, [])

    def test_mismatched_or_expired_approval_is_consumed(self):
        for change in ({'host': 'elsewhere.example'}, {'port': 22}):
            approval = self.challenge()
            with self.assertRaises(ValueError):
                self.keys.check(dict(approval, **change))
            with self.assertRaises(ValueError):
                self.keys.check(approval)
        self.keys.pending.ttl = -1
        with self.assertRaisesRegex(ValueError, '만료'):
            self.keys.check(self.challenge())
        self.assertFalse(self.path.exists())

    def test_rechecks_server_and_file_on_approval(self):
        approval = self.challenge()
        self.key = public_key(b'b')
        with self.assertRaisesRegex(ValueError, '변경'):
            self.keys.check(approval)
        self.assertFalse(self.path.exists())
        approvals = [self.challenge(), self.challenge()]
        self.keys.check(approvals[0])
        before = self.path.read_bytes()
        with self.assertRaisesRegex(ValueError, '이미 등록'):
            self.keys.check(approvals[1])
        self.assertEqual(self.path.read_bytes(), before)

    def test_reject_untrusted_inputs_and_unsafe_destination(self):
        for change in ({'host': '-f'}, {'host': 'host1,host2'}, {'host': 'host\nother'}, {'host': None},
                       {'port': True}, {'port': 0}, {'port': 65536}, {'key': 'arbitrary'}, {'path': 'file'},
                       {'token': 'invalid'}, {'token': None}):
            with self.subTest(change=change), self.assertRaises(ValueError):
                self.keys.check(dict(self.address, **change))
        self.assertEqual(self.probes, [])
        approval = self.challenge()
        self.path.parent.mkdir()
        other = self.path.parent / 'other'
        other.write_bytes(b'unchanged')
        self.path.symlink_to(other)
        with self.assertRaises(ValueError):
            self.keys.check(approval)
        self.assertEqual(other.read_bytes(), b'unchanged')

    def test_malformed_and_timed_out_probes_do_not_create_files(self):
        for key in (b'ssh-ed25519 AAAA', b'ssh-rsa not-valid', b'unknown YWJj'):
            self.key = key
            with self.assertRaises(ValueError):
                self.keys.check(self.address)
        with patch('dbworkbench.ssh_host_keys.subprocess.run', side_effect=subprocess.TimeoutExpired('ssh-keyscan', 10)):
            with self.assertRaisesRegex(ValueError, '초과'):
                self.keys.check(self.address)
        self.assertFalse(self.path.parent.exists())
