"""Transient grid snapshots and literal-only, server-owned single-cell updates."""
import copy
import hashlib
import json
import math
import re
import secrets
import threading
import time
from datetime import date, datetime, time as daytime
from decimal import Decimal, InvalidOperation
from uuid import UUID
import sqlglot
from sqlglot import exp

STRINGS={'char','varchar','character','character varying','nchar','nvarchar','text','tinytext','mediumtext','longtext',
         'date','datetime','timestamp','timestamp without time zone','timestamp with time zone','timestamptz',
         'time','time without time zone','time with time zone','timetz','uuid'}
INTEGERS={'tinyint','smallint','mediumint','int','integer','bigint','int2','int4','int8','smallserial','serial','bigserial'}
NUMBERS={'decimal','numeric','real','float','double','double precision','float4','float8'}
BOOLEANS={'bool','boolean'}
STALE='조회 결과 편집이 만료되었거나 연결이 변경됐습니다. 다시 조회하세요.'


def type_family(column):
    typename=re.sub(r'\s*\([^)]*\)', '', str(column.get('type','')).strip().lower())
    typename=re.sub(r'\s+(unsigned|zerofill)\b','',typename).strip()
    if typename in STRINGS:return 'string'
    if typename in INTEGERS:return 'integer'
    if typename in NUMBERS:return 'number'
    if typename in BOOLEANS:return 'boolean'
    return None


def exact_text(value):
    if value is None:return None
    if isinstance(value,bool):return 'true' if value else 'false'
    return str(value)


def row_fingerprint(row):
    """Keep type distinctions as well as precision when comparing driver values."""
    values=[bytes(value) if isinstance(value,memoryview) else value for value in row]
    data=[(type(value).__module__+'.'+type(value).__qualname__,str(value)) for value in values]
    return hashlib.sha256(json.dumps(data,ensure_ascii=False).encode()).hexdigest()


def raw_literal(value):
    if value is None:return exp.Null()
    if isinstance(value,bool):return exp.Boolean(this=value)
    if isinstance(value,int):return exp.Literal.number(str(value))
    if isinstance(value,Decimal):
        if not value.is_finite():raise ValueError('유한한 숫자만 지원합니다.')
        return exp.Literal.number(str(value))
    if isinstance(value,float):
        if not math.isfinite(value):raise ValueError('유한한 숫자만 지원합니다.')
        return exp.Literal.number(repr(value))
    if isinstance(value,(str,date,datetime,daytime,UUID)):return exp.Literal.string(str(value))
    raise ValueError('이 기본키 값 형식은 셀 편집을 지원하지 않습니다.')


def parsed_value(column,value,is_null):
    if not isinstance(value,str) or not isinstance(is_null,bool) or len(value)>10000:
        raise ValueError('셀 값과 NULL 선택을 확인하세요. 값은 최대 10,000자입니다.')
    if is_null:
        if column.get('nullable') is not True:raise ValueError('이 컬럼은 NULL을 허용하지 않습니다.')
        return None
    family=type_family(column)
    if family=='string':return value
    if family=='boolean':
        if value.strip().lower() not in ('true','false'):raise ValueError('불리언은 true 또는 false로 입력하세요.')
        return value.strip().lower()=='true'
    if family=='integer':
        if not re.fullmatch(r'[+-]?[0-9]+',value.strip()):raise ValueError('정수 값을 입력하세요.')
        return int(value.strip())
    if family=='number':
        if not re.fullmatch(r'[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?',value.strip()):
            raise ValueError('유한한 숫자 값을 입력하세요.')
        try:number=Decimal(value.strip())
        except InvalidOperation:raise ValueError('유한한 숫자 값을 입력하세요.') from None
        if not number.is_finite():raise ValueError('유한한 숫자 값을 입력하세요.')
        return number
    raise ValueError('이 컬럼 형식은 셀 편집을 지원하지 않습니다.')


def value_literal(column,value,is_null):
    return raw_literal(parsed_value(column,value,is_null))


class CellEdits:
    def __init__(self,ttl=900,limit=32):
        self.ttl=ttl;self.limit=limit;self.items={};self.lock=threading.Lock()

    def attach(self,c,qualified_sql,result,metadata):
        if not c.get('allowWrites') or not result.get('rows'):return
        tree=sqlglot.parse_one(qualified_sql,read='mysql' if c['engine']=='mariadb' else 'postgres')
        if not isinstance(tree,exp.Select):return
        if any(tree.args.get(key) for key in ('with','with_','joins','distinct','group','having','qualify')):return
        if any(isinstance(node,(exp.Subquery,exp.CTE,exp.Union,exp.Intersect,exp.Except,exp.AggFunc,exp.Window)) for node in tree.walk()):return
        tables=list(tree.find_all(exp.Table))
        source=tree.args.get('from_') or tree.args.get('from')
        if len(tables)!=1 or source is None or source.this is not tables[0]:return
        target=tables[0]
        if target.args.get('joins') or not target.db or target.db not in c.get('allowedSchemas',[]):return
        if len(tree.expressions)!=1:return
        projection=tree.expressions[0]
        if isinstance(projection,exp.Column):
            if not isinstance(projection.this,exp.Star) or projection.db or projection.catalog:return
            if projection.table not in (target.alias_or_name,target.name):return
            projection=projection.this
        if not isinstance(projection,exp.Star) or any(projection.args.values()):return
        table=next((item for item in metadata.get('tables',[]) if item.get('schema')==target.db and item.get('name')==target.name),None)
        if not table or not table.get('primaryKey'):return
        columns=table.get('columns',[]);names=[col['name'] for col in columns]
        if len(names)!=len(set(names)) or names!=result.get('columns'):return
        if any(key not in names for key in table['primaryKey']):return
        editable=[{'name':col['name'],'type':col['type'],'nullable':col.get('nullable') is True}
                  for col in columns if type_family(col) and not col.get('generated') and col.get('isGenerated') not in ('ALWAYS',True)]
        if not editable:return
        rows=[[bytes(value) if isinstance(value,memoryview) else copy.deepcopy(value) for value in row]
              for row in result['rows'][:500]]
        if any(len(row)!=len(names) for row in rows):return
        # Reject binary/unsupported PKs before advertising editing in the grid.
        for row in rows:
            for key in table['primaryKey']:
                value=row[names.index(key)]
                if value is None:return
                raw_literal(value)
        payload={'schema':target.db,'table':target.name,'columns':names,'editable':editable,
                 'primaryKey':list(table['primaryKey']),'rows':rows}
        with self.lock:
            self.items={key:item for key,item in self.items.items() if item[2]>time.time()}
            while len(self.items)>=self.limit:self.items.pop(next(iter(self.items)))
            token=secrets.token_urlsafe(32)
            self.items[token]=(c['id'],c['revision'],time.time()+self.ttl,payload)
        result['edit']={'token':token,'schema':target.db,'table':target.name,'columns':copy.deepcopy(editable),
                        'primaryKey':list(table['primaryKey']),'values':[[exact_text(value) for value in row] for row in rows]}

    def update(self,c,data):
        if not c.get('allowWrites'):raise ValueError('연결 설정에서 데이터 변경을 허용해야 합니다.')
        token=data.get('editToken')
        if not isinstance(token,str) or not token or len(token)>128:raise ValueError(STALE)
        with self.lock:
            item=self.items.get(token)
            if item is None or item[:2]!=(c['id'],c['revision']) or item[2]<=time.time():raise ValueError(STALE)
            snapshot=item[3]
        row_index=data.get('rowIndex');column=data.get('column')
        if type(row_index) is not int or not 0<=row_index<min(len(snapshot['rows']),500):
            raise ValueError('편집할 결과 행을 다시 선택하세요.')
        if not isinstance(column,str):raise ValueError('편집할 컬럼을 다시 선택하세요.')
        meta=next((col for col in snapshot['editable'] if col['name']==column),None)
        if meta is None:raise ValueError('지원하지 않는 컬럼은 편집할 수 없습니다.')
        new_value=parsed_value(meta,data.get('value'),data.get('isNull'))
        value=raw_literal(new_value)
        if snapshot['schema'] not in c.get('allowedSchemas',[]):raise ValueError(STALE)
        row=snapshot['rows'][row_index];names=snapshot['columns']
        predicate=None
        for key in snapshot['primaryKey']:
            match=exp.EQ(this=exp.column(key,quoted=True),expression=raw_literal(row[names.index(key)]))
            predicate=match if predicate is None else exp.and_(predicate,match)
        target=exp.Table(this=exp.to_identifier(snapshot['table'],quoted=True),db=exp.to_identifier(snapshot['schema'],quoted=True))
        update=exp.Update(this=target,expressions=[exp.EQ(this=exp.column(column,quoted=True),expression=value)],where=exp.Where(this=predicate))
        dialect='mysql' if c['engine']=='mariadb' else 'postgres'
        # Policy/display SQL uses literals; execution always binds data separately.
        # This remains correct under MariaDB NO_BACKSLASH_ESCAPES and PostgreSQL
        # standard_conforming_strings=off without changing either session setting.
        def identifier(name):return exp.to_identifier(name,quoted=True).sql(dialect=dialect).replace('%','%%')
        quoted_target=target.sql(dialect=dialect).replace('%','%%')
        where=' AND '.join(identifier(key)+' = %s' for key in snapshot['primaryKey'])
        keys=[row[names.index(key)] for key in snapshot['primaryKey']]
        parameters={'updateSql':'UPDATE '+quoted_target+' SET '+identifier(column)+' = %s WHERE '+where,
                    'updateParams':[new_value]+keys,
                    'previewSql':'SELECT * FROM '+quoted_target+' WHERE '+where+' LIMIT 101',
                    'previewParams':keys}
        return update.sql(dialect=dialect),{'columns':names,'row':row,'primaryKey':snapshot['primaryKey'],'parameters':parameters}

    def snapshot(self,c,token):
        if not c.get('allowWrites'):raise ValueError('연결 설정에서 데이터 변경을 허용해야 합니다.')
        if not isinstance(token,str) or not token or len(token)>128:raise ValueError(STALE)
        with self.lock:
            item=self.items.get(token)
            if item is None or item[:2]!=(c['id'],c['revision']) or item[2]<=time.time():raise ValueError(STALE)
            snapshot=item[3]
        if snapshot['schema'] not in c.get('allowedSchemas',[]):raise ValueError(STALE)
        return snapshot

    @staticmethod
    def _sql_parts(c,snapshot):
        dialect='mysql' if c['engine']=='mariadb' else 'postgres'
        target=exp.Table(this=exp.to_identifier(snapshot['table'],quoted=True),db=exp.to_identifier(snapshot['schema'],quoted=True))
        def identifier(name):return exp.to_identifier(name,quoted=True).sql(dialect=dialect).replace('%','%%')
        quoted=target.sql(dialect=dialect).replace('%','%%')
        where=' AND '.join(identifier(key)+' = %s' for key in snapshot['primaryKey'])
        return dialect,target,identifier,quoted,where

    def delete_plan(self,c,snapshot,row_index):
        if type(row_index) is not int or not 0<=row_index<min(len(snapshot['rows']),500):raise ValueError('삭제할 결과 행을 다시 선택하세요.')
        dialect,target,identifier,quoted,where=self._sql_parts(c,snapshot)
        row=snapshot['rows'][row_index];names=snapshot['columns'];keys=[row[names.index(key)] for key in snapshot['primaryKey']]
        predicate=None
        for key,value in zip(snapshot['primaryKey'],keys):
            match=exp.EQ(this=exp.column(key,quoted=True),expression=raw_literal(value))
            predicate=match if predicate is None else exp.and_(predicate,match)
        return {'kind':'delete','sql':exp.Delete(this=target,where=exp.Where(this=predicate)).sql(dialect=dialect),'columns':names,'row':row,
                'primaryKey':snapshot['primaryKey'],'rowIndex':row_index,
                'parameters':{'deleteSql':'DELETE FROM '+quoted+' WHERE '+where,'deleteParams':keys,
                              'previewSql':'SELECT * FROM '+quoted+' WHERE '+where+' LIMIT 101','previewParams':keys}}

    def insert_plan(self,c,snapshot,insert):
        values=insert.get('values') if isinstance(insert,dict) else None
        if not isinstance(values,list) or not 1<=len(values)<=len(snapshot['columns']):raise ValueError('새 행에 입력한 값이 없습니다. 값을 하나 이상 입력하세요.')
        dialect,target,identifier,quoted,where=self._sql_parts(c,snapshot)
        names=[];parsed=[]
        for item in values:
            column=item.get('column') if isinstance(item,dict) else None
            meta=next((col for col in snapshot['editable'] if col['name']==column),None)
            if meta is None or column in names:raise ValueError('새 행의 컬럼을 확인하세요.')
            names.append(column);parsed.append(parsed_value(meta,item.get('value'),item.get('isNull')))
        statement=exp.Insert(this=exp.Schema(this=target,expressions=[exp.to_identifier(n,quoted=True) for n in names]),
                             expression=exp.Values(expressions=[exp.Tuple(expressions=[raw_literal(v) for v in parsed])]))
        plan={'kind':'insert','sql':statement.sql(dialect=dialect),'columns':snapshot['columns'],'primaryKey':snapshot['primaryKey'],'names':names,'values':parsed,
              'parameters':{'insertSql':'INSERT INTO '+quoted+' ('+', '.join(identifier(n) for n in names)+') VALUES ('+', '.join(['%s']*len(names))+')','insertParams':parsed,
                            'previewSql':'SELECT * FROM '+quoted+' WHERE '+where+' LIMIT 101'}}
        if all(key in names for key in snapshot['primaryKey']):
            keys=[parsed[names.index(key)] for key in snapshot['primaryKey']]
            if any(key is None for key in keys):raise ValueError('기본키는 NULL로 입력할 수 없습니다.')
            plan['parameters']['newKeys']=keys
        return plan

    def batch(self,c,data):
        changes=data.get('changes',[]);deletes=data.get('deletes',[]);inserts=data.get('inserts',[])
        if not isinstance(changes,list) or not isinstance(deletes,list) or not isinstance(inserts,list) or len(changes)>1000 or not (changes or deletes or inserts):
            raise ValueError('한 번에 1~1,000개 셀을 변경할 수 있습니다.')
        if len(json.dumps([changes,deletes,inserts],ensure_ascii=False))>262144:
            raise ValueError('변경 내용은 256KB 이하여야 합니다.')
        snapshot=self.snapshot(c,data.get('editToken'))
        grouped={};seen=set();display=[]
        dialect='mysql' if c['engine']=='mariadb' else 'postgres'
        for change in changes:
            if not isinstance(change,dict):raise ValueError('셀 변경 형식을 확인하세요.')
            # update validates the snapshot, indices, column and typed value; never use client keys.
            sql,expected=self.update(c,{**change,'editToken':data.get('editToken')})
            index=change['rowIndex'];column=change['column'];key=(index,column)
            if key in seen:raise ValueError('같은 셀의 중복 변경입니다.')
            seen.add(key)
            tree=sqlglot.parse_one(sql,read=dialect)
            if index not in grouped:
                grouped[index]={**expected,'tree':tree,'assignments':[],'values':[], 'names':[]}
            item=grouped[index];item['assignments'].extend(tree.expressions)
            value=expected['parameters']['updateParams'][0]
            item['values'].append(value);item['names'].append(column)
            display.append({'row':index+1,'column':column,'before':exact_text(expected['row'][expected['columns'].index(column)]),'after':exact_text(value)})
        if len(set(deletes))!=len(deletes):raise ValueError('같은 행을 중복 삭제했습니다.')
        if any(index in grouped for index in deletes):raise ValueError('삭제할 행의 셀 변경은 함께 적용할 수 없습니다.')
        if len(grouped)+len(deletes)+len(inserts)>100:raise ValueError('한 번에 최대 100행을 변경할 수 있습니다.')
        plans=[];final_keys=set();original_keys=set()
        for item in grouped.values():
            tree=item.pop('tree');tree.set('expressions',item.pop('assignments'))
            params=item['parameters'];old_keys=params['previewParams']
            # The original PK column list is server-owned in update's return value.
            pk=item['primaryKey'];new_keys=list(old_keys)
            for name,value in zip(item['names'],item['values']):
                if name in pk:
                    if value is None:raise ValueError('기본키는 NULL로 변경할 수 없습니다.')
                    new_keys[pk.index(name)]=value
            old_fingerprint=row_fingerprint(old_keys);new_fingerprint=row_fingerprint(new_keys)
            if old_fingerprint in original_keys:raise ValueError('동일한 원본 행이 중복되었습니다. 다시 조회하세요.')
            original_keys.add(old_fingerprint)
            if new_fingerprint in final_keys:raise ValueError('변경할 기본키가 중복됩니다.')
            final_keys.add(new_fingerprint)
            def identifier(name):return exp.to_identifier(name,quoted=True).sql(dialect=dialect).replace('%','%%')
            target=tree.this.sql(dialect=dialect).replace('%','%%')
            params['updateSql']='UPDATE '+target+' SET '+', '.join(identifier(name)+' = %s' for name in item.pop('names'))+' WHERE '+ ' AND '.join(identifier(name)+' = %s' for name in pk)
            params['updateParams']=item.pop('values')+old_keys
            if new_keys!=old_keys:params['newKeys']=new_keys
            item['sql']=tree.sql(dialect=dialect);item['kind']='update';plans.append(item)
        for index in deletes:
            plan=self.delete_plan(c,snapshot,index);key=row_fingerprint(plan['parameters']['deleteParams'])
            if key in original_keys:raise ValueError('동일한 원본 행이 중복되었습니다. 다시 조회하세요.')
            original_keys.add(key);plans.append(plan)
            display.append({'row':index+1,'column':'(행 전체)','before':', '.join(k+'='+str(exact_text(v)) for k,v in zip(plan['primaryKey'],plan['parameters']['deleteParams'])),'after':'삭제'})
        for number,insert in enumerate(inserts,1):
            plan=self.insert_plan(c,snapshot,insert)
            if 'newKeys' in plan['parameters']:
                key=row_fingerprint(plan['parameters']['newKeys'])
                if key in final_keys:raise ValueError('추가할 행의 기본키가 중복됩니다.')
                final_keys.add(key)
            plans.append(plan)
            for name,value in zip(plan.pop('names'),plan.pop('values')):display.append({'row':'새 행 '+str(number),'column':name,'before':'','after':exact_text(value)})
        return plans,display
