// ER layout: neighborhood selection, FK grouping, parent-left layering, cycles/self references, escaping, limits.
const assert=require('node:assert/strict');
const {layout,svg,relations,MAX_TABLES}=require('../dbworkbench/static/er-diagram.js');
const fk=(table,column,target,ref,schema='s')=>({table_schema:schema,table_name:table,column_name:column,referenced_table_schema:schema,referenced_table_name:target,referenced_column_name:ref});
const t=(name,columns,pk,fks=[])=>({schema:'s',name,primaryKey:pk,columns:columns.map(c=>({name:c,type:'int'})),foreignKeys:fks});
const tables=[
  t('customers',['id','name'],['id']),
  t('orders',['id','customer_id','note'],['id'],[fk('orders','customer_id','customers','id')]),
  t('lines',['order_id','tenant','item'],['order_id','item'],[fk('lines','order_id','orders','id'),fk('lines','tenant','orders','tenant')]),
  t('employees',['id','manager_id'],['id'],[fk('employees','manager_id','employees','id')]),
  t('a',['id','b_id'],['id'],[fk('a','b_id','b','id')]),t('b',['id','a_id'],['id'],[fk('b','a_id','a','id')]),
  t('lonely',['x'],[]),t('remote',['id','ext'],['id'],[{...fk('remote','ext','elsewhere','id'),referenced_table_schema:'other'}]),
];

// Composite FK rows to the same table become one relation; unknown targets are flagged.
const rel=relations(tables);
assert.deepEqual(rel.find(e=>e.from==='s.lines').pairs,[['order_id','id'],['tenant','tenant']]);
assert.equal(rel.find(e=>e.from==='s.remote').known,false);

// Whole schema: parents left of children, self reference loops, cycle does not hang, lonely tables below.
const all=layout(tables);
const at=k=>all.nodes.find(n=>n.key===k);
assert(at('s.customers').x<at('s.orders').x&&at('s.orders').x<at('s.lines').x,'referenced tables are to the left');
assert.equal(all.edges.length,5,'customers←orders, orders←lines, self, a→b, b→a (remote target outside the snapshot)');assert.equal(all.external,1);
assert(all.edges.find(e=>e.from==='s.employees'&&e.to==='s.employees').path.includes('C'),'self reference is drawn');
const graphBottom=Math.max(...all.nodes.filter(n=>!['s.lonely','s.remote'].includes(n.key)).map(n=>n.y+n.h));
assert(at('s.lonely').y>graphBottom,'tables without relations are placed below the graph');
for(const a of all.nodes)for(const b of all.nodes)if(a!==b)assert(a.x+a.w<=b.x||b.x+b.w<=a.x||a.y+a.h<=b.y||b.y+b.h<=a.y,'boxes overlap: '+a.key+' '+b.key);
assert.deepEqual(layout(tables),all,'deterministic');

// Neighborhood: 1 and 2 FK steps in either direction around the focus.
assert.deepEqual(layout(tables,{focus:'s.lines',hops:1}).nodes.map(n=>n.key).sort(),['s.lines','s.orders']);
assert.deepEqual(layout(tables,{focus:'s.lines',hops:2}).nodes.map(n=>n.key).sort(),['s.customers','s.lines','s.orders']);
assert.deepEqual(layout(tables,{focus:'s.customers',hops:1}).nodes.map(n=>n.key).sort(),['s.customers','s.orders'],'incoming references count');

// Columns: keys first, long tables truncated with a count; names are escaped in SVG.
const wide=t('wide',Array.from({length:20},(_,i)=>'c'+i),['c19'],[fk('wide','c18','customers','id')]);
const w=layout([wide,tables[0]]).nodes.find(n=>n.name==='wide');
assert.deepEqual(w.columns.slice(0,2).map(c=>c.name),['c19','c18']);assert.equal(w.more,6);
const odd=layout([t('<x>&"y"',['id'],['id'])]);const out=svg(odd);
assert(out.includes('&lt;x&gt;&amp;&quot;y&quot;')&&!out.includes('<x>'),'table names are escaped');
assert(out.startsWith('<svg xmlns="http://www.w3.org/2000/svg"')&&out.endsWith('</svg>'));

// Size limit for whole-schema drawings.
const many=Array.from({length:MAX_TABLES+1},(_,i)=>t('t'+i,['id'],['id']));
assert.deepEqual(layout(many),{tooMany:MAX_TABLES+1,limit:MAX_TABLES});
console.log('ER diagram: FK grouping, parent-left layering, self/cyclic relations, no overlaps, neighborhoods, column truncation, escaping and size limit passed');
