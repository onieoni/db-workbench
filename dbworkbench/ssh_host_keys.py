"""First-use SSH trust. The browser approves a server-observed key, never a line to append."""
import fcntl
import os
from pathlib import Path
import re
import stat
import subprocess

from .database import PendingChanges
from .tunnel import endpoint


def _run(args, data=b''):
    try:
        return subprocess.run(args, input=data, capture_output=True, timeout=10)
    except subprocess.TimeoutExpired:
        raise ValueError('SSH 호스트 키 확인 시간이 초과됐습니다. 주소와 네트워크 연결을 확인하세요.') from None
    except OSError:
        raise ValueError(f'{args[0]} 실행에 실패했습니다. OpenSSH 설치 상태를 확인하세요.') from None


def _known(name, path):
    # Use OpenSSH's lookup rules for hashed hosts, patterns, certificates and revoked keys.
    for file in (path, path.with_name('known_hosts2'), Path('/etc/ssh/ssh_known_hosts'), Path('/etc/ssh/ssh_known_hosts2')):
        try:
            mode = file.stat().st_mode
        except FileNotFoundError:
            continue
        if not stat.S_ISREG(mode):
            raise ValueError('SSH known_hosts 파일을 확인하세요.')
        result = _run(['ssh-keygen', '-F', name, '-f', str(file)])
        if result.returncode == 0:
            return True
        if result.returncode != 1 or result.stderr:
            raise ValueError('SSH known_hosts 파일을 읽을 수 없습니다.')
    return False


def _fetch(host, port):
    # Probe only this endpoint, without private keys, agent access or user authentication.
    result = _run(['ssh-keyscan', '-T', '6', '-p', str(port), '-t', 'ed25519,ecdsa,rsa', host])
    keys = {}
    for line in result.stdout.splitlines():
        parts = line.split()
        if len(parts) == 3 and re.fullmatch(rb'[A-Za-z0-9+/]+={0,2}', parts[2]):
            keys[parts[1]] = parts[2]
    # Never copy the host field or comments from the probe into known_hosts.
    for kind in (b'ssh-ed25519', b'ecdsa-sha2-nistp256', b'ecdsa-sha2-nistp384', b'ecdsa-sha2-nistp521', b'ssh-rsa'):
        if kind in keys and result.returncode == 0:
            key = kind + b' ' + keys[kind]
            check = _run(['ssh-keygen', '-l', '-E', 'sha256', '-f', '-'], key + b'\n')
            fields = check.stdout.split()
            if check.returncode == 0 and len(fields) >= 2 and re.fullmatch(rb'SHA256:[A-Za-z0-9+/]{43}', fields[1]):
                return key, kind.decode(), fields[1].decode()
            break
    raise ValueError('SSH 서버의 호스트 키를 확인할 수 없습니다. SSH 주소와 포트를 확인하세요.')


def _register(path, name, key):
    if path.parent.is_symlink():
        raise ValueError('SSH 폴더가 심볼릭 링크입니다. 직접 호스트 키를 등록하세요.')
    path.parent.mkdir(mode=0o700, exist_ok=True)
    flags = os.O_RDWR | os.O_APPEND | os.O_CREAT | os.O_NOFOLLOW | os.O_NONBLOCK
    with os.fdopen(os.open(path, flags, 0o600), 'a+b') as file:
        fd = file.fileno()
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_nlink != 1:
            raise ValueError('SSH known_hosts 파일 형식이나 소유자를 확인하세요.')
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        # Another window or SSH client may have registered a key during the prompt.
        if _known(name, path):
            raise ValueError('이미 등록된 SSH 호스트입니다. 키를 덮어쓰지 않았습니다. 다시 연결하세요.')
        size = os.fstat(fd).st_size
        prefix = b'\n' if size and os.pread(fd, 1, size-1) != b'\n' else b''
        file.write(prefix + name.encode('ascii') + b' ' + key + b'\n')


class HostKeys:
    def __init__(self):
        self.pending = PendingChanges()
        self.path = Path.home() / '.ssh' / 'known_hosts'

    def check(self, data):
        host, port = data.get('host'), data.get('port', 22)
        if not isinstance(host, str) or type(port) is not int or not 1 <= port <= 65535 or set(data) - {'host', 'port', 'token'}:
            raise ValueError('SSH 호스트와 포트를 확인하세요.')
        host = endpoint(host).lower()
        name = host if port == 22 else f'[{host}]:{port}'
        if 'token' not in data:
            if _known(name, self.path):
                return {'known': True}
            key, algorithm, fingerprint = _fetch(host, port)
            return {'known': False, 'algorithm': algorithm, 'fingerprint': fingerprint,
                    'token': self.pending.add(host, port, key)}
        try:
            approved = self.pending.take(data['token'], host, port)
        except (TypeError, ValueError):
            raise ValueError('SSH 호스트 키 확인이 만료되었거나 대상이 변경됐습니다. 다시 연결하세요.') from None
        if _fetch(host, port)[0] != approved:
            raise ValueError('확인 중 SSH 호스트 키가 변경되어 등록하지 않았습니다. 서버 관리자에게 확인하세요.')
        try:
            _register(self.path, name, approved)
        except OSError:
            raise ValueError('~/.ssh/known_hosts에 등록할 수 없습니다. 파일과 접근 권한을 확인하세요.') from None
        return {'known': True}
