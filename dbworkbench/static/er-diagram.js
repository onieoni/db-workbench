/* Read-only ER diagram from the collected schema snapshot (tables, keys, FKs). No DB access. */
(function(root,factory){
  const api=factory();
  if(typeof module==='object'&&module.exports)module.exports=api;
  if(root)root.ErDiagram=api;
})(typeof window==='undefined'?null:window,function(){
  'use strict';
  const MAX_TABLES=150,MAX_ROWS=14,HEADER=26,ROW=18,PAD=10,RANK_GAP=110,NODE_GAP=28;
  // Dark theme colors are written as attributes so a downloaded SVG looks the same outside the app.
  const DEFAULTS={bg:'#202326',box:'#2c3035',header:'#363d45',line:'#4a525b',text:'#d9dee5',muted:'#a2abb5',key:'#e9b37d',fk:'#7aa6cd',edge:'#6f8396',active:'#5ca4e3'};
  const key=t=>t.schema+'.'+t.name;
  const xml=s=>String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
  // Monospace estimate: Hangul/CJK glyphs are about twice as wide as Latin ones.
  const units=s=>[...String(s)].reduce((n,ch)=>n+(ch.codePointAt(0)>=0x1100?2:1),0);

  function relations(tables){
    const byKey=new Map(tables.map(t=>[key(t),t])),edges=[];
    for(const t of tables){
      const groups=new Map();
      for(const fk of t.foreignKeys||[]){
        const target=fk.referenced_table_schema+'.'+fk.referenced_table_name;
        if(!groups.has(target))groups.set(target,[]);groups.get(target).push([fk.column_name,fk.referenced_column_name]);
      }
      for(const [target,pairs] of groups)edges.push({from:key(t),to:target,pairs,known:byKey.has(target)});
    }
    return edges;
  }

  // Tables within `hops` FK steps (either direction) of `focus`, or every table of the snapshot.
  function select(tables,focus,hops){
    if(!focus)return tables;
    const edges=relations(tables).filter(e=>e.known),seen=new Set([focus]);let frontier=[focus];
    for(let i=0;i<hops;i++){
      const next=[];
      for(const e of edges)for(const [a,b] of [[e.from,e.to],[e.to,e.from]])if(frontier.includes(a)&&!seen.has(b)){seen.add(b);next.push(b);}
      frontier=next;
    }
    return tables.filter(t=>seen.has(key(t)));
  }

  function nodeFor(t,edges){
    const pk=new Set(t.primaryKey||[]),fk=new Set(edges.filter(e=>e.from===key(t)).flatMap(e=>e.pairs.map(p=>p[0])));
    const rank=c=>pk.has(c.name)?0:fk.has(c.name)?1:2;
    const all=(t.columns||[]).map((c,i)=>({name:c.name,type:c.type||'',pk:pk.has(c.name),fk:fk.has(c.name),i})).sort((a,b)=>rank(a)-rank(b)||a.i-b.i);
    const columns=all.slice(0,MAX_ROWS),more=all.length-columns.length;
    const textUnits=Math.max(units(t.name)+4,...columns.map(c=>units(c.name)+units(c.type)+5));
    const w=Math.round(Math.min(360,Math.max(170,textUnits*7+2*PAD))),h=HEADER+(columns.length+(more?1:0))*ROW+6;
    return {key:key(t),schema:t.schema,name:t.name,columns,more,w,h,x:0,y:0};
  }

  /**
   * Layered layout: referenced (parent) tables to the left of the tables that reference them, rows ordered by
   * the average position of related tables, unrelated tables in a grid below. Deterministic for the same input.
   */
  function layout(snapshotTables,{focus=null,hops=1}={}){
    const chosen=select(snapshotTables,focus,hops);
    if(chosen.length>MAX_TABLES)return {tooMany:chosen.length,limit:MAX_TABLES};
    const all=relations(chosen),edges=all.filter(e=>e.known),external=all.length-edges.length;
    const nodes=chosen.map(t=>nodeFor(t,edges)).sort((a,b)=>a.key.localeCompare(b.key)),byKey=new Map(nodes.map(n=>[n.key,n]));
    const parents=new Map(nodes.map(n=>[n.key,[]])),children=new Map(nodes.map(n=>[n.key,[]]));
    for(const e of edges)if(e.from!==e.to){parents.get(e.from).push(e.to);children.get(e.to).push(e.from);}
    // Self references count as relations so their loop is drawn in the graph area, not between grid neighbours.
    const selfRef=new Set(edges.filter(e=>e.from===e.to).map(e=>e.from));
    const linked=nodes.filter(n=>parents.get(n.key).length||children.get(n.key).length||selfRef.has(n.key)),alone=nodes.filter(n=>!linked.includes(n));
    // Longest path from parents; edges into the current DFS stack (cycles) are ignored.
    const rank=new Map(),stack=new Set();
    const rankOf=k=>{if(rank.has(k))return rank.get(k);stack.add(k);let r=0;for(const p of parents.get(k))if(!stack.has(p))r=Math.max(r,rankOf(p)+1);stack.delete(k);rank.set(k,r);return r;};
    linked.forEach(n=>rankOf(n.key));
    const layers=[];for(const n of linked){const r=rank.get(n.key);(layers[r]=layers[r]||[]).push(n);}
    const order=()=>{const pos=new Map();layers.forEach(l=>l.forEach((n,i)=>pos.set(n.key,i)));return pos;};
    for(let sweep=0;sweep<4;sweep++){
      const pos=order(),near=sweep%2?children:parents;
      for(const layer of layers){
        const score=n=>{const ks=near.get(n.key).filter(k=>pos.has(k));return ks.length?ks.reduce((s,k)=>s+pos.get(k),0)/ks.length:pos.get(n.key);};
        layer.sort((a,b)=>score(a)-score(b)||a.key.localeCompare(b.key));
      }
    }
    let x=0;const heights=layers.map(l=>l.reduce((s,n)=>s+n.h,0)+NODE_GAP*(l.length-1)),tallest=Math.max(0,...heights);
    layers.forEach((layer,i)=>{let y=(tallest-heights[i])/2;const w=Math.max(...layer.map(n=>n.w));for(const n of layer){n.x=x;n.y=y;y+=n.h+NODE_GAP;}x+=w+RANK_GAP;});
    let top=linked.length?tallest+60:0;const per=Math.max(1,Math.ceil(Math.sqrt(alone.length))),cell=Math.max(0,...alone.map(n=>n.w))+NODE_GAP;
    for(let i=0;i<alone.length;i+=per){const row=alone.slice(i,i+per);row.forEach((n,j)=>{n.x=j*cell;n.y=top;});top+=Math.max(...row.map(n=>n.h))+NODE_GAP;}
    const anchor=(n,column)=>{const i=n.columns.findIndex(c=>c.name===column);return n.y+(i<0?HEADER/2:HEADER+i*ROW+ROW/2+2);};
    const routed=edges.map(e=>{
      const a=byKey.get(e.from),b=byKey.get(e.to),ya=anchor(a,e.pairs[0][0]),yb=anchor(b,e.pairs[0][1]);let path;
      if(a===b){const rx=a.x+a.w;path=`M${rx},${ya} C${rx+50},${ya} ${rx+50},${yb} ${rx},${yb}`;}
      else if(a.x>=b.x+b.w){const x1=a.x,x2=b.x+b.w,dx=Math.max(40,(x1-x2)/2);path=`M${x1},${ya} C${x1-dx},${ya} ${x2+dx},${yb} ${x2},${yb}`;}
      else{const x1=a.x+a.w,x2=b.x+b.w,out=Math.max(x1,x2)+60;path=`M${x1},${ya} C${out},${ya} ${out},${yb} ${x2},${yb}`;}
      return {...e,path};
    });
    const width=Math.max(320,...nodes.map(n=>n.x+n.w+60)),height=Math.max(200,...nodes.map(n=>n.y+n.h));
    return {nodes,edges:routed,width,height,external,focus,hops:focus?hops:null};
  }

  // Colors follow the app theme (--er-* variables); node tests get the dark defaults. SVG export keeps concrete values.
  function themeColors(){
    if(typeof document==='undefined')return DEFAULTS;const style=getComputedStyle(document.documentElement),out={};
    for(const [key,value] of Object.entries(DEFAULTS))out[key]=style.getPropertyValue('--er-'+key).trim()||value;return out;
  }
  function svg(model){
    const COLORS=themeColors();
    const m=24,parts=[`<svg xmlns="http://www.w3.org/2000/svg" class="er-svg" width="${model.width+2*m}" height="${model.height+2*m}" viewBox="${-m} ${-m} ${model.width+2*m} ${model.height+2*m}" font-family="SFMono-Regular, Consolas, monospace" font-size="11" role="img" aria-label="ER 다이어그램: 테이블 ${model.nodes.length}개, 관계 ${model.edges.length}개">`,
      `<defs><marker id="er-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0,0 L10,5 L0,10 z" fill="${COLORS.edge}"/></marker></defs>`,
      `<rect x="${-m}" y="${-m}" width="${model.width+2*m}" height="${model.height+2*m}" fill="${COLORS.bg}"/>`];
    for(const e of model.edges){
      const label=e.pairs.map(p=>p[0]).join(', ')+' → '+e.to+' ('+e.pairs.map(p=>p[1]).join(', ')+')';
      parts.push(`<path class="er-edge" data-from="${xml(e.from)}" data-to="${xml(e.to)}" d="${e.path}" fill="none" stroke="${COLORS.edge}" stroke-width="1.4" marker-end="url(#er-arrow)"><title>${xml(e.from+'.'+label)}</title></path>`);
    }
    for(const n of model.nodes){
      const focus=n.key===model.focus;
      parts.push(`<g class="er-table" data-key="${xml(n.key)}" transform="translate(${n.x},${n.y})" tabindex="0" role="button" aria-label="${xml(n.key+': 컬럼 '+(n.columns.length+n.more)+'개')}">`,
        `<rect class="er-box" width="${n.w}" height="${n.h}" rx="6" fill="${COLORS.box}" stroke="${focus?COLORS.active:COLORS.line}" stroke-width="${focus?2:1}"/>`,
        `<path d="M0,6 a6,6 0 0 1 6,-6 h${n.w-12} a6,6 0 0 1 6,6 v${HEADER-6} h${-n.w} z" fill="${COLORS.header}"/>`,
        `<text x="${PAD}" y="17" fill="${COLORS.text}" font-weight="700" font-size="12">${xml(n.name)}</text>`);
      n.columns.forEach((c,i)=>{
        const y=HEADER+i*ROW+14,mark=c.pk?'⚿':c.fk?'↗':'·',color=c.pk?COLORS.key:c.fk?COLORS.fk:COLORS.muted;
        parts.push(`<text x="${PAD}" y="${y}" fill="${color}">${mark}</text><text x="${PAD+14}" y="${y}" fill="${COLORS.text}">${xml(c.name)}</text><text x="${n.w-PAD}" y="${y}" fill="${COLORS.muted}" text-anchor="end">${xml(c.type)}</text>`);
      });
      if(n.more)parts.push(`<text x="${PAD+14}" y="${HEADER+n.columns.length*ROW+14}" fill="${COLORS.muted}">… 컬럼 ${n.more}개 더</text>`);
      parts.push('</g>');
    }
    parts.push('</svg>');return parts.join('');
  }

  // Browser view: pan by dragging, zoom with the wheel or buttons, click a table to highlight its relations.
  function mount(container,model,{onOpen,onSelect}={}){
    const COLORS=themeColors();container.innerHTML=svg(model);
    const el=container.firstElementChild,full={x:-24,y:-24,w:model.width+48,h:model.height+48};let view={...full};
    el.removeAttribute('width');el.removeAttribute('height');
    const apply=()=>el.setAttribute('viewBox',`${view.x} ${view.y} ${view.w} ${view.h}`);
    const zoom=(factor,cx=view.x+view.w/2,cy=view.y+view.h/2)=>{const w=Math.min(full.w*4,Math.max(120,view.w*factor)),k=w/view.w;view={x:cx-(cx-view.x)*k,y:cy-(cy-view.y)*k,w,h:view.h*k};apply();};
    const fit=()=>{const box=container.getBoundingClientRect(),ratio=box.width&&box.height?box.width/box.height:full.w/full.h;view=full.w/full.h>ratio?{...full,h:full.w/ratio,y:full.y-(full.w/ratio-full.h)/2}:{...full,w:full.h*ratio,x:full.x-(full.h*ratio-full.w)/2};apply();};
    const point=e=>{const r=el.getBoundingClientRect();return {x:view.x+(e.clientX-r.left)/r.width*view.w,y:view.y+(e.clientY-r.top)/r.height*view.h};};
    el.addEventListener('wheel',e=>{e.preventDefault();const p=point(e);zoom(e.deltaY>0?1.15:1/1.15,p.x,p.y);},{passive:false});
    let drag=null;
    el.addEventListener('pointerdown',e=>{if(e.button!==0||e.target.closest('.er-table'))return;drag={x:e.clientX,y:e.clientY,view:{...view}};el.setPointerCapture(e.pointerId);});
    el.addEventListener('pointermove',e=>{if(!drag)return;const r=el.getBoundingClientRect();view={...drag.view,x:drag.view.x-(e.clientX-drag.x)/r.width*view.w,y:drag.view.y-(e.clientY-drag.y)/r.height*view.h};apply();});
    el.addEventListener('pointerup',()=>{drag=null;});
    const highlight=k=>{
      for(const g of el.querySelectorAll('.er-table'))g.classList.toggle('er-selected',g.dataset.key===k);
      for(const p of el.querySelectorAll('.er-edge')){const on=p.dataset.from===k||p.dataset.to===k;p.classList.toggle('er-active',on);p.setAttribute('stroke',on?COLORS.active:COLORS.edge);p.setAttribute('stroke-width',on?2.4:1.4);}
    };
    for(const g of el.querySelectorAll('.er-table')){
      g.addEventListener('click',()=>{highlight(g.dataset.key);onSelect?.(g.dataset.key);});
      g.addEventListener('dblclick',()=>onOpen?.(g.dataset.key));
      g.addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();onOpen?.(g.dataset.key);}else if(e.key===' '){e.preventDefault();highlight(g.dataset.key);onSelect?.(g.dataset.key);}});
    }
    fit();if(model.focus)highlight(model.focus);
    return {zoomIn:()=>zoom(1/1.25),zoomOut:()=>zoom(1.25),fit,highlight};
  }

  return {layout,svg,mount,relations,MAX_TABLES};
});
