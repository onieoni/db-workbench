/* One composer moves between the result column and the conversation sidebar. */
window.ConversationPanel={attach({onNew,onResult,onLayout}){
  const $=id=>document.getElementById(id),make=(tag,text,cls)=>{const el=document.createElement(tag);if(text!==undefined)el.textContent=text;if(cls)el.className=cls;return el;};
  let detail=null,tabs=[],current=null,key=null,docked=false,mode='history',pending=null,failure=null,blocked=false,motion=null,requestBaseline=new Set();
  const composer=$('query-composer'),grid=$('query-work-grid'),panel=$('request-side-panel'),log=$('conversation-messages');
  function fitPanel(){
    if(docked&&matchMedia('(min-width: 901px)').matches)panel.style.setProperty('--conversation-height',Math.max(480,innerHeight-Math.max(24,panel.getBoundingClientRect().top)-24)+'px');
  }
  window.addEventListener('resize',fitPanel);
  function move(value,animate=true){
    if(docked===value)return;
    motion?.cancel();motion=null;
    const before=composer.getBoundingClientRect(),focused=composer.contains(document.activeElement),editor=$('request-input'),selection=[editor.selectionStart,editor.selectionEnd];
    docked=value;grid.classList.toggle('chat-docked',value);panel.classList.toggle('chat-docked',value);
    (value?$('side-composer'):$('composer-home')).append(composer);$('composer-home').hidden=value;
    $('undock-conversation').hidden=!value;onLayout();fitPanel();
    const after=composer.getBoundingClientRect();
    if(animate&&!matchMedia('(prefers-reduced-motion: reduce)').matches&&before.width&&after.width){
      motion=composer.animate([{transformOrigin:'top left',transform:`translate(${before.x-after.x}px,${before.y-after.y}px) scale(${before.width/after.width},${before.height/after.height})`,opacity:.7},{transformOrigin:'top left',transform:'none',opacity:1}],{duration:340,easing:'cubic-bezier(.2,.8,.2,1)'});
    }
    if(focused&&!editor.disabled){editor.focus({preventScroll:true});editor.setSelectionRange(...selection);}
    if(value&&animate&&matchMedia('(max-width: 900px)').matches)panel.scrollIntoView({block:'start',behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'});
  }
  function show(next,{animate=true}={}){
    mode=next;
    $('conversation-panel').hidden=mode!=='conversation';$('request-history-panel').hidden=mode!=='history';
    for(const name of ['conversation','history']){const button=$('side-'+name+'-tab');button.setAttribute('aria-selected',String(mode===name));button.tabIndex=mode===name?0:-1;}
    if(mode==='conversation'){move(true,animate);log.scrollTop=log.scrollHeight;}
  }
  function bubble(message){
    const item=make('article',undefined,'conversation-message '+(message.role==='user'?'user':'assistant'));
    item.append(make('small',message.role==='user'?'나':message.kind==='operation'?'변경 기록':'AI','conversation-role'));
    item.append(make('div',message.text||'','conversation-text'));
    if(message.role!=='user'){
      const request=(detail?.requests||[]).find(r=>r.id===message.requestId),status=message.executionStatus||request?.status;
      if(message.sql||status==='error'){
        const labels={preview:'변경 미리보기 · 아직 적용한 기록이 아닙니다',error:'요청 실패',applied:'변경 적용 완료',pending:'실행 상태 확인 중'};
        let label=labels[status]||'';
        if(status==='success'&&message.kind==='select')label='조회 완료'+(message.rowCount!==undefined?' · '+message.rowCount+'행':'');
        if(label)item.append(make('small',label,'conversation-outcome'+(status==='error'?' error':'')));
      }
      if(message.executionError)item.append(make('p',message.executionError,'error'));
      const tab=tabs.find(t=>message.requestId&&t.requestId===message.requestId&&t.response?.result);
      if(tab){const link=make('button','결과 보기 ↗','quiet conversation-result-link');link.disabled=blocked;link.onclick=()=>{if(!blocked)onResult(tab.id);};item.append(link);}
      else if(message.kind==='select'&&(status==='success'))item.append(make('small','결과 탭이 현재 열려 있지 않습니다.','conversation-result-unavailable'));
    }
    return item;
  }
  function render(){
    const bottom=log.scrollHeight-log.clientHeight-log.scrollTop<70,old=log.scrollTop;
    const messages=detail?.messages||[];log.replaceChildren();
    if(!messages.length&&!pending&&!failure){const empty=make('div',undefined,'conversation-empty');empty.append(make('span','◇'),make('strong','데이터를 보며 대화하세요'),make('p','질문으로 조건을 정하고, 준비되면 조회하거나 변경을 미리볼 수 있습니다.'));log.append(empty);}
    for(const message of messages)log.append(bubble(message));
    if(pending){log.append(bubble({role:'user',text:pending}));log.append(make('div','답변을 준비하고 있습니다…','conversation-pending'));}
    if(failure&&!messages.some(m=>m.executionStatus==='error'&&m.requestId&&!failure.baseline.has(m.requestId)&&messages.some(u=>u.role==='user'&&u.requestId===m.requestId&&u.text===failure.input))){
      log.append(bubble({role:'user',text:failure.input}));log.append(bubble({role:'assistant',text:failure.error,executionStatus:'error'}));
    }
    const name=detail?.connection?.name||'DB를 선택하세요';
    $('conversation-context').textContent=name+(current?.sql&&current.connectionRevision!==detail?.connection.revision?' · 이전 연결 설정의 결과 · 다시 조회하세요':'')+(current?.sql?' · '+(current.table?current.table.schema+'.'+current.table.name:current.title):'');
    $('conversation-context').title='현재 참조 화면 · 테이블 구조와 조회 SQL만 사용하며 결과 행은 자동 전송하지 않습니다.';
    if(bottom||pending)log.scrollTop=log.scrollHeight;else log.scrollTop=old;
  }
  $('side-conversation-tab').onclick=()=>show('conversation');$('side-history-tab').onclick=()=>show('history');
  for(const name of ['conversation','history'])$('side-'+name+'-tab').onkeydown=event=>{
    if(['ArrowLeft','ArrowRight','Home','End'].includes(event.key)){event.preventDefault();const next=event.key==='Home'?'conversation':event.key==='End'?'history':name==='conversation'?'history':'conversation';show(next);$('side-'+next+'-tab').focus();}
  };
  $('undock-conversation').onclick=()=>{if(blocked)return;move(false);show('history');$('request-input').focus({preventScroll:true});};
  $('new-conversation').onclick=()=>{if(!blocked)onNew();};
  return {
    show,
    get docked(){return docked;},
    update(value,resultTabs,active){
      const next=value?.connection.id+':'+value?.connection.revision;
      if(next!==key){key=next;pending=null;failure=null;move(false,false);show('history',{animate:false});}
      detail=value;tabs=resultTabs;current=active;render();
    },
    begin(input){requestBaseline=new Set((detail?.messages||[]).map(m=>m.requestId).filter(Boolean));pending=input;failure=null;if(docked)show('conversation');render();},
    end(){pending=null;},
    fail(input,error){pending=null;failure={input,error,baseline:new Set(requestBaseline)};show('conversation');render();},
    reset(){pending=null;failure=null;move(false);show('history');render();},
    setBlocked(value){blocked=value;$('new-conversation').disabled=value;$('undock-conversation').disabled=value;for(const b of log.querySelectorAll('button'))b.disabled=value;}
  };
}};
