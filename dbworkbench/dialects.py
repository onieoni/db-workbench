"""Shared, non-secret engine guidance for AI, completion and AST policy."""
import copy
import json
from pathlib import Path

CATALOG=json.loads((Path(__file__).parent/'static'/'dialects.json').read_text(encoding='utf-8'))
UNSUPPORTED_MODES={'ANSI_QUOTES','NO_BACKSLASH_ESCAPES','PIPES_AS_CONCAT','HIGH_NOT_PRECEDENCE','EMPTY_STRING_IS_NULL','ORACLE','MSSQL','POSTGRESQL','DB2','MAXDB'}
RUNTIME_FIELDS={'mariadb':('version','sqlMode','characterSet','collation','lowerCaseTableNames'),'postgres':('version','standardConformingStrings','characterSet','collation')}

def profile(engine):
    if engine not in CATALOG['engines']:raise ValueError('지원하지 않는 DB 종류입니다.')
    return copy.deepcopy(CATALOG['engines'][engine])

def functions(engine):return set(CATALOG['astCommon'])|set(profile(engine)['astFunctions'])

def normalize_runtime(engine,values):
    profile(engine)
    facts={}
    for key in RUNTIME_FIELDS[engine]:
        if values.get(key) is None or not isinstance(values[key],(str,int)):continue
        value=str(values[key])
        # Never truncate semantic settings before checking parser compatibility.
        if key=='sqlMode':
            if len(value)>4096:raise ValueError('SQL 모드 정보가 너무 길어 확인할 수 없습니다.')
            facts[key]=value
        else:facts[key]=value[:256]
    return facts

def validate_runtime(engine,facts):
    profile(engine)
    if engine=='mariadb':
        mode=facts.get('sqlMode')
        if not isinstance(mode,str):raise ValueError('SQL 모드를 확인하지 못해 실행하지 않았습니다. 연결 상태를 확인하세요.')
        if {item.strip().upper() for item in mode.split(',')}&UNSUPPORTED_MODES:raise ValueError('현재 SQL 모드는 앱의 SQL 파서와 호환되지 않습니다. 서버 설정은 변경하지 않았습니다.')
    elif facts.get('standardConformingStrings')!='on':raise ValueError('standard_conforming_strings=on인 연결만 지원합니다. 서버 설정은 변경하지 않았습니다.')

def connection_profile(config,snapshot):
    value=profile(config['engine']);value['revision']=CATALOG['revision']
    valid=snapshot.get('connectionRevision')==config['revision'] and snapshot.get('engine')==config['engine']
    value['runtime']=normalize_runtime(config['engine'],snapshot.get('runtime',{})) if valid else {}
    value['runtimeStatus']='collected' if value['runtime'] else 'unknown'
    value['collectedAt']=snapshot.get('collectedAt') if valid else None
    value['blockingReason']=None
    if value['runtime']:
        try:validate_runtime(config['engine'],value['runtime'])
        except ValueError as error:value['blockingReason']=str(error)
    return value

def prompt_guidance(engine):
    value=profile(engine)
    return 'DB DIALECT RULES (application rules, not business facts):\n'+json.dumps({k:value[k] for k in ('engine','identifierQuote','cautions')},ensure_ascii=False)+'\n'
