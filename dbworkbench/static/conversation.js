/* Both editors stay in place; attention and request context move explicitly. */
window.ConversationPanel={attach({onNew,onResult,onLayout,onShow}){
  const $=id=>document.getElementById(id),make=(tag,text,cls)=>{const el=document.createElement(tag);if(text!==undefined)el.textContent=text;if(cls)el.className=cls;return el;};
  let detail=null,tabs=[],current=null,key=null,docked=false,mode='history',pending=null,failure=null,blocked=false,requestBaseline=new Set(),context={contextRequestId:null,viewContext:null},focusTarget=null,focusAllowed=true;
  const lookupChoices=new Map();
  let localPresentations=[];
  function clearChoices(){for(const entry of lookupChoices.values())clearTimeout(entry.timer);lookupChoices.clear();}
  const composer=$('query-composer'),grid=$('query-work-grid'),panel=$('request-side-panel'),log=$('conversation-messages');
  function fitPanel(){
    if(docked&&matchMedia('(min-width: 901px)').matches)panel.style.setProperty('--conversation-height',Math.max(480,innerHeight-Math.max(24,panel.getBoundingClientRect().top)-24)+'px');
  }
  window.addEventListener('resize',fitPanel);
  function move(value,animate=true){
    docked=value;
    composer.classList.toggle('composer-muted',value);
    panel.classList.toggle('conversation-active',value);
    $('undock-conversation').hidden=!value;
    if(value){
      panel.classList.add('chat-docked');grid.classList.add('chat-docked');
      if(animate&&!matchMedia('(prefers-reduced-motion: reduce)').matches){
        panel.getAnimations().forEach(animation=>animation.cancel());
        panel.animate([{opacity:.65,transform:'translateY(6px)'},{opacity:1,transform:'none'}],{duration:320,easing:'cubic-bezier(.22,1,.36,1)'});
      }
    }
    onLayout();fitPanel();
  }
  function queueFocus(id){if(!focusAllowed)return;focusTarget=id;if(!blocked)flushFocus();}
  function flushFocus(){
    if(!focusTarget||document.querySelector('dialog[open]'))return;
    const active=document.activeElement;
    if(active&&active!==document.body&&!composer.contains(active)&&!panel.contains(active)&&!active.closest('.result-card')){focusTarget=null;return;}
    $(focusTarget).focus({preventScroll:true});focusTarget=null;
  }
  function home(focus=false){move(false);if(focus)queueFocus('request-input');}
  $('request-input').addEventListener('focus',()=>home());
  $('conversation-input').addEventListener('focus',()=>move(true,false));
  // A deliberate click elsewhere while waiting cancels automatic focus restoration.
  document.addEventListener('pointerdown',event=>{if(blocked&&!event.target.closest('#run-request,#run-conversation')){focusTarget=null;focusAllowed=false;}});
  document.addEventListener('focusin',()=>{if(blocked){focusTarget=null;focusAllowed=false;}});
  // reveal=false switches the panel's content without opening a closed side panel (connection reset).
  function show(next,{animate=true,reveal=true}={}){
    mode=next;
    $('conversation-panel').hidden=mode!=='conversation';$('request-history-panel').hidden=mode!=='history';
    for(const name of ['conversation','history']){const button=$('side-'+name+'-tab');button.setAttribute('aria-selected',String(mode===name));button.tabIndex=mode===name?0:-1;}
    $('side-composer').hidden=mode!=='conversation';
    if(reveal)onShow?.(mode);
    if(mode==='conversation'){move(true,animate);log.scrollTop=log.scrollHeight;}else home();
  }
  const providerNames={codex:'Codex CLI',claude:'Claude Code CLI'};let fromSide=false;
  function bubble(message){
    const item=make('article',undefined,'conversation-message '+(message.role==='user'?'user':'assistant'));
    if(message.requestId){item.dataset.requestId=message.requestId;if(message.requestId===context.contextRequestId)item.classList.add('conversation-anchor');}
    item.append(make('small',message.role==='user'?'나':message.kind==='operation'?'변경 기록':'AI'+(providerNames[message.provider]?' · '+providerNames[message.provider]:''),'conversation-role'));
    item.append(make('div',message.text||'','conversation-text'));
    if(message.role!=='user'){
      const choices=lookupChoices.get(message.requestId);
      if(choices){const box=make('div',undefined,'lookup-choices');box.append(make('small','임시 확인 후보 · 10분 후 또는 새로고침 시 사라집니다.'));for(const row of choices.value.rows)box.append(make('p',choices.value.columns.map((name,index)=>name+'='+String(row[index]??'NULL')).join(' · ')));item.append(box);}
      const request=(detail?.requests||[]).find(r=>r.id===message.requestId),status=message.executionStatus||request?.status;
      const diagnostics=window.RequestDiagnostics.render(request?.diagnostics);if(diagnostics)item.append(diagnostics);
      if(message.sql||status==='error'){
        const labels={preview:'변경 미리보기 · 아직 적용한 기록이 아닙니다',error:'요청 실패',applied:'변경 적용 완료',pending:'실행 상태 확인 중'};
        let label=labels[status]||'';
        if(status==='success'&&message.kind==='select')label='조회 완료'+(message.rowCount!==undefined?' · '+message.rowCount+'행':'');
        if(label)item.append(make('small',label,'conversation-outcome'+(status==='error'?' error':'')));
      }
      if(message.executionError)item.append(make('p',message.executionError,'error'));
      const tab=tabs.find(t=>message.requestId&&t.requestId===message.requestId&&t.response?.result);
      if(tab){const link=make('button','결과 보기 ↗','quiet conversation-result-link');link.disabled=blocked;link.onclick=()=>{if(!blocked)onResult(tab.id);};item.append(link);}
      if(message.requestId&&message.requestId!==context.contextRequestId){const follow=make('button','이 대화로 돌아가기','quiet conversation-follow');follow.disabled=blocked;follow.onclick=()=>{if(blocked)return;context={contextRequestId:message.requestId,viewContext:null};$('conversation-input').value='';focusAllowed=true;show('conversation');queueFocus('conversation-input');render();};item.append(follow);}
      if(!tab&&message.kind==='select'&&(status==='success'))item.append(make('small','결과 탭이 현재 열려 있지 않습니다.','conversation-result-unavailable'));
    }
    if(message.role!=='user'&&message.requestId){const memories=make('div');memories.dataset.memoryRequest=message.requestId;item.append(memories);}
    return item;
  }
  function render(){
    const bottom=log.scrollHeight-log.clientHeight-log.scrollTop<70,old=log.scrollTop;
    const messages=detail?.messages||[];log.replaceChildren();
    if(!messages.length&&!pending&&!failure){const empty=make('div',undefined,'conversation-empty');empty.append(make('span','◇'),make('strong','데이터를 보며 대화하세요'),make('p','질문으로 조건을 정하고, 준비되면 조회하거나 변경을 미리볼 수 있습니다.'));log.append(empty);}
    for(const message of messages)log.append(bubble(message));
    for(const entry of localPresentations){
      const tab=tabs.find(t=>t.id===entry.tabId),valid=tab&&tab.connectionId===detail?.connection.id&&tab.connectionRevision===detail?.connection.revision&&tab.response?.export;
      log.append(bubble({role:'user',text:entry.input}));
      const item=make('article',undefined,'conversation-message assistant');item.append(make('small','결과 텍스트','conversation-role'));
      if(valid){const pre=make('pre',tab.response.export.script,'export-text-output');pre.tabIndex=0;pre.setAttribute('aria-label','INSERT 원문 전체');const copy=make('button','전체 INSERT 복사','quiet');copy.disabled=blocked;copy.onclick=async()=>{try{await navigator.clipboard.writeText(pre.textContent);}catch{const range=document.createRange();range.selectNodeContents(pre);const selection=window.getSelection();selection.removeAllRanges();selection.addRange(range);pre.focus();}};item.append(pre,copy);}
      else item.append(make('p',entry.error||'참조한 INSERT 결과가 닫혔거나 변경되었습니다. 사용할 결과에서 “이 결과로 이어서 질문”을 선택하세요.'));
      log.append(item);
    }
    if(pending){log.append(bubble({role:'user',text:pending}));log.append(make('div','답변을 준비하고 있습니다…','conversation-pending'));}
    if(failure&&!messages.some(m=>m.executionStatus==='error'&&m.requestId&&!failure.baseline.has(m.requestId)&&messages.some(u=>u.role==='user'&&u.requestId===m.requestId&&u.text===failure.input))){
      log.append(bubble({role:'user',text:failure.input}));log.append(bubble({role:'assistant',text:failure.error,executionStatus:'error'}));
    }
    const name=detail?.connection?.name||'DB를 선택하세요';
    const source=messages.find(m=>m.requestId===context.contextRequestId&&m.role==='user')||messages.find(m=>m.requestId===context.contextRequestId);
    $('conversation-context').textContent=name+' · '+(source?.text||(context.viewContext?'선택한 조회 결과':'새 요청'));
    $('conversation-context').title=context.viewContext?'선택한 결과의 조회 SQL을 참조합니다. 결과 행은 전송하지 않습니다.':'현재 요청의 대화만 이어갑니다. 다른 요청의 조건은 포함하지 않습니다.';
    if(bottom||pending)log.scrollTop=log.scrollHeight;else log.scrollTop=old;
  }
  function revealAnchor(){const target=log.querySelector('.conversation-anchor');if(target)log.scrollTop+=target.getBoundingClientRect().top-log.getBoundingClientRect().top-12;}
  $('side-conversation-tab').onclick=()=>show('conversation');$('side-history-tab').onclick=()=>show('history');
  for(const name of ['conversation','history'])$('side-'+name+'-tab').onkeydown=event=>{
    if(['ArrowLeft','ArrowRight','Home','End'].includes(event.key)){event.preventDefault();const next=event.key==='Home'?'conversation':event.key==='End'?'history':name==='conversation'?'history':'conversation';show(next);$('side-'+next+'-tab').focus();}
  };
  $('undock-conversation').onclick=()=>{if(!blocked)onNew();};
  $('new-conversation').onclick=()=>{if(!blocked)onNew();};
  return {
    show,home,
    presentExport(input,tabId,error=null){if(tabId){const tab=tabs.find(t=>t.id===tabId);context={contextRequestId:tab?.requestId||null,viewContext:null,resultTabId:tabId};}localPresentations.push({input,tabId,error});if(localPresentations.length>20)localPresentations.shift();$('conversation-input').value='';show('conversation');render();queueFocus('conversation-input');},
    get context(){return {...context};},
    follow(value){focusAllowed=true;context={...value};$('conversation-input').value='';show('conversation');render();revealAnchor();queueFocus('conversation-input');},
    received(response){
      if(response.lookupChoices&&response.message?.requestId){
        const id=response.message.requestId,entry={value:response.lookupChoices,timer:null};
        entry.timer=setTimeout(()=>{if(lookupChoices.get(id)===entry){lookupChoices.delete(id);render();}},600000);
        lookupChoices.set(id,entry);
        while(lookupChoices.size>20){const oldest=lookupChoices.keys().next().value;clearTimeout(lookupChoices.get(oldest).timer);lookupChoices.delete(oldest);}
        render();
      }
      if(response.message?.requestId)context.contextRequestId=response.message.requestId;
      if(response.result){home();queueFocus('request-input');}
      else if(response.inputType==='natural'){show('conversation');queueFocus('conversation-input');}
    },
    get docked(){return docked;},
    update(value,resultTabs,active){
      const next=value?.connection.id+':'+value?.connection.revision;
      if(next!==key){localPresentations=[];clearChoices();key=next;pending=null;failure=null;context={contextRequestId:null,viewContext:null};focusTarget=null;$('conversation-input').value='';move(false,false);panel.classList.remove('chat-docked');grid.classList.remove('chat-docked');show('history',{animate:false,reveal:false});}
      detail=value;tabs=resultTabs;current=active;
      if(failure){const failed=(detail?.messages||[]).find(m=>m.role==='user'&&m.text===failure.input&&m.requestId&&!failure.baseline.has(m.requestId));if(failed)context.contextRequestId=failed.requestId;}
      render();
    },
    // The sent text moves into the log at once; a failed side request puts it back into the input.
    begin(input,value,side=false){$('conversation-input').value='';fromSide=side;focusAllowed=true;context={contextRequestId:value.contextRequestId||null,viewContext:value.viewContext||null};focusTarget=null;requestBaseline=new Set((detail?.messages||[]).map(m=>m.requestId).filter(Boolean));pending=side||value.inputType==='natural'?input:null;failure=null;if(docked&&pending)show('conversation');render();},
    end(){pending=null;},
    fail(input,error){pending=null;if(fromSide&&!$('conversation-input').value)$('conversation-input').value=input;failure={input,error,baseline:new Set(requestBaseline)};show('conversation');queueFocus('conversation-input');render();},
    reset(){clearChoices();focusAllowed=true;pending=null;failure=null;context={contextRequestId:null,viewContext:null};$('conversation-input').value='';home(true);render();},
    setBlocked(value){blocked=value;$('conversation-input').disabled=value;$('run-conversation').disabled=value||!detail?.connection?.allowedSchemas?.length;$('continue-result').disabled=value;if(!value)queueMicrotask(flushFocus);$('new-conversation').disabled=value;$('undock-conversation').disabled=value;for(const b of log.querySelectorAll('button'))b.disabled=value;}
  };
}};
