"""Backup/restore with the vendor dump tools installed on this PC (mariadb-dump/mariadb, pg_dump/pg_restore).

Passwords never go on the command line: MariaDB gets a 0600 temporary option file, PostgreSQL gets PGPASSWORD in the
child environment only. PostgreSQL uses the custom archive format so restore goes through pg_restore, which has no
shell meta-commands (a plain .sql file run by psql could run `\\!`).
"""
import contextlib
import os
import re
import shutil
import subprocess
import tempfile
from .tunnel import target

# The macOS app starts with a minimal PATH; Homebrew/Postgres.app locations are searched as well.
SEARCH_DIRS=['/opt/homebrew/bin','/usr/local/bin','/opt/homebrew/opt/mariadb/bin','/opt/homebrew/opt/mysql-client/bin',
             '/usr/local/opt/mysql-client/bin','/opt/homebrew/opt/libpq/bin','/usr/local/opt/libpq/bin',
             '/Applications/Postgres.app/Contents/Versions/latest/bin','/usr/local/mysql/bin']
TOOLS={('mariadb','dump'):['mariadb-dump','mysqldump'],('mariadb','restore'):['mariadb','mysql'],
       ('postgres','dump'):['pg_dump'],('postgres','restore'):['pg_restore']}
INSTALL={'mariadb':'brew install mariadb (또는 mysql-client)','postgres':'brew install libpq (또는 Postgres.app)'}
CHUNK=65536
MULTIWORD=['MATERIALIZED VIEW DATA','TEXT SEARCH CONFIGURATION','TEXT SEARCH DICTIONARY','TABLE DATA','SEQUENCE SET','SEQUENCE OWNED BY',
           'FK CONSTRAINT','DEFAULT ACL','MATERIALIZED VIEW','FOREIGN TABLE','EVENT TRIGGER','LARGE OBJECT','BLOB','ACL']
MAX_RESTORE_BYTES=1024*1024*1024
# Statements in a MariaDB dump that would leave the chosen database or reach the server's files.
FOREIGN=re.compile(rb'^\s*(?:USE\s|\\u|CONNECT\s|\\r|CREATE\s+(?:DATABASE|SCHEMA)\s|LOAD\s+DATA\s|SYSTEM\s|\\!|SOURCE\s|\\\.)',re.I|re.M)

def tool(engine,role):
    path=os.pathsep.join([os.environ.get('PATH','')]+SEARCH_DIRS)
    for name in TOOLS[(engine,role)]:
        found=shutil.which(name,path=path)
        if found:return found
    raise ValueError(TOOLS[(engine,role)][0]+' 실행 파일을 찾지 못했습니다. 터미널에서 '+INSTALL[engine]+' 로 설치한 뒤 다시 시도하세요.')

def _option(value):
    return '"'+str(value).replace('\\','\\\\').replace('"','\\"').replace('\n','\\n')+'"'

@contextlib.contextmanager
def connection_args(config,password):
    """Yields (leading argv, env) for the client tools, through the SSH tunnel when the connection uses one."""
    with target(config) as (host,port):
        tunneled=host!=config['host']
        env={k:v for k,v in os.environ.items() if not k.startswith(('PG','MYSQL'))}
        if config['engine']=='mariadb':
            # ponytail: the CLI cannot verify the original host name through a tunnel; refuse rather than skip checks.
            if config.get('tls')=='verify' and tunneled:raise ValueError('TLS 인증서 검증과 SSH 터널을 함께 쓰는 연결은 덤프 도구로 백업·복원할 수 없습니다.')
            lines=['[client]','user='+_option(config['user']),'password='+_option(password or ''),'host='+_option(host),'port='+str(int(port))]
            if config.get('tls')=='verify':
                lines.append('ssl-verify-server-cert')
                if config.get('caFile'):lines.append('ssl-ca='+_option(config['caFile']))
            with tempfile.TemporaryDirectory(prefix='dbw-dump-') as folder:
                path=os.path.join(folder,'client.cnf')
                with open(os.open(path,os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600),'w',encoding='utf-8') as f:f.write('\n'.join(lines)+'\n')
                yield ['--defaults-extra-file='+path],env
        else:
            env.update(PGHOST=config['host'] if config.get('tls')=='verify' else host,PGPORT=str(int(port)),PGUSER=config['user'],
                       PGDATABASE=config['database'] or 'postgres',PGCONNECT_TIMEOUT='10',PGSSLMODE='verify-full' if config.get('tls')=='verify' else 'disable')
            if password:env['PGPASSWORD']=password
            if tunneled and config.get('tls')=='verify':env['PGHOSTADDR']=host
            if config.get('caFile') and config.get('tls')=='verify':env['PGSSLROOTCERT']=config['caFile']
            yield [],env

def _failure(proc,err,secret):
    err.seek(0);detail=err.read(2000).decode('utf-8','replace')
    if secret:detail=detail.replace(secret,'[REDACTED]')
    return ValueError('덤프 도구가 실패했습니다(종료 코드 '+str(proc.returncode)+'): '+detail.strip())

def check_scope(config,schema):
    if schema not in (config.get('allowedSchemas') or []):raise ValueError('연결에 허용한 DB/스키마만 백업·복원할 수 있습니다.')

def dump(config,password,schema):
    """Yields the dump file bytes; raises (ending the download) if the tool fails."""
    check_scope(config,schema);binary=tool(config['engine'],'dump')
    with connection_args(config,password) as (lead,env),tempfile.TemporaryFile() as err:
        if config['engine']=='mariadb':
            argv=[binary,*lead,'--single-transaction','--quick','--no-tablespaces','--skip-triggers','--default-character-set=utf8mb4',schema]
        else:argv=[binary,*lead,'--format=custom','--no-owner','--no-privileges','--schema='+schema]
        proc=subprocess.Popen(argv,stdin=subprocess.DEVNULL,stdout=subprocess.PIPE,stderr=err,env=env)
        try:
            while True:
                chunk=proc.stdout.read(CHUNK)
                if not chunk:break
                yield chunk
            if proc.wait()!=0:raise _failure(proc,err,password)
        finally:
            if proc.poll() is None:proc.kill();proc.wait()
            proc.stdout.close()

def filename(config,schema,stamp):
    return re.sub(r'[^A-Za-z0-9_.-]+','_',(config['name'] or 'db')+'-'+schema)+'-'+stamp+('.sql' if config['engine']=='mariadb' else '.dump')

def summary(config,schema,path):
    """Preview rows for a restore file; refuses files that would act outside the chosen DB/schema."""
    check_scope(config,schema);size=os.path.getsize(path)
    if config['engine']=='mariadb':
        counts={'DROP TABLE':0,'CREATE TABLE':0,'INSERT':0}
        with open(path,'rb') as f:
            head=f.read(5)
            if head.startswith(b'PGDMP'):raise ValueError('PostgreSQL 덤프 파일입니다. MariaDB 연결에는 MariaDB/MySQL SQL 덤프만 복원할 수 있습니다.')
            f.seek(0)
            for line in f:
                if FOREIGN.match(line):raise ValueError('다른 DB로 전환하거나 서버 파일·셸에 접근하는 문장(USE, CREATE DATABASE, LOAD DATA, SOURCE 등)이 있는 덤프는 복원하지 않습니다. 이 앱이나 단일 DB 덤프를 사용하세요.')
                for key,pattern in (('DROP TABLE',b'DROP TABLE'),('CREATE TABLE',b'CREATE TABLE'),('INSERT',b'INSERT INTO')):
                    if line.lstrip().upper().startswith(pattern):counts[key]+=1
        rows=[[k,v] for k,v in counts.items()]
    else:
        with open(path,'rb') as f:
            if f.read(5)!=b'PGDMP':raise ValueError('pg_dump 사용자 지정 형식(.dump) 파일만 복원할 수 있습니다. 이 앱의 덤프 백업으로 만든 파일을 사용하세요.')
        listing=subprocess.run([tool('postgres','restore'),'--list',path],stdin=subprocess.DEVNULL,capture_output=True,timeout=60)
        if listing.returncode!=0:raise ValueError('덤프 목록을 읽지 못했습니다: '+listing.stderr.decode('utf-8','replace')[:500])
        counts={}
        for line in listing.stdout.decode('utf-8','replace').splitlines():
            # "123; 1259 16390 TABLE DATA public items owner": the type may be several words, the schema follows it.
            m=re.match(r'^\d+;\s+\d+\s+\d+\s+(.*)$',line)
            if not m:continue
            words=m.group(1).split();kind=next((k for k in MULTIWORD if words[:len(k.split())]==k.split()),words[0] if words else '')
            rest=words[len(kind.split()):]
            if rest and rest[0]==schema:counts[kind]=counts.get(kind,0)+1
        if not counts:raise ValueError('덤프에 '+schema+' 스키마의 객체가 없습니다. 같은 이름의 스키마로만 복원할 수 있습니다.')
        rows=[[k,v] for k,v in sorted(counts.items())]
    return {'size':size,'rows':rows}

def restore(config,password,schema,path):
    check_scope(config,schema);binary=tool(config['engine'],'restore')
    with connection_args(config,password) as (lead,env),tempfile.TemporaryFile() as err,open(path,'rb') as source:
        if config['engine']=='mariadb':
            # --sandbox (MariaDB client) disables shell/file client commands as a second guard.
            argv=[binary,*lead,'--batch','--sandbox','--local-infile=0','--default-character-set=utf8mb4','--database='+schema]
            proc=subprocess.run(argv,stdin=source,stdout=subprocess.DEVNULL,stderr=err,env=env)
        else:
            argv=[binary,*lead,'--no-owner','--no-privileges','--single-transaction','--exit-on-error','--schema='+schema,'--dbname='+env['PGDATABASE'],path]
            proc=subprocess.run(argv,stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=err,env=env)
        if proc.returncode!=0:raise _failure(proc,err,password)
    return {'affectedRows':0,'restored':True}
