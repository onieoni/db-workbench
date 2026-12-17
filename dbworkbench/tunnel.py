import contextlib
import json
import os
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
    args=['ssh','-F','/dev/null','-N','-T','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','UpdateHostKeys=no',
          '-o','ExitOnForwardFailure=yes','-o','ConnectTimeout=10','-o','ServerAliveInterval=15',
          '-o','ServerAliveCountMax=2','-p',str(s.get('port',22)),'-L',f'127.0.0.1:{local_port}:{dest}:{config["port"]}']
    if s.get('keyFile'): args += ['-i',str(Path(s['keyFile']).expanduser())]
    return args+['-l',user,host]

# The macOS app starts with a minimal PATH; kubectl and its login plugins usually live in Homebrew's directories.
KUBE_PATH=os.pathsep.join([os.environ.get('PATH',''),'/opt/homebrew/bin','/usr/local/bin'])
DB_PORTS={3306:'mariadb',5432:'postgres'}

def kubectl_args(context,*rest):
    # The context is always pinned: following kubectl's current context could reach another cluster's DB.
    context=str(context or '')
    if not context or any(ord(ch)<32 or ord(ch)==127 for ch in context): raise ValueError('Kubernetes 컨텍스트를 선택하세요.')
    return ['kubectl','--context='+context,*rest]

def kube_name(value,what):
    value=str(value or '')
    if not re.fullmatch(r'[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?',value): raise ValueError('Kubernetes '+what+' 이름을 확인하세요.')
    return value

def port_forward_command(config,local_port):
    k=config['k8s']
    for port in (config['port'],local_port):
        if not 1<=int(port)<=65535: raise ValueError('포트 범위를 확인하세요.')
    return kubectl_args(k.get('context'),'--namespace='+kube_name(k.get('namespace'),'네임스페이스'),'port-forward','--address=127.0.0.1',
                        'service/'+kube_name(config['host'],'서비스'),f'{local_port}:{config["port"]}')

def kube_exec(args):
    exe=shutil.which(args[0],path=KUBE_PATH)
    if not exe: raise ValueError('kubectl 실행 파일을 찾지 못했습니다. 터미널에서 brew install kubectl 로 설치하세요.')
    return [exe]+args[1:],dict(os.environ,PATH=KUBE_PATH)

def kube_discover(context='',namespace=''):
    """Contexts from kubeconfig, then namespaces of a context, then services of a namespace. Names only."""
    if not context:
        args=['kubectl','config','view','-o','jsonpath={range .contexts[*]}{.name}{"\\t"}{.context.namespace}{"\\n"}{end}']
    elif not namespace: args=kubectl_args(context,'--request-timeout=8s','get','namespaces','-o','name')
    else: args=kubectl_args(context,'--request-timeout=8s','--namespace='+kube_name(namespace,'네임스페이스'),'get','services','-o','json')
    args,env=kube_exec(args)
    try: done=subprocess.run(args,stdin=subprocess.DEVNULL,capture_output=True,env=env,timeout=12)
    except subprocess.TimeoutExpired: raise ValueError('kubectl 응답이 없습니다. 터미널에서 클러스터 로그인 상태를 확인하세요.') from None
    if done.returncode: raise ValueError('kubectl 조회 실패: '+done.stderr[:500].decode(errors='replace').strip())
    out=done.stdout.decode(errors='replace')
    if not context:
        return {'contexts':[{'name':name,'namespace':ns} for name,_,ns in (line.partition('\t') for line in out.splitlines()) if name]}
    if not namespace: return {'namespaces':[line.split('/',1)[-1] for line in out.splitlines() if line]}
    services=[{'name':item['metadata']['name'],'ports':[p['port'] for p in item['spec'].get('ports',[]) if p.get('protocol','TCP')=='TCP']}
              for item in json.loads(out).get('items',[]) if item['spec'].get('type')!='ExternalName']
    # Services exposing a database port come first.
    return {'services':sorted((s for s in services if s['ports']),key=lambda s:(not any(p in DB_PORTS for p in s['ports']),s['name']))}

@contextlib.contextmanager
def forward(args,ready,failed,env=None):
    with tempfile.TemporaryFile() as out,tempfile.TemporaryFile() as err:
        proc=subprocess.Popen(args,stdin=subprocess.DEVNULL,stdout=out,stderr=err,env=env)
        try:
            deadline=time.monotonic()+12
            while not ready(out):
                if proc.poll() is not None:
                    err.seek(0); detail=err.read(1500).decode(errors='replace')
                    if 'REMOTE HOST IDENTIFICATION HAS CHANGED' in detail or 'REVOKED HOST KEY' in detail:
                        raise ValueError('등록된 SSH 호스트 키가 변경되었거나 폐기되어 연결을 차단했습니다. 서버 관리자에게 지문을 확인하세요.')
                    raise ValueError(failed+' '+detail)
                if time.monotonic()>deadline: raise ValueError(failed+' 연결 시간이 초과됐습니다.')
                time.sleep(.1)
            yield
        finally:
            if proc.poll() is None:
                proc.terminate()
                try: proc.wait(timeout=3)
                except subprocess.TimeoutExpired: proc.kill(); proc.wait()

def listening(port):
    try:
        with socket.create_connection(('127.0.0.1',port),timeout=.2): return True
    except OSError: return False

@contextlib.contextmanager
def target(config):
    ssh=config.get('ssh',{}).get('enabled'); k8s=config.get('k8s',{}).get('enabled')
    if not ssh and not k8s:
        yield config['host'],config['port']; return
    if ssh and not shutil.which('ssh'): raise ValueError('OpenSSH 실행 파일을 찾지 못했습니다.')
    with socket.socket() as reserved:
        reserved.bind(('127.0.0.1',0)); port=reserved.getsockname()[1]
    if k8s:
        args,env=kube_exec(port_forward_command(config,port))
        # kubectl prints "Forwarding from ..." once it listens; reading that avoids a throwaway connection to the DB.
        tunnel=forward(args,lambda out:b'Forwarding from' in os.pread(out.fileno(),300,0),
                       'Kubernetes 포트 포워딩 실패. 터미널에서 kubectl 로그인 상태와 서비스 이름을 확인하세요.',env)
    else:
        tunnel=forward(ssh_command(config,port),lambda out:listening(port),'SSH 터널 연결 실패. 키/ssh-agent와 known_hosts 등록을 확인하세요.')
    with tunnel: yield '127.0.0.1',port
