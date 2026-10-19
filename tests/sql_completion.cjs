'use strict';
const assert=require('node:assert/strict');
const {buildIndex,suggest,statementAt,statementRanges}=require('../dbworkbench/static/sql-completion.js');
const schema={tables:[
  {schema:'main',name:'orders',primaryKey:['id'],columns:[{name:'id',type:'integer'},{name:'customer',type:'text'},{name:'total',type:'decimal'}]},
  {schema:'archive',name:'orders',columns:[{name:'old_id',type:'integer'}]},
  {schema:'secret',name:'passwords',columns:[{name:'password',type:'text'}]},
  {schema:'main',name:'order items',columns:[{name:'item name',type:'text'}]},
  {schema:'main',name:'odd`"table',columns:[{name:'odd`"column',type:'text'}]}
]};
const index=buildIndex({connection:{engine:'mariadb',allowedSchemas:['main','archive']},schema});
const pg=buildIndex({connection:{engine:'postgres',allowedSchemas:['main']},schema});
const get=(text,extra={})=>suggest({text,cursor:text.length,index,...extra});
const choose=(text,label,extra={})=>{const entry=get(text,extra).find(e=>e.label===label);assert(entry,'Missing '+label+' in '+text);return entry;};
const insert=(text,entry)=>text.slice(0,entry.from)+entry.insertText+text.slice(entry.to);
assert.equal(index.tables.length,4);
assert(!JSON.stringify(index).includes('password'));
assert(!get('SELECT pass').length);
assert(!get('SELECT * FROM secret.').length);
assert.equal(choose('SEL','SELECT').insertText,'SELECT');
assert.equal(choose('SELECT * FR','FROM').kind,'keyword');
assert.equal(choose('SELECT * FROM ord','main.orders').insertText,'`main`.`orders`');
assert.equal(choose('SELECT * FROM ord','archive.orders').insertText,'`archive`.`orders`');
assert.equal(choose('SELECT * FROM main.','orders').insertText,'`orders`');
assert.equal(choose('SELECT * FROM "main"."ord','orders',{index:pg}).insertText,'"orders"');
assert.equal(insert('SELECT * FROM `main`.`ord',choose('SELECT * FROM `main`.`ord','orders')),'SELECT * FROM `main`.`orders`');
assert.equal(choose('SELECT * FROM `main`.`odd','odd`"table').insertText,'`odd``"table`');
assert.equal(choose('SELECT * FROM "main"."odd','odd`"table',{index:pg}).insertText,'"odd`""table"');
assert.equal(choose('SELECT * FROM main.orders o WHERE o.cu','customer').insertText,'`customer`');
assert.equal(choose('SELECT * FROM main.orders AS o WHERE o.to','total').kind,'column');
assert(!get('SELECT * FROM main.orders o WHERE o.old').length);
assert.equal(choose('SELECT * FROM archive.orders o WHERE o.ol','old_id').insertText,'`old_id`');
assert.equal(choose('SELECT * FROM main.orders WHERE orders.cu','customer').insertText,'`customer`');
assert.equal(choose('SELECT main.orders.cu','customer').insertText,'`customer`');
const future='SELECT o.cu FROM main.orders AS o';
assert.equal(insert(future,choose(future,'customer',{cursor:future.indexOf('cu')+2})),'SELECT o.`customer` FROM main.orders AS o');
const middle='SELECT * FROM main.orders o WHERE o.custmer = 1';
const entry=choose(middle,'customer',{cursor:middle.indexOf('custmer')+4});
assert.equal(middle.slice(entry.from,entry.to),'custmer');
assert.equal(insert(middle,entry),'SELECT * FROM main.orders o WHERE o.`customer` = 1');
const quoted='SELECT * FROM "main"."ordes" WHERE 1=1';
const quotedEntry=choose(quoted,'orders',{index:pg,cursor:quoted.indexOf('ordes')+3});
assert.equal(quoted.slice(quotedEntry.from,quotedEntry.to),'"ordes"');
assert.equal(insert(quoted,quotedEntry),'SELECT * FROM "main"."orders" WHERE 1=1');
for(const text of ["SELECT 'cu",'SELECT "cu',"SELECT 'it''s cu",'SELECT 1 -- cu','SELECT /* cu','SELECT /* outer /* inner */ cu','SELECT # cu','최근 주문 보여줘','이번 달 SELECT 결과 알려줘']){
  assert.deepEqual(get(text),[],text);assert.deepEqual(get(text,{manual:true}),[],text+' manual');
}
assert.deepEqual(get('SELECT $$cu',{index:pg}),[]);
assert.deepEqual(get('SELECT $tag$cu',{index:pg}),[]);
assert.deepEqual(get("SELECT E'escaped\\'cu",{index:pg}),[]);
assert(choose('SELECT /* done */ cu','customer'));
assert(choose('SELECT 1 -- comment\nFR','FROM'));
assert.deepEqual(get('SELECT * FROM main.orders o; SELECT o.cu'),[]);
assert.equal(get('').length,0);
assert.equal(get('',{manual:true})[0].label,'SELECT');
assert(get('',{manual:true}).every(e=>e.kind==='keyword'));
assert(get('sel').every(e=>e.kind==='keyword'));
assert.equal(get('sel')[0].insertText,'SELECT');
assert(get('SELECT ',{manual:true}).length<=12);
const emptyIndex=buildIndex({connection:{allowedSchemas:[]},schema});
assert.equal(emptyIndex.tables.length,0);
assert(get('SEL',{index:emptyIndex}).every(e=>e.kind==='keyword'));
const join=choose('SELECT * FROM main.orders a JOIN archive.orders b ON a.id=b.old_id WHERE ol','old_id');
assert.equal(join.insertText,'`b`.`old_id`');
assert(!get('SELECT * FROM secret.passwords s WHERE s.pass').length);
// PostgreSQL folds unquoted aliases before completion adds identifier quotes.
const caseSchema={tables:[
  {schema:'public',name:'orders',columns:[{name:'name',type:'text'},{name:'lower_order',type:'text'}]},
  {schema:'public',name:'people',columns:[{name:'name',type:'text'},{name:'person',type:'text'}]},
  {schema:'public',name:'Orders',columns:[{name:'UpperOrder',type:'text'}]},
  {schema:'Public',name:'orders',columns:[{name:'UpperScope',type:'text'}]}
]};
const caseIndex=buildIndex({connection:{engine:'postgres',allowedSchemas:['public','Public']},schema:caseSchema});
const upperAlias='SELECT na FROM public.orders O JOIN public.people P ON O.id=P.id';
const upperResults=get(upperAlias,{index:caseIndex,cursor:9}).filter(x=>x.kind==='column');
assert.deepEqual(upperResults.map(x=>x.insertText),['"o"."name"','"p"."name"']);
assert.equal(choose('SELECT * FROM PUBLIC.ORDERS O WHERE O.lo','lower_order',{index:caseIndex}).insertText,'"lower_order"');
assert.deepEqual(get('SELECT * FROM public.orders O WHERE "O".lo',{index:caseIndex}),[]);
assert.equal(choose('SELECT * FROM public.orders "O" WHERE "O".lo','lower_order',{index:caseIndex}).insertText,'"lower_order"');
assert.deepEqual(get('SELECT * FROM public.orders "O" WHERE O.lo',{index:caseIndex}),[]);
const mixedAliases='SELECT * FROM public.orders "O" JOIN public.people o ON 1=1 WHERE ';
assert.equal(choose(mixedAliases+'"O".lo','lower_order',{index:caseIndex}).detail.startsWith('public.orders'),true);
assert.deepEqual(get(mixedAliases+'o.lo',{index:caseIndex}),[]);
assert.equal(choose(mixedAliases+'O.pe','person',{index:caseIndex}).detail.startsWith('public.people'),true);
assert.deepEqual(get(mixedAliases+'"O".pe',{index:caseIndex}),[]);
assert.equal(choose('SELECT * FROM public."Orders" t WHERE t.Up','UpperOrder',{index:caseIndex}).insertText,'"UpperOrder"');
assert.deepEqual(get('SELECT * FROM public.Orders t WHERE t.Up',{index:caseIndex}),[]);
assert.deepEqual(get('SELECT * FROM public."ORDERS" t WHERE t.lo',{index:caseIndex}),[]);
assert.equal(choose('SELECT public."Orders".Up','UpperOrder',{index:caseIndex}).kind,'column');
assert.deepEqual(get('SELECT public.Orders.Up',{index:caseIndex}),[]);
assert.equal(choose('SELECT * FROM "Public".orders t WHERE t.Up','UpperScope',{index:caseIndex}).kind,'column');
assert.deepEqual(get('SELECT * FROM Public.orders t WHERE t.Up',{index:caseIndex}),[]);
assert.equal(choose('SELECT * FROM "Public".','orders',{index:caseIndex}).detail,'Public · 테이블');
assert.equal(choose('SELECT * FROM PUBLIC.','orders',{index:caseIndex}).detail,'public · 테이블');
assert.deepEqual(get('SELECT * FROM "PUBLIC".',{index:caseIndex}),[]);
assert.deepEqual(get('SELECT * FROM public."Or',{index:caseIndex}).map(x=>x.label),['Orders']);
assert.deepEqual(get('SELECT * FROM public."or',{index:caseIndex}).map(x=>x.label),['orders']);
const onlyLowerScope=buildIndex({connection:{engine:'postgres',allowedSchemas:['public']},schema:caseSchema});
assert(!onlyLowerScope.tables.some(t=>t.schema==='Public'));
assert.deepEqual(get('SELECT * FROM "Public".',{index:onlyLowerScope}),[]);
assert.deepEqual(get('SELECT * FROM "Public".orders t WHERE t.Up',{index:onlyLowerScope}),[]);
const onlyUpperScope=buildIndex({connection:{engine:'postgres',allowedSchemas:['Public']},schema:caseSchema});
assert.deepEqual(get('SELECT * FROM Public.',{index:onlyUpperScope}),[]);
assert.equal(choose('SELECT * FROM "Public".','orders',{index:onlyUpperScope}).detail,'Public · 테이블');
const mariaCase=buildIndex({connection:{engine:'mariadb',allowedSchemas:['public','Public']},schema:caseSchema});
assert.equal(choose('SELECT * FROM `Public`.','orders',{index:mariaCase}).detail,'Public · 테이블');
assert.deepEqual(get('SELECT * FROM PUBLIC.',{index:mariaCase}),[]);
// Nested FROM aliases cannot escape into an outer SELECT or sibling query.
const nestedIndex=buildIndex({connection:{engine:'postgres',allowedSchemas:['public']},schema:{tables:[
  {schema:'public',name:'orders',columns:[{name:'order_number',type:'text'}]},
  {schema:'public',name:'people',columns:[{name:'phone',type:'text'}]},
  {schema:'public',name:'stores',columns:[{name:'store_name',type:'text'}]}
]}});
const nested='SELECT ph FROM public.orders o WHERE EXISTS (SELECT 1 FROM public.people p WHERE p.id=o.person_id)';
assert.deepEqual(get(nested,{index:nestedIndex,cursor:9}),[]);
const outerPrefix=nested.replace('SELECT ph','SELECT o.or');
assert.equal(choose(outerPrefix,'order_number',{index:nestedIndex,cursor:11}).insertText,'"order_number"');
const inner='SELECT 1 FROM public.orders o WHERE EXISTS (SELECT p.ph FROM public.people p WHERE p.id=o.person_id)';
assert.equal(choose(inner,'phone',{index:nestedIndex,cursor:inner.indexOf('p.ph')+4}).insertText,'"phone"');
const sibling='SELECT 1 FROM public.orders o WHERE EXISTS (SELECT 1 FROM public.people p) AND EXISTS (SELECT p.ph FROM public.stores s)';
assert.deepEqual(get(sibling,{index:nestedIndex,cursor:sibling.indexOf('p.ph')+4}),[]);
const derived='SELECT d.ph FROM (SELECT phone FROM public.people p) d';
assert.deepEqual(get(derived,{index:nestedIndex,cursor:11}),[]);
const shadow='SELECT 1 FROM public.orders o WHERE EXISTS (SELECT o.ph FROM public.people o)';
assert.equal(choose(shadow,'phone',{index:nestedIndex,cursor:shadow.indexOf('o.ph')+4}).insertText,'"phone"');
const functionCursor='SELECT MAX(o.or) FROM public.orders o';
assert.equal(choose(functionCursor,'order_number',{index:nestedIndex,cursor:functionCursor.indexOf('o.or')+4}).insertText,'"order_number"');
console.log('SQL completion checks passed: scope isolation, dialect escaping, tables/columns/aliases, ambiguity, lexical suppression, natural language, statement boundaries, insertion ranges, and result cap.');

// Match fragments within metadata names and replace the full typed token.
const containsIndex=buildIndex({connection:{engine:'mariadb',allowedSchemas:['dv_common']},schema:{tables:[
  {schema:'dv_common',name:'domainmaster',columns:[{name:'domain_name',type:'text'}]},
  {schema:'dv_common',name:'tb_domainmaster',columns:[{name:'domain_alias',type:'text'}]}
]}});
assert.equal(insert('select * from do',choose('select * from do','dv_common.domainmaster',{index:containsIndex})),'select * from `dv_common`.`domainmaster`');
assert(choose('select * from do','dv_common.tb_domainmaster',{index:containsIndex}));
assert(choose('SELECT * FROM MASTER','dv_common.domainmaster',{index:containsIndex}));
assert(choose('SELECT * FROM common','dv_common',{index:containsIndex}));
assert.equal(choose('SELECT * FROM dv_common.master','domainmaster',{index:containsIndex}).insertText,'`domainmaster`');
assert.equal(choose('SELECT * FROM dv_common.domainmaster d WHERE d.name','domain_name',{index:containsIndex}).insertText,'`domain_name`');
assert.equal(choose('SELECT * FROM public."rde','orders',{index:caseIndex}).insertText,'"orders"');
assert.deepEqual(get('SELECT * FROM public."RDE',{index:caseIndex}),[]);
// Explorer SQL templates: engine quoting, generated columns skipped, PK-only WHERE, `?` placeholders.
const {tableSql}=require('../dbworkbench/static/sql-completion.js');
const odd={schema:'main',name:'odd`"t',primaryKey:['id'],columns:[{name:'id',type:'integer'},{name:'na`me',type:'text'},{name:'total',type:'int',generated:true}]};
const my=tableSql('mariadb',odd),pgt=tableSql('postgres',odd);
assert.equal(my.qualified,'`main`.`odd``"t`');assert.equal(pgt.qualified,'"main"."odd`""t"');
assert.equal(my.select,'SELECT `id`, `na``me`, `total`\nFROM `main`.`odd``"t`');
assert.equal(my.count,'SELECT COUNT(*) FROM `main`.`odd``"t`');
assert.equal(my.insert,'INSERT INTO `main`.`odd``"t` (`id`, `na``me`)\nVALUES (?, ?)');
assert.equal(my.update,'UPDATE `main`.`odd``"t`\nSET `na``me` = ?\nWHERE `id` = ?');
assert.equal(pgt.delete,'DELETE FROM "main"."odd`""t"\nWHERE "id" = ?');
const nokey=tableSql('postgres',{schema:'s',name:'log',columns:[{name:'a'},{name:'b'}]});
assert.equal(nokey.delete,'DELETE FROM "s"."log"\nWHERE "a" = ? AND "b" = ?','no PK: every column identifies the row');
const bare=tableSql('mariadb',{schema:'s',name:'t'});assert.equal(bare.select,'SELECT *\nFROM `s`.`t`');assert.equal(bare.insert,null);assert.equal(bare.update,null);assert.equal(bare.delete,null);
assert.equal(tableSql('mariadb',{schema:'s',name:'k',primaryKey:['id'],columns:[{name:'id'}]}).update,null,'nothing to SET when only the key exists');
// Table properties: index rows grouped (MariaDB per column / PostgreSQL definitions), FKs grouped, incoming references.
const {tableInfo}=require('../dbworkbench/static/sql-completion.js');
const items={schema:'s',name:'items',primaryKey:['tenant','id'],columns:[{name:'tenant',type:'int',nullable:false},{name:'id',type:'int',nullable:false},{name:'order_id',type:'int',nullable:true}],
  indexes:[{index_name:'PRIMARY',column_name:'tenant',non_unique:0},{index_name:'PRIMARY',column_name:'id',non_unique:0},{index_name:'ix_order',column_name:'order_id',non_unique:1}],
  foreignKeys:[{table_schema:'s',table_name:'items',column_name:'tenant',referenced_table_schema:'s',referenced_table_name:'orders',referenced_column_name:'tenant'},{table_schema:'s',table_name:'items',column_name:'order_id',referenced_table_schema:'s',referenced_table_name:'orders',referenced_column_name:'id'}]};
const orders={schema:'s',name:'orders',primaryKey:['id'],columns:[{name:'id'}],indexes:[{index_name:'orders_pkey',indexdef:'CREATE UNIQUE INDEX orders_pkey ON s.orders USING btree (id)'},{index_name:'orders_note',indexdef:'CREATE INDEX orders_note ON s.orders (note)'}],foreignKeys:[]};
const info=tableInfo(items,[items,orders]);
assert.deepEqual(info.columns.map(c=>[c.position,c.name,c.primaryKey]),[[1,'tenant',true],[2,'id',true],[3,'order_id',false]]);
assert.deepEqual(info.indexes.map(i=>[i.name,i.primary,i.unique,i.columns.join(',')]),[['PRIMARY',true,true,'tenant,id'],['ix_order',false,false,'order_id']]);
assert.deepEqual(info.foreignKeys,[{target:'s.orders',schema:'s',table:'orders',pairs:[['tenant','tenant'],['order_id','id']]}]);assert.deepEqual(info.referencedBy,[]);
const back=tableInfo(orders,[items,orders]);
assert.deepEqual(back.referencedBy,[{source:'s.items',schema:'s',table:'items',pairs:[['tenant','tenant'],['order_id','id']]}]);
assert.deepEqual(back.indexes.map(i=>[i.name,i.primary,i.unique]),[['orders_pkey',true,true],['orders_note',false,false]]);
assert.deepEqual(tableInfo({schema:'s',name:'bare'},[]),{columns:[],indexes:[],foreignKeys:[],referencedBy:[]});
console.log('Contains completion checks passed: table/schema/alias-column fragments, case rules, qualified insertion, requested do example, explorer SQL templates, and table properties.');

// Engine profiles are shared with server prompt and AST policy.
assert(get('SELECT QUO',{index}).some(s=>s.label==='QUOTE'));
assert(!get('SELECT QUO',{index}).some(s=>s.label==='QUOTE_NULLABLE'));
assert(get('SELECT QUO',{index:pg}).some(s=>s.label==='QUOTE_NULLABLE'));
assert(!get('SELECT QUO',{index:pg}).some(s=>s.label==='QUOTE'));
for(const value of [index,pg])for(const text of ['SHO','EXPL','SELECT RETUR'])assert.equal(get(text,{index:value}).length,0);
const unknown=buildIndex({connection:{engine:'sqlite',allowedSchemas:['main']},schema});assert.equal(get('SEL',{index:unknown}).length,0);
const blocked=buildIndex({connection:{engine:'mariadb',allowedSchemas:['main']},schema,dialectProfile:{engine:'mariadb',blockingReason:'incompatible'}});assert.equal(get('SEL',{index:blocked}).length,0);

// Worksheet statements: `;` and blank lines split, quotes/comments do not; the cursor picks one, a selection wins.
{
  const text="SELECT 1;\nSELECT ';' AS x\n  FROM t -- not; here\n\n\n-- only a comment\n\nUPDATE t SET a = 'x\n\ny' WHERE id = 1;  \n매출 상위 고객 보여줘\n";
  const ranges=statementRanges('mariadb',text).map(r=>text.slice(r.from,r.to));
  assert.deepEqual(ranges,['SELECT 1',"SELECT ';' AS x\n  FROM t -- not; here","UPDATE t SET a = 'x\n\ny' WHERE id = 1",'매출 상위 고객 보여줘']);
  const at=pos=>statementAt('mariadb',text,pos)?.text??null;
  assert.equal(at(3),'SELECT 1');assert.equal(at(text.indexOf(';')+1),'SELECT 1','right after `;` runs the statement it ends');
  assert.equal(at(text.indexOf('FROM')),ranges[1]);assert.equal(at(text.indexOf('\n\n\n')+2),null,'blank lines between blocks pick nothing');
  assert.equal(at(text.indexOf("'x")+3),ranges[2],'a blank line inside a string does not split');assert.equal(at(text.length),'매출 상위 고객 보여줘');
  assert.deepEqual(statementAt('mariadb',text,0,text.indexOf(';')+1),{from:0,to:9,text:'SELECT 1;',selection:true});
  assert.deepEqual(statementAt('mariadb',text,4,4),statementAt('mariadb',text,4),'collapsed selection = cursor');
  assert.equal(statementAt('mariadb','  \n ',1),null);
  const pg='CREATE FUNCTION f() RETURNS int AS $$ SELECT 1; $$ LANGUAGE sql;\nSELECT 2';
  assert.deepEqual(statementRanges('postgres',pg).map(r=>pg.slice(r.from,r.to)),['CREATE FUNCTION f() RETURNS int AS $$ SELECT 1; $$ LANGUAGE sql','SELECT 2']);
}
