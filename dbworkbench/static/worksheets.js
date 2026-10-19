/* SQL worksheets: editor tabs per connection, saved to app data shortly after each change. One textarea is the
   editor; switching tabs swaps its text, cursor and scroll position. */
window.Worksheets={attach({input,strip,save,notice,engine}){
  const MAX_TABS=20,MAX_TEXT=200000;let tabs=[],active=null,owner=null,timer=null;
  const current=()=>tabs.find(t=>t.id===active),uid=()=>Date.now().toString(36)+Math.random().toString(36).slice(2,7);
  const nextTitle=()=>'SQL '+(Math.max(0,...tabs.map(t=>Number((/^SQL (\d+)$/.exec(t.title)||[])[1])||0))+1);
  function capture(){const t=current();if(t){t.text=input.value;t.cursor=[input.selectionStart,input.selectionEnd];t.scroll=input.scrollTop;}}
  function show(){const t=current();input.value=t.text;const [a,b]=t.cursor||[t.text.length,t.text.length];input.setSelectionRange(a,b);input.scrollTop=t.scroll||0;render();input.dispatchEvent(new Event('worksheet'));}
  function persist(){
    clearTimeout(timer);timer=null;if(!owner)return Promise.resolve();capture();
    if(tabs.some(t=>t.text.length>MAX_TEXT)){notice('편집기 탭 하나는 200,000자까지 저장됩니다. 내용을 나누어 주세요.',true);return Promise.resolve();}
    return save(owner,{tabs:tabs.map(({id,title,text})=>({id,title,text})),active}).catch(e=>notice('편집기 내용을 저장하지 못했습니다: '+e.message,true));
  }
  function changed(){clearTimeout(timer);timer=setTimeout(persist,600);}
  function load(connectionId,data){
    if(timer)persist();owner=connectionId;
    tabs=data?.tabs?.length?data.tabs.map(t=>({id:t.id,title:t.title,text:t.text})):[{id:uid(),title:'SQL 1',text:''}];
    active=tabs.some(t=>t.id===data?.active)?data.active:tabs[0].id;show();
  }
  function add(title,text=''){
    if(tabs.length>=MAX_TABS){notice('편집기 탭은 20개까지 열 수 있습니다.',true);return null;}
    capture();const t={id:uid(),title:String(title||nextTitle()).slice(0,60),text};tabs.push(t);active=t.id;show();changed();input.focus();return t;
  }
  function select(id){if(id===active)return;capture();active=id;show();changed();input.focus();}
  function close(id){
    if(id===active)capture();const t=tabs.find(x=>x.id===id);if(!t)return;
    if(t.text.trim()&&!window.confirm('“'+t.title+'” 탭을 닫을까요? 탭의 내용이 지워집니다.'))return;
    const index=tabs.indexOf(t);tabs.splice(index,1);if(!tabs.length)tabs.push({id:uid(),title:'SQL 1',text:''});
    if(id===active)active=tabs[Math.min(index,tabs.length-1)].id;show();changed();input.focus();
  }
  function rename(id){const t=tabs.find(x=>x.id===id),name=window.prompt('탭 이름',t.title);if(name&&name.trim()){t.title=name.trim().slice(0,60);render();changed();}}
  // Adds text as a new block at the end of the tab (one undo step) and leaves the cursor inside it.
  function insertBlock(text){
    const value=input.value,blank=!value.trim(),join=blank?'':value.endsWith('\n\n')?'':value.endsWith('\n')?'\n':'\n\n';
    input.focus();if(blank)input.select();else input.setSelectionRange(value.length,value.length);
    if(!document.execCommand('insertText',false,join+text))input.value=(blank?'':value+join)+text;
    const end=input.value.length;input.setSelectionRange(end,end);input.scrollTop=input.scrollHeight;changed();return {from:end-text.length,to:end};
  }
  // AI answers live in the editor right under their question, as a marked SQL block:
  //   매출 상위 고객 보여줘
  //
  //   -- ↳ AI SQL · 10. 19. 14:02 · 대화 3회 · q:1a2b3c4d
  //   SELECT …
  // q: is a key of the question text, so the block is found again only for that exact question.
  const MARK='-- ↳ AI SQL';
  function questionKey(question){let h=0x811c9dc5;for(const ch of question.trim().replace(/\s+/g,' ')){h^=ch.codePointAt(0);h=Math.imul(h,0x01000193)>>>0;}return h.toString(16).padStart(8,'0');}
  // The saved answer block directly after a question (only whitespace between), or null.
  function answerAfter(text,question,end){
    const next=SqlCompletion.statementRanges(engine(),text).find(r=>r.from>=end);if(!next||text.slice(end,next.from).trim())return null;
    const body=text.slice(next.from,next.to),first=body.split('\n')[0];
    return first.startsWith(MARK)&&first.includes('q:'+questionKey(question))?{from:next.from,to:next.to,text:body}:null;
  }
  // Writes (or replaces) the answer under the question nearest `near` in tab `tabId`; appends both if the question is gone.
  function writeBack(tabId,question,near,sql,detail){
    capture();const t=tabs.find(x=>x.id===tabId);if(!t)return null;
    const text=t.text,block=MARK+' · '+detail+' · q:'+questionKey(question)+'\n'+sql.trim();let index=-1,best=Infinity;
    for(let i=text.indexOf(question);i>=0;i=text.indexOf(question,i+1))if(Math.abs(i-near)<best){best=Math.abs(i-near);index=i;}
    let from,to,insert;
    if(index<0){from=to=text.length;insert=(!text.trim()?'':text.endsWith('\n\n')?'':text.endsWith('\n')?'\n':'\n\n')+question+'\n\n'+block;}
    else{
      const end=index+question.length,old=answerAfter(text,question,end),rest=text.slice(end);
      if(old){from=old.from;to=old.to;insert=block;}
      else{from=to=end;insert='\n\n'+block+(rest.trim()&&!/^[ \t]*\r?\n[ \t]*\r?\n/.test(rest)?'\n':'');}
    }
    t.text=text.slice(0,from)+insert+text.slice(to);
    if(t.id===active){const shift=c=>c>=to?c+insert.length-(to-from):c,[a,b]=t.cursor||[0,0],scroll=input.scrollTop;input.value=t.text;input.setSelectionRange(shift(a),shift(b));input.scrollTop=scroll;input.dispatchEvent(new Event('worksheet'));}
    changed();return {found:index>=0,tab:t.title};
  }
  function render(){
    strip.replaceChildren();
    for(const t of tabs){
      const tab=document.createElement('div');tab.className='worksheet-tab'+(t.id===active?' active':'');tab.dataset.worksheet=t.id;
      const label=document.createElement('button');label.type='button';label.className='worksheet-label';label.textContent=t.title;label.setAttribute('role','tab');label.setAttribute('aria-selected',String(t.id===active));
      label.title='더블클릭: 이름 바꾸기';label.onclick=()=>select(t.id);label.ondblclick=()=>rename(t.id);
      const x=document.createElement('button');x.type='button';x.className='worksheet-close';x.textContent='×';x.setAttribute('aria-label',t.title+' 탭 닫기');x.onclick=()=>close(t.id);
      tab.append(label,x);strip.append(tab);
    }
    const plus=document.createElement('button');plus.type='button';plus.className='worksheet-add';plus.textContent='+';plus.title='새 편집기 탭';plus.setAttribute('aria-label','새 편집기 탭');plus.onclick=()=>add();strip.append(plus);
  }
  document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='hidden'&&timer)persist();});
  return {load,add,select,close,insertBlock,changed,persist,answerAfter,writeBack,detach(){if(timer)persist();owner=null;},title:()=>current()?.title||'SQL',activeId:()=>active};
}};
