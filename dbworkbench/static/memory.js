/* Approval cards update independently of the conversation and its editor focus. */
window.MemoryPanel={attach({api,onNotice,isBlocked,onSnapshot,onClarify,thread,threadOpened}){
  const threads=new Map();
  let schema=[],connection=null,snapshot={candidates:[],memories:[]},epoch=0,timer=null,documentSequence=0,statusSequence=0;
  const make=(tag,text,cls)=>{const el=document.createElement(tag);if(text!==undefined)el.textContent=text;if(cls)el.className=cls;return el;};
  const list=document.getElementById('memory-list'),pending=document.getElementById('memory-candidates');
  const dialog=make('dialog');dialog.addEventListener('close',()=>documentSequence++);dialog.setAttribute('aria-label','기억 내용 검토');document.body.append(dialog);
  const labels={queued:'기억 후보 · 판정 대기',evaluating:'기억 후보 · 판정 중',proposed:'기억 후보 · 저장할까요?',manual_review:'기억 후보 · 검토한 내용을 저장할까요?',awaiting_manual_review:'기억 후보 · 직접 검토 가능',failed:'기억 후보 · 판정하지 못함',uncertain:'기억 후보 · 추가 확인 필요',temporary:'일시적인 내용',duplicate:'이미 기억한 내용',accepted:'기억함',dismissed:'이번만 사용',stale:'DB 정보 변경 · 다시 확인 필요'};
  const categories={missed:'기억할 내용을 놓침',unnecessary:'불필요한 기억 제안',wrong_target:'잘못된 기억 수정 대상',not_used:'저장한 기억이 반영되지 않음',wrong_query:'기억을 사용한 쿼리가 잘못됨'};
  const statuses={open:'접수',reviewing:'검토 중',resolved:'해결',deferred:'보류'};
  const causes={unknown:'아직 판단하지 않음',knowledge:'지식 부족·잘못된 문서',retrieval:'문서 검색·전달 문제',planning:'쿼리 계획·조건 오류',execution:'실행·출력 오류'};
  const payload=c=>({candidateId:c.id,candidateRevision:c.revision,connectionRevision:connection.revision,targetId:c.targetId??null,targetVersion:c.targetVersion??null});
  function button(text,fn){const b=make('button',text,'quiet');b.type='button';b.onclick=async()=>{if(isBlocked())return;b.disabled=true;try{await fn();}catch(e){onNotice(e.message,true);}finally{b.disabled=false;}};return b;}
  function feedbackIcon(label,fn){
    const b=button('',fn);b.classList.add('feedback-icon');b.setAttribute('aria-label',label);b.title=label;
    const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('aria-hidden','true');
    const path=document.createElementNS('http://www.w3.org/2000/svg','path');path.setAttribute('d','M5 4h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9l-6 4V6a2 2 0 0 1 2-2Zm3 4h8M8 12h5');svg.append(path);b.append(svg);return b;
  }
  async function action(name,data){const cid=connection.id,version=epoch;const result=await api('/connections/'+encodeURIComponent(cid)+'/memory-'+name,data);if(version!==epoch||connection?.id!==cid)return null;await refresh();if(version!==epoch||connection?.id!==cid)return null;return result;}
  function feedbackForm(source,report=null){
    const version=epoch,revision=connection.revision;documentSequence++;
    dialog.replaceChildren(make('h2',report?'피드백 처리 기록':'개선 피드백'));
    const select=make('select');select.setAttribute('aria-label',report?'피드백 처리 상태':'피드백 유형');
    for(const [value,label] of Object.entries(report?statuses:categories)){const option=make('option',label);option.value=value;option.selected=value===(report?.status||'missed');select.append(option);}
    const text=make('textarea');text.rows=5;text.maxLength=2000;text.setAttribute('aria-label',report?'처리 내용':'기대했던 동작');
    const cause=make('select');cause.setAttribute('aria-label','개선 원인');
    if(report){
      for(const [value,label] of Object.entries(causes)){const option=make('option',label);option.value=value;option.selected=value===(report.history.at(-1)?.cause||'unknown');cause.append(option);}
      dialog.append(make('p',categories[report.category]+' · '+report.expected));for(const entry of report.history)dialog.append(make('small',entry.at+' · '+statuses[entry.status]+' · '+causes[entry.cause||'unknown']+' · '+entry.note));
      const trace=window.RequestDiagnostics.render(report.diagnostics);if(trace)dialog.append(trace);
      dialog.append(cause);
    }
    else{if(source.body)dialog.append(make('pre',source.body,'memory-body'));dialog.append(make('p','기대했던 관계·조건이나 실제로 잘못된 점을 적어 주세요. 조회 결과 행과 대화 원문은 자동으로 복사하지 않습니다.'));}
    const error=make('p',undefined,'error');error.setAttribute('role','alert');
    dialog.append(select,text,error,make('small','피드백은 로컬 개선 기록입니다. 기억이나 판정 기준을 자동으로 바꾸지 않습니다.'));
    dialog.append(button(report?'처리 기록 저장':'피드백 저장',async()=>{
      if(version!==epoch)return;
      if(!text.value.trim()){error.textContent='내용을 입력해 주세요.';return;}
      try{
        const data=report?{feedbackId:report.id,feedbackRevision:report.revision,status:select.value,note:text.value,cause:cause.value}:{requestId:source.requestId,candidateId:source.id,candidateRevision:source.revision,memoryId:source.memoryId,version:source.version,category:select.value,expected:text.value};
        await action(report?'feedback-update':'feedback',{...data,connectionRevision:revision});
        if(version===epoch){dialog.close();onNotice('피드백을 기록했습니다.');}
      }catch(e){error.textContent=e.message;}
    }),button('닫기',()=>dialog.close()));if(!dialog.open)dialog.showModal();
  }
  function renderFeedback(){
    const root=document.getElementById('memory-feedback-list');if(!root)return;root.replaceChildren();
    const reports=snapshot.feedback||[];
    if(!reports.length){root.append(make('p','아직 기록한 피드백이 없습니다.','muted'));return;}
    for(const report of [...reports].reverse()){
      const entry=make('article',undefined,'memory-card');
      entry.append(make('small',statuses[report.status]+' · '+report.at),make('h3',categories[report.category]),make('p',report.expected,'memory-body'));
      if(report.title)entry.append(make('small','관련 기억: '+report.title+(report.version?' · v'+report.version:'')));
      if(report.primaryDecision)entry.append(make('small','최초 판정: '+report.primaryDecision.choice+' · '+report.primaryDecision.model+' · 재검토 '+(report.reviewStatus==='completed'?'완료':'실패')));
      if(report.decision)entry.append(make('small','판정: '+report.decision.choice+' · '+report.decision.model+' · '+report.decision.policyVersion));
      entry.append(button('처리 상태 기록',()=>feedbackForm({},report)));root.append(entry);
    }
  }
  async function editor(c){
    const version=epoch;dialog.replaceChildren();dialog.append(make('h2','기억 내용 수정'));
    const title=make('input');title.value=c.title;title.maxLength=200;title.setAttribute('aria-label','기억 제목');
    const body=make('textarea');body.value=c.body;body.maxLength=4000;body.rows=8;body.setAttribute('aria-label','기억 내용');
    const tables=make('fieldset');tables.append(make('legend','관련 테이블'));
    for(const table of schema){
      const group=make('div'),label=make('label'),check=make('input'),prior=c.tables.find(t=>t.schema===table.schema&&t.name===table.name);
      check.type='checkbox';check.className='memory-table';check.checked=Boolean(prior);check.value=table.schema+'\u001f'+table.name;label.append(check,document.createTextNode(table.schema+'.'+table.name));group.append(label);
      const columns=make('select');columns.multiple=true;columns.setAttribute('aria-label',table.schema+'.'+table.name+' 관련 컬럼');
      for(const column of table.columns||[]){const option=make('option',column.name);option.value=column.name;option.selected=prior?.columns.includes(column.name)||false;columns.append(option);}group.append(columns);tables.append(group);
    }
    dialog.append(title,body,tables,make('p','수정 후 내용을 다시 확인하고 기억하기를 눌러야 저장됩니다.'));
    dialog.append(button('수정 내용 검토',async()=>{if(version!==epoch)return;await action('edit',{...payload(c),title:title.value,body:body.value,tables:Array.from(tables.querySelectorAll('.memory-table:checked'),el=>{const [schema,name]=el.value.split('\u001f');return {schema,name,columns:Array.from(el.closest('div').querySelector('select').selectedOptions,o=>o.value)};})});dialog.close();}),button('닫기',()=>dialog.close()));dialog.showModal();
  }
  async function documentView(memory){
    const version=epoch,cid=connection.id,sequence=++documentSequence;
    const doc=await api('/connections/'+encodeURIComponent(cid)+'/memory-document',{memoryId:memory.memoryId,version:memory.version});
    if(version!==epoch||sequence!==documentSequence)return;
    dialog.replaceChildren(make('h2',doc.title),make('small','출처: '+doc.evidence.map(e=>e.quote).join(' / ')));
    const select=make('select');select.setAttribute('aria-label','기억 버전');
    for(const v of memory.versions){const option=make('option','버전 '+v);option.value=v;option.selected=v===memory.version;select.append(option);}
    const preview=make('pre',doc.body,'memory-body');
    let previewVersion=memory.version,previewSequence=0,displayed=doc;
    const feedbackButton=feedbackIcon('이 기억 피드백',()=>{if(previewVersion!==Number(select.value))return;feedbackForm({...memory,version:previewVersion,body:displayed.body});});
    const restore=button('선택 버전으로 되돌리기',async()=>{
      const selected=Number(select.value);
      if(version!==epoch||sequence!==documentSequence||previewVersion!==selected||(!memory.disabled&&selected===memory.version))return;
      await action('revert',{memoryId:memory.memoryId,expectedVersion:memory.version,restoreVersion:selected,connectionRevision:connection.revision});dialog.close();
    });
    select.onchange=async()=>{
      const selected=Number(select.value),request=++previewSequence;previewVersion=null;restore.disabled=true;feedbackButton.disabled=true;preview.textContent='선택한 버전을 불러오는 중…';
      try{const value=await api('/connections/'+encodeURIComponent(cid)+'/memory-document',{memoryId:memory.memoryId,version:selected});
        if(version!==epoch||sequence!==documentSequence||request!==previewSequence)return;
        preview.textContent=value.body;displayed=value;previewVersion=selected;restore.disabled=false;feedbackButton.disabled=false;
      }catch(e){if(request===previewSequence)onNotice(e.message,true);}
    };
    dialog.append(select,preview,restore,button('이 기억 사용 중지',async()=>{if(version!==epoch)return;await action('deactivate',{memoryId:memory.memoryId,expectedVersion:memory.version,connectionRevision:connection.revision});dialog.close();}),feedbackButton,button('닫기',()=>dialog.close()));dialog.showModal();
  }
  // Summary, state and next action first; evidence and scores are folded away.
  function card(c,inline=false){
    const root=make('article',undefined,'memory-card');root.dataset.candidateId=c.id;root.dataset.state=c.state;
    root.append(make('small',labels[c.state]||c.state,'memory-state'),make('h3',c.title),make('p',c.body,'memory-body'));
    if(c.state==='uncertain'&&c.clarification)root.append(make('p','확인 질문 · '+c.clarification,'memory-question'));
    const actions=make('div',undefined,'memory-actions');
    if(c.state==='uncertain'&&c.clarification&&(inline?thread:onClarify))actions.append(button(inline&&threads.has(c.id)?'대화 접기':'질문에 답하기',async()=>{
      if(inline&&threads.has(c.id)){threads.delete(c.id);render();return;}
      const result=await action('question',payload(c));if(!result)return;
      if(inline){threads.set(c.id,result.requestId);if(threadOpened)await threadOpened();render();root.ownerDocument.querySelector('.memory-card[data-candidate-id="'+CSS.escape(c.id)+'"] .knowledge-thread textarea')?.focus();}
      else await onClarify(result.requestId);}));
    if(['proposed','manual_review'].includes(c.state))actions.append(button(c.targetId?'기억 업데이트':'기억하기',()=>action('accept',payload(c))),button('기억 수정하기',()=>editor(c)));
    if(['awaiting_manual_review','failed','uncertain','temporary'].includes(c.state))actions.append(button('직접 검토',()=>action('review',payload(c))),button('Jev로 판정',()=>action('retry',payload(c))));
    if(!['accepted','dismissed','stale'].includes(c.state))actions.append(button('이번만 사용',()=>action('dismiss',payload(c))));
    actions.append(feedbackIcon('기억 제안 피드백',()=>feedbackForm(c)));root.append(actions);
    if(inline&&threads.has(c.id))root.append(thread(threads.get(c.id)));
    const details=make('details',undefined,'memory-details');details.append(make('summary','근거·상세'));
    details.append(make('small',c.tables.map(t=>t.schema+'.'+t.name).join(', ')),make('blockquote',c.evidence.map(e=>e.quote).join('\n')));
    if(c.reviewStatus)details.append(make('small',c.reviewStatus==='completed'?'대화 모델 재검토 완료':'재검토하지 못했습니다 · 직접 검토 가능'));
    if(c.primaryDecision){const scores=make('details');scores.append(make('summary','판정 점수 확인'),make('pre',JSON.stringify({first:c.primaryDecision,final:c.decision},null,2),'memory-body'));details.append(scores);}
    if(c.targetId){
      const prior=make('details'),summary=make('summary','기존 기억 버전 '+c.targetVersion+'과 비교');prior.append(summary);details.append(prior);
      prior.ontoggle=async()=>{if(!prior.open||prior.childElementCount>1)return;try{const doc=await api('/connections/'+encodeURIComponent(connection.id)+'/memory-document',{memoryId:c.targetId,version:c.targetVersion});if(prior.isConnected)prior.append(make('pre',doc.body,'memory-body'));}catch(e){onNotice(e.message,true);}};
    }
    root.append(details);return root;
  }
  function renderRequest(id,container){container.replaceChildren(...snapshot.candidates.filter(c=>c.requestId===id&&!['dismissed','duplicate'].includes(c.state)).map(c=>card(c)),feedbackIcon('답변·기억 개선 피드백',()=>feedbackForm({requestId:id})));}
  function render(){
    renderFeedback();
    pending.replaceChildren(...snapshot.candidates.filter(c=>!['accepted','dismissed','duplicate'].includes(c.state)).map(c=>card(c,true)));
    list.replaceChildren();
    for(const memory of snapshot.memories)list.append(button(memory.title+' · v'+memory.version+(memory.disabled?' · 사용 중지':memory.needsReview?' · 재검토 필요':''),()=>documentView(memory)));
    if(!snapshot.memories.length)list.append(make('p','아직 승인한 DB 기억이 없습니다.','muted'));
    document.querySelectorAll('[data-memory-request]').forEach(el=>renderRequest(el.dataset.memoryRequest,el));
    clearTimeout(timer);
    if(!document.hidden&&snapshot.candidates.some(c=>['queued','evaluating'].includes(c.state)))timer=setTimeout(refresh,1500);
  }
  async function refresh(){if(!connection)return;const cid=connection.id,version=epoch,request=++statusSequence;try{const next=await api('/connections/'+encodeURIComponent(cid)+'/memory-status',{});if(version!==epoch||connection?.id!==cid||request!==statusSequence)return;snapshot=next;onSnapshot?.(cid,next);render();}catch(e){if(version===epoch)onNotice('기억 상태를 가져오지 못했습니다: '+e.message,true);}}
  function clear(){epoch++;connection=null;threads.clear();snapshot={candidates:[],memories:[]};clearTimeout(timer);dialog.close();render();}
  document.addEventListener('visibilitychange',()=>{clearTimeout(timer);if(!document.hidden)refresh();});
  return {refresh,clear,renderRequest,update(next,data,tables=[]){schema=tables;if(!next){clear();return;}if(connection?.id!==next.id||connection?.revision!==next.revision){epoch++;dialog.close();threads.clear();}connection=next;snapshot=data||{candidates:[],memories:[]};render();}};
}};
