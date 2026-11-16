"""Per-connection private local state. Passwords never enter JSON files."""
import copy
import json
import os
from pathlib import Path
import re
import shutil
import sys
import tempfile
import threading
import uuid
from .tunnel import port_forward_command

class Store:
    def __init__(self, root):
        self.root = Path(root).expanduser()
        if self.root.is_symlink(): raise ValueError('State directory cannot be a symlink')
        self.root.mkdir(parents=True, exist_ok=True, mode=0o700)
        os.chmod(str(self.root), 0o700)
        self.lock = threading.RLock()
        self._passwords = {}
    def _id(self, ident):
        try:
            if str(uuid.UUID(ident)) != ident: raise ValueError()
        except (ValueError, TypeError, AttributeError): raise ValueError('Invalid connection ID')
        return ident
    def _load(self, path, default):
        if path.is_symlink(): raise ValueError('State files cannot be symlinks')
        if not path.exists(): return copy.deepcopy(default)
        return json.loads(path.read_text(encoding='utf-8'))
    def _save(self, path, value):
        path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        if path.parent.is_symlink() or path.is_symlink(): raise ValueError('State files cannot be symlinks')
        fd, tmp = tempfile.mkstemp(dir=str(path.parent), prefix='.write-')
        try:
            with os.fdopen(fd, 'w', encoding='utf-8') as f:
                json.dump(value, f, ensure_ascii=False); f.flush(); os.fsync(f.fileno())
            os.replace(tmp, str(path))
        finally:
            if os.path.exists(tmp): os.unlink(tmp)
    def _configs(self): return self._load(self.root/'connections.json', [])
    def _public(self, c):
        result = copy.deepcopy(c)
        result['hasPassword'] = bool(self._passwords.get(c['id'])) or bool(c.get('savePassword'))
        return result
    def connections(self):
        with self.lock: return [self._public(c) for c in self._configs()]
    def connection(self, ident):
        self._id(ident)
        with self.lock:
            for c in self._configs():
                if c['id'] == ident: return self._public(c)
        raise ValueError('Connection not found')
    @staticmethod
    def _port(value):
        if isinstance(value, bool): raise ValueError('Port must be 1–65535')
        try: port = int(value)
        except (ValueError, TypeError): raise ValueError('Invalid port')
        if not 1 <= port <= 65535: raise ValueError('Port must be 1–65535')
        return port
    def _keyring(self):
        if sys.platform != 'darwin': raise ValueError('Persistent passwords require macOS Keychain')
        try:
            from keyring.backends.macOS import Keyring
            return Keyring()
        except (ImportError, RuntimeError): raise ValueError('macOS Keychain support is unavailable')
    def _keychain_call(self, method, ident, *args):
        try: return getattr(self._keyring(),method)('db-workbench',ident,*args)
        except Exception: raise ValueError('macOS Keychain operation failed; check Keychain access') from None
    def prepare_connection(self, data, for_test=False):
        with self.lock:
            ident = data.get('id') or str(uuid.uuid4()); self._id(ident)
            old = self.connection(ident) if data.get('id') else {}
            if old: old.setdefault('k8s',{'enabled':False,'context':'','namespace':''})  # profiles saved before Kubernetes support
            merged = dict(old, **data)
            engine = merged.get('engine','mariadb')
            if engine not in ('mariadb','postgres'): raise ValueError('Unsupported engine')
            c = {k:str(merged.get(k,'')) for k in ('name','company','project','host','database','user','caFile','sourceRoot')}
            c.update(id=ident, revision=str(uuid.uuid4()), engine=engine,
                     environment=merged.get('environment','development'),port=self._port(merged.get('port',3306 if engine=='mariadb' else 5432)),
                     allowWrites=merged.get('allowWrites',False) is True, tls=merged.get('tls','disable'), savePassword=merged.get('savePassword',False) is True)
            if c['environment'] not in ('development','staging','production'): raise ValueError('Invalid environment')
            if c['tls'] not in ('disable','verify'): raise ValueError('Invalid TLS mode')
            if not c['host'] or '\x00' in c['host']: raise ValueError('Host is required')
            c['database'] = c['database'].strip()
            if engine=='postgres' and not c['database']: raise ValueError('PostgreSQL 연결에는 데이터베이스 이름이 필요합니다.')
            defaults = ([c['database']] if c['database'] else []) if engine=='mariadb' else ['public']
            schemas = merged.get('allowedSchemas', defaults)
            # Real schema names may need identifier quoting (spaces, hyphens).
            # SQL generation quotes identifiers; metadata queries bind names as values.
            if not isinstance(schemas,list) or any(not isinstance(s,str) or not s.strip() or len(s)>128 or any(ord(ch)<32 or ord(ch)==127 for ch in s) for s in schemas):
                raise ValueError('DB/스키마 이름은 비어 있거나 제어 문자를 포함할 수 없습니다.')
            # MariaDB server connections can be saved before choosing query scope.
            if not schemas and not (engine=='mariadb' and not c['database']):
                raise ValueError('조회할 데이터베이스/스키마를 하나 이상 지정하세요.')
            if engine=='mariadb' and c['database'] and c['database'] not in schemas: raise ValueError('MariaDB default database must be in allowed schemas')
            c['allowedSchemas'] = schemas
            paths = merged.get('sourcePaths',[])
            if not isinstance(paths,list) or any(not isinstance(p,str) or Path(p).is_absolute() or '..' in Path(p).parts for p in paths): raise ValueError('Source paths must stay inside source root')
            if c['sourceRoot']:
                root = Path(c['sourceRoot']).expanduser()
                if not root.is_absolute() or not root.is_dir() or root.is_symlink(): raise ValueError('Source root must be an existing absolute directory')
                c['sourceRoot'] = str(root.resolve())
            elif paths: raise ValueError('Source root required')
            c['sourcePaths'] = paths
            ssh = merged.get('ssh',{})
            if not isinstance(ssh,dict): raise ValueError('Invalid SSH settings')
            c['ssh'] = {k:str(ssh.get(k,'')) for k in ('host','user','keyFile')}
            c['ssh'].update(enabled=ssh.get('enabled',False) is True, port=self._port(ssh.get('port',22)))
            if ssh.get('password'): raise ValueError('SSH supports keys or agent authentication only')
            if c['ssh']['enabled'] and not c['ssh']['host']: raise ValueError('SSH host required')
            k8s = merged.get('k8s') or {}
            if not isinstance(k8s,dict): raise ValueError('Invalid Kubernetes settings')
            # In Kubernetes mode host/port name the service and its port; context and namespace are pinned here.
            c['k8s'] = {'enabled':k8s.get('enabled',False) is True,'context':str(k8s.get('context','')),'namespace':str(k8s.get('namespace',''))}
            if c['k8s']['enabled']:
                if c['ssh']['enabled']: raise ValueError('SSH 터널과 Kubernetes 연결은 함께 사용할 수 없습니다.')
                port_forward_command(c,1)
            if for_test and not data.get('password'):
                # A blank password may reuse credentials only for the same endpoint.
                identity=('engine','host','port','database','user','ssh','k8s','tls','caFile')
                if old and any(old.get(key)!=c.get(key) for key in identity):
                    raise ValueError('접속 대상이 변경되었습니다. 테스트할 비밀번호를 직접 입력하세요.')
                password=self.password(ident) if old else ''
            else:
                password = str(data['password']) if 'password' in data else self.password(ident) if old else ''
            return c,password,old
    def save_connection(self, data):
        with self.lock:
            c,password,old=self.prepare_connection(data)
            ident=c['id']
            if c['savePassword']: self._keychain_call('set_password',ident,password)
            elif old.get('savePassword'):
                self._keychain_call('delete_password',ident)
            self._passwords[ident] = password
            # Edits keep the user's explorer order; new connections go last.
            configs = self._configs(); index = next((i for i,v in enumerate(configs) if v['id'] == ident), None)
            if index is None: configs.append(c)
            else: configs[index] = c
            self._save(self.root/'connections.json', configs)
            if old and any(old.get(key)!=c.get(key) for key in ('engine','host','port','database','user','ssh','k8s','tls','caFile')):
                self.write(ident,'catalog',{})
            if old and any(old.get(key)!=c.get(key) for key in ('engine','host','port','database','user','allowedSchemas','ssh','k8s')):
                self.write(ident,'schema',{})
                self.write(ident,'ddl',{})
                self.write(ident,'messages',[])
            if old and (old.get('sourceRoot')!=c['sourceRoot'] or old.get('sourcePaths')!=c['sourcePaths']):
                self.write(ident,'source-snapshots',[])
                self.write(ident,'sources',{'files':[],'changed':[],'removed':[],'indexedAt':None})
            return self._public(c)
    def preferences(self):
        with self.lock: return self._load(self.root/'preferences.json', {})
    def save_preferences(self, data):
        # Layout and default-model values; never connection details or credentials. Partial updates merge into the saved ones.
        if not isinstance(data, dict) or not data or set(data) - {'sidebarWidth', 'explorerCollapsed', 'sidePanel', 'editorHeight', 'sidePanelWidth', 'theme', 'defaultProvider'}:
            raise ValueError('저장할 수 없는 화면 설정입니다.')
        width = data.get('sidebarWidth', 360)
        if isinstance(width, bool) or not isinstance(width, int) or not 220 <= width <= 640: raise ValueError('탐색기 너비는 220–640px입니다.')
        if 'explorerCollapsed' in data and not isinstance(data['explorerCollapsed'], bool): raise ValueError('탐색기 접기 설정을 확인하세요.')
        if 'sidePanel' in data and data['sidePanel'] not in (None, 'conversation', 'history'): raise ValueError('오른쪽 패널 설정을 확인하세요.')
        if 'theme' in data and data['theme'] not in ('system', 'light', 'dark'): raise ValueError('화면 테마 설정을 확인하세요.')
        # AI used where the screen has no model picker (schema analysis, schema chat); chat pickers start from it.
        if 'defaultProvider' in data and data['defaultProvider'] not in ('codex', 'claude'): raise ValueError('기본 AI 모델 설정을 확인하세요.')
        side = data.get('sidePanelWidth', 360)
        if isinstance(side, bool) or not isinstance(side, int) or not 260 <= side <= 900: raise ValueError('오른쪽 패널 너비는 260–900px입니다.')
        height = data.get('editorHeight', 200)
        if isinstance(height, bool) or not isinstance(height, int) or not 96 <= height <= 1200: raise ValueError('편집기 높이는 96–1200px입니다.')
        with self.lock:
            prefs = self._load(self.root/'preferences.json', {}); prefs.update(data)
            self._save(self.root/'preferences.json', prefs); return prefs
    def reorder_connections(self, ids):
        with self.lock:
            configs = self._configs()
            if not isinstance(ids, list) or len(ids) != len(configs) or set(ids) != {c['id'] for c in configs}:
                raise ValueError('연결 목록이 변경되었습니다. 새로고침 후 다시 시도하세요.')
            by_id = {c['id']: c for c in configs}
            self._save(self.root/'connections.json', [by_id[i] for i in ids])
            return [self._public(by_id[i]) for i in ids]
    def password(self, ident):
        self._id(ident)
        with self.lock:
            if ident in self._passwords: return self._passwords[ident]
            c = self.connection(ident)
            if c.get('savePassword'):
                password=self._keychain_call('get_password',ident) or ''
                self._passwords[ident]=password
                return password
            return ''
    def delete_connection(self, ident):
        with self.lock:
            c = self.connection(ident)
            if c.get('savePassword'): self._keychain_call('delete_password',ident)
            self._save(self.root/'connections.json',[x for x in self._configs() if x['id'] != ident])
            self._passwords.pop(ident,None)
            p = self.root/ident
            if p.is_symlink(): p.unlink()
            elif p.exists(): shutil.rmtree(p)
    def _path(self, ident, key):
        self._id(ident)
        if not re.fullmatch(r'[a-z][a-z0-9_-]*',key): raise ValueError('Invalid state key')
        if (self.root/ident).is_symlink(): raise ValueError('Invalid state directory')
        return self.root/ident/(key+'.json')
    def read(self, ident, key, default=None):
        with self.lock:
            path = self._path(ident,key); self.connection(ident)
            return self._load(path,default)
    def write(self, ident, key, value):
        with self.lock:
            path = self._path(ident,key); self.connection(ident); self._save(path,value)
    def _note_path(self, ident, note_id):
        self._id(ident); self._id(note_id)
        directory = self.root/ident/'knowledge'
        if (self.root/ident).is_symlink() or directory.is_symlink(): raise ValueError('Invalid note directory')
        path = directory/(note_id+'.md')
        if path.is_symlink(): raise ValueError('Note files cannot be symlinks')
        return path
    def notes(self, ident):
        with self.lock:
            result=[]
            for note in self.read(ident,'notes',[]):
                path=self._note_path(ident,note['id'])
                if path.exists():
                    if path.stat().st_size>1000000: raise ValueError('Note file is too large')
                    body=path.read_text(encoding='utf-8')
                else: body=note.get('body','')
                result.append(dict(note,body=body))
            return result
    def save_note(self, ident, title, body, note_id=None):
        with self.lock:
            if len(str(body)) > 100000: raise ValueError('Note is too large')
            note = {'id':self._id(note_id) if note_id else str(uuid.uuid4()),'title':str(title)[:300],'body':str(body)}
            notes = [n for n in self.notes(ident) if n['id'] != note['id']]; notes.append(note)
            path=self._note_path(ident,note['id'])
            path.parent.mkdir(parents=True,exist_ok=True,mode=0o700)
            fd,tmp=tempfile.mkstemp(dir=str(path.parent),prefix='.note-')
            try:
                with os.fdopen(fd,'w',encoding='utf-8') as f:
                    f.write(note['body']); f.flush(); os.fsync(f.fileno())
                os.replace(tmp,str(path))
            finally:
                if os.path.exists(tmp): os.unlink(tmp)
            self.write(ident,'notes',[{'id':n['id'],'title':n['title']} for n in notes]); return note
