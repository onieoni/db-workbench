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
  class Draft{
    constructor(values,columns,editable){this.base=values;this.columns=columns;this.meta=new Map(editable.map(c=>[c.name,c]));this.edits=new Map();this.past=[];this.future=[];this.focus={r:0,c:0};this.anchor={r:0,c:0};}
    value(r,c){const k=r+':'+c;return this.edits.has(k)?this.edits.get(k):this.base[r][c];}
    set(cells){
      const next=new Map(this.edits);
      for(const {r,c,value} of cells){
        const meta=this.meta.get(this.columns[c]);
        if(!Number.isInteger(r)||!Number.isInteger(c)||!this.base[r]||c<0||c>=this.columns.length||!meta)throw new Error('조회 범위를 벗어나거나 편집할 수 없는 셀이 포함됐습니다.');
        if(value===null?!meta.nullable:typeof value!=='string'||value.length>10000)throw new Error('NULL 허용 여부 또는 셀 길이(최대 10,000자)를 확인하세요.');
        const k=r+':'+c;if(value===this.base[r][c])next.delete(k);else next.set(k,value);
      }
      if(next.size>1000||new Set([...next.keys()].map(k=>k.split(':')[0])).size>100)throw new Error('한 번에 최대 100행·1,000셀을 변경할 수 있습니다.');
      if(JSON.stringify([...next]).length>262144)throw new Error('변경 내용은 256KB 이하여야 합니다.');
      if(JSON.stringify([...next])===JSON.stringify([...this.edits]))return;
      this.past.push(this.edits);if(this.past.length>100)this.past.shift();this.future=[];this.edits=next;
    }
    undo(){if(this.past.length){this.future.push(this.edits);this.edits=this.past.pop();}}
    redo(){if(this.future.length){this.past.push(this.edits);this.edits=this.future.pop();}}
    discard(){this.edits=new Map();this.past=[];this.future=[];}
    changes(){return [...this.edits].map(([k,value])=>{const [rowIndex,c]=k.split(':').map(Number);return {rowIndex,column:this.columns[c],value:value??'',isNull:value===null};});}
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
    action('grid-undo','↶ 실행 취소',()=>model.undo());action('grid-redo','↷ 다시 실행',()=>model.redo());
    action('grid-null','NULL로 설정',()=>applySelection(null));
    action('grid-discard','변경 취소',()=>{if(window.confirm('이 탭의 미저장 변경을 모두 취소할까요?'))model.discard();});
    action('grid-preview','변경 미리보기',()=>options.preview(tab));buttons['grid-preview'].className='primary';
    const count=el('small');count.id='grid-change-count';count.setAttribute('aria-live','polite');toolbar.append(count);root.append(toolbar);
    const table=el('table');table.className='result-grid';table.setAttribute('role','grid');table.setAttribute('aria-label','조회 결과. 방향키 이동, F2 편집, Shift로 범위 선택');
    const wrap=value=>el('span',value,'grid-cell-value');
    const header=(text,cls)=>{const th=el('th',undefined,cls);th.append(wrap(text));th.title=text;return th;};
    table.style.width=(40+columns.length*180)+'px';
    const colgroup=el('colgroup');for(let i=0;i<=columns.length;i++){const col=el('col');col.style.width=(i?180:40)+'px';colgroup.append(col);}table.append(colgroup);
    const head=el('thead'),hr=el('tr');hr.append(header('#','grid-row-header'));
    for(const name of columns){const th=header((edit?.primaryKey?.includes(name)?'⚿ ':'')+name);th.scope='col';hr.append(th);}head.append(hr);table.append(head);
    const body=el('tbody'),cells=[];
    for(let r=0;r<model.base.length;r++){
      const tr=el('tr'),row=[];tr.append(header(String(r+1),'grid-row-header'));
      for(let c=0;c<columns.length;c++){
        const td=el('td');td.dataset.row=String(r);td.dataset.column=columns[c];td.setAttribute('role','gridcell');
        td.onmousedown=e=>{if(e.button!==0||blocked()||e.target.closest('textarea'))return;finish();select(r,c,e.shiftKey);dragging=true;e.preventDefault();};
        td.onmouseenter=e=>{if(!e.buttons)dragging=false;if(dragging)select(r,c,true);};td.ondblclick=()=>start(r,c);
        td.onkeydown=e=>keydown(e,r,c);row.push(td);tr.append(td);
      }
      cells.push(row);body.append(tr);
    }
    table.append(body);const panel=el('div',undefined,'grid-editor-panel');panel.hidden=true;root.append(panel,table);
    let editor=null,dragging=false;
    table.onmouseup=()=>{dragging=false;};table.onmouseleave=e=>{if(!e.buttons)dragging=false;};
    const range=()=>({r1:Math.min(model.anchor.r,model.focus.r),r2:Math.max(model.anchor.r,model.focus.r),c1:Math.min(model.anchor.c,model.focus.c),c2:Math.max(model.anchor.c,model.focus.c)});
    function select(r,c,extend=false){if(!cells.length)return;model.focus={r:Math.max(0,Math.min(r,cells.length-1)),c:Math.max(0,Math.min(c,columns.length-1))};if(!extend)model.anchor={...model.focus};paint();cells[model.focus.r][model.focus.c].focus({preventScroll:true});cells[model.focus.r][model.focus.c].scrollIntoView({block:'nearest',inline:'nearest'});}
    function paint(){
      const area=range();
      cells.forEach((row,r)=>row.forEach((td,c)=>{
        const v=model.value(r,c),selected=r>=area.r1&&r<=area.r2&&c>=area.c1&&c<=area.c2;
        td.classList.toggle('grid-selected',selected);td.classList.toggle('grid-dirty',model.edits.has(r+':'+c));td.classList.toggle('grid-null',v===null);
        td.classList.toggle('editable-cell',editable()&&model.meta.has(columns[c]));td.tabIndex=r===model.focus.r&&c===model.focus.c?0:-1;td.setAttribute('aria-selected',String(selected));
        const value=v===null?'NULL':v;if(td.firstElementChild)td.firstElementChild.textContent=value;else td.append(wrap(value));
        td.title=(v===null?'NULL':v)+(model.edits.has(r+':'+c)?' · 미저장 변경':'');
      }));
      count.textContent=model.edits.size?model.edits.size+'셀 변경 · DB 미반영':'미저장 변경 없음';
      buttons['grid-preview'].disabled=!editable()||!model.edits.size;buttons['grid-undo'].disabled=blocked()||!model.past.length;buttons['grid-redo'].disabled=blocked()||!model.future.length;buttons['grid-discard'].disabled=blocked()||!model.edits.size;buttons['grid-null'].disabled=!editable();
    }
    function finish(cancel=false){
      if(!editor)return;const current=editor;editor=null;
      panel.hidden=true;panel.replaceChildren();
      if(!cancel&&!current.input.readOnly){try{model.set([{r:current.r,c:current.c,value:current.changed?current.input.value:current.original}]);}catch(e){options.notice(e.message,true);}}
      paint();
    }
    function start(r,c,initial){
      if(blocked())return;const writable=editable()&&model.meta.has(columns[c]);if(initial!==undefined&&!writable)return;finish();select(r,c);const input=el('textarea');input.className='grid-editor';input.maxLength=10000;input.rows=3;input.readOnly=!writable;input.setAttribute('aria-label',columns[c]+' '+(r+1)+'행 편집');input.value=initial??model.value(r,c)??'';
      editor={r,c,input,original:model.value(r,c),changed:initial!==undefined};input.oninput=()=>{if(editor?.input===input)editor.changed=true;};panel.replaceChildren(el('label',columns[c]+' · '+(r+1)+'행'+(writable?'':' · 읽기 전용')),input);panel.hidden=false;
      input.onblur=()=>finish();input.onkeydown=e=>{
        if(e.isComposing||e.keyCode===229)return;
        if(e.key==='Escape'){e.preventDefault();finish(true);select(r,c);}
        else if(e.key==='Tab'||(e.key==='Enter'&&!e.altKey&&!e.shiftKey)){e.preventDefault();finish();if(e.key==='Tab')moveTab(r,c,e.shiftKey?-1:1);else select(r+1,c);}
        else if(e.key==='Enter'&&e.altKey&&!input.readOnly){e.preventDefault();input.setRangeText('\n',input.selectionStart,input.selectionEnd,'end');if(editor)editor.changed=true;}
        e.stopPropagation();
      };input.focus();if(initial===undefined)input.select();
    }
    function moveTab(r,c,dir){const index=Math.max(0,Math.min(r*columns.length+c+dir,cells.length*columns.length-1));select(Math.floor(index/columns.length),index%columns.length);}
    function applySelection(value){if(!editable())return;const a=range(),changes=[];for(let r=a.r1;r<=a.r2;r++)for(let c=a.c1;c<=a.c2;c++)changes.push({r,c,value});model.set(changes);}
    function keydown(e,r,c){
      if(blocked()||e.isComposing||e.keyCode===229)return;
      const command=e.metaKey||e.ctrlKey;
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
    table.addEventListener('copy',e=>{if(editor||blocked())return;const a=range(),rows=[];for(let r=a.r1;r<=a.r2;r++){const row=[];for(let c=a.c1;c<=a.c2;c++)row.push(model.value(r,c));rows.push(row);}e.clipboardData.setData('text/plain',formatTSV(rows));e.clipboardData.setData('application/x-dbworkbench-cells',JSON.stringify({version:1,rows}));e.preventDefault();});
    table.addEventListener('paste',e=>{
      if(editor||!editable())return;e.preventDefault();
      try{let rows;const typed=e.clipboardData.getData('application/x-dbworkbench-cells');
        if(typed){if(typed.length>262144)throw new Error('붙여넣기는 256KB 이하여야 합니다.');const data=JSON.parse(typed);if(data.version!==1||!Array.isArray(data.rows)||!data.rows.length||!data.rows.every(row=>Array.isArray(row)&&row.length&&row.every(v=>v===null||typeof v==='string')))throw new Error('클립보드 셀 형식을 확인하세요.');rows=data.rows;}else rows=parseTSV(e.clipboardData.getData('text/plain'));
        const changes=[],a=range();
        rows.forEach((row,r)=>row.forEach((value,c)=>changes.push({r:a.r1+r,c:a.c1+c,value})));model.set(changes);paint();
      }catch(err){options.notice(err.message,true);}
    });
    root.gridFinish=()=>finish();root.gridUpdate=paint;paint();
  }
  return {Draft,parseTSV,formatTSV,render};
})();
if(typeof module!=='undefined')module.exports=ResultGrid;
