/* Local metadata completion only: no parsing or execution of queries. */
(function(root,factory){
  const api=factory();
  if(typeof module==='object'&&module.exports)module.exports=api;
  if(root)root.SqlCompletion=api;
})(typeof window==='undefined'?null:window,function(){
  'use strict';
  // SQL string literal for the app's supported modes: MariaDB always keeps backslash escapes and PostgreSQL requires
  // standard_conforming_strings=on (both checked at runtime), so this quoting is exact.
  function sqlString(engine,value){return "'"+(engine==='mariadb'?String(value).replace(/\\/g,'\\\\'):String(value)).replace(/'/g,"''")+"'";}
  function quoteIdent(engine,name){const q=engine==='postgres'?'"':'`';return q+String(name).split(q).join(q+q)+q;}
  const CATALOG=typeof module==='object'&&module.exports?require('./dialects.json'):null;
  const STARTERS=['SELECT','WITH','INSERT','UPDATE','DELETE'];
  const RESERVED=new Set('SELECT FROM WHERE JOIN LEFT RIGHT INNER ON AS AND OR NOT NULL IS DISTINCT GROUP ORDER HAVING LIMIT OFFSET ASC DESC CASE WHEN THEN ELSE END WITH UNION ALL INSERT INTO VALUES UPDATE SET DELETE USING OUTER CROSS FULL FETCH FOR OVER PARTITION BY'.split(' '));
  const isWord=ch=>Boolean(ch)&&/[\p{L}\p{N}_$]/u.test(ch);
  // Resolve SQL identifier spelling before comparing with catalog names. PostgreSQL
  // folds unquoted identifiers; quoted names and MariaDB catalog names stay exact.
  // MariaDB case folding depends on server settings, which this index does not know.
  const resolvedName=(token,index)=>index.engine==='postgres'&&token.kind==='word'?token.value.toLowerCase():token.value;
  const matchesName=(name,token,index)=>name===resolvedName(token,index);
  function buildIndex({connection={},schema={},dialectProfile=null}={}){
    const engine=connection.engine,profile=dialectProfile?.engine===engine?dialectProfile:CATALOG?.engines[engine];
    if(!['mariadb','postgres'].includes(engine)||!profile||profile.blockingReason)return {engine:null,scopes:[],tables:[],keywords:[],functions:[]};
    const scopes=[...new Set((connection.allowedSchemas||[]).filter(x=>typeof x==='string'))];
    const allowed=new Set(scopes),tables=[];
    for(const table of schema.tables||[]){
      if(!allowed.has(table.schema)||typeof table.name!=='string')continue;
      tables.push({schema:table.schema,name:table.name,columns:(table.columns||[]).filter(c=>typeof c.name==='string').map(c=>({name:c.name,type:String(c.type||''),primaryKey:(table.primaryKey||[]).includes(c.name)}))});
    }
    return {engine,scopes,tables,keywords:profile.keywords,functions:profile.functions};
  }
  function scan(text,engine){
    const tokens=[];let i=0;
    while(i<text.length){
      if(/\s/.test(text[i])){i++;continue;}
      const from=i,ch=text[i];let kind='punct',value=ch,closed=true;
      if(text.startsWith('--',i)||(engine==='mariadb'&&ch==='#')){
        kind='comment';while(i<text.length&&text[i]!=='\n')i++;closed=i<text.length;
      }else if(text.startsWith('/*',i)){
        kind='comment';i+=2;let depth=1;
        while(i<text.length&&depth){if(text.startsWith('/*',i)){depth++;i+=2;}else if(text.startsWith('*/',i)){depth--;i+=2;}else i++;}closed=depth===0;
      }else if(engine==='postgres'&&ch==='$'&&/^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/.test(text.slice(i))){
        kind='string';const delimiter=text.slice(i).match(/^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/)[0];
        const end=text.indexOf(delimiter,i+delimiter.length);closed=end!==-1;i=closed?end+delimiter.length:text.length;
      }else if(ch==="'"||ch==='"'||ch==='`'){
        kind=(engine==='postgres'?ch==='"':ch==='`')?'ident':'string';
        value='';i++;closed=false;
        while(i<text.length){
          if(text[i]===ch){if(text[i+1]===ch){value+=ch;i+=2;continue;}i++;closed=true;break;}
          // MariaDB strings and PostgreSQL E'...' accept backslash escapes.
          if(kind==='string'&&text[i]==='\\'&&(engine==='mariadb'||/^E$/i.test(tokens[tokens.length-1]?.value||''))){value+=text.slice(i,i+2);i=Math.min(i+2,text.length);continue;}
          value+=text[i++];
        }
      }else if(isWord(ch)){
        kind='word';i++;while(isWord(text[i]))i++;value=text.slice(from,i);
      }else i++;
      tokens.push({kind,value,from,to:i,closed});
    }
    return tokens;
  }
  const identifier=token=>token&&(token.kind==='word'||token.kind==='ident');
  function readName(tokens,offset){
    if(!identifier(tokens[offset]))return null;
    const names=[tokens[offset]];let end=offset+1;
    while(tokens[end]?.value==='.'&&identifier(tokens[end+1])){names.push(tokens[end+1]);end+=2;}
    return {names,end};
  }
  function tableMatches(index,names){
    if(names.length===1)return index.tables.filter(t=>matchesName(t.name,names[0],index));
    if(names.length===2)return index.tables.filter(t=>matchesName(t.schema,names[0],index)&&matchesName(t.name,names[1],index));
    return [];
  }
  function bindingsFor(tokens,index,cursor){
    // A nested FROM is not visible to an outer expression or a sibling subquery.
    // Keep only bindings in the cursor's parenthesis ancestry; this deliberately
    // does not derive columns for subqueries or CTEs.
    const scopes=new Map(),stack=[];let cursorScope=[];
    for(const token of tokens){
      scopes.set(token,stack.slice());
      if(token.kind==='punct'&&token.value==='(')stack.push(token.from);
      if(token.kind==='punct'&&token.value===')')stack.pop();
      if(token.from<cursor)cursorScope=stack.slice();
    }
    const bindings=[];
    for(let i=0;i<tokens.length;i++){
      if(tokens[i].kind!=='word'||!['FROM','JOIN','UPDATE','INTO'].includes(tokens[i].value.toUpperCase()))continue;
      const scope=scopes.get(tokens[i]);
      if(!scope.every((value,level)=>cursorScope[level]===value))continue;
      const parsed=readName(tokens,i+1);if(!parsed)continue;
      let end=parsed.end;
      if(tokens[end]?.kind==='word'&&tokens[end].value.toUpperCase()==='AS')end++;
      const alias=identifier(tokens[end])&&(tokens[end].kind==='ident'||!RESERVED.has(tokens[end].value.toUpperCase()))?tokens[end]:null;
      for(const table of tableMatches(index,parsed.names))bindings.push({table,alias:alias?resolvedName(alias,index):table.name,depth:scope.length});
    }
    return bindings.filter(binding=>!bindings.some(other=>other.alias===binding.alias&&other.depth>binding.depth));
  }
  function suggest({text='',cursor=text.length,index=buildIndex(),manual=false}={}){
    if(typeof text!=='string'||!index.engine)return [];
    cursor=Math.max(0,Math.min(text.length,Number.isFinite(cursor)?cursor:text.length));
    const all=scan(text,index.engine);
    if(all.some(t=>(t.kind==='string'||t.kind==='comment')&&t.from<cursor&&(cursor<t.to||(cursor===t.to&&!t.closed))))return [];
    // Work within the current statement; previous statements cannot provide aliases.
    let start=0,end=text.length;
    for(const token of all)if(token.kind==='punct'&&token.value===';'){if(token.to<=cursor)start=token.to;else{end=token.from;break;}}
    const tokens=all.filter(t=>t.from>=start&&t.to<=end&&t.kind!=='comment'&&t.kind!=='string');
    const first=tokens[0];
    if(first){
      if(first.kind!=='word')return [];
      const firstWord=first.value.toUpperCase();
      if(!STARTERS.includes(firstWord)&&!(tokens.length===1&&STARTERS.some(word=>word.startsWith(firstWord))))return [];
    }else if(!manual)return [];
    const current=tokens.find(t=>identifier(t)&&t.from<cursor&&cursor<=t.to);
    const from=current?current.from:cursor,to=current?current.to:cursor;
    let prefix=current?text.slice(current.from,cursor):'';
    if(current?.kind==='ident'){
      const delimiter=prefix[0];prefix=prefix.slice(1);if(current.closed&&cursor===current.to)prefix=prefix.slice(0,-1);
      prefix=prefix.split(delimiter+delimiter).join(delimiter);
    }
    const before=tokens.filter(t=>t.to<=from),previous=before[before.length-1];
    if(!manual&&!current&&previous?.value!=='.'&&!(previous?.kind==='word'&&RESERVED.has(previous.value.toUpperCase())))return [];
    const qualifiers=[];let at=before.length-1;
    while(before[at]?.value==='.'&&identifier(before[at-1])){qualifiers.unshift(before[at-1]);at-=2;}
    const quote=name=>quoteIdent(index.engine,name);
    const bindings=bindingsFor(tokens,index,cursor),candidates=[];
    const add=(label,detail,kind,insertText,match=label)=>{if(index.engine==='postgres'&&current?.kind==='ident'?match.includes(prefix):match.toLowerCase().includes(prefix.toLowerCase()))candidates.push({label,detail,kind,insertText,from,to});};
    if(!tokens.length||(tokens.length===1&&current===first))return index.keywords.filter(keyword=>keyword.startsWith(prefix.toUpperCase())).slice(0,12).map(keyword=>({label:keyword,detail:'SQL',kind:'keyword',insertText:keyword,from,to}));
    const columns=(table,alias)=>{for(const c of table.columns)add(c.name,table.schema+'.'+table.name+' · '+c.type+(c.primaryKey?' · PK':''),'column',(alias?quote(alias)+'.':'')+quote(c.name));};
    const tableContext=previous?.kind==='word'&&['FROM','JOIN','UPDATE','INTO'].includes(previous.value.toUpperCase());
    if(qualifiers.length){
      if(qualifiers.length===1){
        const qualifier=qualifiers[0],bound=bindings.filter(b=>matchesName(b.alias,qualifier,index));
        if(bound.length){for(const b of bound)columns(b.table);}
        else if(index.scopes.some(s=>matchesName(s,qualifier,index))){for(const t of index.tables.filter(t=>matchesName(t.schema,qualifier,index)))add(t.name,t.schema+' · 테이블','table',quote(t.name));}
        else for(const table of tableMatches(index,[qualifier]))columns(table);
      }else if(qualifiers.length===2){for(const table of tableMatches(index,qualifiers))columns(table);}
    }else{
      if(!tableContext){
        if(bindings.length)for(const b of bindings)columns(b.table,bindings.length>1?b.alias:null);
        else for(const table of index.tables)columns(table);
      }
      for(const table of index.tables)add(table.schema+'.'+table.name,'테이블','table',quote(table.schema)+'.'+quote(table.name),table.name);
      for(const scope of index.scopes)add(scope,index.engine==='postgres'?'스키마':'데이터베이스','schema',quote(scope));
      for(const keyword of index.keywords)add(keyword,'SQL','keyword',keyword);
      if(!tableContext)for(const name of index.functions)add(name,index.engine+' 함수','function',name);
    }
    const seen=new Set();return candidates.filter(c=>{const key=c.kind+'\0'+c.insertText;if(seen.has(key))return false;seen.add(key);return true;}).slice(0,12);
  }
  // Explorer "generate SQL" templates. `?` marks values to fill in: the validator rejects them, so an
  // unedited INSERT/UPDATE/DELETE cannot run or reach a preview by accident.
  function tableSql(engine,table){
    const q=name=>quoteIdent(engine,name),target=q(table.schema)+'.'+q(table.name),columns=table.columns||[];
    const writable=columns.filter(c=>!c.generated).map(c=>c.name),keys=(table.primaryKey||[]).length?table.primaryKey:writable;
    const where=keys.map(k=>q(k)+' = ?').join(' AND '),set=writable.filter(n=>!(table.primaryKey||[]).includes(n));
    return {
      name:table.name,qualified:target,
      select:'SELECT '+(columns.length?columns.map(c=>q(c.name)).join(', '):'*')+'\nFROM '+target,
      count:'SELECT COUNT(*) FROM '+target,
      insert:writable.length?'INSERT INTO '+target+' ('+writable.map(q).join(', ')+')\nVALUES ('+writable.map(()=>'?').join(', ')+')':null,
      update:set.length&&keys.length?'UPDATE '+target+'\nSET '+set.map(n=>q(n)+' = ?').join(', ')+'\nWHERE '+where:null,
      delete:keys.length?'DELETE FROM '+target+'\nWHERE '+where:null,
    };
  }
  // Table properties from the collected snapshot: index rows grouped by name, FKs grouped by referenced table
  // (the snapshot has no constraint names), and incoming references found in the other collected tables.
  function tableInfo(table,tables){
    const indexes=new Map(),fks=new Map(),incoming=new Map(),pk=table.primaryKey||[];
    for(const row of table.indexes||[]){
      const name=row.index_name,item=indexes.get(name)||{name,columns:[],unique:false,definition:row.indexdef||null,primary:name==='PRIMARY'||/_pkey$/.test(name)&&Boolean(row.indexdef)};
      if(row.column_name)item.columns.push(row.column_name);
      item.unique=row.indexdef?/\bUNIQUE\b/i.test(row.indexdef):String(row.non_unique)==='0';indexes.set(name,item);
    }
    for(const row of table.foreignKeys||[]){
      const key=row.referenced_table_schema+'.'+row.referenced_table_name,item=fks.get(key)||{target:key,schema:row.referenced_table_schema,table:row.referenced_table_name,pairs:[]};
      item.pairs.push([row.column_name,row.referenced_column_name]);fks.set(key,item);
    }
    for(const other of tables||[])for(const row of other.foreignKeys||[]){
      if(row.referenced_table_schema!==table.schema||row.referenced_table_name!==table.name)continue;
      const key=other.schema+'.'+other.name,item=incoming.get(key)||{source:key,schema:other.schema,table:other.name,pairs:[]};
      item.pairs.push([row.column_name,row.referenced_column_name]);incoming.set(key,item);
    }
    return {
      columns:(table.columns||[]).map((c,i)=>({...c,position:i+1,primaryKey:pk.includes(c.name)})),
      indexes:[...indexes.values()].sort((a,b)=>b.primary-a.primary||a.name.localeCompare(b.name)),
      foreignKeys:[...fks.values()],referencedBy:[...incoming.values()],
    };
  }
  return {buildIndex,suggest,quoteIdent,sqlString,tableSql,tableInfo};
});
