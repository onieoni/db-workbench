"""Private release metadata/downloads via local gh authentication. Never installs code."""
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import threading
import time
from .version import __version__

REPOSITORY='onieoni/db-workbench'
MAX_ARCHIVE=50*1024*1024

def version_tuple(value):
    if not isinstance(value,str) or not re.fullmatch(r'(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)',value) or len(value)>40:
        raise ValueError('배포 버전 형식을 확인할 수 없습니다.')
    return tuple(map(int,value.split('.')))

class Updates:
    def __init__(self,current=__version__,native_target=None):
        version_tuple(current)
        self.native_target=native_target
        self.current=current;self.lock=threading.Lock();self.last_check=None
        self.value={'currentVersion':current,'status':'unchecked'}
    def status(self):return dict(self.value, installable=bool(self.native_target and self.value.get('status')=='available'))
    def _run(self,args,timeout=15):
        executable=shutil.which('gh')
        if not executable:raise ValueError('GitHub CLI가 필요합니다. gh 설치 후 gh auth login으로 로그인하세요.')
        env={k:v for k,v in os.environ.items() if k in ('HOME','PATH','USER','LOGNAME','LANG','LC_ALL','TMPDIR','SYSTEMROOT')}
        env.update(GH_HOST='github.com',GH_PROMPT_DISABLED='1',GH_PAGER='cat')
        try:result=subprocess.run([executable]+args,capture_output=True,text=True,timeout=timeout,env=env,check=False)
        except (OSError,subprocess.TimeoutExpired):raise ValueError('업데이트 서버에 연결하지 못했습니다. 잠시 후 다시 확인하세요.') from None
        if result.returncode:raise ValueError('릴리스를 확인할 수 없습니다. GitHub 로그인과 비공개 저장소 접근 권한을 확인하세요.')
        return result.stdout
    def check(self,force=False):
        if not self.lock.acquire(blocking=False):return self.status()
        try:
            now=time.monotonic();ttl=60 if force else (4*3600 if self.value['status'] in ('current','available') else 300)
            if self.last_check is not None and now-self.last_check<ttl:return self.status()
            self.last_check=now
            try:
                raw=self._run(['api','repos/'+REPOSITORY+'/releases/latest','--hostname','github.com'])
                if len(raw)>1000000:raise ValueError('배포 정보가 너무 큽니다.')
                release=json.loads(raw)
                if not isinstance(release,dict) or release.get('draft') is not False or release.get('prerelease') is not False:raise ValueError('정식 릴리스가 아직 없습니다.')
                tag=release.get('tag_name','');latest=tag[1:] if isinstance(tag,str) and tag.startswith('v') else ''
                version_tuple(latest)
                name=self.native_name(latest) if self.native_target else 'db-workbench-'+latest+'.zip'
                assets=release.get('assets',[])
                if not isinstance(assets,list):raise ValueError('배포 파일 정보를 확인할 수 없습니다.')
                required={name:512*1024**2 if self.native_target else MAX_ARCHIVE, name+'.sha256' if self.native_target else 'SHA256SUMS':4096}
                for filename,limit in required.items():
                    found=[a for a in assets if isinstance(a,dict) and a.get('name')==filename]
                    if len(found)!=1 or found[0].get('state')!='uploaded' or type(found[0].get('size')) is not int or not 0<found[0]['size']<=limit:
                        raise ValueError('배포 파일이 아직 준비되지 않았습니다.')
                if self.native_target:
                    label=next(a for a in assets if a.get('name')==name).get('label','')
                    match=re.fullmatch(r'macOS >= (\d+(?:\.\d+){0,2})',label or '')
                    if not match or (tuple(map(int,match[1].split('.')))+(0,)*3)[:3] > (self.native_target.macos+(0,)*3)[:3]:
                        raise ValueError('호환되는 Mac 업데이트가 없습니다.')
                self.value={'currentVersion':self.current,'latestVersion':latest,
                            'status':'available' if version_tuple(latest)>version_tuple(self.current) else 'current',
                            'notes':str(release.get('body') or '')[:20000],
                            'releaseUrl':'https://github.com/'+REPOSITORY+'/releases/tag/v'+latest}
            except (ValueError,TypeError,KeyError):
                # Do not include gh stdout/stderr or unknown remote content in error messages.
                self.value={'currentVersion':self.current,'status':'unavailable',
                            'message':'업데이트를 확인할 수 없습니다. 네트워크, gh 설치·로그인, 저장소 권한 또는 아직 첫 릴리스가 없는지 확인하세요.'}
            return self.status()
        finally:self.lock.release()
    def download(self,version):
        version_tuple(version)
        snapshot=self.status()
        if snapshot.get('latestVersion')!=version or snapshot['status'] not in ('available','current'):
            raise ValueError('업데이트를 먼저 확인한 뒤 다운로드하세요.')
        name='db-workbench-'+version+'.zip'
        with tempfile.TemporaryDirectory(prefix='db-workbench-update-') as temp:
            self._run(['release','download','v'+version,'--repo','github.com/'+REPOSITORY,
                       '--pattern',name,'--pattern','SHA256SUMS','--dir',temp],timeout=120)
            archive=Path(temp)/name;manifest=Path(temp)/'SHA256SUMS'
            if not archive.is_file() or archive.is_symlink() or archive.stat().st_size>MAX_ARCHIVE or not manifest.is_file() or manifest.is_symlink() or manifest.stat().st_size>4096:
                raise ValueError('배포 파일을 확인할 수 없습니다.')
            body=archive.read_bytes()
            expected=hashlib.sha256(body).hexdigest()+'  '+name
            if manifest.read_text().strip()!=expected:raise ValueError('다운로드 파일의 무결성 검증에 실패했습니다. 다시 다운로드하세요.')
            return name,body

    def native_name(self,version):
        return 'DB-Workbench-'+version+'-macos-'+self.native_target.arch+'.zip'

    def download_native(self,version,directory):
        version_tuple(version)
        snapshot=self.status()
        if (not self.native_target or snapshot.get('latestVersion')!=version
                or snapshot['status']!='available' or version_tuple(version)<=version_tuple(self.current)):
            raise ValueError('설치 가능한 새 버전을 먼저 확인하세요.')
        name=self.native_name(version);directory=Path(directory)
        self._run(['release','download','v'+version,'--repo','github.com/'+REPOSITORY,
                   '--pattern',name,'--pattern',name+'.sha256','--dir',str(directory)],timeout=300)
        archive=directory/name;manifest=directory/(name+'.sha256')
        if (not archive.is_file() or archive.is_symlink() or not 0<archive.stat().st_size<=512*1024**2
                or not manifest.is_file() or manifest.is_symlink() or manifest.stat().st_size>4096):
            raise ValueError('배포 파일을 확인할 수 없습니다.')
        digest=hashlib.sha256()
        with archive.open('rb') as stream:
            for chunk in iter(lambda:stream.read(1024*1024),b''):digest.update(chunk)
        if manifest.read_text().strip()!=digest.hexdigest()+'  '+name:
            raise ValueError('다운로드 파일의 무결성 검증에 실패했습니다.')
        return archive
