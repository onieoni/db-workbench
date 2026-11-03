"""Unified requests and replay metadata. Result rows and approval tokens stay transient."""
import contextlib
import difflib
import re
import uuid
import sqlglot
from sqlglot import exp
from .database import now
from .diagnostics import tables

SQL_STARTS = {'SELECT','WITH','INSERT','UPDATE','DELETE','REPLACE','CREATE','ALTER','DROP',
              'TRUNCATE','EXPLAIN','SHOW','DESCRIBE','DESC','SET','CALL','GRANT','REVOKE',
              'BEGIN','COMMIT','ROLLBACK','COPY','VALUES','USE','EXEC','MERGE'}


class RejectedProposal(ValueError):
    """A rejected AI statement retained only for diagnostics, never execution."""
    def __init__(self, message, sql):
        super().__init__(message)
        self.sql = sql


class RequestError(ValueError):
    """Carry the server's classification with a failed execution, including auto mode."""
    def __init__(self, message, input_type):
        super().__init__(message)
        self.input_type = input_type


def classify(text, engine):
    # Use the tokenizer so comments, quoted identifiers and strings are not prose signals.
    try:
        tokens = sqlglot.Dialect.get_or_raise('mysql' if engine == 'mariadb' else 'postgres').tokenizer().tokenize(text)
    except Exception:
        first = re.match(r'\s*([A-Za-z]+)', text)
        return 'sql' if first and first[1].upper() in SQL_STARTS else 'ambiguous'
    if not tokens:
        return 'sql'
    first = tokens[0].text.upper()
    if re.match(r'(?i)^\s*(?:(?:show|give|tell)\s+me\b|(?:explain|describe)\s+(?:this|the|how|why)\b)', text):
        return 'natural'
    if first in SQL_STARTS:
        # A request about SQL can start with its keyword; do not silently execute it.
        if any(re.search(r'(설명|보여|알려|해줘|해주세요|싶어)', t.text) and
               t.token_type.name == 'VAR' for t in tokens):
            return 'ambiguous'
        return 'sql'
    if (first == '(' and any(t.text.upper() in SQL_STARTS for t in tokens[1:3])) or difflib.get_close_matches(first, SQL_STARTS, n=1, cutoff=0.8):
        return 'sql'
    if re.search(r'[가-힣]', text) or re.match(r'(?i)^(please|show|find|list|what|how|why|which|give|tell|can|could|explain)\b', text):
        return 'natural'
    if re.search(r'(?i)\bFROM\s+\S+|\bWHERE\s+\S+\s*=', text):
        return 'sql'
    # Short names and otherwise unclear input require an explicit choice, not a guess.
    return 'ambiguous'


def save_entry(app, cid, entry):
    with app.store.lock:
        entries = app.store.read(cid, 'requests', [])
        entries = [e for e in entries if e['id'] != entry['id']]
        entries.append(entry)
        app.store.write(cid, 'requests', entries[-500:])


def progress(app,stage):
    tracker=getattr(app,'progress',None)
    if tracker:tracker.stage(stage)

def capture(app,cid):
    def clean(value):
        if isinstance(value,str):return app.safe_text(cid,value)
        if isinstance(value,list):return [clean(v) for v in value]
        if isinstance(value,dict):return {k:clean(v) for k,v in value.items()}
        return value
    try:return clean(app.progress.diagnostics())
    except Exception:return {'version':1,'unavailable':True}

def run_script(app, cid, items):
    """Several statements: reads run now; any write makes one preview for the whole script."""
    info = {'statements': len(items), 'reads': [x['sql'] for x in items if x['kind'] == 'read'],
            'writes': sum(x['kind'] == 'write' for x in items),
            'skipped': [{'index': x['index'], 'reason': x['reason']} for x in items if x['kind'] == 'skipped']}
    if items and all(x['kind'] == 'ddl' for x in items):
        progress(app, 'preview')
        return {'script': {**info, 'ddl': len(items)}, 'preview': app.action(cid, 'ddl-script-preview', {'items': items})}
    if info['writes']:
        progress(app, 'preview')
        return {'script': info, 'preview': app.action(cid, 'script-preview', {'items': items})}
    results = []
    for sql in info['reads']:
        progress(app, 'query')
        results.append({'sql': sql, 'result': app.action(cid, 'query', {'sql': sql})})
    return {'script': info, 'results': results}


def script_file(app, cid, data):
    text, name = data.get('sql', ''), data.get('filename', '')
    if not isinstance(name, str) or not name or len(name) > 200:raise ValueError('SQL 파일 이름을 확인하세요.')
    forwarded = {key: data[key] for key in ('connectionRevision', 'progressId') if key in data}
    return execute(app, cid, {'input': text, 'inputType': 'sql', **forwarded}, file_name=name)


def execute(app, cid, data, file_name=None):
    text = data.get('input', '')
    limit = 2 * 1024 * 1024 if file_name else 20000
    if not isinstance(text, str) or not text.strip() or (len(text.encode('utf-8')) if file_name else len(text)) > limit:
        raise ValueError('SQL 파일은 2MB까지 실행할 수 있습니다.' if file_name else 'SQL 또는 자연어 요청을 1~20,000자로 입력하세요.')
    mode = data.get('inputType', 'auto')
    if mode not in ('auto', 'sql', 'natural'):
        raise ValueError('입력 유형을 확인하세요.')
    c = app.store.connection(cid)
    if 'connectionRevision' in data and data['connectionRevision'] != c['revision']:
        raise ValueError('연결 설정이 변경됐습니다. 화면을 갱신한 뒤 다시 요청하세요.')
    mode = classify(text, c['engine']) if mode == 'auto' else mode
    if mode == 'ambiguous' and re.fullmatch(r'(?i)\s*(yes|no|ok|okay|sure|yep|nope)[.!]?\s*', text) and data.get('contextRequestId'):
        mode = 'natural'
    if mode == 'ambiguous':
        return {'needsInputType': True, 'message': '입력 의도를 확인해 주세요. SQL로 실행할까요, 자연어로 해석할까요?'}
    # A file is recorded by name only; its contents stay out of the request history.
    entry = dict(id=str(uuid.uuid4()), at=now(), input='[SQL 파일] '+file_name if file_name else text, inputType=mode,
                 provider=data.get('provider', 'codex') if mode == 'natural' else None,
                 connectionRevision=c['revision'], status='pending', sql=None)
    # Persist intent before starting an operation; never include result/preview objects.
    save_entry(app, cid, entry)
    response = {'inputType': mode, 'requestId': entry['id']}
    try:
        if mode == 'natural':
            view_sql = app.view_context(cid, data.get('viewContext'))
            entry['contextRequestId'] = data.get('contextRequestId')
            entry['contextBeforeRequestId'] = data.get('contextBeforeRequestId')
            entry['viewContext'] = (dict(connectionId=cid, revision=c['revision'], sql=app.safe_text(cid, view_sql))
                                    if view_sql else None)
            response.update(app.action(cid, 'chat', {'question':text, 'provider':entry['provider'], 'executeRead':False, 'requestId':entry['id'], 'viewContext':entry['viewContext'], 'contextRequestId':entry['contextRequestId'], 'contextBeforeRequestId':entry['contextBeforeRequestId']}))
            statement = response['message'].get('sql')
            if 'export' in response:entry['exportTables']=response['export']['tables']
        else:
            statement = text
            items = app.db.script_items(cid, text)
            if items is not None:
                statement = None
                if file_name: entry['file'] = True
                response.update(run_script(app, cid, items))
                entry['sql'] = None if file_name else ';\n'.join(x['sql'] for x in items if x['kind'] != 'skipped')[:20000]
        if statement:
            entry['sql'] = statement
            progress(app,'validation')
            policy = app.db.policy(cid, statement)
            app.progress.observe('tables',tables(policy['tree']))
            response['sql'] = policy['sql']
            # Display-only formatting; execution and approval continue to use sql.
            response['formattedSql'] = policy['tree'].sql(
                dialect='mysql' if c['engine']=='mariadb' else 'postgres', pretty=True, indent=2)
            entry['sql'] = policy['sql']
            entry['formattedSql'] = response['formattedSql']
            if policy['kind'] == 'read':
                # Paging re-validates this on every page; typed SQL keeps the user's own LIMIT.
                response['pageSql'] = statement if mode != 'natural' else policy['sql']
                if 'result' not in response:
                    progress(app,'query')
                    response['result'] = app.action(cid, 'query', {'sql':policy['sql']})
            else:
                progress(app,'preview')
                response['preview'] = app.action(cid, 'preview', {'sql':policy['sql']})
                # Bind the audit message to this exact approval, never to matching SQL.
                with app.db.pending.lock:
                    pending=app.db.pending.items.get(response['preview']['token'])
                    if pending:
                        pending[3]['conversationId']=response.get('message',{}).get('conversationId')
        entry['status'] = 'preview' if 'preview' in response else 'success'
        if 'message' in response:
            response['message']['executionStatus'] = entry['status']
            if 'result' in response: response['message']['rowCount'] = response['result']['rowCount']
    except Exception as error:
        entry['status'] = 'error'
        if isinstance(error, RejectedProposal):
            entry['sql'] = error.sql
        entry['error'] = app.safe_error(cid, error)
        entry['diagnostics']=capture(app,cid)
        with contextlib.suppress(Exception):
            save_entry(app, cid, entry)
            app.message_outcome(cid, entry['id'], 'error', error=entry['error'])
        raise RequestError(entry['error'], mode) from error
    entry['diagnostics']=response['diagnostics']=capture(app,cid)
    try:
        save_entry(app, cid, entry)
        app.message_outcome(cid, entry['id'], entry['status'], row_count=response.get('result', {}).get('rowCount'))
    except Exception:
        response['historyWarning'] = '요청은 처리했지만 히스토리를 갱신하지 못했습니다.'
    return response


def replay(app, cid, data):
    entry = next((e for e in app.store.read(cid, 'requests', []) if e['id'] == data.get('requestId')), None)
    if entry is None:
        raise ValueError('이 연결에서 요청 기록을 찾지 못했습니다.')
    if entry.get('file'):
        raise ValueError('SQL 파일 실행 기록은 다시 실행할 수 없습니다. 파일을 다시 열어 실행하세요.')
    if entry['connectionRevision'] != app.store.connection(cid)['revision']:
        raise ValueError('연결 설정이 바뀐 기록입니다. 내용을 입력창에 복사한 후 대상 DB를 확인해 실행하세요.')
    return execute(app, cid, {'input':entry['input'], 'inputType':entry['inputType'], 'provider':entry.get('provider'),
                             'contextRequestId':entry.get('contextRequestId'), 'viewContext':entry.get('viewContext'),
                             'contextBeforeRequestId':(entry.get('contextBeforeRequestId') or entry['id'])
                             if entry.get('contextRequestId') else None})


def browse(app, cid, data):
    c = app.store.connection(cid)
    schema, name = data.get('schema'), data.get('table')
    if not isinstance(schema, str) or not isinstance(name, str) or schema not in c['allowedSchemas']:
        raise ValueError('허용된 스키마의 테이블을 선택하세요.')
    table = next((t for t in app.store.read(cid, 'schema', {}).get('tables', [])
                  if t['schema'] == schema and t['name'] == name), None)
    if table is None:
        raise ValueError('테이블 목록을 갱신한 후 다시 선택하세요.')
    query = exp.select('*').from_(exp.Table(this=exp.to_identifier(name, quoted=True),
                                         db=exp.to_identifier(schema, quoted=True)))
    if table.get('primaryKey'):
        query = query.order_by(*(exp.column(key, quoted=True) for key in table['primaryKey']))
    sql = query.sql(dialect='mysql' if c['engine'] == 'mariadb' else 'postgres')
    return execute(app, cid, {'input':sql, 'inputType':'sql'})
