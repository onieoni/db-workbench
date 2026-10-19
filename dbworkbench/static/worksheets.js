/* SQL worksheets: editor tabs per connection, saved to app data shortly after each change. One textarea is the
   editor; switching tabs swaps its text, cursor and scroll position. */
window.Worksheets={attach({input,strip,save,notice}){
  const MAX_TABS=20,MAX_TEXT=200000;let tabs=[],active=null,owner=null,timer=null;
  const current=()=>tabs.find(t=>t.id===active),uid=()=>Date.now().toString(36)+Math.random().toString(36).slice(2,7);
  const nextTitle=()=>'SQL '+(Math.max(0,...tabs.map(t=>Number((/^SQL (\d+)$/.exec(t.title)||[])[1])||0))+1);
  function capture(){const t=current();if(t){t.text=input.value;t.cursor=[input.selectionStart,input.selectionEnd];t.scroll=input.scrollTop;}}
  function show(){const t=current();input.value=t.text;const [a,b]=t.cursor||[t.text.length,t.text.length];input.setSelectionRange(a,b);input.scrollTop=t.scroll||0;render();}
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
  return {load,add,select,close,insertBlock,changed,persist,detach(){if(timer)persist();owner=null;},title:()=>current()?.title||'SQL'};
}};
