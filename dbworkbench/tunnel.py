import contextlib
import re
import shutil
import socket
import subprocess
import tempfile
import time
from pathlib import Path

def endpoint(value):
    value=str(value)
    if not re.fullmatch(r'[a-zA-Z0-9_][a-zA-Z0-9_.-]*',value):
        raise ValueError('호스트는 DNS 이름 또는 IPv4 주소를 사용하세요.')
    return value

def ssh_command(config, local_port):
    s=config['ssh']
    host=endpoint(s['host']); user=endpoint(s['user']); dest=endpoint(config['host'])
    for port in (s.get('port',22),config['port'],local_port):
        if not 1<=int(port)<=65535: raise ValueError('포트 범위를 확인하세요.')
    args=['ssh','-F','/dev/null','-N','-T','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes',
          '-o','ExitOnForwardFailure=yes','-o','ConnectTimeout=10','-o','ServerAliveInterval=15',
          '-o','ServerAliveCountMax=2','-p',str(s.get('port',22)),'-L',f'127.0.0.1:{local_port}:{dest}:{config["port"]}']
    if s.get('keyFile'): args += ['-i',str(Path(s['keyFile']).expanduser())]
    return args+['-l',user,host]

@contextlib.contextmanager
def target(config):
    if not config.get('ssh',{}).get('enabled'):
        yield config['host'],config['port']; return
    if not shutil.which('ssh'): raise ValueError('OpenSSH 실행 파일을 찾지 못했습니다.')
    with socket.socket() as reserved:
        reserved.bind(('127.0.0.1',0)); port=reserved.getsockname()[1]
    with tempfile.TemporaryFile() as err:
        proc=subprocess.Popen(ssh_command(config,port),stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=err)
        try:
            deadline=time.monotonic()+12
            while True:
                if proc.poll() is not None:
                    err.seek(0); detail=err.read(1500).decode(errors='replace')
                    raise ValueError('SSH 터널 연결 실패. 키/ssh-agent와 known_hosts 등록을 확인하세요. '+detail)
                try:
                    with socket.create_connection(('127.0.0.1',port),timeout=.2): break
                except OSError:
                    if time.monotonic()>deadline: raise ValueError('SSH 터널 연결 시간이 초과됐습니다.')
                    time.sleep(.1)
            yield '127.0.0.1',port
        finally:
            if proc.poll() is None:
                proc.terminate()
                try: proc.wait(timeout=3)
                except subprocess.TimeoutExpired: proc.kill(); proc.wait()
