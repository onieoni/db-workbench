/* In-memory spreadsheet drafts. Never write on keyboard navigation or paste. */
'use strict';
const ResultGrid=(()=>{
  function formatTSV(rows){return rows.map(row=>row.map(v=>{const s=v??'';return /[\t\r\n"]/.test(s)?'"'+s.replace(/"/g,'""')+'"':s;}).join('\t')).join('\r\n');}
  function parseTSV(text){
    if(text.length>262144)throw new Error('붙여넣기는 256KB 이하여야 합니다.');
    const rows=[];let row=[],field='',quoted=false,start=true;
    for(let i=0;i<text.length;i++){
      const c=text[i];
      if(quoted){if(c==='"'){if(text[i+1]==='"'){field+='"';i++;}else quoted=false;}else field+=c;continue;}
      if(c==='"'&&start){quoted=true;start=false;continue;}
      if(c==='\t'||c==='\n'||c==='\r'){
        row.push(field);field='';start=true;
        if(c!=='\t'){rows.push(row);row=[];if(c==='\r'&&text[i+1]==='\n')i++;}
      }else{field+=c;start=false;}
    }
    if(quoted)throw new Error('닫히지 않은 따옴표가 있습니다. 붙여넣을 내용을 확인하세요.');
    if(row.length||field||!rows.length||!/[\r\n]$/.test(text)){row.push(field);rows.push(row);}
    return rows;
  }
  // Rows past base.length are new rows (undefined cell = DB default); deleted holds row indices. Undo covers all three.
  class Draft{
    constructor(values,columns,editable){this.base=values;this.columns=columns;this.meta=new Map(editable.map(c=>[c.name,c]));this.edits=new Map();this.added=0;this.deleted=new Set();this.past=[];this.future=[];this.focus={r:0,c:0};this.anchor={r:0,c:0};}
    rows(){return this.base.length+this.added;}
    isAdded(r){return r>=this.base.length;}
    value(r,c){const k=r+':'+c;return this.edits.has(k)?this.edits.get(k):this.isAdded(r)?undefined:this.base[r][c];}
    snap(){return {edits:this.edits,added:this.added,deleted:this.deleted};}
    restore(s){this.edits=s.edits;this.added=s.added;this.deleted=s.deleted;}
    commit(next){
      const rows=new Set([...next.edits.keys()].map(k=>Number(k.split(':')[0])).filter(r=>!next.deleted.has(r)));
      for(const r of next.deleted)rows.add(r);for(let r=this.base.length;r<this.base.length+next.added;r++)rows.add(r);
      if(next.edits.size>1000||rows.size>100)throw new Error('한 번에 최대 100행·1,000셀을 변경할 수 있습니다.');
      if(JSON.stringify([...next.edits]).length>262144)throw new Error('변경 내용은 256KB 이하여야 합니다.');
      if(JSON.stringify([[...next.edits],next.added,[...next.deleted]])===JSON.stringify([[...this.edits],this.added,[...this.deleted]]))return;
      this.past.push(this.snap());if(this.past.length>100)this.past.shift();this.future=[];this.restore(next);
    }
    set(cells){
      const next=new Map(this.edits);
      for(const {r,c,value} of cells){
        const meta=this.meta.get(this.columns[c]);
        if(!Number.isInteger(r)||!Number.isInteger(c)||r<0||r>=this.rows()||c<0||c>=this.columns.length||!meta)throw new Error('조회 범위를 벗어나거나 편집할 수 없는 셀이 포함됐습니다.');
        if(this.deleted.has(r))throw new Error('삭제 예정인 행은 편집할 수 없습니다. 먼저 삭제를 취소하세요.');
        if(value===null?!meta.nullable:typeof value!=='string'||value.length>10000)throw new Error('NULL 허용 여부 또는 셀 길이(최대 10,000자)를 확인하세요.');
        const k=r+':'+c;if(!this.isAdded(r)&&value===this.base[r][c])next.delete(k);else next.set(k,value);
      }
      this.commit({...this.snap(),edits:next});
    }
    addRow(){this.commit({...this.snap(),added:this.added+1});return this.rows()-1;}
    // New rows copying the current (draft) values of `rows`, except `skip` columns (the key) — one undo step.
    duplicate(rows,skip=new Set()){
      const valid=[...new Set(rows)].filter(r=>Number.isInteger(r)&&r>=0&&r<this.rows()&&!this.deleted.has(r)).sort((a,b)=>a-b);if(!valid.length)return [];
      const next=new Map(this.edits),start=this.rows();
      valid.forEach((r,i)=>this.columns.forEach((name,c)=>{const v=this.value(r,c);if(this.meta.has(name)&&!skip.has(name)&&v!==undefined)next.set((start+i)+':'+c,v);}));
      this.commit({...this.snap(),edits:next,added:this.added+valid.length});return valid.map((_,i)=>start+i);
    }
    toggleDelete(rows){
      const valid=rows.filter(r=>Number.isInteger(r)&&r>=0&&r<this.rows());if(!valid.length)return;
      const next=new Set(this.deleted),restore=valid.every(r=>next.has(r));for(const r of valid){if(restore)next.delete(r);else next.add(r);}
      this.commit({...this.snap(),deleted:next});
    }
    undo(){if(this.past.length){this.future.push(this.snap());this.restore(this.past.pop());}}
    redo(){if(this.future.length){this.past.push(this.snap());this.restore(this.future.pop());}}
    discard(){this.edits=new Map();this.added=0;this.deleted=new Set();this.past=[];this.future=[];}
    changes(){return [...this.edits].filter(([k])=>{const r=Number(k.split(':')[0]);return !this.isAdded(r)&&!this.deleted.has(r);}).map(([k,value])=>{const [rowIndex,c]=k.split(':').map(Number);return {rowIndex,column:this.columns[c],value:value??'',isNull:value===null};});}
    rowOps(){
      const deletes=[...this.deleted].filter(r=>!this.isAdded(r)).sort((a,b)=>a-b),inserts=[];
      for(let r=this.base.length;r<this.rows();r++){if(this.deleted.has(r))continue;const values=[];this.columns.forEach((column,c)=>{const k=r+':'+c;if(this.edits.has(k)){const v=this.edits.get(k);values.push({column,value:v??'',isNull:v===null});}});inserts.push({values});}
      return {deletes,inserts};
    }
    dirty(){const ops=this.rowOps();return this.changes().length+ops.deletes.length+ops.inserts.length;}
  }
  function render(root,result,tab,options){
    const columns=result.columns.map(c=>typeof c==='string'?c:c.name),edit=result.edit;
    if(!tab.grid||tab.gridResult!==result){
      const values=edit?.values||result.rows.map(row=>columns.map((c,i)=>{const v=Array.isArray(row)?row[i]:row[c];return v===null?null:typeof v==='object'?JSON.stringify(v):String(v??'');}));
      tab.grid=new Draft(values,columns,edit?.columns||[]);tab.gridResult=result;
    }
    const model=tab.grid,editable=()=>Boolean(edit&&options.canEdit()&&!options.blocked()),blocked=()=>options.blocked();
    const el=(tag,text,cls)=>{const n=document.createElement(tag);if(text!==undefined)n.textContent=text;if(cls)n.className=cls;return n;};
    root.replaceChildren();const toolbar=el('div',undefined,'grid-toolbar');toolbar.setAttribute('aria-label','결과 편집 도구');
    const buttons={};
    const action=(id,label,fn)=>{const b=el('button',label,'quiet');b.id=id;b.type='button';b.onclick=()=>{if(blocked())return;try{finish();fn();paint();}catch(e){options.notice(e.message,true);}};toolbar.append(b);buttons[id]=b;return b;};
    const svg=d=>'<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+d+'</svg>';
    const tools=[['grid-undo',svg('<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>'),'실행 취소',()=>model.undo()],['grid-redo',svg('<path d="m15 14 5-5-5-5"/><path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13"/>'),'다시 실행',()=>model.redo()],['grid-null',null,'NULL로 설정',()=>applySelection(null)],['grid-add-row',svg('<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M12 9v6m-3-3h6"/>'),'새 행 추가',()=>addRow()],['grid-delete-rows',svg('<path d="M4 7h16M10 11v6m4-6v6M6 7l1 13h10l1-13M9 7V4h6v3"/>'),'선택한 행 삭제 / 삭제 취소',()=>toggleDelete()],
      ['grid-discard',svg('<circle cx="12" cy="12" r="9"/><path d="m15 9-6 6m0-6 6 6"/>'),'변경 취소',()=>{if(window.confirm('이 탭의 미저장 변경을 모두 취소할까요?'))model.discard();}],['grid-preview',svg('<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>'),'변경 미리보기 후 적용 (셀 변경 즉시 저장: ⌘ / Ctrl + S 또는 ⌘ / Ctrl + Enter)',()=>options.preview(tab)]];
    for(const [id,icon,label,fn] of tools){const b=action(id,icon?undefined:'NULL',fn);if(icon){b.innerHTML=icon;b.classList.add('grid-icon');}b.title=label;b.setAttribute('aria-label',label);}
    buttons['grid-preview'].className='primary grid-icon';
    const count=el('small');count.id='grid-change-count';count.setAttribute('aria-live','polite');toolbar.append(count);root.append(toolbar);
    // The toolbar stays on top while rows scroll; column headers stick just below it.
    // Exact (fractional) height: offsetHeight rounds, which leaves a sliver above the sticky header at non-100% zoom.
    const pin=()=>root.style.setProperty('--grid-toolbar-h',toolbar.getBoundingClientRect().height/(parseFloat(getComputedStyle(document.documentElement).zoom)||1)+'px');root.gridToolbarObserver?.disconnect();root.gridToolbarObserver=new ResizeObserver(pin);root.gridToolbarObserver.observe(toolbar);pin();
    const table=el('table');table.className='result-grid';table.setAttribute('role','grid');table.setAttribute('aria-label','조회 결과. 방향키 이동, F2 편집, Shift로 범위 선택');
    const wrap=value=>el('span',value,'grid-cell-value');
    const header=(text,cls)=>{const th=el('th',undefined,cls);th.append(wrap(text));th.title=text;return th;};
    if(!tab.gridWidths||tab.gridWidths.length!==columns.length)tab.gridWidths=columns.map(()=>180);
    const widths=tab.gridWidths;
    table.style.width=(40+widths.reduce((a,b)=>a+b,0))+'px';
    const colgroup=el('colgroup');for(let i=0;i<=columns.length;i++){const col=el('col');col.style.width=(i?widths[i-1]:40)+'px';colgroup.append(col);}table.append(colgroup);
    const head=el('thead'),hr=el('tr'),all=header('#','grid-row-header');all.tabIndex=0;all.title='모든 행 선택';all.setAttribute('aria-label','모든 행 선택');
    all.onclick=()=>selectRows(0,model.rows()-1);all.onkeydown=e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();selectRows(0,model.rows()-1);}};hr.append(all);
    columns.forEach((name,c)=>{const th=header((edit?.primaryKey?.includes(name)?'⚿ ':'')+name);th.scope='col';
      const handle=el('span',undefined,'grid-column-resize');handle.tabIndex=0;handle.setAttribute('role','separator');handle.setAttribute('aria-orientation','vertical');handle.setAttribute('aria-label',name+' 컬럼 너비 조절');handle.title='드래그 또는 ← → 키로 너비 조절';
      const resize=w=>{widths[c]=Math.max(64,Math.min(1600,w));colgroup.children[c+1].style.width=widths[c]+'px';table.style.width=(40+widths.reduce((a,b)=>a+b,0))+'px';handle.setAttribute('aria-valuenow',String(widths[c]));};
      handle.setAttribute('aria-valuemin','64');handle.setAttribute('aria-valuemax','1600');resize(widths[c]);let drag=null;
      handle.onpointerdown=e=>{if(e.button!==0||blocked())return;finish();drag={x:e.clientX,width:widths[c]};handle.setPointerCapture(e.pointerId);e.preventDefault();e.stopPropagation();};
      handle.onpointermove=e=>{if(drag)resize(drag.width+e.clientX-drag.x);};handle.onpointerup=handle.onpointercancel=handle.onlostpointercapture=()=>{drag=null;};
      handle.onkeydown=e=>{if(!blocked()&&['ArrowLeft','ArrowRight'].includes(e.key)){e.preventDefault();resize(widths[c]+(e.key==='ArrowRight'?1:-1)*(e.shiftKey?50:10));}};
      th.append(handle);
      if(options.sort){
        // Server-side sort by result position: asc → desc → original SQL order.
        const order=tab.sort?.column===c+1?(tab.sort.desc?'descending':'ascending'):'none';
        th.classList.add('grid-sortable');th.tabIndex=0;th.setAttribute('aria-sort',order);th.title=name+' · 클릭하여 정렬 (오름차순 → 내림차순 → 원래 순서)';
        if(order!=='none')th.firstChild.prepend(el('span',order==='ascending'?'▲ ':'▼ ','grid-sort-mark'));
        const toggle=()=>{if(!blocked())options.sort(c+1);};
        th.onclick=e=>{if(!handle.contains(e.target))toggle();};
        th.onkeydown=e=>{if(e.target===th&&(e.key==='Enter'||e.key===' ')){e.preventDefault();toggle();}};
      }
      hr.append(th);
    });head.append(hr);table.append(head);
    const body=el('tbody'),cells=[];
    for(let r=0;r<model.rows();r++){
      const added=model.isAdded(r),label=added?'새 행 '+(r-model.base.length+1):(r+1)+'행';
      const tr=el('tr'),row=[],rowHeader=header(added?'+':String(r+1),'grid-row-header');rowHeader.scope='row';rowHeader.tabIndex=0;rowHeader.title=label+' 전체 선택 · 우클릭 메뉴';rowHeader.setAttribute('aria-label',label+' 전체 선택');if(added)tr.classList.add('grid-added');
      rowHeader.onmousedown=e=>{if(e.button!==0||blocked())return;e.preventDefault();selectRows(e.shiftKey?model.anchor.r:r,r);};
      rowHeader.onkeydown=e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();selectRows(e.shiftKey?model.anchor.r:r,r);}};tr.append(rowHeader);
      for(let c=0;c<columns.length;c++){
        const td=el('td');td.dataset.row=String(r);td.dataset.column=columns[c];td.setAttribute('role','gridcell');
        td.onmousedown=e=>{if(e.button!==0||blocked()||e.target.closest('textarea'))return;finish();select(r,c,e.shiftKey);dragging=true;e.preventDefault();};
        td.onmouseenter=e=>{if(!e.buttons)dragging=false;if(dragging)select(r,c,true);};td.ondblclick=()=>start(r,c);
        td.onkeydown=e=>keydown(e,r,c);row.push(td);tr.append(td);
      }
      cells.push(row);body.append(tr);
    }
    table.append(body);root.append(table);
    let editor=null,dragging=false;
    table.onmouseup=()=>{dragging=false;};table.onmouseleave=e=>{if(!e.buttons)dragging=false;};
    const range=()=>({r1:Math.min(model.anchor.r,model.focus.r),r2:Math.max(model.anchor.r,model.focus.r),c1:Math.min(model.anchor.c,model.focus.c),c2:Math.max(model.anchor.c,model.focus.c)});
    function selectRows(first,last){if(blocked()||!cells.length||!columns.length)return;finish();model.anchor={r:first,c:0};model.focus={r:last,c:columns.length-1};paint();cells[last][0].focus({preventScroll:true});}
    function select(r,c,extend=false){if(!cells.length)return;model.focus={r:Math.max(0,Math.min(r,cells.length-1)),c:Math.max(0,Math.min(c,columns.length-1))};if(!extend)model.anchor={...model.focus};paint();cells[model.focus.r][model.focus.c].focus({preventScroll:true});cells[model.focus.r][model.focus.c].scrollIntoView({block:'nearest',inline:'nearest'});}
    function paint(){
      // Undo/redo of added or duplicated rows changes the row count: rebuild the table instead of leaving stale rows.
      if(model.rows()!==cells.length){render(root,result,tab,options);return;}
      const area=range();
      for(let r=0;r<cells.length;r++){const tr=body.children[r],h=tr.firstElementChild;const selected=r>=area.r1&&r<=area.r2&&area.c1===0&&area.c2===columns.length-1;h.classList.toggle('grid-selected',selected);h.setAttribute('aria-selected',String(selected));tr.classList.toggle('grid-deleted',model.deleted.has(r));}
      cells.forEach((row,r)=>row.forEach((td,c)=>{
        const v=model.value(r,c),selected=r>=area.r1&&r<=area.r2&&c>=area.c1&&c<=area.c2;
        td.classList.toggle('grid-selected',selected);td.classList.toggle('grid-dirty',model.edits.has(r+':'+c));td.classList.toggle('grid-null',v===null);
        td.classList.toggle('editable-cell',editable()&&model.meta.has(columns[c]));td.tabIndex=r===model.focus.r&&c===model.focus.c?0:-1;td.setAttribute('aria-selected',String(selected));
        td.classList.toggle('grid-default',v===undefined);
        const value=v===null?'NULL':v===undefined?'기본값':v;
        // Only changed text is rewritten: WebKit drops a double-click whose pressed text node was replaced in between.
        if(!td.firstElementChild)td.append(wrap(value));else if(td.firstElementChild.textContent!==value)td.firstElementChild.textContent=value;
        td.title=(v===undefined?'비워 두면 DB 기본값':value)+(model.deleted.has(r)?' · 삭제 예정':model.edits.has(r+':'+c)?' · 미저장 변경':'');
      }));
      const ops=model.rowOps(),cellCount=model.changes().length,parts=[cellCount&&cellCount+'셀 변경',ops.deletes.length&&ops.deletes.length+'행 삭제',ops.inserts.length&&ops.inserts.length+'행 추가'].filter(Boolean);
      count.textContent=parts.length?parts.join(' · ')+' · DB 미반영':'미저장 변경 없음';const dirty=parts.length>0;
      buttons['grid-preview'].disabled=!editable()||!dirty;buttons['grid-undo'].disabled=blocked()||!model.past.length;buttons['grid-redo'].disabled=blocked()||!model.future.length;buttons['grid-discard'].disabled=blocked()||!dirty&&!model.added&&!model.deleted.size;buttons['grid-null'].disabled=!editable();buttons['grid-add-row'].disabled=!editable();buttons['grid-delete-rows'].disabled=!editable()||!cells.length;
    }
    // Editing happens inside the cell (Excel-style). Long or multi-line values, read-only cells and ⤢ /
    // ⌘·Ctrl+Shift+Enter use the larger expand window; both write to the same draft.
    function finish(cancel=false){
      if(!editor)return;const current=editor;editor=null;
      if(current.dialog){if(current.dialog.open)current.dialog.close();}
      else{current.input.remove();current.expand.remove();current.td.classList.remove('grid-editing');}
      if(!cancel&&!current.input.readOnly){try{model.set([{r:current.r,c:current.c,value:current.changed?current.input.value:current.original}]);}catch(e){options.notice(e.message,true);}}
      paint();
    }
    // A save gesture commits the editor and explicitly approves cell updates through preview → confirm.
    const isSave=e=>(e.metaKey||e.ctrlKey)&&!e.shiftKey&&!e.altKey&&(e.key==='Enter'||e.key.toLowerCase()==='s');
    function save(){if(blocked())return;finish();if(editable()&&model.dirty())options.preview(tab,true);}
    const LONG_VALUE=200;
    function start(r,c,initial,expand=false){
      if(blocked())return;if(model.deleted.has(r)){options.notice('삭제 예정인 행입니다. 편집하려면 먼저 삭제를 취소하세요.');return;}const writable=editable()&&model.meta.has(columns[c]);if(initial!==undefined&&!writable)return;finish();select(r,c);
      const value=initial??model.value(r,c)??'',label=columns[c]+' '+(model.isAdded(r)?'새 행 '+(r-model.base.length+1):(r+1)+'행');
      if(!writable||expand||(initial===undefined&&(value.includes('\n')||value.length>LONG_VALUE))){openExpanded(r,c,value,writable,label,initial!==undefined);return;}
      const td=cells[r][c],input=el('textarea');input.className='grid-editor grid-editor-inline';input.maxLength=10000;input.rows=1;input.spellcheck=false;input.setAttribute('aria-label',label+' 편집');input.value=value;
      const more=el('button','⤢','grid-expand-button');more.type='button';more.tabIndex=-1;more.title='크게 편집 (⌘ / Ctrl + Shift + Enter)';more.setAttribute('aria-label',label+' 크게 편집');
      editor={r,c,input,td,expand:more,original:model.value(r,c),changed:initial!==undefined};td.classList.add('grid-editing');td.append(input,more);
      const toExpanded=()=>{const text=input.value,changed=editor?.changed;if(!editor)return;const current=editor;editor=null;input.remove();more.remove();td.classList.remove('grid-editing');paint();openExpanded(r,c,text,true,label,changed,current.original);};
      // The editor lives inside the cell: keep its mouse events away from the cell's selection handlers.
      more.onmousedown=e=>{e.preventDefault();e.stopPropagation();};more.onclick=e=>{e.stopPropagation();toExpanded();};
      input.onmousedown=input.onclick=input.ondblclick=e=>e.stopPropagation();
      input.oninput=()=>{if(editor?.input===input)editor.changed=true;};input.onblur=()=>{if(editor?.input===input)finish();};
      input.onkeydown=e=>{
        if(e.isComposing||e.keyCode===229)return;
        if(e.key==='Enter'&&e.shiftKey&&(e.metaKey||e.ctrlKey)){e.preventDefault();toExpanded();}
        else if(isSave(e)){e.preventDefault();save();}
        else if(e.key==='Escape'){e.preventDefault();finish(true);select(r,c);}
        else if(e.key==='Tab'||(e.key==='Enter'&&!e.altKey&&!e.shiftKey)){e.preventDefault();finish();if(e.key==='Tab')moveTab(r,c,e.shiftKey?-1:1);else select(r+1,c);}
        else if(e.key==='Enter'&&e.altKey){e.preventDefault();input.setRangeText('\n',input.selectionStart,input.selectionEnd,'end');if(editor)editor.changed=true;}
        e.stopPropagation();
      };input.focus();input.setSelectionRange(input.value.length,input.value.length);
    }
    function openExpanded(r,c,value,writable,label,changed,original=model.value(r,c)){
      const dialog=expandDialog(),input=dialog.querySelector('.grid-editor'),apply=dialog.querySelector('[data-apply]');
      dialog.querySelector('h2').textContent=label+(writable?'':' · 읽기 전용');input.value=value;input.readOnly=!writable;input.setAttribute('aria-label',label+(writable?' 편집':' 값'));apply.hidden=!writable;
      editor={r,c,input,dialog,original,changed};
      input.oninput=()=>{if(editor?.input===input)editor.changed=true;};
      input.onkeydown=e=>{
        if(e.isComposing||e.keyCode===229)return;
        if(isSave(e)){e.preventDefault();if(writable)save();}
        else if(!e.isComposing&&e.key==='Enter'&&e.altKey&&writable){e.preventDefault();input.setRangeText('\n',input.selectionStart,input.selectionEnd,'end');if(editor)editor.changed=true;}
        e.stopPropagation();
      };
      apply.onclick=()=>{finish();select(r,c);};dialog.querySelector('[data-cancel]').onclick=()=>{finish(true);select(r,c);};
      dialog.oncancel=e=>{e.preventDefault();finish(true);select(r,c);};
      dialog.querySelector('[data-copy]').onclick=async()=>{input.focus();input.select();try{await navigator.clipboard.writeText(input.value);}catch{options.notice('전체 값이 선택되었습니다. ⌘ / Ctrl + C로 복사하세요.');}};
      dialog.showModal();input.focus();if(writable)input.setSelectionRange(input.value.length,input.value.length);
    }
    function moveTab(r,c,dir){const index=Math.max(0,Math.min(r*columns.length+c+dir,cells.length*columns.length-1));select(Math.floor(index/columns.length),index%columns.length);}
    function applySelection(value){if(!editable())return;const a=range(),changes=[];for(let r=a.r1;r<=a.r2;r++)for(let c=a.c1;c<=a.c2;c++)changes.push({r,c,value});model.set(changes);}
    function keydown(e,r,c){
      if(blocked()||e.isComposing||e.keyCode===229)return;
      const command=e.metaKey||e.ctrlKey;
      if(isSave(e)){e.preventDefault();save();return;}
      if(command&&e.shiftKey&&e.key.toLowerCase()==='c'){e.preventDefault();copySelection('tsv');return;}
      if(command&&e.key.toLowerCase()==='a'){e.preventDefault();model.anchor={r:0,c:0};model.focus={r:cells.length-1,c:columns.length-1};paint();return;}
      if(command&&['z','y'].includes(e.key.toLowerCase())){e.preventDefault();if(e.shiftKey||e.key.toLowerCase()==='y')model.redo();else model.undo();paint();return;}
      const moves={ArrowUp:[r-1,c],ArrowDown:[r+1,c],ArrowLeft:[r,c-1],ArrowRight:[r,c+1],Home:[r,0],End:[r,columns.length-1]};
      if(moves[e.key]){e.preventDefault();select(...moves[e.key],e.shiftKey);}
      else if(e.key==='Tab'){e.preventDefault();moveTab(r,c,e.shiftKey?-1:1);}
      else if(e.key==='Enter'){e.preventDefault();select(r+(e.shiftKey?-1:1),c);}
      else if(e.key==='F2'){e.preventDefault();start(r,c);}
      else if(e.key==='Delete'||e.key==='Backspace'){e.preventDefault();try{applySelection('');paint();}catch(err){options.notice(err.message,true);}}
      else if(e.key==='Escape'){model.anchor={...model.focus};paint();}
      else if(!command&&!e.altKey&&e.key.length===1){e.preventDefault();start(r,c,e.key);}
    }
    table.addEventListener('copy',e=>{if(editor||blocked())return;const a=range(),rows=[];for(let r=a.r1;r<=a.r2;r++){const row=[];for(let c=a.c1;c<=a.c2;c++){const v=model.value(r,c);row.push(v===undefined?'':v);}rows.push(row);}e.clipboardData.setData('text/plain',formatTSV(rows));e.clipboardData.setData('application/x-dbworkbench-cells',JSON.stringify({version:1,rows}));e.preventDefault();});
    table.addEventListener('paste',e=>{
      if(editor||!editable())return;e.preventDefault();
      try{let rows;const typed=e.clipboardData.getData('application/x-dbworkbench-cells');
        if(typed){if(typed.length>262144)throw new Error('붙여넣기는 256KB 이하여야 합니다.');const data=JSON.parse(typed);if(data.version!==1||!Array.isArray(data.rows)||!data.rows.length||!data.rows.every(row=>Array.isArray(row)&&row.length&&row.every(v=>v===null||typeof v==='string')))throw new Error('클립보드 셀 형식을 확인하세요.');rows=data.rows;}else rows=parseTSV(e.clipboardData.getData('text/plain'));
        const changes=[],a=range();
        rows.forEach((row,r)=>row.forEach((value,c)=>changes.push({r:a.r1+r,c:a.c1+c,value})));model.set(changes);paint();
      }catch(err){options.notice(err.message,true);}
    });
    // The selected block as text in `format`, with the column names as the first row.
    async function copySelection(format){
      const a=range(),headers=columns.slice(a.c1,a.c2+1),rows=[];
      for(let r=a.r1;r<=a.r2;r++){const row=[];for(let c=a.c1;c<=a.c2;c++){const v=model.value(r,c);row.push(v===undefined?'':v);}rows.push(row);}
      const text=copyAs(format,headers,rows),label={tsv:'헤더 포함',csv:'CSV',markdown:'Markdown 표'}[format];
      try{await navigator.clipboard.writeText(text);options.notice(rows.length+'행 × '+headers.length+'열을 '+label+'로 복사했습니다.');}
      catch{options.notice('클립보드에 쓸 수 없습니다. 브라우저 권한을 확인하세요.',true);}
    }
    function selectedRows(){const a=range(),rows=[];for(let r=a.r1;r<=a.r2;r++)rows.push(r);return rows;}
    function addRow(){if(!editable())return;const r=model.addRow();render(root,result,tab,options);root.gridSelect?.(r,Math.max(0,columns.findIndex(n=>model.meta.has(n))));}
    function duplicateRows(rows){if(!editable())return;const added=model.duplicate(rows,new Set(edit.primaryKey||[]));if(!added.length)return;render(root,result,tab,options);root.gridSelect?.(added[0],Math.max(0,columns.findIndex(n=>model.meta.has(n))));}
    function toggleDelete(rows=selectedRows()){if(!editable())return;model.toggleDelete(rows);}
    let menu=null;const closeMenu=()=>{menu?.remove();menu=null;};
    body.addEventListener('contextmenu',e=>{
      const cell=e.target.closest('td,th');if(!cell||blocked())return;
      const r=[...body.children].indexOf(cell.closest('tr'));if(r<0)return;
      // Value filters use the value as read from the DB (not an unsaved draft); new rows have none.
      const items=[],c=cell.tagName==='TD'?cell.cellIndex-1:-1;
      if(options.filterValue&&c>=0&&r<model.base.length){
        const v=model.base[r][c],shown=v===null?'NULL':v.length>24?v.slice(0,24)+'…':v;
        items.push([v===null?'NULL인 행만 보기':'이 값으로 필터 (= '+shown+')',()=>options.filterValue(c,v,false)],[v===null?'NULL 아닌 행만 보기':'이 값 제외 (≠ '+shown+')',()=>options.filterValue(c,v,true)]);
      }
      if(options.references&&r<model.base.length)items.push(...options.references(model.base[r]));
      if(c>=0){
        // Copy acts on the selection when the click is inside it, otherwise on the clicked cell.
        const a=range();if(r<a.r1||r>a.r2||c<a.c1||c>a.c2)select(r,c);
        items.push(['헤더 포함 복사 (⇧⌘C)',()=>copySelection('tsv')],['CSV로 복사',()=>copySelection('csv')],['Markdown 표로 복사',()=>copySelection('markdown')]);
      }
      if(options.record)items.push(['레코드로 보기',()=>options.record(r)]);
      let rows=[];
      if(editable()){
        const a=range();if(r<a.r1||r>a.r2)selectRows(r,r);rows=selectedRows();const restore=rows.every(x=>model.deleted.has(x));
        items.push([restore?'삭제 취소':rows.length>1?rows.length+'개 행 삭제':'행 삭제',()=>toggleDelete(rows)],['새 행 추가',()=>addRow()]);
        if(!restore)items.push([(rows.length>1?rows.length+'개 ':'')+'행 복제 (기본키 제외)',()=>duplicateRows(rows)]);
      }
      if(!items.length)return;e.preventDefault();finish();closeMenu();
      menu=el('div',undefined,'grid-context-menu');menu.setAttribute('role','menu');menu.style.left=e.clientX+'px';menu.style.top=e.clientY+'px';
      for(const [label,fn] of items){
        const item=el('button',label);item.type='button';item.setAttribute('role','menuitem');item.onclick=()=>{closeMenu();try{fn();paint();}catch(err){options.notice(err.message,true);}};menu.append(item);}
      document.body.append(menu);
      const box=menu.getBoundingClientRect();if(box.bottom>innerHeight)menu.style.top=Math.max(0,innerHeight-box.height-4)+'px';if(box.right>innerWidth)menu.style.left=Math.max(0,innerWidth-box.width-4)+'px';
      menu.firstElementChild.focus();
      menu.onkeydown=ev=>{if(ev.key==='Escape'){ev.preventDefault();closeMenu();cells[r]?.[0]?.focus();return;}
        const list=[...menu.children],i=list.indexOf(document.activeElement),to={ArrowDown:i+1,ArrowUp:i-1,Home:0,End:list.length-1}[ev.key];
        if(to!==undefined){ev.preventDefault();list[(to+list.length)%list.length].focus();}};
      setTimeout(()=>document.addEventListener('pointerdown',ev=>{if(menu&&!menu.contains(ev.target))closeMenu();},{once:true}));
    });
    root.gridSelect=(r,c)=>select(r,c);root.gridFinish=()=>finish();root.gridUpdate=paint;paint();
  }
  // One shared expand window for long cell values, created on first use.
  function expandDialog(){
    let dialog=document.getElementById('grid-expand-dialog');if(dialog)return dialog;
    const el=(tag,text,cls)=>{const n=document.createElement(tag);if(text!==undefined)n.textContent=text;if(cls)n.className=cls;return n;};
    dialog=document.createElement('dialog');dialog.id='grid-expand-dialog';dialog.className='grid-expand-dialog';
    const heading=el('div',undefined,'dialog-heading'),title=el('h2');heading.append(title);
    const input=el('textarea');input.className='grid-editor grid-editor-expanded';input.maxLength=10000;input.spellcheck=false;
    const actions=el('div',undefined,'dialog-actions'),copy=el('button','전체 값 복사','quiet'),cancel=el('button','취소'),apply=el('button','적용','primary');
    copy.type=cancel.type=apply.type='button';copy.dataset.copy='';cancel.dataset.cancel='';apply.dataset.apply='';apply.title='⌘ / Ctrl + Enter';
    actions.append(copy,el('small','Enter 줄바꿈 · ⌘ / Ctrl + Enter 적용 · Esc 취소','muted'),cancel,apply);dialog.append(heading,input,actions);document.body.append(dialog);return dialog;
  }
  // Downloads cover the rows loaded in the tab (as read from the DB, without unsaved grid edits).
  function exportCell(v){return v===null||v===undefined?null:typeof v==='object'?JSON.stringify(v):v;}
  function toCSV(columns,rows){
    const q=v=>{v=exportCell(v);if(v===null)return '';v=String(v);return /[",\r\n]/.test(v)?'"'+v.replace(/"/g,'""')+'"':v;};
    // BOM lets Excel open UTF-8 (Korean) text correctly.
    return '\ufeff'+[columns,...rows].map(r=>r.map(q).join(',')).join('\r\n')+'\r\n';
  }
  function toJSON(columns,rows){
    // Unsafe integers stay strings so no digits are lost.
    const keep=v=>{v=exportCell(v);return typeof v==='number'&&Number.isInteger(v)&&!Number.isSafeInteger(v)?String(v):v;};
    return JSON.stringify(rows.map(r=>Object.fromEntries(columns.map((c,i)=>[c,keep(r[i])]))),null,2)+'\n';
  }
  const CRC=Array.from({length:256},(_,n)=>{for(let k=0;k<8;k++)n=n&1?0xedb88320^(n>>>1):n>>>1;return n>>>0;});
  function crc32(b){let c=~0;for(const x of b)c=CRC[(c^x)&255]^(c>>>8);return (~c)>>>0;}
  // ponytail: stored (uncompressed) ZIP; a 500-row page stays small. Deflate when exports get large.
  function zip(files){
    const enc=new TextEncoder(),parts=[],central=[];let offset=0;
    const u16=v=>[v&255,v>>>8&255],u32=v=>[v&255,v>>>8&255,v>>>16&255,v>>>24&255];
    for(const [name,text] of files){
      const n=enc.encode(name),d=enc.encode(text),crc=crc32(d);
      const head=[...u16(20),...u16(0x800),...u16(0),...u16(0),...u16(0x21),...u32(crc),...u32(d.length),...u32(d.length),...u16(n.length),...u16(0)];
      parts.push(new Uint8Array([...u32(0x04034b50),...head]),n,d);
      central.push(new Uint8Array([...u32(0x02014b50),...u16(20),...head,...u16(0),...u16(0),...u16(0),...u32(0),...u32(offset)]),n);
      offset+=30+n.length+d.length;
    }
    const size=central.reduce((a,b)=>a+b.length,0);
    return new Blob([...parts,...central,new Uint8Array([...u32(0x06054b50),0,0,0,0,...u16(files.length),...u16(files.length),...u32(size),...u32(offset),0,0])]);
  }
  function toXLSXFiles(columns,rows){
    if(columns.length>16384||rows.length>=1048576)throw new Error('XLSX 시트 크기를 넘습니다. CSV/JSON을 사용하세요.');
    // XML 1.0 forbids most control characters; Excel rejects the file if they appear.
    const xml=v=>v.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/g,'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
    const col=i=>{let s='';for(i++;i;i=Math.floor((i-1)/26))s=String.fromCharCode(65+(i-1)%26)+s;return s;};
    const cell=(v,c,r)=>{
      v=exportCell(v);if(v===null)return '';const ref=col(c)+r;
      if(typeof v==='number'&&Number.isFinite(v)&&Math.abs(v)<=Number.MAX_SAFE_INTEGER)return '<c r="'+ref+'"><v>'+v+'</v></c>';
      if(typeof v==='boolean')return '<c r="'+ref+'" t="b"><v>'+(v?1:0)+'</v></c>';
      v=String(v);if(v.length>32767)throw new Error('32,767자를 넘는 값('+ref+')은 XLSX에 저장할 수 없습니다. CSV/JSON을 사용하세요.');
      return '<c r="'+ref+'" t="inlineStr"><is><t xml:space="preserve">'+xml(v)+'</t></is></c>';
    };
    const sheet=[columns,...rows].map((r,i)=>'<row r="'+(i+1)+'">'+r.map((v,c)=>cell(v,c,i+1)).join('')+'</row>').join('');
    const head='<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n',ns='http://schemas.openxmlformats.org/',rel=ns+'officeDocument/2006/relationships';
    return [
      ['[Content_Types].xml',head+'<Types xmlns="'+ns+'package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>'],
      ['_rels/.rels',head+'<Relationships xmlns="'+ns+'package/2006/relationships"><Relationship Id="rId1" Type="'+rel+'/officeDocument" Target="xl/workbook.xml"/></Relationships>'],
      ['xl/workbook.xml',head+'<workbook xmlns="'+ns+'spreadsheetml/2006/main" xmlns:r="'+rel+'"><sheets><sheet name="Result" sheetId="1" r:id="rId1"/></sheets></workbook>'],
      ['xl/_rels/workbook.xml.rels',head+'<Relationships xmlns="'+ns+'package/2006/relationships"><Relationship Id="rId1" Type="'+rel+'/worksheet" Target="worksheets/sheet1.xml"/></Relationships>'],
      ['xl/worksheets/sheet1.xml',head+'<worksheet xmlns="'+ns+'spreadsheetml/2006/main"><sheetData>'+sheet+'</sheetData></worksheet>'],
    ];
  }
  // Advanced copy (DBeaver's Copy with headers / Copy as): clipboard text for a selected block, NULL as empty.
  function copyAs(format,headers,rows){
    if(format==='tsv')return formatTSV([headers,...rows]);
    if(format==='csv')return toCSV(headers,rows).slice(1).replace(/\r\n$/,'');  // no BOM or trailing newline in the clipboard
    if(format==='markdown'){
      const cell=v=>String(v??'').replace(/\\/g,'\\\\').replace(/\|/g,'\\|').replace(/\r?\n/g,'<br>');
      return [headers,headers.map(()=>'---'),...rows].map(r=>'| '+r.map(cell).join(' | ')+' |').join('\n');
    }
    throw new Error('지원하지 않는 복사 형식입니다: '+format);
  }
  function exportBlob(format,columns,rows){
    if(format==='csv')return new Blob([toCSV(columns,rows)],{type:'text/csv;charset=utf-8'});
    if(format==='json')return new Blob([toJSON(columns,rows)],{type:'application/json;charset=utf-8'});
    if(format==='xlsx')return zip(toXLSXFiles(columns,rows));
    throw new Error('지원하지 않는 형식입니다: '+format);
  }
  return {Draft,parseTSV,formatTSV,render,toCSV,toJSON,toXLSXFiles,zip,exportBlob,copyAs};
})();
if(typeof module!=='undefined')module.exports=ResultGrid;
