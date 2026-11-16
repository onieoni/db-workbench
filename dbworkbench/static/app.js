'use strict';
const $ = id => document.getElementById(id);
const state = {connections:[],providers:{},defaultSource:'',active:null,detail:null,preview:null,busy:false,loadingConnection:false,selectedTable:null,generatedSql:'',resultTabs:[],activeResultId:null,resultCounter:0,cellEdit:null,previewCell:null};
const expandedBranches=new Map();
const collapsedGroups=new Set();
const explorerCache=new Map(),explorerLoads=new Map(),explorerErrors=new Map();
const completion=EditorCompletion.attach($('request-input'),$('sql-completion'),$('sql-suggestions'));
const highlight=EditorHighlight.attach($('request-input'),$('editor-highlight'),()=>state.detail?.connection?.engine||'mariadb');
let completionSchema=null,completionConnection=null,completionDialect=null;
const memoryPanel=MemoryPanel.attach({api,onNotice:notice,thread:requestId=>knowledgeThread(requestId),threadOpened:()=>refreshDetail(),onClarify:async requestId=>{const cid=state.active,version=selectionVersion,revision=state.detail?.connection.revision;await refreshDetail();if(cid!==state.active||version!==selectionVersion||revision!==state.detail?.connection.revision)return;switchToQuery();conversation.follow({contextRequestId:requestId,viewContext:null});notice('오른쪽 대화에서 확인 질문에 답해주세요. 답변으로 정리된 기억은 다시 승인한 뒤 사용합니다.');document.querySelectorAll('[data-memory-request]').forEach(el=>memoryPanel.renderRequest(el.dataset.memoryRequest,el));},isBlocked:()=>state.busy||state.loadingConnection,onSnapshot:(cid,snapshot)=>{if(state.detail?.connection.id===cid)state.detail.memory=snapshot;}});
// Collapsible side areas: the explorer folds to a thin rail on the left; conversation/history open from a rail on the
// right and stay closed until wanted (an AI follow-up question opens them). Both states are saved in app preferences.
const panels=(()=>{
  let side=null,last='history';const grid=()=>$('query-work-grid');
  const save=value=>api('/preferences',value).catch(err=>notice('화면 설정을 저장하지 못했습니다: '+err.message,true));
  function setSide(mode,persist=true){
    side=mode;if(mode)last=mode;grid().classList.toggle('side-closed',!mode);$('rail-toggle').setAttribute('aria-pressed',String(Boolean(mode)));
    for(const name of ['conversation','history']){const b=$('rail-'+name);b.setAttribute('aria-pressed',String(mode===name));b.classList.toggle('active',mode===name);}
    if(persist)save({sidePanel:mode});fitResults();
  }
  function setExplorer(collapsed,persist=true){
    document.querySelector('.shell').classList.toggle('explorer-collapsed',collapsed);
    $('explorer-expand').hidden=!collapsed;$('explorer-collapse').setAttribute('aria-expanded',String(!collapsed));$('explorer-expand').setAttribute('aria-expanded',String(!collapsed));
    if(persist)save({explorerCollapsed:collapsed});fitResults();
  }
  return {setSide,setExplorer,side:()=>side,last:()=>last,
    restore(prefs){setExplorer(prefs?.explorerCollapsed===true,false);setSide(prefs?.sidePanel||null,false);}};
})();
const sheets=Worksheets.attach({input:$('request-input'),strip:$('worksheet-tabs'),notice:(m,e)=>notice(m,e),engine:()=>state.detail?.connection?.engine||'mariadb',save:(cid,body)=>api('/connections/'+encodeURIComponent(cid)+'/worksheets',body)});
const conversation=ConversationPanel.attach({
  onLayout:()=>{},
  onShow:mode=>{if(panels.side()!==mode)panels.setSide(mode);},
  onResult:id=>{if(state.busy||state.loadingConnection)return;const _rt=state.resultTabs.find(t=>t.id===id);if(_rt&&_rt.connectionId!==state.active)return;state.activeResultId=id;renderResultTabs();},
  onNew:()=>startFreshQuestion()
});
const documentsPanel=DocumentsPanel.attach({api,onNotice:notice,isBlocked:()=>state.busy||state.loadingConnection});
function syncConversation(){documentsPanel.update(state.detail);memoryPanel.update(state.detail?.connection,state.detail?.memory,state.detail?.schema?.tables);conversation.update(state.detail,state.resultTabs,activeResult());document.querySelectorAll("[data-memory-request]").forEach(el=>memoryPanel.renderRequest(el.dataset.memoryRequest,el));}
function currentView(){const tab=activeResult(),c=state.detail?.connection;if(!tab?.response?.result||!tab.sql||tab.response.export||tab.response.explain||!c)return null;if(tab.connectionId!==c.id||tab.connectionRevision!==c.revision)return null;return {connectionId:tab.connectionId,revision:tab.connectionRevision,sql:tab.response.result.viewSql||tab.sql};}
let mainFresh=false,mainResultKey=null;
function renderMainContext(){
  const tab=activeResult(),view=currentView(),localExport=validExportTab(tab),key=view||localExport?tab.id+':'+tab.connectionRevision:null;
  if(key!==mainResultKey){mainResultKey=key;mainFresh=false;}
  const useView=Boolean((view||localExport)&&!mainFresh);
  $('main-context-label').textContent=useView?'현재 결과 기준 · '+tab.title:'새 질문 · 이전 대화와 결과 조건 없음';
  $('main-context-label').title=localExport&&useView?'현재 INSERT 결과의 텍스트 표시만 로컬에서 처리할 수 있습니다.':useView?'현재 결과의 조회 SQL만 참조합니다. 결과 행과 이전 대화는 자동으로 보내지 않습니다.':'선택한 DB의 스키마와 승인 지식은 계속 활용합니다.';
  $('main-new-question').hidden=!useView;$('main-use-result').hidden=!(view||localExport)||useView;
  // A browsed table's SELECT is offered as ghost text: typing covers it, Tab or → makes it real text.
  const ghost=tab?.table&&tab.connectionId===state.active?tab.response?.sql||'':'';$('request-input').dataset.ghost=ghost;$('request-input').classList.toggle('ghost-sql',Boolean(ghost));
  $('request-input').placeholder=ghost?ghost+'   (Tab 또는 → 로 입력)':state.noModel?'SQL을 입력하세요 · AI 모델이 연결되지 않아 자연어 요청은 처리할 수 없습니다':useView?'현재 결과에 대해 질문하거나 SQL을 입력하세요':'새 질문이나 SQL을 입력하세요';
}
function startFreshQuestion(){
  if(state.busy||state.loadingConnection)return;
  mainFresh=true;conversation.reset();renderMainContext();$('request-input').focus();
}
$('main-new-question').onclick=startFreshQuestion;
$('main-use-result').onclick=()=>{if(state.busy||state.loadingConnection)return;mainFresh=false;renderMainContext();$('request-input').focus();};
// Sticky only pins when content is taller than the screen, so the query column is stretched to the viewport and the composer sits at its bottom.
// Default result height ends just above the composer so its resize grip stays reachable; a user drag sets an inline height and wins.
// One-screen layout (desktop): CSS flex sizes the grid, so clear the measured heights used by the scrolling layout.
const oneScreen=matchMedia('(min-width: 901px) and (min-height: 560px)');oneScreen.addEventListener('change',()=>fitResults());
function fitResults(){const column=document.querySelector('.query-column'),results=$('results'),composer=$('composer-home');if(!column.offsetParent)return;
  if(oneScreen.matches){column.style.minHeight='';results.style.removeProperty('--results-fit');return;}
  const minHeight=Math.max(0,Math.floor(window.innerHeight-(column.getBoundingClientRect().top+window.scrollY)))+'px';if(column.style.minHeight!==minHeight)column.style.minHeight=minHeight;
  if(results.style.height||!results.offsetParent)return;const fit=Math.max(160,Math.floor(window.innerHeight-composer.offsetHeight-(results.getBoundingClientRect().top+window.scrollY)-12))+'px';if(results.style.getPropertyValue('--results-fit')!==fit)results.style.setProperty('--results-fit',fit);}
new ResizeObserver(()=>fitResults()).observe(document.querySelector('main'));window.addEventListener('resize',fitResults);

function syncCompletion(){
  const c=state.detail?.connection,schema=state.detail?.schema,dialect=state.detail?.dialect;
  if(c===completionConnection&&schema===completionSchema&&dialect===completionDialect)return;
  completionConnection=c;completionSchema=schema;completionDialect=dialect;
  const tables=(schema?.tables||[]).filter(t=>c?.allowedSchemas?.includes(t.schema));
  const completionIndex=SqlCompletion.buildIndex({connection:c||{},schema:schema||{},dialectProfile:state.detail?.dialect});completion.setIndex(completionIndex);highlight.setKeywords(completionIndex.keywords);
  $('completion-status').textContent=(state.detail?.dialect?.blockingReason?'자동완성 중지 · SQL 모드 호환 확인 필요 · ':(c?.engine==='postgres'?'PostgreSQL':'MariaDB')+' 문법 · '+(state.detail?.dialect?.runtimeStatus==='collected'?'설정 확인됨':'설정 미확인')+' · ')+tables.length+'개 테이블 · Ctrl + Space로 추천'+(!schema?.collectedAt&&hasScopes()?' · 탐색기에서 테이블을 갱신하세요.':'');
}
// History, generated SQL and templates go into the editor as a new block at the end of the tab; nothing runs.
function loadEditor(text){
  if(state.busy||state.loadingConnection)return;
  completion.close();state.preview=null;$('input-choice').hidden=true;
  state.selectedTable=null;renderSchema();switchToQuery();applyPermissions();sheets.insertBlock(text);
}
const hasScopes=()=>Boolean(state.detail?.connection?.allowedSchemas?.length);
const envNames = {development:'개발',staging:'스테이징',production:'운영'};
function node(tag,text,className){const e=document.createElement(tag);if(text!==undefined)e.textContent=String(text);if(className)e.className=className;return e;}
function empty(el,text){el.replaceChildren(node('div',text,'empty'));}
// Floating status: plain notices fade after a few seconds, errors stay until clicked.
let noticeTimer=null;
function notice(text,error=false){const n=$('notice');clearTimeout(noticeTimer);n.textContent=text;n.className=error?'error':'';n.hidden=!text;if(text&&!error)noticeTimer=setTimeout(()=>n.classList.add('faded'),6000);}
async function api(path,body,method){const opts={headers:{'X-DB-Workbench':'1'}};if(body!==undefined){opts.method=method||'POST';opts.headers['Content-Type']='application/json';opts.body=JSON.stringify(body);}else if(method)opts.method=method;const response=await fetch('/api'+path,opts);let value;try{value=await response.json();}catch{throw new Error('서버 응답을 읽지 못했습니다. 앱 실행 상태를 확인하세요.');}if(!response.ok){const error=new Error(value.error||'요청을 처리하지 못했습니다.');error.inputType=value.inputType;throw error;}return value;}
const route = suffix => '/connections/'+encodeURIComponent(state.active)+(suffix||'');
async function busy(button,message,action){if(state.busy||state.loadingConnection)return;state.busy=true;applyPermissions();const old=button.textContent,iconButton=['run-request','refresh-table','open-sql-file'].includes(button.id);button.disabled=true;if(!iconButton)button.textContent='처리 중…';notice(message);try{await action();}catch(err){notice(err.message,true);}finally{state.busy=false;button.disabled=false;if(!iconButton)button.textContent=old;applyPermissions();}}
function applyPermissions(){$('results').gridUpdate?.();const c=state.detail?.connection,blocked=state.busy||state.loadingConnection;conversation.setBlocked(blocked);$('main-new-question').disabled=blocked;$('main-use-result').disabled=blocked;for(const button of document.querySelectorAll('#analysis-interviews button,#analysis-guidance button'))button.disabled=blocked;if(blocked)completion.close();$('workspace').inert=state.loadingConnection;$('connection-form').inert=blocked;for(const button of document.querySelectorAll('[data-close="preview-dialog"]'))button.disabled=blocked;$('result-tabs').inert=blocked;$('workspace').setAttribute('aria-busy',String(blocked));$('run-request').disabled=!c||blocked||!hasScopes();for(const id of ['result-filter-input','result-filter-apply','result-filter-clear'])$(id).disabled=blocked;$('explain-request').disabled=!c||blocked||!hasScopes();$('format-request').disabled=!c||blocked;$('save-sql').disabled=blocked;$('cancel-query').hidden=!state.busy||state.loadingConnection;$('run-request').setAttribute('aria-busy',String(state.busy));$('run-request').setAttribute('aria-label',state.busy?'요청 처리 중':'쿼리 실행');$('request-input').disabled=blocked;$('choose-sql').disabled=blocked;$('choose-natural').disabled=blocked;$('table-sidebar').inert=blocked;$('request-history').inert=blocked;$('provider').disabled=blocked;$('start-analysis').disabled=!hasScopes()||blocked||state.detail?.analysis?.job?.state==='running';$('confirm-write').disabled=!state.preview||blocked;$('add-connection').disabled=blocked;$('welcome-add').disabled=blocked;$('scope-form').inert=blocked;$('refresh-schema').disabled=blocked||!hasScopes();applyNoModel();}
// Connections are chosen and managed in the explorer tree (connect/disconnect, refresh, settings, duplicate).
function renderConnections(){
  $('welcome-first').hidden=Boolean(state.connections.length);$('welcome-pick').hidden=!state.connections.length;
  $('table-sidebar').hidden=!state.connections.length;$('explorer-empty').hidden=Boolean(state.connections.length);
  for(const [id,cached] of explorerCache){if(!state.connections.some(c=>c.id===id&&c.revision===cached.connection.revision)){explorerCache.delete(id);explorerLoads.delete(id);explorerErrors.delete(id);}}
  renderSchema();
}
// Back to "no DB selected": the workspace closes, result tabs and saved passwords stay. Selecting again reopens it.
function disconnectConnection(){
  if(state.busy||state.loadingConnection||!state.active)return;
  for(const tab of state.resultTabs)if(tab.connectionId===state.active&&!discardGridPrompt(tab))return;
  selectionVersion++;const name=state.detail?.connection?.name||'';
  sheets.detach();state.active=null;state.detail=null;state.preview=null;state.selectedTable=null;
  $('workspace').hidden=true;$('welcome').hidden=false;$('connection-title').textContent='데이터와 대화를 시작하세요';$('connection-meta').textContent='회사와 프로젝트별로 연결을 관리합니다.';
  renderConnections();applyPermissions();notice(name+' 연결을 해제했습니다. 저장한 비밀번호와 열린 결과 탭은 유지됩니다.');
}
async function connectionAction(c,action){
  if(state.busy||state.loadingConnection)return;
  if(action==='connect'){expandedBranches.set(c.id+':connection-root',true);return selectConnection(c.id);}
  if(action==='disconnect')return disconnectConnection();
  if(action==='refresh'){if(c.id===state.active)return $('refresh-schema').click();explorerCache.delete(c.id);explorerLoads.delete(c.id);return loadExplorer(c.id);}
  if(action==='settings'){if(c.id!==state.active){await selectConnection(c.id);if(state.active!==c.id)return;}return openConnection(true);}
  if(action==='duplicate')return openConnection(false,c);
}
async function loadState(){const data=await api('/state');Object.assign(state,data);renderConnections();renderProviders();}
// Model choices come from the server catalog; with none available the app runs in "SQL only" mode.
const NO_MODEL_HINT='AI 모델이 연결되지 않았습니다. SQL은 그대로 실행되고, 자연어 요청·자동 분석·대화는 Codex CLI 또는 Claude Code CLI를 설치하고 로그인한 뒤 사용할 수 있습니다.';
function renderProviders(){
  const select=$('provider'),catalog=state.providerCatalog||[],previous=select.value;state.noModel=!catalog.some(p=>p.available);
  const none=node('option','모델 없음 · SQL만');none.value='';
  select.replaceChildren(...(state.noModel?[none]:[]),...catalog.map(p=>{const o=node('option',p.label+(p.available?'':' · 미설치'));o.value=p.id;o.disabled=!p.available;return o;}));
  select.value=catalog.find(p=>p.id===(previous||state.preferences?.defaultProvider)&&p.available)?.id||catalog.find(p=>p.available)?.id||'';select.title=state.noModel?NO_MODEL_HINT:'';
  syncProviderPickers();applyNoModel();renderMainContext();
}
function applyNoModel(){
  const off=Boolean(state.noModel);$('compose-model-note').hidden=!off;$('compose-model-note').title=NO_MODEL_HINT;
  $('conversation-input').placeholder=off?'AI 모델이 연결되지 않아 대화를 사용할 수 없습니다':'현재 요청에 이어서 답변하세요';
  for(const id of ['start-analysis','run-conversation','review-analysis']){if(off)$(id).disabled=true;$(id).title=off?NO_MODEL_HINT:'';}
}
// Screens without a model picker use the 설정 default; it falls back to the composer's choice when unset or not installed.
function defaultProvider(){const id=state.preferences?.defaultProvider;return (state.providerCatalog||[]).some(p=>p.id===id&&p.available)?id:$('provider').value;}
// One provider setting shared by the bottom and side composers.
function syncProviderPickers(){const main=$('provider'),side=$('side-provider');side.replaceChildren(...[...main.options].map(o=>{const c=o.cloneNode(true);c.selected=o.value===main.value;return c;}));side.value=main.value;}
$('provider').addEventListener('change',syncProviderPickers);$('side-provider').onchange=()=>{$('provider').value=$('side-provider').value;syncProviderPickers();};
let selectionVersion=0;
async function selectConnection(id){
  const version=++selectionVersion;state.loadingConnection=true;state.preview=null;applyPermissions();
  try{
    notice('연결 정보를 불러오는 중…');const detail=await api('/connections/'+encodeURIComponent(id));
    if(version!==selectionVersion)return;
    state.active=id;state.detail=detail;sheets.load(id,detail.worksheets);renderConnections();renderDetail();notice('');
    if(hasScopes()&&!detail.schema?.collectedAt){
      notice('자동완성을 위해 테이블·컬럼 정보를 수집하는 중…');
      try{
        const schema=await api('/connections/'+encodeURIComponent(id)+'/schema',{});
        if(version!==selectionVersion)return;
        state.detail.schema=schema;renderSchema();
        await refreshDetail();if(version!==selectionVersion)return;notice('');
      }catch(error){if(version===selectionVersion)notice('테이블 정보를 수집하지 못했습니다. 탐색기에서 갱신할 수 있습니다: '+error.message,true);}
    }
  }catch(err){if(version===selectionVersion)notice(err.message,true);}
  finally{if(version===selectionVersion){state.loadingConnection=false;renderConnections();applyPermissions();}}
}
function renderDetail(){requestProgressGeneration++;clearTimeout(requestProgressPoll);clearInterval(requestProgressTimer);clearTimeout(requestProgressDismiss);requestProgressTimer=null;$('request-progress').hidden=true;const d=state.detail,c=d.connection;$('welcome').hidden=true;$('workspace').hidden=false;$('connection-title').textContent=c.name;$('connection-meta').replaceChildren(node('span',envNames[c.environment]||c.environment,'badge '+c.environment),document.createTextNode('  '+(c.engine==='postgres'?'PostgreSQL':'MariaDB')+'  ·  '+c.host+':'+c.port+' / '+(c.database||'기본 DB 미지정')));$('write-status').textContent=c.allowWrites?'변경 허용 · 적용 전 확인':'읽기 전용';state.selectedTable=null;const _dc=c.id,_dr=c.revision;for(const tab of state.resultTabs){if(tab.connectionId===_dc&&tab.connectionRevision!==_dr&&tab.response?.result?.edit){delete tab.response.result.edit;tab.editStale=true;}}state.activeResultId=[...state.resultTabs].reverse().find(t=>t.connectionId===_dc)?.id||null;resetOutput();renderResultTabs();$('table-sidebar').hidden=false;renderRequestHistory();renderAnalysis(true);renderSchema();renderSources();renderNotes();renderHistory();syncConversation();applyPermissions();}
function renderTable(target,data,tab=null){
  target.gridFinish?.();target.gridUpdate=null;target.gridFinish=null;
  if(tab&&data.rows?.length){ResultGrid.render(target,data,tab,{sort:sortable(tab)?column=>sortResult(tab,column):null,filterValue:sortable(tab)&&!data.explain?(column,value,exclude)=>filterByValue(tab,data,column,value,exclude):null,references:data.source?row=>referenceItems(tab,data,row):null,record:r=>showRecord(tab,r),canEdit:()=>tab.connectionId===state.active&&tab.connectionRevision===state.detail?.connection.revision&&state.detail?.connection.allowWrites&&!tab.editStale,blocked:()=>state.busy||state.loadingConnection,notice,preview:previewGrid});return;}
  target.replaceChildren();
  if(!data.columns?.length){empty(target,data.rowCount?'결과 '+data.rowCount+'행':'조회 결과가 없습니다.');return;}
  const table=node('table'),thead=node('thead'),head=node('tr');
  for(const col of data.columns)head.append(node('th',typeof col==='string'?col:col.name));
  thead.append(head);table.append(thead);const body=node('tbody');
  for(const [rowIndex,row] of (data.rows||[]).entries()){
    const tr=node('tr');
    for(let i=0;i<data.columns.length;i++){
      const name=typeof data.columns[i]==='string'?data.columns[i]:data.columns[i].name;
      const value=Array.isArray(row)?row[i]:row[name];
      const shown=typeof value==='number'&&data.edit?.values?.[rowIndex]?data.edit.values[rowIndex][i]:value;
      const td=node('td',shown===null?'NULL':typeof shown==='object'?JSON.stringify(shown):shown??'');td.title=td.textContent;
      tr.append(td);
    }
    body.append(tr);
  }
  table.append(body);target.append(table);
  if(!data.rows?.length)target.append(node('div','조건에 맞는 행이 없습니다.','empty'));
}
function showResult(result){
  const tab=activeResult();renderTable($('results'),result,tab);
  const offset=result.offset||0,count=result.rowCount??result.rows?.length??0;
  $('result-meta').textContent=offset||result.truncated?(count?(offset+1)+'–'+(offset+count):'0')+'행'+(result.truncated?' · 아래 다음 500행으로 이어서 조회':''):count+'행';
  $('result-edit-hint').hidden=false;
  $('result-edit-hint').textContent=result.explain?'DB 최적화기의 실행 계획 · 조회는 실행하지 않았습니다 · ANALYZE(실제 실행)는 사용하지 않습니다':result.edit?'더블클릭 / F2 셀에서 편집 · ⤢ 또는 ⌘/Ctrl+Shift+Enter 크게 편집 · 방향키 / Tab / Enter 이동 · Shift 범위 선택 · 복사·붙여넣기 · 우클릭으로 행 삭제·추가 · PK 수정 가능 · ⌘/Ctrl+S 또는 ⌘/Ctrl+Enter 셀 변경 즉시 저장 · 행 추가·삭제는 미리보기 후 적용':tab?.editStale?'변경 전 조회 결과입니다. 다시 조회하면 셀을 수정할 수 있습니다.':!state.detail.connection.allowWrites?'읽기 전용 · 연결 설정에서 데이터 변경을 허용할 수 있습니다.':'셀 수정은 기본키가 있는 단일 테이블 SELECT * 결과에서 지원합니다.';
}
function sortable(tab){return Boolean(tab.response&&!tab.response.export&&(tab.response.pageSql||tab.sql));}
// Header sort re-runs the tab's SQL with ORDER BY <result column position>; the third click restores the SQL's own order.
function sortResult(tab,column){
  const next=tab.sort?.column!==column?{column,desc:false}:tab.sort.desc?null:{column,desc:true};
  return requery(tab,{sort:next,filter:tab.filter},'정렬하여 다시 조회하는 중…');
}
// Sort and filter re-run the tab's SQL from the first page; the server validates both again.
function requery(tab,{sort,filter},message){
  if(state.busy||state.loadingConnection||!sortable(tab))return;
  if(tab.connectionId!==state.active||tab.connectionRevision!==state.detail?.connection.revision){notice('연결이 바뀌어 다시 조회할 수 없습니다. 다시 실행하세요.',true);return;}
  if(!discardGridPrompt(tab))return;
  // busy() rewrites its button's label, so give it a detached one; the grid stays intact.
  return busy(document.createElement('button'),message,async()=>{
    const page=await api(route('/query'),{sql:tab.response.pageSql||tab.sql,offset:0,...(sort?{sort}:{}),...(filter?{filter}:{})});
    if(!tab.response)return;if((filter||null)!==tab.filter)tab.totalRows=null;tab.sort=sort;tab.filter=filter||null;tab.filterDraft=null;tab.response.result=page;tab.grid=null;if(activeResult()===tab){renderActiveResult();$('results').scrollTop=0;}
    notice(filter?'필터를 적용했습니다: '+page.rowCount+(page.truncated?'행 이상':'행'):'');
  });
}
// FK navigation from a plain single-table result row (server-detected `source`): opens the referenced rows, or the
// rows referencing this one, as a normal validated SQL request in a new tab. Values are the row as read from the DB.
function referenceItems(tab,data,row){
  const tables=state.detail?.schema?.tables||[],table=tables.find(t=>t.schema===data.source.schema&&t.name===data.source.table);
  if(!table||tab.connectionId!==state.active)return [];
  const engine=state.detail.connection.engine,q=n=>SqlCompletion.quoteIdent(engine,n),names=data.columns.map(c=>typeof c==='string'?c:c.name),info=SqlCompletion.tableInfo(table,tables);
  const where=pairs=>{const parts=[];for(const [column,value] of pairs){const i=names.indexOf(value);if(i<0||row[i]===null||row[i]===undefined)return null;parts.push(q(column)+' = '+SqlCompletion.sqlString(engine,row[i]));}return parts.join(' AND ');};
  const open=(schema,name,cond)=>()=>openSqlTab('SELECT *\nFROM '+q(schema)+'.'+q(name)+'\nWHERE '+cond);
  const items=[];
  for(const fk of info.foreignKeys){const cond=where(fk.pairs.map(([local,remote])=>[remote,local]));if(cond)items.push(['참조 행 열기 → '+fk.target+' ('+fk.pairs.map(p=>p[0]).join(', ')+')',open(fk.schema,fk.table,cond)]);}
  for(const ref of info.referencedBy){const cond=where(ref.pairs);if(cond)items.push(['이 행을 참조하는 행 → '+ref.source+' ('+ref.pairs.map(p=>p[0]).join(', ')+')',open(ref.schema,ref.table,cond)]);}
  return items.slice(0,8);
}
function openSqlTab(sql){if(state.busy||state.loadingConnection)return;return performRequest($('run-request'),'execute',{input:sql,provider:$('provider').value,inputType:'sql',connectionRevision:state.detail.connection.revision,contextRequestId:null,viewContext:null});}
// Record view: one row as column/value pairs (DBeaver's record mode), using the grid's current draft values.
let recordView=null;
function showRecord(tab,r){
  const grid=tab.grid,data=tab.response?.result;if(!grid||!data)return;recordView={tab,r};
  const names=data.columns.map(c=>typeof c==='string'?c:c.name),body=$('record-body'),table=node('table');
  for(const [c,name] of names.entries()){const v=grid.value(r,c),tr=node('tr'),th=node('th',name),td=node('td',v===undefined?'(기본값)':v===null?'NULL':v);th.scope='row';
    if(v===null||v===undefined)td.className='muted';if(grid.edits.has(r+':'+c))td.classList.add('record-edited');tr.append(th,td);table.append(tr);}
  body.replaceChildren(table);$('record-title').textContent=(tab.title||'결과')+' · '+(grid.isAdded(r)?'새 행 '+(r-grid.base.length+1):(r+1)+'행');
  $('record-meta').textContent=(r+1)+' / '+grid.rows()+(grid.deleted.has(r)?' · 삭제 예정':'')+([...grid.edits.keys()].some(k=>k.startsWith(r+':'))?' · 저장하지 않은 변경 포함':'');
  $('record-prev').disabled=r<=0;$('record-next').disabled=r>=grid.rows()-1;
  if(!$('record-dialog').open)$('record-dialog').showModal();
}
$('record-prev').onclick=()=>recordView&&showRecord(recordView.tab,recordView.r-1);
$('record-next').onclick=()=>recordView&&showRecord(recordView.tab,recordView.r+1);
$('record-dialog').addEventListener('keydown',e=>{if(!recordView||e.target.closest('button'))return;if(e.key==='ArrowUp'||e.key==='ArrowLeft'){if(!$('record-prev').disabled){e.preventDefault();$('record-prev').click();}}else if(e.key==='ArrowDown'||e.key==='ArrowRight'){if(!$('record-next').disabled){e.preventDefault();$('record-next').click();}}});
$('record-dialog').addEventListener('close',()=>{const view=recordView;recordView=null;if(view&&activeResult()===view.tab)$('results').gridSelect?.(Math.min(view.r,view.tab.grid.rows()-1),0);});
$('record-copy').onclick=async()=>{const {tab,r}=recordView||{};if(!tab)return;const names=tab.response.result.columns.map(c=>typeof c==='string'?c:c.name);
  const text=ResultGrid.formatTSV(names.map((n,c)=>[n,tab.grid.value(r,c)??'']));try{await navigator.clipboard.writeText(text);notice('레코드를 복사했습니다.');}catch{notice('클립보드를 쓸 수 없습니다.',true);}};
function filterByValue(tab,data,column,value,exclude){
  const engine=state.detail.connection.engine,name=data.columns[column],col=SqlCompletion.quoteIdent(engine,typeof name==='string'?name:name.name);
  const cond=value===null?col+(exclude?' IS NOT NULL':' IS NULL'):col+(exclude?' <> ':' = ')+SqlCompletion.sqlString(engine,value);
  const old=tab.filter;return requery(tab,{sort:tab.sort,filter:old?(/\bor\b/i.test(old)?'('+old+')':old)+' AND '+cond:cond},'필터를 적용하여 다시 조회하는 중…');
}
function downloadResult(format){
  const tab=activeResult(),result=tab?.response?.result;if(!result?.columns?.length)return;
  const columns=result.columns.map(c=>typeof c==='string'?c:c.name);
  // Exact edit snapshots keep big integers/decimals as text; otherwise use the rows as received.
  const rows=result.edit?.values||(result.rows||[]).map(row=>Array.isArray(row)?row:columns.map(c=>row[c]));
  let blob;try{blob=ResultGrid.exportBlob(format,columns,rows);}catch(error){notice(error.message,true);return;}
  const url=URL.createObjectURL(blob),link=document.createElement('a'),stamp=new Date().toISOString().slice(0,19).replace(/[-:T]/g,'');
  link.href=url;link.download=(tab.table?tab.table.name:'db-workbench-result')+'-'+stamp+'.'+format;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
  notice((result.offset||result.truncated?'현재 페이지 ':'')+rows.length+'행을 '+format.toUpperCase()+' 파일로 저장했습니다.'+(tab.grid?.dirty()?' 저장하지 않은 셀 변경은 포함하지 않았습니다.':''));
}
function hasGridDraft(tab){return Boolean(tab?.grid?.dirty());}
function discardGridPrompt(tab){return !hasGridDraft(tab)||window.confirm('이 탭의 미저장 변경을 버릴까요?');}
function invalidateGridEdits(){
  for(const tab of state.resultTabs){if(tab.connectionId===state.active&&tab.response?.result?.edit){delete tab.response.result.edit;tab.editStale=true;}}
  renderActiveResult();
}
function previewGrid(tab,save=false){
  if(tab.id!==state.activeResultId||state.busy||state.loadingConnection)return;
  if(tab.connectionId!==state.active||tab.connectionRevision!==state.detail?.connection.revision)return;
  const edit=tab.response?.result?.edit;if(!edit||!hasGridDraft(tab))return;const changes=tab.grid.changes(),{deletes,inserts}=tab.grid.rowOps();
  const cell={grid:true,connectionId:tab.connectionId,revision:tab.connectionRevision,resultId:tab.id,sql:tab.sql};
  const connectionName=state.detail.connection.name;
  busy($('grid-preview'),save?'셀 변경을 저장하는 중…':'변경 내용을 확인하는 중…',async()=>{
    const preview=await api(route('/grid-preview'),{editToken:edit.token,changes,deletes,inserts});
    // The keyboard save gesture approves cell updates. Row additions/deletions still require review.
    if(save&&!deletes.length&&!inserts.length){
      if(state.active!==cell.connectionId||state.detail?.connection.revision!==cell.revision)throw new Error('연결이 변경됐습니다. 다시 조회하세요.');
      await applyPreview(preview,cell,null,connectionName);return;
    }
    showPreview(preview,cell);
    notice('아직 DB에 반영하지 않았습니다. 변경 내용을 확인하고 적용하세요.');
  });
}
let approvedUpdateDraft=null;
window.DBWorkbenchUpdateReset=()=>{approvedUpdateDraft=null;};
window.DBWorkbenchBeforeUpdate=()=>{
  if(state.busy||state.loadingConnection){notice('진행 중인 작업을 마친 뒤 업데이트하세요.',true);return false;}
  $('results').gridFinish?.();
  const signature=JSON.stringify(state.resultTabs.filter(hasGridDraft).map(t=>[t.id,[...t.grid.edits],[...t.grid.deleted],t.grid.added]));
  if(signature!=='[]'&&signature!==approvedUpdateDraft&&!window.confirm('업데이트하면 저장하지 않은 결과 편집이 사라집니다. 계속할까요?'))return false;
  approvedUpdateDraft=signature;return true;
};
window.addEventListener('beforeunload',event=>{if(state.resultTabs.some(hasGridDraft)){event.preventDefault();event.returnValue='';}});
$('preview-dialog').addEventListener('cancel',event=>{if(state.busy)event.preventDefault();});
// ⌘/Ctrl+Enter or ⌘/Ctrl+S in the open preview is the same as pressing the apply button (same confirm-name check).
$('preview-dialog').addEventListener('keydown',event=>{if((event.metaKey||event.ctrlKey)&&!event.shiftKey&&!event.isComposing&&(event.key==='Enter'||event.key.toLowerCase()==='s')){event.preventDefault();if(!$('confirm-write').disabled&&!state.busy)$('confirm-write').click();}});
$('preview-dialog').addEventListener('close',()=>{state.preview=null;state.previewCell=null;applyPermissions();});

function treeBranch(label,key,kind,count,forceOpen=false,connectionId=state.active){
  const details=node('details',undefined,'tree-branch '+kind);details.dataset.branch=key;
  // Open the PostgreSQL database container to show schemas, but add scopes
  // and their table folders collapsed until the user explicitly opens them.
  details.open=forceOpen||(expandedBranches.get(connectionId+':'+key)??key.startsWith('database:'));
  const summary=node('summary');summary.append(node('span',kind==='tables-branch'?'▤':kind==='schema-branch'?'◇':'▱','tree-icon'),node('span',label,'tree-label'));
  if(count!==undefined)summary.append(node('span',count,'tree-count'));
  details.append(summary);summary.addEventListener('click',event=>{
    event.preventDefault();details.open=!details.open;
    if(!$('schema-filter').value)expandedBranches.set(connectionId+':'+key,details.open);
  });
  return details;
}
async function loadExplorer(connectionId){
  if(state.busy||state.loadingConnection||explorerLoads.has(connectionId))return;
  const config=state.connections.find(c=>c.id===connectionId);if(!config)return;
  const ticket={revision:config.revision};explorerLoads.set(connectionId,ticket);explorerErrors.delete(connectionId);renderSchema();
  const current=()=>explorerLoads.get(connectionId)===ticket&&state.connections.some(c=>c.id===connectionId&&c.revision===ticket.revision);
  try{
    const detail=await api('/connections/'+encodeURIComponent(connectionId));
    if(!current())return;
    if(!detail.schema?.collectedAt&&detail.connection.allowedSchemas.length){
      detail.schema=await api('/connections/'+encodeURIComponent(connectionId)+'/schema',{});
      if(!current())return;
    }
    explorerCache.set(connectionId,{connection:detail.connection,schema:detail.schema||{}});
  }catch(error){if(current())explorerErrors.set(connectionId,error.message);}
  finally{if(current()){explorerLoads.delete(connectionId);renderSchema();}}
}
async function browseExplorerTable(connectionId,table,button){
  if(state.busy||state.loadingConnection)return;
  if(state.active!==connectionId)await selectConnection(connectionId);
  // A failed switch must never run the other connection's table on the old target.
  if(state.active!==connectionId||state.busy||state.loadingConnection)return;
  const current=(state.detail?.schema?.tables||[]).find(t=>t.schema===table.schema&&t.name===table.name);
  if(!current||!state.detail.connection.allowedSchemas.includes(current.schema)){notice('테이블 목록이 변경되었습니다. 목록을 갱신한 뒤 다시 선택하세요.',true);return;}
  return browseTable(current,button);
}
async function reorderConnections(ids,focusId){
  try{const result=await api('/connections/order',{ids});state.connections=result.connections;renderConnections();$('schema').querySelector('.connection-branch[data-connection="'+CSS.escape(focusId)+'"]>summary')?.focus();}
  catch(err){notice(err.message,true);await loadState();}
}
function renderSchema(){
  syncCompletion();
  const active=state.detail?.connection;
  if(active&&state.connections.some(c=>c.id===active.id&&c.revision===active.revision)){
    explorerCache.set(active.id,{connection:active,schema:state.detail.schema||{}});
    explorerLoads.delete(active.id);explorerErrors.delete(active.id);
    if(!expandedBranches.has(active.id+':connection-root'))expandedBranches.set(active.id+':connection-root',true);
  }
  $('explorer-target').textContent=active?'조회 대상 · '+active.name:'상단 목록에서 조회 대상을 선택하세요.';
  $('select-scopes').textContent=active?.engine==='postgres'?'스키마 선택':'DB 선택';
  $('select-scopes').disabled=!active;$('open-analysis').disabled=!active;
  const schema=state.detail?.schema||{};$('schema-date').textContent=schema.collectedAt?'갱신 '+formatDate(schema.collectedAt):'';
  const root=$('schema'),scroll=$('table-sidebar').scrollTop,filter=$('schema-filter').value.trim().toLowerCase();root.replaceChildren();
  // Two fixed groups, Kubernetes first; headers are siblings so branch selectors stay flat.
  const viaK8s=c=>!!c.k8s?.enabled,ordered=[...state.connections.filter(viaK8s),...state.connections.filter(c=>!viaK8s(c))];
  for(const key of ['k8s','direct']){
    const k8s=key==='k8s',folded=collapsedGroups.has(key),items=ordered.filter(c=>viaK8s(c)===k8s);
    const header=node('div',undefined,'explorer-group'),toggle=node('button',(folded?'▸ ':'▾ ')+(k8s?'Kubernetes':'직접 연결')+' · '+items.length),add=node('button','+');
    toggle.type=add.type='button';toggle.setAttribute('aria-expanded',String(!folded));
    toggle.onclick=()=>{if(!collapsedGroups.delete(key))collapsedGroups.add(key);renderSchema();};
    add.title=k8s?'Kubernetes 연결 추가':'직접 연결 추가';add.setAttribute('aria-label',add.title);add.onclick=()=>openConnection(false,null,k8s);
    header.append(toggle,add);root.append(header);
    if(!items.length&&!folded)root.append(node('div',k8s?'+를 눌러 클러스터의 DB 서비스를 고르세요.':'+를 눌러 호스트와 포트로 연결하세요.','tree-empty'));
   for(const c of items){
    const cached=explorerCache.get(c.id),branch=treeBranch(c.name,'connection-root','connection-branch',undefined,!!filter&&!!cached,c.id);
    branch.hidden=folded;
    branch.dataset.connection=c.id;branch.classList.toggle('query-target',c.id===state.active);
    const summary=branch.querySelector('summary');summary.title=c.name+' · '+(c.engine==='postgres'?'PostgreSQL':'MariaDB')+' · '+(c.company||'개인')+' / '+(c.project||'기본 프로젝트')+(viaK8s(c)?' · k8s '+c.k8s.context+' / '+c.k8s.namespace:'');
    summary.append(node('small',c.id===state.active?'조회 대상':c.engine==='postgres'?'PG':'MY','connection-target-badge'));
    summary.append(connectionTools(c));
    const connectionMenu=e=>treeMenu(e,[
      c.id===state.active?['연결 해제',()=>connectionAction(c,'disconnect')]:['연결 (조회 대상으로)',()=>connectionAction(c,'connect')],
      ['테이블 목록 새로고침',()=>connectionAction(c,'refresh')],['연결 설정',()=>connectionAction(c,'settings')],['연결 복제',()=>connectionAction(c,'duplicate')]]);
    summary.addEventListener('contextmenu',e=>{e.preventDefault();connectionMenu(e);});
    summary.addEventListener('keydown',e=>{if(e.key==='ContextMenu'||(e.shiftKey&&e.key==='F10')){e.preventDefault();const r=summary.getBoundingClientRect();connectionMenu({clientX:r.left+20,clientY:r.bottom});}});
    // Expanding a connection also makes it the query target (like the top dropdown); folding never switches, and a
    // running request keeps its target. Selecting loads the tree; otherwise only the explorer cache is filled.
    summary.addEventListener('click',()=>{
      if(!branch.open)return;
      if(c.id!==state.active&&!state.busy&&!state.loadingConnection)selectConnection(c.id);
      else if(!explorerCache.has(c.id))loadExplorer(c.id);
    });
    summary.draggable=true;summary.setAttribute('aria-keyshortcuts','Alt+ArrowUp Alt+ArrowDown');summary.title+=' · 드래그 또는 Alt+↑/↓로 순서 변경';
    summary.ondragstart=e=>{e.dataTransfer.setData('application/x-dbw-connection',c.id);e.dataTransfer.effectAllowed='move';};
    branch.ondragover=e=>{if(!e.dataTransfer.types.includes('application/x-dbw-connection'))return;e.preventDefault();const r=summary.getBoundingClientRect();branch.dataset.drop=e.clientY<r.top+r.height/2?'before':'after';};
    branch.ondragleave=()=>delete branch.dataset.drop;
    branch.ondrop=e=>{const id=e.dataTransfer.getData('application/x-dbw-connection'),place=branch.dataset.drop;delete branch.dataset.drop;if(!id||id===c.id)return;e.preventDefault();const ids=ordered.map(x=>x.id).filter(x=>x!==id);ids.splice(ids.indexOf(c.id)+(place==='after'?1:0),0,id);reorderConnections(ids,id);};
    summary.addEventListener('keydown',e=>{if(!e.altKey||!['ArrowUp','ArrowDown'].includes(e.key))return;e.preventDefault();const ids=ordered.map(x=>x.id),i=ids.indexOf(c.id),j=i+(e.key==='ArrowUp'?-1:1);if(j<0||j>=ids.length)return;ids.splice(i,1);ids.splice(j,0,c.id);reorderConnections(ids,c.id);});
    root.append(branch);
    if(explorerLoads.has(c.id)){branch.append(node('div','테이블 정보를 불러오는 중…','tree-empty'));continue;}
    if(!cached){
      const box=node('div',undefined,'tree-empty');box.append(node('p',explorerErrors.get(c.id)||'펼치면 스키마·테이블을 불러옵니다.'));
      if(explorerErrors.has(c.id)){const retry=node('button','다시 불러오기','quiet');retry.onclick=()=>loadExplorer(c.id);box.append(retry);}
      branch.append(box);continue;
    }
    if(!c.allowedSchemas.length){
      const onboarding=node('div',undefined,'scope-onboarding');onboarding.append(node('p','조회할 DB 또는 스키마를 선택하세요.'));
      const button=node('button','DB 목록 불러오기','primary');if(c.id===state.active)button.id='onboard-scopes';
      button.onclick=async()=>{if(state.busy||state.loadingConnection)return;if(state.active!==c.id)await selectConnection(c.id);if(state.active===c.id){openScopes();$('discover-scopes').click();}};
      onboarding.append(button);branch.append(onboarding);continue;
    }
    renderSchemaTree(branch,c,cached.schema,filter);
   }
  }
  $('table-sidebar').scrollTop=scroll;
}
function renderSchemaTree(root,c,schema,filter){
  const postgres=c.engine==='postgres',all=(schema.tables||[]).filter(t=>c.allowedSchemas.includes(t.schema)),tables=all.filter(t=>(t.schema+'.'+t.name).toLowerCase().includes(filter));
  let databaseRoot=root;
  if(postgres){databaseRoot=treeBranch(c.database,'database:'+c.database,'database-branch',undefined,!!filter,c.id);root.append(databaseRoot);}
  for(const scope of c.allowedSchemas){
    const scoped=tables.filter(t=>t.schema===scope);if(filter&&!scoped.length)continue;
    const branch=treeBranch(scope,'scope:'+scope,postgres?'schema-branch':'database-branch',undefined,!!filter,c.id);branch.dataset.scope=scope;databaseRoot.append(branch);
    const scopeSummary=branch.querySelector('summary'),scopeMenu=e=>treeMenu(e,[['ER 다이어그램 (스키마 전체)',()=>showEr(c,schema,{scope})],['스키마 비교…',()=>showCompare(c.id,scope)],['덤프 백업…',()=>startDump(c.id,scope,false)],...(c.allowWrites?[['덤프로 복원…',()=>startDump(c.id,scope,true)]]:[])]);
    scopeSummary.oncontextmenu=e=>{e.preventDefault();scopeMenu(e);};
    scopeSummary.addEventListener('keydown',e=>{if(e.key==='ContextMenu'||(e.shiftKey&&e.key==='F10')){e.preventDefault();const r=scopeSummary.getBoundingClientRect();scopeMenu({clientX:r.left+20,clientY:r.bottom});}});
    const folder=treeBranch('Tables','tables:'+scope,'tables-branch',scoped.length,!!filter,c.id);branch.append(folder);
    if(!scoped.length){folder.append(node('div',schema.collectedAt?'테이블이 없습니다.':'↻ 버튼으로 테이블을 불러오세요.','tree-empty'));}
    for(const t of scoped){
      const row=node('div',undefined,'table-entry'),line=node('div',undefined,'table-row'),key=c.id+':columns:'+t.schema+'.'+t.name;
      const selected=c.id===state.active&&state.selectedTable?.schema===t.schema&&state.selectedTable?.name===t.name;
      const columns=node('div',undefined,'table-columns');columns.hidden=expandedBranches.get(key)!==true;
      const toggle=node('button',columns.hidden?'›':'⌄','column-toggle');toggle.setAttribute('aria-label',t.schema+'.'+t.name+' 컬럼 펼치기/접기');toggle.setAttribute('aria-expanded',String(!columns.hidden));
      toggle.onclick=()=>{columns.hidden=!columns.hidden;expandedBranches.set(key,!columns.hidden);toggle.textContent=columns.hidden?'›':'⌄';toggle.setAttribute('aria-expanded',String(!columns.hidden));};
      const button=node('button',undefined,'table-select'+(selected?' active':''));button.dataset.connection=c.id;button.dataset.schema=t.schema;button.dataset.table=t.name;
      button.append(node('span','▦','tree-icon'),node('span',t.name,'tree-label'));button.title=t.schema+'.'+t.name+' · 처음 500행 조회';button.setAttribute('aria-label',t.schema+'.'+t.name+' 조회');button.setAttribute('aria-pressed',String(selected));
      button.onclick=()=>browseExplorerTable(c.id,t,button);line.append(toggle,button);row.append(line,columns);
      const tableMenu=e=>{const sql=SqlCompletion.tableSql(c.engine,t);treeMenu(e,[
        ['처음 500행 조회',()=>browseExplorerTable(c.id,t,button)],['속성 보기',()=>showTableProperties(c,t,schema)],['행 수 조회',()=>countTableRows(c.id,t,sql.count)],
        ['이름 복사',()=>copyText(t.name,'테이블 이름')],['전체 이름 복사',()=>copyText(sql.qualified,'전체 이름')],
        ...[['SELECT',sql.select],['INSERT',sql.insert],['UPDATE',sql.update],['DELETE',sql.delete]].filter(([,text])=>text).map(([kind,text])=>[kind+' 문 만들기',()=>fillTableSql(c.id,kind,text)]),
        ...(c.allowWrites?[['CSV / XLSX 가져오기…',()=>startImport(c.id,t)],['구조 편집…',()=>editStructure(c.id,t)]]:[]),
        ['ER 다이어그램 (주변 테이블)',()=>showEr(c,schema,{scope:t.schema,focus:t.schema+'.'+t.name})],
        ['DDL 보기 · 복사',()=>showDdl(c.id,t)]]);};
      line.oncontextmenu=e=>{e.preventDefault();tableMenu(e);};
      button.addEventListener('keydown',e=>{if(e.key==='ContextMenu'||(e.shiftKey&&e.key==='F10')){e.preventDefault();const r=button.getBoundingClientRect();tableMenu({clientX:r.left+20,clientY:r.bottom});}});button.title+=' · 우클릭: 행 수·이름 복사·SQL 만들기·DDL';
      renderTableParts(columns,c,t);
      folder.append(row);
    }
  }
  if(filter&&!tables.length)root.append(node('div','일치하는 테이블이 없습니다.','tree-empty'));
}
// A table opens into folders like a DB tool: columns (open by default), keys, indexes, and AI 분석 for the active
// connection — the table's analysis summary, approved DB 기억 and the AI confirmation questions with their answers.
function renderTableParts(root,c,t){
  const info=SqlCompletion.tableInfo(t,[]),pk=t.primaryKey||[];
  const line=(text,detail,title,onclick)=>{const row=node(onclick?'button':'div',undefined,'column'+(onclick?' column-action':''));row.append(node('span',text),node('span',detail||''));row.title=title||text;if(onclick){row.type='button';row.onclick=onclick;}return row;};
  const folder=(label,id,items,open=false)=>{const key='table-'+id+':'+t.schema+'.'+t.name,branch=treeBranch(label,key,'table-part-branch',items.length,false,c.id);
    if(expandedBranches.get(c.id+':'+key)===undefined)branch.open=open;branch.append(...items);root.append(branch);};
  folder('columns','columns',(t.columns||[]).map(col=>{const key=pk.includes(col.name);return line((key?'⚿ ':'· ')+col.name,col.type,col.name+' · '+col.type+(key?' · PRIMARY KEY':'')+(col.nullable?'':' · NOT NULL'));}),true);
  const pairs=p=>p.map(([a,b])=>a+' → '+b).join(', ');
  folder('keys','keys',[...(pk.length?[line('⚿ PRIMARY',pk.join(', '),'기본키 · '+pk.join(', '))]:[]),
    ...info.foreignKeys.map(fk=>line('↗ '+fk.target,pairs(fk.pairs),'FK → '+fk.target+' · '+pairs(fk.pairs)))]);
  folder('indexes','indexes',info.indexes.map(x=>line((x.primary?'⚿ ':x.unique?'◆ ':'· ')+x.name,x.columns.join(', ')||(x.unique?'UNIQUE':''),x.name+(x.primary?' · 기본키':x.unique?' · 고유':'')+' · '+(x.definition||x.columns.join(', ')))));
  if(c.id!==state.active||!state.detail)return;
  const analysis=state.detail.analysis||{},same=x=>x.schema===t.schema&&x.name===t.name,notes=[];
  const note=(label,text,extra,title,onclick)=>{const row=node(onclick?'button':'div',undefined,'ai-note');row.append(node('small',label),node('span',text));if(extra)row.append(node('span',extra,'ai-note-extra'));row.title=title;if(onclick){row.type='button';row.onclick=onclick;}return row;};
  const scope=(analysis.scopes||[]).find(x=>x.name===t.schema&&!x.stale),file=scope?.files.find(f=>f.table===t.name);
  if(file)notes.push(note('✦ AI 요약',file.summary||'분석 문서 보기','','클릭: 분석 문서 열기',()=>openAnalysisDocument(file)));
  for(const m of state.detail.memory?.memories||[])if(!m.disabled&&!m.needsReview&&(m.tables||[]).some(same))notes.push(note('✔ 승인한 기억',m.title,'','승인한 DB 기억 · 다음 조회에 사용합니다'));
  for(const q of analysis.interviews||[]){if(q.scope!==t.schema||q.table!==t.name||q.skipped)continue;
    notes.push(note(q.answered?'✎ 답변함 · 기억 승인 전':'? 확인 필요',q.question,q.answered?'답: '+q.answers[q.answers.length-1]:'',q.question+(q.answered?'\n답: '+q.answers.join('\n답: '):'')+'\n클릭: 확인 대화 열기',e=>openInterview(q,e.currentTarget)));}
  if(notes.length)folder('AI 분석','ai',notes);
}
function openAnalysisDocument(file,button=document.createElement('button')){
  return busy(button,'분석 문서를 읽는 중…',async()=>{const result=await api(route('/analysis-document'),{id:file.id});document.querySelector('[data-tab="analysis"]').click();
    $('analysis-document-title').textContent=result.title;renderReleaseNotes($('analysis-document-body'),result.body);$('analysis-viewer').hidden=false;$('analysis-doc-empty').hidden=true;showAnalysisView('doc');
    notice('분석 문서를 열었습니다. 확인한 업무 규칙은 오른쪽 분석 대화로 정리하세요.');});
}
function openInterview(question,button){
  return busy(button,'업무 확인 대화를 여는 중…',async()=>{
    const cid=state.active,version=selectionVersion,revision=state.detail.connection.revision;
    const result=await api('/connections/'+encodeURIComponent(cid)+'/analysis-interview',{id:question.id,connectionRevision:revision});
    if(cid!==state.active||version!==selectionVersion)return;await refreshDetail();
    if(cid!==state.active||version!==selectionVersion||revision!==state.detail.connection.revision)return;
    document.querySelector('[data-tab="analysis"]').click();openSchemaThread(result.requestId);notice('질문에 답해주세요. 확인한 내용은 DB 기억 후보로 제안됩니다.');
  });
}
// Skipping hides an unimportant AI question (nothing is learned from it); 다시 표시 brings it back.
function skipInterview(question,skip,button){
  return busy(button,skip?'질문을 건너뜁니다.':'질문을 다시 표시합니다.',async()=>{state.detail.analysis=await api(route('/analysis-interview-skip'),{id:question.id,skip,connectionRevision:state.detail.connection.revision});renderAnalysis();renderSchema();});
}
let interviewOpenTable=null,interviewShowDone=false;
// Import: the file becomes one literal INSERT (header = column names, ≤100 rows) shown in the ordinary change
// preview; nothing is written until 확인하고 적용.
let importTarget=null;
async function startImport(connectionId,table){
  if(!await useTableConnection(connectionId))return;
  if(!state.detail.connection.allowWrites){notice('연결 설정에서 데이터 변경을 허용해야 가져올 수 있습니다.',true);return;}
  importTarget={connectionId,table};$('import-file-input').value='';$('import-file-input').click();
}
$('import-file-input').onchange=()=>{
  const file=$('import-file-input').files[0],target=importTarget;importTarget=null;if(!file||!target)return;
  if(state.active!==target.connectionId){notice('연결이 바뀌어 가져오지 않았습니다. 다시 선택하세요.',true);return;}
  if(file.size>700*1024){notice('가져올 파일은 700KB 이하여야 합니다. 한 번에 최대 100행까지 가져올 수 있습니다.',true);return;}
  const name=target.table.schema+'.'+target.table.name;
  return busy(document.createElement('button'),file.name+'을 읽어 '+name+' 변경 미리보기를 만드는 중… 아직 DB에 쓰지 않습니다.',async()=>{
    const data=await new Promise((ok,fail)=>{const reader=new FileReader();reader.onload=()=>ok(String(reader.result).split(',')[1]||'');reader.onerror=()=>fail(new Error('파일을 읽지 못했습니다.'));reader.readAsDataURL(file);});
    const preview=await api(route('/import-preview'),{schema:target.table.schema,table:target.table.name,filename:file.name,data});
    showPreview(preview);notice(name+'에 '+preview.rowCount+'행을 추가하는 미리보기입니다. 아직 적용하지 않았습니다.');
  });
};
// Backup/restore run the vendor dump tools on this PC; the password is asked each time and only sent for this job.
let dumpJob=null;
async function startDump(connectionId,scope,restore){
  if(!await useTableConnection(connectionId))return;dumpJob={connectionId,scope,restore};const postgres=state.detail.connection.engine==='postgres';
  $('dump-title').textContent=(restore?'덤프로 복원 · ':'덤프 백업 · ')+scope;$('dump-file-row').hidden=!restore;$('dump-file').value='';$('dump-password').value='';$('dump-error').textContent='';
  $('dump-run').textContent=restore?'복원 미리보기':'백업 파일 만들기';
  $('dump-description').textContent=restore?(postgres?'pg_restore로 이 앱에서 만든 .dump 파일을 '+scope+' 스키마에 복원합니다. 다음 단계에서 내용을 확인한 뒤 적용합니다.':'mariadb 클라이언트로 SQL 덤프를 '+scope+' DB에 실행합니다. 다음 단계에서 내용을 확인한 뒤 적용합니다.')
    :(postgres?'pg_dump(사용자 지정 형식)로 '+scope+' 스키마 전체를 .dump 파일로 저장합니다.':'mariadb-dump(mysqldump)로 '+scope+' DB 전체를 .sql 파일로 저장합니다. 트리거는 포함하지 않습니다.');
  $('dump-dialog').showModal();
}
$('dump-form').onsubmit=e=>{e.preventDefault();const job=dumpJob,password=$('dump-password').value,file=$('dump-file').files[0];
  if(!job||state.active!==job.connectionId){$('dump-error').textContent='연결이 바뀌었습니다. 다시 선택하세요.';return;}
  if(job.restore&&!file){$('dump-error').textContent='복원할 덤프 파일을 선택하세요.';return;}
  $('dump-password').value='';$('dump-dialog').close();
  return busy(document.createElement('button'),job.restore?file.name+'을 올리고 내용을 확인하는 중… 아직 DB에 쓰지 않습니다.':job.scope+' 덤프를 만드는 중…',async()=>{
    if(job.restore){
      const upload=await fetch('/api'+route('/restore-upload')+'?schema='+encodeURIComponent(job.scope)+'&name='+encodeURIComponent(file.name),{method:'POST',headers:{'X-DB-Workbench':'1','Content-Type':'application/octet-stream'},body:file});
      const body=await upload.json().catch(()=>({}));if(!upload.ok)throw new Error(body.error||'덤프 파일을 올리지 못했습니다.');
      showPreview(await api(route('/restore-preview'),{upload:body.upload,password}));notice(job.scope+' 복원 미리보기입니다. 아직 적용하지 않았습니다.');return;
    }
    const response=await fetch('/api'+route('/dump-stream'),{method:'POST',headers:{'X-DB-Workbench':'1','Content-Type':'application/json'},body:JSON.stringify({schema:job.scope,password})});
    if(!response.ok){let message='덤프를 시작하지 못했습니다.';try{message=(await response.json()).error||message;}catch{}throw new Error(message);}
    let blob;try{blob=await response.blob();}catch{throw new Error('덤프가 중간에 실패해 파일을 저장하지 않았습니다. 원인은 실행 기록에서 확인하세요.');}
    const url=URL.createObjectURL(blob),link=document.createElement('a'),stamp=new Date().toISOString().slice(0,19).replace(/[-:T]/g,'');
    link.href=url;link.download=(state.detail.connection.name+'-'+job.scope).replace(/[^\w.-]+/g,'_')+'-'+stamp+(state.detail.connection.engine==='postgres'?'.dump':'.sql');link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
    notice(job.scope+' 덤프를 저장했습니다 ('+blob.size.toLocaleString()+' bytes).');
  });
};
async function copyText(text,label){try{await navigator.clipboard.writeText(text);notice(label+'을 복사했습니다: '+text);}catch{notice(label+': '+text+' (클립보드를 쓸 수 없어 직접 복사하세요)');}}
// Explorer actions that target a table switch to its connection first, like a table click does.
async function useTableConnection(connectionId){if(state.busy||state.loadingConnection)return false;if(state.active!==connectionId)await selectConnection(connectionId);return state.active===connectionId&&!state.busy&&!state.loadingConnection;}
// Templates only fill the input; nothing runs until the user presses 실행.
async function fillTableSql(connectionId,kind,sql){
  if(!await useTableConnection(connectionId))return;const input=$('request-input');
  sheets.insertBlock(sql);
  notice(kind+' 문을 편집기 끝에 넣었습니다. 아직 실행하지 않았습니다.'+(kind==='SELECT'?'':' ? 자리를 실제 값으로 바꾼 뒤 실행하세요.'));
}
// Schema compare: the server diffs the stored snapshots of two scopes (or this scope's previous collection).
let compareSource=null;
function showCompare(connectionId,scope){
  compareSource={connectionId,scope};const select=$('compare-target');select.replaceChildren();
  select.append(Object.assign(document.createElement('option'),{value:'previous',textContent:'이 '+scope+'의 지난 수집 시점'}));
  for(const c of state.connections)for(const s of c.allowedSchemas||[]){if(c.id===connectionId&&s===scope)continue;select.append(Object.assign(document.createElement('option'),{value:JSON.stringify({connection:c.id,scope:s}),textContent:c.name+' · '+s+(c.engine!==state.connections.find(x=>x.id===connectionId)?.engine?' ('+c.engine+')':'')}));}
  $('compare-title').textContent=(state.connections.find(x=>x.id===connectionId)?.name||'')+' · '+scope;$('compare-summary').textContent='';$('compare-result').replaceChildren();$('compare-dialog').showModal();
}
$('compare-run').onclick=()=>busy($('compare-run'),'수집한 구조를 비교하는 중…',async()=>{
  const value=$('compare-target').value,target=value==='previous'?{previous:true}:JSON.parse(value),{connectionId,scope}=compareSource;
  let r;try{r=await api('/connections/'+encodeURIComponent(connectionId)+'/schema-compare',{scope,target});}catch(err){$('compare-summary').textContent=err.message;$('compare-result').replaceChildren();return;}
  $('compare-summary').textContent='왼쪽 '+r.left.label+' ('+formatDate(r.left.collectedAt)+') ↔ 오른쪽 '+r.right.label+' ('+formatDate(r.right.collectedAt)+') · 같음 '+r.same+' · 다름 '+r.changed.length+' · 왼쪽에만 '+r.onlyLeft.length+' · 오른쪽에만 '+r.onlyRight.length+(r.crossEngine?' · 엔진이 달라 컬럼만 비교':'');
  const out=$('compare-result');out.replaceChildren();
  const group=(title,names)=>{if(!names.length)return;const box=node('section',undefined,'compare-group');box.append(node('h3',title+' ('+names.length+')'),node('p',names.join(', ')));out.append(box);};
  group('왼쪽에만 있는 테이블',r.onlyLeft);group('오른쪽에만 있는 테이블',r.onlyRight);
  for(const item of r.changed){
    const box=document.createElement('details');box.className='compare-table';box.append(node('summary',item.table+' · '+item.details.length+'개 차이'));
    const list=document.createElement('ul');for(const d of item.details)list.append(node('li',d));box.append(list);
    if(item.diff){const pre=node('pre',undefined,'ddl-body compare-diff');for(const line of item.diff.split('\n'))pre.append(node('span',line+'\n',/^\+(?!\+\+)/.test(line)?'diff-add':/^-(?!--)/.test(line)?'diff-del':''));box.append(pre);}
    out.append(box);
  }
  if(!r.changed.length&&!r.onlyLeft.length&&!r.onlyRight.length)out.append(node('p','두 구조가 같습니다.','muted'));
});
// Structure editor: edits a draft of the collected structure; SqlCompletion.alterSql turns only the changes into DDL,
// which goes through the composer and the normal structure-change preview. Nothing runs from this dialog.
let structure=null;
async function editStructure(connectionId,table){
  if(!await useTableConnection(connectionId))return;
  const t=state.detail.schema.tables.find(x=>x.schema===table.schema&&x.name===table.name)||table,engine=state.detail.connection.engine,info=SqlCompletion.tableInfo(t,state.detail.schema.tables);
  structure={engine,table:t,draft:{name:t.name,
    columns:(t.columns||[]).map(c=>({original:c.name,name:c.name,type:c.columnType||c.type,nullable:c.nullable,default:SqlCompletion.editableDefault(engine,c.default),comment:c.comment||'',drop:false,generated:c.generated})),
    indexes:info.indexes.filter(x=>!x.primary).map(x=>({original:x.name,name:x.name,columns:x.columns.length?x.columns:[(x.definition||'').replace(/^.*\((.*)\)\s*$/,'$1')],unique:x.unique,drop:false}))}};
  $('structure-title').textContent=t.schema+'.'+t.name;$('structure-name').value=t.name;$('structure-error').textContent='';renderStructure();$('structure-dialog').showModal();
}
function structureInput(value,onInput,options={}){const input=document.createElement('input');input.type=options.type||'text';if(input.type==='checkbox')input.checked=value;else input.value=value;input.disabled=Boolean(options.disabled);input.spellcheck=false;input.autocomplete='off';if(options.label)input.setAttribute('aria-label',options.label);input.oninput=input.onchange=()=>{onInput(input.type==='checkbox'?input.checked:input.value);updateStructureSql();};return input;}
function renderStructure(){
  const {draft}=structure,columns=$('structure-columns').tBodies[0],indexes=$('structure-indexes').tBodies[0];columns.replaceChildren();indexes.replaceChildren();
  for(const c of draft.columns){
    const row=document.createElement('tr'),locked=c.generated,label=c.name||'새 컬럼';if(c.drop)row.className='structure-dropped';
    const cells=[structureInput(c.name,v=>c.name=v,{disabled:locked,label:label+' 이름'}),structureInput(c.type,v=>c.type=v,{disabled:locked,label:label+' 타입'}),structureInput(c.nullable,v=>c.nullable=v,{type:'checkbox',disabled:locked,label:label+' NULL 허용'}),
      structureInput(c.default,v=>c.default=v,{disabled:locked,label:label+' 기본값'}),structureInput(c.comment,v=>c.comment=v,{disabled:locked,label:label+' 주석'}),
      c.original?structureInput(c.drop,v=>{c.drop=v;row.className=v?'structure-dropped':'';},{type:'checkbox',label:label+' 삭제'}):Object.assign(node('button','✕','quiet'),{type:'button',title:'추가 취소',onclick:()=>{draft.columns.splice(draft.columns.indexOf(c),1);renderStructure();}})];
    for(const cell of cells){const td=document.createElement('td');td.append(cell);row.append(td);}
    if(locked)row.title='생성 컬럼은 이 편집기에서 바꾸지 않습니다.';columns.append(row);
  }
  for(const x of draft.indexes){
    const row=document.createElement('tr'),label=x.name||'새 인덱스';if(x.drop)row.className='structure-dropped';
    const cells=x.original?[node('span',x.name),node('span',x.columns.join(', ')),node('span',x.unique?'UNIQUE':''),structureInput(x.drop,v=>{x.drop=v;row.className=v?'structure-dropped':'';},{type:'checkbox',label:label+' 삭제'})]
      :[structureInput(x.name,v=>x.name=v,{label:'새 인덱스 이름'}),structureInput(x.columns.join(', '),v=>x.columns=v.split(',').map(s=>s.trim()).filter(Boolean),{label:'새 인덱스 컬럼'}),structureInput(x.unique,v=>x.unique=v,{type:'checkbox',label:'새 인덱스 UNIQUE'}),
        Object.assign(node('button','✕','quiet'),{type:'button',title:'추가 취소',onclick:()=>{draft.indexes.splice(draft.indexes.indexOf(x),1);renderStructure();}})];
    for(const cell of cells){const td=document.createElement('td');td.append(cell);row.append(td);}indexes.append(row);
  }
  updateStructureSql();
}
function updateStructureSql(){
  const r=SqlCompletion.alterSql(structure.engine,structure.table,structure.draft);
  $('structure-sql').textContent=r.errors.length?'':r.statements.length?r.statements.join(';\n')+';':'(바뀐 내용이 없습니다)';$('structure-error').textContent=r.errors.join(' ');
  $('structure-preview').disabled=Boolean(r.errors.length||!r.statements.length);return r;
}
$('structure-name').oninput=()=>{structure.draft.name=$('structure-name').value;updateStructureSql();};
$('structure-add-column').onclick=()=>{structure.draft.columns.push({original:null,name:'',type:'',nullable:true,default:'',comment:'',drop:false});renderStructure();const inputs=$('structure-columns').querySelectorAll('tbody tr:last-child input');inputs[0]?.focus();};
$('structure-add-index').onclick=()=>{structure.draft.indexes.push({original:null,name:'',columns:[],unique:false,drop:false});renderStructure();$('structure-indexes').querySelector('tbody tr:last-child input')?.focus();};
$('structure-preview').onclick=()=>{
  const r=updateStructureSql();if(r.errors.length||!r.statements.length)return;const sql=r.statements.join(';\n')+(r.statements.length>1?';':'');
  $('structure-dialog').close();sheets.insertBlock(sql);submitRequest('sql',false,sql);
};
// COUNT(*) goes through the normal validated read path (read-only session, timeout, audit).
async function countTableRows(connectionId,table,sql){
  if(!await useTableConnection(connectionId))return;
  return busy(document.createElement('button'),table.schema+'.'+table.name+' 행 수를 세는 중…',async()=>{
    const result=await api(route('/query'),{sql}),count=result.rows?.[0]?.[0];
    notice(table.schema+'.'+table.name+': '+(count===null||count===undefined?'?':BigInt(count).toLocaleString())+'행 (지금 기준)');
  });
}
// Read-only properties from the collected snapshot (no DB call); "갱신" refreshes it.
function showTableProperties(c,table,schema){
  const info=SqlCompletion.tableInfo(table,schema.tables),tabs=$('table-dialog-tabs'),panel=$('table-dialog-panel');
  const grid=(headers,rows,empty)=>{if(!rows.length)return node('div',empty,'empty');const t=node('table'),h=node('tr');for(const x of headers)h.append(node('th',x));const head=node('thead');head.append(h);t.append(head);const body=node('tbody');
    for(const row of rows){const tr=node('tr');for(const v of row){const td=node('td',v??'');td.title=td.textContent;tr.append(td);}body.append(tr);}t.append(body);const wrap=node('div',undefined,'table-wrap');wrap.append(t);return wrap;};
  const pairs=p=>p.map(([a,b])=>a+' → '+b).join(', ');
  const views=[
    ['컬럼',info.columns.length,()=>grid(['#','이름','타입','NULL','기본값','기타'],info.columns.map(x=>[x.position,(x.primaryKey?'⚿ ':'')+x.name,x.type,x.nullable?'허용':'NOT NULL',x.default??'',[x.generated?'생성 컬럼':'',x.collation||''].filter(Boolean).join(' · ')]),'수집된 컬럼이 없습니다.')],
    ['인덱스',info.indexes.length,()=>grid(['이름','종류','컬럼 / 정의'],info.indexes.map(x=>[x.name,x.primary?'기본키':x.unique?'고유':'일반',x.definition||x.columns.join(', ')]),'수집된 인덱스가 없습니다.')],
    ['FK',info.foreignKeys.length,()=>grid(['참조 테이블','컬럼 → 참조 컬럼'],info.foreignKeys.map(x=>[x.target,pairs(x.pairs)]),'이 테이블에서 나가는 FK가 없습니다.')],
    ['참조됨',info.referencedBy.length,()=>grid(['참조하는 테이블','그 테이블 컬럼 → 이 테이블 컬럼'],info.referencedBy.map(x=>[x.source,pairs(x.pairs)]),'수집한 범위에서 이 테이블을 참조하는 FK가 없습니다.')],
  ];
  const open=i=>{for(const [n,b] of [...tabs.children].entries()){b.setAttribute('aria-selected',String(n===i));b.tabIndex=n===i?0:-1;b.classList.toggle('active',n===i);}panel.replaceChildren(views[i][2]());panel.setAttribute('aria-labelledby',tabs.children[i].id);};
  tabs.replaceChildren(...views.map(([label,count],i)=>{const b=node('button',label+' '+count);b.type='button';b.id='table-tab-'+i;b.setAttribute('role','tab');b.onclick=()=>open(i);
    b.onkeydown=e=>{const to={ArrowRight:i+1,ArrowLeft:i-1,Home:0,End:views.length-1}[e.key];if(to===undefined)return;e.preventDefault();const k=(to+views.length)%views.length;open(k);tabs.children[k].focus();};return b;}));
  $('table-dialog-title').textContent=table.schema+'.'+table.name;$('table-dialog-meta').textContent=(c.engine==='postgres'?'PostgreSQL':'MariaDB')+' · '+(schema.collectedAt?'수집 '+formatDate(schema.collectedAt):'수집 시각 없음')+' · 최신 구조는 탐색기 ↻ 갱신';
  $('table-dialog-ddl').onclick=()=>{$('table-dialog').close();showDdl(c.id,table);};
  open(0);$('table-dialog').showModal();tabs.children[0].focus();
}
// ER diagram from the collected snapshot (no DB call): around a table (1–2 FK steps) or a whole schema.
let erView=null;
function showEr(c,schema,{scope,focus=null}){
  erView={c,schema,scope,focus,selected:focus,hops:focus?1:0};$('er-hops').value=String(erView.hops);
  $('er-dialog').showModal();renderEr();
}
function renderEr(){
  const {c,schema,scope,hops}=erView,tables=schema.tables||[],focus=hops?erView.selected:null;
  const source=hops?tables:tables.filter(t=>t.schema===scope),model=ErDiagram.layout(source,{focus,hops:hops||1});erView.model=model;
  $('er-title').textContent=hops?focus+' 주변':scope+' 전체';
  if(model.tooMany){erView.view=null;$('er-canvas').replaceChildren(node('div','테이블이 '+model.tooMany+'개라 한 화면에 그리지 않습니다(최대 '+model.limit+'개). 테이블 우클릭의 주변 보기를 사용하세요.','empty'));$('er-meta').textContent='';return;}
  $('er-meta').textContent='테이블 '+model.nodes.length+'개 · 관계 '+model.edges.length+'개'+(model.external?' · 범위 밖 참조 '+model.external+'개 생략':'')+' · 수집 '+(schema.collectedAt?formatDate(schema.collectedAt):'시각 없음')+' · 수집한 FK만 표시';
  if(!model.nodes.length){erView.view=null;$('er-canvas').replaceChildren(node('div','표시할 테이블이 없습니다. 탐색기 ↻로 구조를 수집하세요.','empty'));return;}
  const byKey=new Map(tables.map(t=>[t.schema+'.'+t.name,t]));
  erView.view=ErDiagram.mount($('er-canvas'),model,{onSelect:k=>{erView.selected=k;},onOpen:k=>{const t=byKey.get(k);if(t)showTableProperties(c,t,schema);}});
}
$('er-hops').onchange=()=>{if(!erView)return;const hops=Number($('er-hops').value);
  if(hops&&!erView.selected){$('er-hops').value='0';notice('주변 보기는 기준 테이블이 필요합니다. 다이어그램에서 테이블을 먼저 클릭하세요.',true);return;}
  erView.hops=hops;renderEr();};
$('er-zoom-in').onclick=()=>erView?.view?.zoomIn();$('er-zoom-out').onclick=()=>erView?.view?.zoomOut();$('er-fit').onclick=()=>erView?.view?.fit();
$('er-save').onclick=()=>{const model=erView?.model;if(!model?.nodes?.length)return;
  const url=URL.createObjectURL(new Blob([ErDiagram.svg(model)],{type:'image/svg+xml'})),link=document.createElement('a'),stamp=new Date().toISOString().slice(0,19).replace(/[-:T]/g,'');
  link.href=url;link.download='er-'+(erView.hops?erView.selected:erView.scope).replace(/[^\w.-]+/g,'_')+'-'+stamp+'.svg';link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);};
$('er-dialog').addEventListener('close',()=>{erView=null;$('er-canvas').replaceChildren();});
// Icon buttons on a connection row; clicks must not toggle the <summary> they sit in.
const CONNECTION_ICONS={
  connect:'<path d="M9 7V4m6 3V4M7 7h10v4a5 5 0 0 1-10 0zM12 16v4"/>',
  disconnect:'<path d="M9 7V4m6 3V4M7 7h10v4a5 5 0 0 1-10 0zM12 16v4M4 4l16 16"/>',
  refresh:'<path d="M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7"/>',
  settings:'<circle cx="12" cy="12" r="3"/><path d="M12 3v3m0 12v3M3 12h3m12 0h3M5.6 5.6l2.1 2.1m8.6 8.6 2.1 2.1M5.6 18.4l2.1-2.1m8.6-8.6 2.1-2.1"/>'};
function connectionTools(c){
  const box=node('span',undefined,'connection-tools'),active=c.id===state.active;
  for(const [action,label] of [[active?'disconnect':'connect',active?'연결 해제':'연결 (조회 대상으로)'],['refresh','테이블 목록 새로고침'],['settings','연결 설정']]){
    const b=node('button',undefined,'connection-tool connection-'+action);b.type='button';b.title=label;b.setAttribute('aria-label',c.name+' '+label);
    b.innerHTML='<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+CONNECTION_ICONS[action]+'</svg>';
    b.addEventListener('click',e=>{e.preventDefault();e.stopPropagation();connectionAction(c,action);});box.append(b);
  }
  return box;
}
let treeMenuEl=null;
function treeMenu(e,items){treeMenuEl?.remove();const menu=node('div',undefined,'grid-context-menu');menu.setAttribute('role','menu');menu.style.left=e.clientX+'px';menu.style.top=e.clientY+'px';
  for(const [label,fn] of items){const item=node('button',label);item.type='button';item.setAttribute('role','menuitem');item.onclick=()=>{menu.remove();treeMenuEl=null;fn();};menu.append(item);}
  menu.onkeydown=ev=>{if(ev.key==='Escape'){menu.remove();treeMenuEl=null;return;}
    const items=[...menu.children],i=items.indexOf(document.activeElement),to={ArrowDown:i+1,ArrowUp:i-1,Home:0,End:items.length-1}[ev.key];
    if(to!==undefined){ev.preventDefault();items[(to+items.length)%items.length].focus();}};
  document.body.append(menu);treeMenuEl=menu;
  // Keep a long menu inside the window when opened near the bottom/right edge.
  const box=menu.getBoundingClientRect();if(box.bottom>innerHeight)menu.style.top=Math.max(0,innerHeight-box.height-4)+'px';if(box.right>innerWidth)menu.style.left=Math.max(0,innerWidth-box.width-4)+'px';
  menu.firstElementChild.focus();
  setTimeout(()=>document.addEventListener('pointerdown',ev=>{if(treeMenuEl&&!treeMenuEl.contains(ev.target)){treeMenuEl.remove();treeMenuEl=null;}},{once:true}));}
function renderScopeChoices(selected){
  const c=state.detail.connection,root=$('scope-options');root.replaceChildren();
  const choices=[...new Set([...(state.detail.catalog?.schemas||[]),...c.allowedSchemas])].sort();
  if(!choices.length){empty(root,'목록을 불러오면 선택할 범위가 표시됩니다.');return;}
  for(const name of choices){const label=node('label',undefined,'check'),box=node('input');box.type='checkbox';box.value=name;box.checked=selected.has(name);box.disabled=c.engine==='mariadb'&&c.database===name;if(box.disabled)box.checked=true;label.append(box,node('span',name+(box.disabled?' · 기본 DB':'')));root.append(label);}
}
function openScopes(){if(state.busy||state.loadingConnection)return;const pg=state.detail.connection.engine==='postgres';$('scope-title').textContent=pg?'스키마 선택':'DB 선택';$('discover-scopes').textContent=pg?'스키마 목록 불러오기':'DB 목록 불러오기';$('scope-error').textContent='';renderScopeChoices(new Set(state.detail.connection.allowedSchemas));$('scope-dialog').showModal();}
$('select-scopes').onclick=openScopes;
$('discover-scopes').onclick=()=>busy($('discover-scopes'),'조회 가능한 목록을 확인하는 중…',async()=>{
  const selected=new Set(Array.from($('scope-options').querySelectorAll('input:checked'),x=>x.value));$('scope-error').textContent='';
  try{state.detail.catalog=await api(route('/discover-scopes'),{});renderScopeChoices(selected);notice('목록을 불러왔습니다. 조회할 범위를 선택하고 적용하세요.');}
  catch(error){$('scope-error').textContent=error.message;throw error;}
});
$('scope-form').onsubmit=event=>{event.preventDefault();busy($('apply-scopes'),'조회 범위를 저장하는 중…',async()=>{
  const schemas=Array.from($('scope-options').querySelectorAll('input:checked'),x=>x.value);$('scope-error').textContent='';
  try{await api(route('/select-scopes'),{schemas});
    for(const scope of schemas){if(!state.detail.connection.allowedSchemas.includes(scope)){
      expandedBranches.set(state.active+':scope:'+scope,false);expandedBranches.set(state.active+':tables:'+scope,false);
    }}
    $('scope-dialog').close();await loadState();await selectConnection(state.active);
    if(!hasScopes()||state.detail.schema?.collectedAt)notice('조회 범위를 적용했습니다.');
  }catch(error){$('scope-error').textContent=error.message;throw error;}
});};

function formatDate(value){const date=new Date(value);return Number.isNaN(date.getTime())?String(value):date.toLocaleString('ko-KR');}
function renderSources(){const d=state.detail,s=d.sources||{};$('source-root').textContent=d.connection.sourceRoot||'참조 폴더가 설정되지 않았습니다.';$('source-status').textContent=(s.files||[]).length+'개 파일'+(s.indexedAt?' · 수집 '+formatDate(s.indexedAt):'')+' · 변경 '+(s.changed||[]).length+' · 삭제 '+(s.removed||[]).length;const root=$('sources');root.replaceChildren();for(const f of s.files||[])root.append(node('div',typeof f==='string'?f:f.path,'file-item'));for(const f of s.removed||[])root.append(node('div','삭제됨 · '+(typeof f==='string'?f:f.path),'file-item'));if(!root.childNodes.length)empty(root,'문서 경로를 설정한 후 문서를 갱신하세요.');}
function renderNotes(){const root=$('notes-list');root.replaceChildren();for(const note of state.detail.notes||[]){const b=node('button',note.title);b.onclick=()=>{$('note-id').value=note.id;$('note-title').value=note.title;$('note-body').value=note.body;};root.append(b);}$('note-form').reset();}
function renderHistory(){const root=$('history');root.replaceChildren();const history=state.detail.history||[];if(!history.length){empty(root,'아직 실행 기록이 없습니다.');return;}for(const entry of [...history].reverse()){const item=node('div',undefined,'history-item');item.append(node('small',[entry.at||entry.createdAt||entry.timestamp||'',entry.kind||entry.action||'',entry.status||''].filter(Boolean).join(' · ')),node('pre',entry.sql||JSON.stringify(entry,null,2)));if(entry.error)item.append(node('p',entry.error,'error'));root.append(item);}}
async function refreshDetail(){const connection=state.active,version=selectionVersion,epoch=analysisEpoch;const detail=await api('/connections/'+encodeURIComponent(connection));if(connection!==state.active||version!==selectionVersion)return;if(epoch!==analysisEpoch)detail.analysis=state.detail.analysis;const revised=state.detail?.connection.revision!==detail.connection.revision;state.detail=detail;if(revised)invalidateGridEdits();renderSchema();renderHistory();renderRequestHistory();renderAnalysis();syncConversation();}
// source: duplicate an existing connection's settings into a new one (never its password).
function openConnection(edit=false,source=null,k8s=false){if(state.busy||state.loadingConnection)return;const form=$('connection-form');form.reset();$('knowledge-lookup-setting').hidden=!(edit&&state.detail?.knowledgeLookup?.always);$('form-error').textContent='';$('form-test-status').textContent='';const c=edit?state.detail.connection:source;$('form-title').textContent=edit?'연결 설정':source?'연결 복제':k8s?'새 Kubernetes 연결':'새 연결';$('delete-connection').hidden=!edit;if(c){for(const key of ['id','name','company','project','environment','engine','host','port','database','user','tls','caFile','sourceRoot'])if(form.elements[key])form.elements[key].value=c[key]??'';for(const key of ['savePassword','allowWrites'])form.elements[key].checked=!!c[key];form.elements.sourcePaths.value=(c.sourcePaths||[]).join('\n');form.elements.allowedSchemas.value=(c.allowedSchemas||[]).join('\n');form.elements.sshEnabled.checked=!!c.ssh?.enabled;for(const [field,key] of [['sshHost','host'],['sshPort','port'],['sshUser','user'],['sshKeyFile','keyFile']])form.elements[field].value=c.ssh?.[key]??(key==='port'?22:'');form.elements.k8sEnabled.checked=!!c.k8s?.enabled;form.elements.k8sContext.value=c.k8s?.context||'';form.elements.k8sNamespace.value=c.k8s?.namespace||'';form.elements.k8sService.value=c.k8s?.enabled?c.host:'';}else{form.elements.id.value='';form.elements.k8sEnabled.checked=k8s;}if(source&&!edit){form.elements.id.value='';form.elements.name.value=(source.name||'')+' (복사본)';form.elements.savePassword.checked=false;}updateEngineFields();updateK8sFields();$('connection-dialog').showModal();}
function resetOutput(){
  state.preview=null;$('input-choice').hidden=true;
  renderActiveResult();
}
function activeResult(){return state.resultTabs.find(t=>t.id===state.activeResultId);}
function newResultTab(input,table=null){
  const number=++state.resultCounter;
  const tab={id:'result-'+number,title:table?table.schema+'.'+table.name:'조회 '+number,number,input,table,status:'loading',connectionId:state.active,connectionRevision:state.detail.connection.revision,connectionName:state.detail.connection.name};
  state.resultTabs.push(tab);state.activeResultId=tab.id;renderResultTabs();return tab;
}
function removeResultTab(id){
  const index=state.resultTabs.findIndex(t=>t.id===id);if(index<0)return;
  state.resultTabs.splice(index,1);
  if(state.activeResultId===id){
    const fallback=state.resultTabs[Math.min(index,state.resultTabs.length-1)];
    state.activeResultId=(fallback&&fallback.connectionId===state.active)?fallback.id:null;
  }
  renderResultTabs();
}
async function activateResultTab(id){
  const tab=state.resultTabs.find(t=>t.id===id);if(!tab)return false;
  if(tab.connectionId!==state.active){
    await selectConnection(tab.connectionId);
    if(state.active!==tab.connectionId)return false;
  }
  state.activeResultId=id;renderResultTabs();$(id)?.focus();return true;
}
function renderResultTabs(){
  const root=$('result-tabs');root.replaceChildren();
  for(const t of state.resultTabs){
    const group=node('div',undefined,'result-tab'+(t.id===state.activeResultId?' active':''));
    const kind=t.table?'table':t.response?.inputType||'query';group.dataset.kind=kind;
    const button=node('button',undefined,'result-tab-select');
    const icon=node('span',kind==='table'?'▦':kind==='natural'?'◇':'SQL','result-tab-icon');icon.setAttribute('aria-hidden','true');
    const label=t.table?t.table.name:t.scriptLabel||(kind==='natural'?t.input.replace(/\s+/g,' ').trim():'조회 '+t.number);
    const labels=node('span',undefined,'result-tab-labels');const _multiConn=state.resultTabs.some(t2=>t2.connectionId!==t.connectionId);const _ctx=(t.table?t.table.schema:kind==='natural'?'자연어':'SQL 쿼리')+(_multiConn?' · '+(t.connectionName||t.connectionId):'');labels.append(node('span',label,'result-tab-name'),node('small',_ctx,'result-tab-context'));
    button.append(icon,labels);
    if(t.status==='loading'||t.status==='error')button.append(node('span',t.status==='loading'?'…':'!','result-tab-status'));
    button.setAttribute('aria-label',t.title+(t.status==='loading'?' · 처리 중':t.status==='error'?' · 실패':''));
    button.id=t.id;button.setAttribute('role','tab');button.setAttribute('aria-controls','result-panel');
    button.setAttribute('aria-selected',String(t.id===state.activeResultId));button.tabIndex=t.id===state.activeResultId?0:-1;
    button.title=(t.connectionName||state.detail?.connection.name||'')+' · '+t.title+'\n'+(t.input||'');
    button.onclick=async()=>{if(state.busy||state.loadingConnection)return;await activateResultTab(t.id);};
    button.onkeydown=async event=>{
      if(state.busy||state.loadingConnection)return;
      const index=state.resultTabs.indexOf(t),count=state.resultTabs.length;
      const next={ArrowRight:(index+1)%count,ArrowLeft:(index+count-1)%count,Home:0,End:count-1}[event.key];
      if(next!==undefined){event.preventDefault();await activateResultTab(state.resultTabs[next].id);}
    };
    const close=node('button','×','close-result-tab');close.setAttribute('aria-label',t.title+' 탭 닫기');
    close.onclick=async()=>{
      if(state.busy||state.loadingConnection)return;
      if(!discardGridPrompt(t))return;
      const idx=state.resultTabs.findIndex(t2=>t2.id===t.id);if(idx<0)return;
      const wasActive=state.activeResultId===t.id,siblings=[...state.resultTabs];
      removeResultTab(t.id);
      if(wasActive){const remaining=siblings.filter(t2=>t2.id!==t.id);const fallbackId=remaining[Math.min(idx,remaining.length-1)]?.id||null;if(fallbackId)await activateResultTab(fallbackId);}
      else if(state.activeResultId)$(state.activeResultId)?.focus();
    };
    group.append(button,close);root.append(group);
  }
  renderActiveResult();syncConversation();
  const active=root.querySelector('.result-tab.active');
  if(active){const a=active.getBoundingClientRect(),r=root.getBoundingClientRect();if(a.right>r.right)root.scrollLeft+=a.right-r.right;else if(a.left<r.left)root.scrollLeft-=r.left-a.left;}
}
function renderActiveResult(){
  renderMainContext();
  const tab=activeResult();
  const _cc=state.detail?.connection;$('continue-result').hidden=!tab?.response?.result||tab.response.explain||!_cc||tab.connectionId!==_cc.id||tab.connectionRevision!==_cc.revision;
  $('result-edit-hint').hidden=true;$('result-title').textContent=tab?.title||'조회 결과';$('result-meta').textContent='';
  $('request-feedback').hidden=true;$('refresh-table').hidden=true;$('result-pager').hidden=true;
  $('export-download').hidden=true;$('result-download').hidden=true;$('result-filter').hidden=true;$('count-rows').hidden=true;
  $('answer-text').textContent='';$('generated-sql').textContent='';state.generatedSql='';
  $('result-panel').removeAttribute('aria-labelledby');$('result-panel').setAttribute('aria-busy',String(tab?.status==='loading'));
  if(!tab){empty($('results'),'조회할 때마다 새 결과 탭이 열립니다.');return;}
  $('result-panel').setAttribute('aria-labelledby',tab.id);
  if(tab.status==='loading'){empty($('results'),'요청을 처리하는 중…');return;}
  if(tab.status==='error'){empty($('results'),tab.error);return;}
  const response=tab.response;
  $('request-feedback').hidden=false;
  $('results').classList.toggle('explain-result',Boolean(response.explain));
  const label=response.explain?'실행 계획 (EXPLAIN · 조회는 실행하지 않음)':response.export?(response.export.migration?'마이그레이션 SQL':'INSERT 추출'):response.inputType==='sql'?'SQL 실행':'자연어 → '+(response.sql?'SQL':'답변');
  $('answer-text').textContent=label+(response.message?.text?' · '+response.message.text:'');
  state.generatedSql=response.export?response.export.tables.map(t=>t.sql+';').join('\n\n'):response.formattedSql||response.sql||'';$('generated-sql').textContent=state.generatedSql;
  $('edit-generated').hidden=Boolean(response.export);
  $('generated-details').hidden=!state.generatedSql;$('generated-details').open=false;
  if(response.result){
    showResult(response.result);
    const whole=sortable(tab)&&!response.explain;$('download-all').hidden=!whole;for(const o of $('download-all').children)o.disabled=!whole;
    $('count-rows').hidden=!whole||tab.totalRows!=null||!(response.result.truncated||response.result.offset);
    if(tab.totalRows!=null)$('result-meta').textContent+=' · 전체 '+BigInt(tab.totalRows).toLocaleString()+'행';
    $('result-filter').hidden=!sortable(tab)||Boolean(response.explain);$('result-filter').classList.toggle('active',Boolean(tab.filter));$('result-filter-input').value=tab.filterDraft??tab.filter??'';$('result-download').hidden=!response.result.columns?.length;$('result-download').value='';
    if(response.export){
      const migration=Boolean(response.export.migration),saveLabel=migration?'마이그레이션 .sql 저장':'INSERT .sql 저장';$('export-download').title=saveLabel;$('export-download').setAttribute('aria-label',saveLabel);
      $('export-download').hidden=false;$('result-edit-hint').hidden=false;
      $('result-edit-hint').textContent=(migration?'DDL + INSERT · ':'')+response.export.tables.map(t=>t.schema+'.'+t.table+' '+t.rowCount+'행').join(' · ')+' · 파일 생성만 완료, DB 미적용 · 대상 DB의 제약·실행 순서·시퀀스는 별도 확인';
    }
    const page=response.result,offset=page.offset||0;
    if(!response.export&&tab.sql&&(offset||page.truncated)){
      $('result-pager').hidden=false;$('page-range').textContent=(page.rowCount?(offset+1)+'–'+(offset+page.rowCount)+'행':'더 이상 행이 없습니다')+(page.truncated?' · 다음 행 있음':' · 마지막');
      $('page-prev').disabled=!offset;$('page-next').disabled=!page.truncated;
    }
    if(tab.filter)$('result-meta').textContent+=' · 필터 적용';
    if(tab.table){$('result-meta').textContent+=(tab.sort?' · 정렬 적용':tab.table.primaryKey?.length?' · 기본키 순':' · 순서 미지정');$('refresh-table').hidden=false;}
  }else empty($('results'),response.hasPreview?'변경 미리보기 요청입니다. 다시 실행하면 새 미리보기를 확인할 수 있습니다.':'실행된 조회는 없습니다. 아래 답변을 확인해 주세요.');
}
function showPreview(p,cell=null){
  state.preview=p;state.previewCell=cell;state.previewScript=null;
  $('preview-confirm-name-row').hidden=!p.requiresConfirmName;$('preview-confirm-name').value='';$('preview-confirm-name-label').textContent='운영 DB입니다. 적용하려면 연결 이름 “'+state.detail.connection.name+'”을 입력하세요.';
  $('cell-preview-change').hidden=!cell||Boolean(cell.grid);
  if(cell&&!cell.grid){$('cell-preview-column').textContent=cell.column;$('cell-before').textContent=cell.original===null?'NULL':cell.original===''?'(빈 문자열)':cell.original;$('cell-after').textContent=cell.value===null?'NULL':cell.value===''?'(빈 문자열)':cell.value;}
  $('preview-context').textContent=state.detail.connection.name+' · '+(envNames[state.detail.connection.environment]||'')+' · '+(p.kind==='script'?'스크립트 '+p.statementCount+'문장 · 대상 '+p.rowCount+'행':p.kind==='ddl'||p.kind==='restore'?(p.kind==='ddl'?'구조 변경 ':'')+p.action+(p.destructive?' · 데이터 삭제':''):p.kind+' · 대상 '+p.rowCount+'행');
  $('preview-sql').textContent=p.sql;$('preview-notice').textContent=p.notice||'표시된 변경 대상을 확인하세요. 적용 시 대상을 다시 검증합니다.';
  renderTable($('preview-rows'),p);$('preview-expiry').textContent='승인 유효 기한: '+formatDate(p.expiresAt);$('preview-error').textContent='';$('preview-dialog').showModal();
}
function displayResponse(response,tab){
  if(response.needsInputType){removeResultTab(tab.id);$('input-choice').hidden=false;notice(response.message);return;}
  // Result edit snapshots stay in memory; write approval tokens never belong to tabs.
  tab.response={inputType:response.inputType,sql:response.sql,pageSql:response.pageSql,formattedSql:response.formattedSql,message:response.message,result:response.result,export:response.export,hasPreview:Boolean(response.preview)};
  tab.status='success';tab.sort=null;tab.filter=null;tab.filterDraft=null;tab.totalRows=null;if(response.sql)tab.sql=response.sql;
  if(!tab.table)tab.title=response.export?(response.export.migration?'마이그레이션 SQL ':'INSERT 추출 ')+tab.number:response.inputType==='natural'?'자연어 조회 '+tab.number:'SQL 조회 '+tab.number;
  renderResultTabs();
  if(response.preview)showPreview(response.preview);
  notice(response.historyWarning||response.result?.auditWarning||(response.preview?'변경 미리보기입니다. 아직 적용하지 않았습니다.':'요청을 처리했습니다.'));
}
$('export-download').onclick=()=>{
  const output=activeResult()?.response?.export;if(!output)return;
  const url=URL.createObjectURL(new Blob([output.script],{type:'application/sql;charset=utf-8'}));
  const link=document.createElement('a');link.href=url;link.download=output.filename||'db-workbench-export.sql';link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
};
// The selection, or else the statement under the cursor, in the active editor tab.
function currentStatement(){const input=$('request-input');return SqlCompletion.statementAt(state.detail?.connection?.engine||'mariadb',input.value,input.selectionStart,input.selectionEnd);}
const lineOf=(text,index)=>text.slice(0,index).split('\n').length;
function markRun(statement,label,action=null){
  const text=$('request-input').value,a=lineOf(text,statement.from),b=lineOf(text,statement.to),info=$('editor-run-info');
  info.replaceChildren((label||(statement.selection?'선택 영역':'문장')+' 실행')+': '+(a===b?a+'행':a+'–'+b+'행')+' · '+sheets.title());
  if(action){const button=node('button',action.label,'quiet editor-run-action');button.type='button';button.onclick=action.run;info.append(' ',button);}
}
// Natural-language blocks run from the editor: the question's tab and position, so its final SQL (now, or after the
// right-hand conversation) is written under it. Kept per conversation for this session only.
const editorQuestions=new Map();
function writeAnswer(origin,sql){
  const at=new Date().toLocaleString('ko-KR',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false});
  const r=sheets.writeBack(origin.tabId,origin.question,origin.near,sql,at+' · '+(origin.turns>1?'대화 '+origin.turns+'회':'바로 생성'));
  if(r)$('editor-run-info').textContent=r.found?'AI SQL을 질문 아래에 적었습니다 · '+r.tab+' · 같은 질문을 다시 실행하면 이 SQL을 씁니다':'질문을 찾지 못해 질문과 AI SQL을 '+r.tab+' 끝에 붙였습니다';
}
// Replace a range of the editor as one edit so ⌘/Ctrl+Z restores the original.
function replaceRange(from,to,text){const input=$('request-input');input.focus();input.setSelectionRange(from,to);if(!document.execCommand('insertText',false,text))input.setRangeText(text,from,to,'end');sheets.changed();}
// Formatting only: the server pretty-prints in the connection's dialect and never validates or runs the SQL.
$('format-request').onclick=async()=>{
  const input=$('request-input'),statement=currentStatement();if(state.busy||state.loadingConnection||!state.active)return;
  if(!statement){notice('정렬할 SQL에 커서를 두거나 선택하세요.',true);return;}const before=input.value;
  try{const r=await api(route('/format'),{sql:statement.text});if(input.value!==before)return;if(r.sql===statement.text){notice('이미 정렬된 SQL입니다.');return;}
    replaceRange(statement.from,statement.to,r.sql);notice('SQL을 정렬했습니다. 실행하지 않았습니다. ⌘ / Ctrl + Z로 되돌릴 수 있습니다.');}
  catch(error){notice(error.message,true);}
};
$('request-input').addEventListener('keydown',e=>{if(!e.isComposing&&(e.metaKey||e.ctrlKey)&&e.shiftKey&&e.key.toLowerCase()==='f'){e.preventDefault();$('format-request').click();}});
$('save-sql').onclick=()=>{
  const sql=$('request-input').value;if(!sql.trim()){notice('저장할 내용이 없습니다.',true);return;}
  const url=URL.createObjectURL(new Blob([sql.endsWith('\n')?sql:sql+'\n'],{type:'application/sql;charset=utf-8'})),link=document.createElement('a'),name=sheets.title().replace(/[\\/:*?"<>|]+/g,'_');
  link.href=url;link.download=(/\.sql$/i.test(name)?name:name+'.sql');link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);notice('“'+sheets.title()+'” 탭을 .sql 파일로 저장했습니다.');
};
// Cancel bypasses the server's connection lock; the running read then fails with a cancellation message.
$('cancel-query').onclick=async()=>{
  if(!state.busy||!state.active)return;const button=$('cancel-query');button.disabled=true;
  try{const r=await api(route('/cancel-query'),{});notice(r.cancelled?'조회 취소를 요청했습니다.':'지금 실행 중인 DB 조회가 없습니다. AI 응답 등 다른 단계는 취소되지 않습니다.',!r.cancelled);}
  catch(error){notice('조회를 취소하지 못했습니다: '+error.message,true);}finally{button.disabled=false;}
};
// EXPLAIN without ANALYZE: the server validates the SQL like a read and returns the optimizer plan in a new tab.
$('explain-request').onclick=()=>{
  const statement=currentStatement(),sql=statement?.text||'';if(state.busy||state.loadingConnection)return;
  if(!sql){notice('실행 계획을 볼 조회 SQL에 커서를 두거나 선택하세요.',true);return;}markRun(statement);if(!hasScopes()){notice('탐색기에서 조회할 DB 또는 스키마를 먼저 선택하세요.',true);return;}
  return busy($('explain-request'),'실행 계획을 확인하는 중… 조회는 실행하지 않습니다.',async()=>{
    resetOutput();switchToQuery();const tab=newResultTab(sql);tab.scriptLabel='실행 계획 '+tab.number;tab.title=tab.scriptLabel;
    try{
      const result=await api(route('/explain'),{sql});
      tab.gridWidths=result.columns.map(()=>result.columns.length===1?900:160);
      tab.response={inputType:'sql',sql:result.sql,formattedSql:result.sql,result,explain:true};tab.status='success';renderResultTabs();renderActiveResult();
      notice('실행 계획입니다. 조회는 실행하지 않았습니다.');
    }catch(error){tab.status='error';tab.error=error.message;renderResultTabs();renderActiveResult();throw error;}
  });
};
$('result-filter-input').oninput=e=>{const tab=activeResult();if(tab)tab.filterDraft=e.target.value;};
$('result-filter').onsubmit=e=>{e.preventDefault();const tab=activeResult();if(!tab)return;const text=$('result-filter-input').value.trim();
  if(!text&&!tab.filter){notice('필터 조건을 입력하세요.',true);return;}requery(tab,{sort:tab.sort,filter:text||null},text?'필터를 적용하여 다시 조회하는 중…':'필터를 지우고 다시 조회하는 중…');};
$('result-filter-clear').onclick=()=>{const tab=activeResult();if(!tab)return;$('result-filter-input').value='';tab.filterDraft=null;if(tab.filter)requery(tab,{sort:tab.sort,filter:null},'필터를 지우고 다시 조회하는 중…');};
$('result-download').onchange=e=>{const format=e.target.value;e.target.value='';if(format.startsWith('all-'))downloadAll(format.slice(4));else if(format)downloadResult(format);};
const tabQuery=tab=>({sql:tab.response.pageSql||tab.sql,...(tab.filter?{filter:tab.filter}:{})});
function usableTab(tab){if(!tab||!sortable(tab)||state.busy||state.loadingConnection)return false;if(tab.connectionId!==state.active||tab.connectionRevision!==state.detail?.connection.revision){notice('연결이 바뀌어 다시 조회할 수 없습니다. 다시 실행하세요.',true);return false;}return true;}
$('count-rows').onclick=()=>{const tab=activeResult();if(!usableTab(tab))return;
  return busy($('count-rows'),'전체 결과의 행 수를 세는 중…',async()=>{const r=await api(route('/count'),tabQuery(tab));tab.totalRows=r.rowCount;if(activeResult()===tab)renderActiveResult();notice('전체 '+BigInt(r.rowCount).toLocaleString()+'행'+(tab.filter?' (필터 적용)':'')+' · 지금 기준');});};
// The server streams every row (chunked); an interrupted stream rejects here instead of saving a partial file.
function downloadAll(format){
  const tab=activeResult();if(!usableTab(tab))return;
  return busy(document.createElement('button'),'전체 결과를 '+format.toUpperCase()+'로 내려받는 중… 최대 5분·1,000,000행 · 조회 취소로 멈출 수 있습니다.',async()=>{
    const response=await fetch('/api'+route('/export-stream'),{method:'POST',headers:{'X-DB-Workbench':'1','Content-Type':'application/json'},body:JSON.stringify({...tabQuery(tab),format,...(tab.sort?{sort:tab.sort}:{})})});
    if(!response.ok){let message='전체 내보내기를 시작하지 못했습니다.';try{message=(await response.json()).error||message;}catch{}throw new Error(message);}
    let blob;try{blob=await response.blob();}catch{throw new Error('전체 내보내기가 중간에 멈춰 파일을 저장하지 않았습니다(조회 취소·5분 제한·1,000,000행 초과·연결 오류). 원인은 감사 기록에서 확인하세요.');}
    const url=URL.createObjectURL(blob),link=document.createElement('a'),stamp=new Date().toISOString().slice(0,19).replace(/[-:T]/g,'');
    link.href=url;link.download=(tab.table?tab.table.name:'db-workbench-result')+'-all-'+stamp+'.'+format;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
    notice('전체 결과를 '+format.toUpperCase()+' 파일로 저장했습니다'+(tab.filter?' (필터 적용)':'')+'.');
  });
}
// Paging re-runs the tab's validated SQL with an offset; rows never go to the AI.
function pageResult(direction){
  const tab=activeResult(),result=tab?.response?.result,sql=tab?.response?.pageSql||tab?.sql;if(!result||!sql||state.busy||state.loadingConnection)return;
  if(tab.connectionId!==state.active||tab.connectionRevision!==state.detail?.connection.revision){notice('연결이 바뀌어 이어서 조회할 수 없습니다. 다시 실행하세요.',true);return;}
  if(!discardGridPrompt(tab))return;
  const offset=Math.max(0,(result.offset||0)+direction*500);
  return busy($(direction>0?'page-next':'page-prev'),'다음 행을 조회하는 중…',async()=>{
    const page=await api(route('/query'),{sql,offset,...(tab.sort?{sort:tab.sort}:{}),...(tab.filter?{filter:tab.filter}:{})});
    if(!tab.response)return;tab.response.result=page;tab.grid=null;if(activeResult()===tab){renderActiveResult();$('results').scrollTop=0;}
    notice(tab.sort||/\border\s+by\b/i.test(sql)?'':'정렬 조건(ORDER BY)이 없어 페이지 사이 행 순서가 보장되지 않습니다.');
  });
}
// A local .sql file is read in the browser and sent to this app only; it runs through the same script preview.
$('open-sql-file').onclick=()=>{if(state.busy||state.loadingConnection)return;if(!hasScopes()){notice('탐색기에서 조회할 DB 또는 스키마를 먼저 선택하세요.',true);return;}$('sql-file-input').value='';$('sql-file-input').click();};
$('sql-file-input').onchange=async()=>{
  const file=$('sql-file-input').files[0];if(!file)return;
  if(file.size>2*1024*1024){notice('SQL 파일은 2MB까지 실행할 수 있습니다.',true);return;}
  const sql=await file.text();$('sql-file-input').value='';
  // Files that fit a tab open for editing; larger ones run directly as before (preview before any write).
  if(sql.length<=200000){if(sheets.add(file.name.replace(/\.sql$/i,''),sql))notice(file.name+'을 새 편집기 탭으로 열었습니다. 아직 실행하지 않았습니다.');return;}
  return performRequest($('open-sql-file'),'script-file',{input:'[SQL 파일] '+file.name,sql,filename:file.name,inputType:'sql',connectionRevision:state.detail.connection.revision});
};
$('page-next').onclick=()=>pageResult(1);$('page-prev').onclick=()=>pageResult(-1);
function switchToQuery(){document.querySelector('[data-tab="query"]').click();}
let requestProgressTimer=null,requestProgressPoll=null,requestProgressDismiss=null,requestProgressGeneration=0;
function beginRequestProgress(inputType){
  clearInterval(requestProgressTimer);clearTimeout(requestProgressPoll);clearTimeout(requestProgressDismiss);
  const generation=++requestProgressGeneration,progressId=crypto.randomUUID(),cid=state.active;
  async function poll(){
    try{
      const status=await api('/connections/'+encodeURIComponent(cid)+'/request-progress',{progressId});
      if(generation!==requestProgressGeneration||cid!==state.active)return;
      const label=status.steps.at(-1)?.label;if(label&&$('request-progress-label').textContent!==label)$('request-progress-label').textContent=label;
    }catch(error){/* The original request remains authoritative if progress is unavailable. */}
    if(generation===requestProgressGeneration&&cid===state.active)requestProgressPoll=setTimeout(poll,700);
  }
  requestProgressPoll=setTimeout(poll,250);
  const start=performance.now(),root=$('request-progress');root.hidden=false;root.classList.remove('is-leaving');root.dataset.state='pending';
  $('request-progress-label').textContent=inputType==='sql'?'SQL 실행 결과를 기다리는 중…':'질문을 전달했습니다. AI 응답·실행 결과를 기다리는 중…';
  const tick=()=>{$('request-progress-time').textContent=Math.floor((performance.now()-start)/1000)+'초 경과';};tick();requestProgressTimer=setInterval(tick,1000);return progressId;
}
function endRequestProgress(label,failed=false){
  requestProgressGeneration++;clearTimeout(requestProgressPoll);
  clearInterval(requestProgressTimer);requestProgressTimer=null;
  const root=$('request-progress'),generation=requestProgressGeneration;
  root.dataset.state=failed?'error':'done';$('request-progress-label').textContent=label;
  clearTimeout(requestProgressDismiss);
  requestProgressDismiss=setTimeout(()=>{
    if(generation!==requestProgressGeneration)return;root.classList.add('is-leaving');
    requestProgressDismiss=setTimeout(()=>{if(generation===requestProgressGeneration)root.hidden=true;},200);
  },1800);
}
async function performRequest(button,action,payload,origin=null){
  await busy(button,'요청을 처리하는 중… 필요한 대상 확인 후 최종 결과까지 이어갑니다.',async()=>{
    resetOutput();switchToQuery();const input=payload.input;conversation.begin(input,payload,button.id==='run-conversation');const progressId=beginRequestProgress(payload.inputType);
    try{
      const response=await api(route('/'+action),{...payload,progressId});conversation.end();
      endRequestProgress(response.needsInputType?'입력 종류를 선택해 주세요.':response.preview?'변경 미리보기가 준비되었습니다.':response.result?'조회 결과가 도착했습니다.':'답변이 도착했습니다.');
      if(response.needsInputType){$('input-choice').hidden=false;notice(response.message);return;}
      if(response.inputType==='natural'&&response.message){
        state.detail.messages=[...(state.detail.messages||[]),{role:'user',text:input,requestId:response.requestId},response.message];syncConversation();
        const conversationId=response.message.conversationId,question=origin||(button.id==='run-conversation'?editorQuestions.get(conversationId):null);
        if(question){if(!origin)question.turns++;if(conversationId)editorQuestions.set(conversationId,question);if(response.message.sql)writeAnswer(question,response.formattedSql||response.message.sql);}
      }
      if(response.script){
        if(response.results)showScriptResults(response,input);
        if(response.preview){showPreview(response.preview);state.previewScript={reads:response.script.reads,label:input};if(response.script.skipped.length)$('preview-notice').textContent+=' DDL '+response.script.skipped.length+'개 문장('+response.script.skipped.map(x=>x.index+'번').join(', ')+')은 실행하지 않습니다.';if(response.script.reads.length)$('preview-notice').textContent+=' 조회 '+response.script.reads.length+'개는 적용 후 실행합니다.';}
        notice((response.preview?'변경 '+response.preview.statementCount+'개 문장의 미리보기입니다. 아직 적용하지 않았습니다.':'조회 '+response.results.length+'개를 실행했습니다.')+(response.script.skipped.length?' DDL '+response.script.skipped.length+'개 문장은 실행하지 않았습니다.':''));
      }
      else if(response.result){const tab=newResultTab(input);tab.requestId=response.requestId;displayResponse(response,tab);}
      else{
        if(response.inputType==='natural')conversation.show('conversation');
        if(response.preview)showPreview(response.preview);
        notice(response.historyWarning||(response.preview?'변경 미리보기입니다. 아직 적용하지 않았습니다.':'대화에 답변이 도착했습니다.'));
      }
      if(response.inputType==='natural'&&button.id==='run-conversation')$('conversation-input').value='';
      conversation.received(response);
    }catch(error){
      endRequestProgress('요청을 완료하지 못했습니다. 오류 안내를 확인해 주세요.',true);conversation.end();
      if(error.inputType==='natural'||payload.inputType==='natural'||button.id==='run-conversation')conversation.fail(input,error.message);
      else conversation.home(true);
      throw error;
    }
    finally{try{await refreshDetail();}catch(error){notice('대화와 히스토리를 갱신하지 못했습니다: '+error.message,true);}}
  });
}
// Several statements: one result tab per SELECT, in script order.
function showScriptResults(response,label,prefix='SQL'){
  const items=response.results||[];
  items.forEach((item,i)=>{const tab=newResultTab(label);tab.requestId=response.requestId;displayResponse({inputType:'sql',requestId:response.requestId,sql:item.sql,pageSql:item.sql,result:item.result},tab);tab.scriptLabel=prefix+' '+(i+1)+'/'+items.length;tab.title=tab.scriptLabel+' · '+tab.number;});
  renderResultTabs();
}
function resultContext(){
  const tab=activeResult();
  return {contextRequestId:tab?.response?.inputType==='natural'?tab.requestId||null:null,viewContext:currentView(),resultTabId:validExportTab(tab)?tab.id:null};
}
function validExportTab(tab){const c=state.detail?.connection;return Boolean(tab?.response?.export&&c&&tab.connectionId===c.id&&tab.connectionRevision===c.revision);}
function presentExistingExport(input,side){
  // Deliberately narrow: conditions, targets, edits and new extraction requests follow the normal workflow.
  const text=input.trim().replace(/[.!?。！？]+$/,'').replace(/\s+/g,' ');
  if(!/^(?:(?:이|그|저|현재|기존|생성된) (?:결과|INSERT(?: 쿼리)?|쿼리)(?:를|을)? )?(?:INSERT(?: 쿼리)?(?:를|을)? )?(?:텍스트|코드 ?블록)(?:로|으로) (?:뽑아줘|보여줘|줘|출력해줘|복사하게 보여줘)$/.test(text))return false;
  const context=side?conversation.context:null;
  let tab;
  if(side){
    if(context.resultTabId)tab=state.resultTabs.find(t=>t.id===context.resultTabId);
    else if(context.contextRequestId){const matches=state.resultTabs.filter(t=>t.requestId===context.contextRequestId&&t.connectionId===state.active&&t.response?.export);if(matches.length===1)tab=matches[0];}
  }else if(!mainFresh)tab=activeResult();
  if(tab&&!tab.response?.export){if(!text.includes('INSERT'))return false;tab=null;}
  const error=validExportTab(tab)?null:'참조할 INSERT 결과가 없거나 대상이 변경되었습니다. 사용할 INSERT 결과에서 “이 결과로 이어서 질문”을 선택하세요.';
  conversation.presentExport(input,error?null:tab.id,error);
  notice(error||'기존 INSERT 원문을 표시했습니다. 새 조회나 AI 호출은 하지 않았습니다.',Boolean(error));return true;
}
function submitRequest(inputType='auto',side=false,text=null,origin=null){
  if(state.busy||state.loadingConnection)return;
  if(!hasScopes()){notice('탐색기에서 조회할 DB 또는 스키마를 먼저 선택하세요.',true);return;}
  let input=side?$('conversation-input').value:text;
  if(input===null){
    const statement=currentStatement();if(!statement){notice('실행할 문장이 없습니다. 커서를 문장 안에 두거나 실행할 부분을 선택하세요.',true);return;}
    input=statement.text;origin={tabId:sheets.activeId(),question:input,near:statement.from,turns:1};
    // A question that already has its AI SQL right below it runs that SQL (as edited) without calling the AI.
    const saved=inputType==='auto'&&sheets.answerAfter($('request-input').value,input,statement.to);
    if(saved){
      markRun(saved,'저장된 AI SQL 실행 · AI 호출 없음',{label:'AI에 새로 질문',run:()=>submitRequest('natural',false,origin.question,{...origin,turns:1})});
      return performRequest($('run-request'),'execute',{input:saved.text,provider:$('provider').value,inputType:'sql',connectionRevision:state.detail.connection.revision,contextRequestId:null,viewContext:null});
    }
    markRun(statement);
  }
  if(inputType!=='sql'&&presentExistingExport(input,side))return;
  const context=side?conversation.context:{contextRequestId:null,viewContext:inputType!=='sql'&&!mainFresh?currentView():null};
  state.selectedTable=null;renderSchema();
  return performRequest($(side?'run-conversation':'run-request'),'execute',{input,provider:$('provider').value,inputType:side?'natural':inputType,connectionRevision:state.detail.connection.revision,contextRequestId:context.contextRequestId,viewContext:context.viewContext},side?null:origin);
}

function browseTable(table,button){
  if(state.busy||state.loadingConnection)return;
  state.selectedTable=table;renderSchema();
  return busy(button,'테이블의 처음 500행을 읽는 중…',async()=>{
    resetOutput();switchToQuery();
    const tab=newResultTab(table.schema+'.'+table.name,table);
    try{
      const response=await api(route('/browse'),{schema:table.schema,table:table.name});
      tab.input=response.sql;displayResponse(response,tab);conversation.received(response);
    }catch(error){tab.status='error';tab.error=error.message;renderResultTabs();throw error;}
    finally{try{await refreshDetail();}catch(error){notice('히스토리를 갱신하지 못했습니다: '+error.message,true);}}
  });
}
function renderRequestHistory(){
  const root=$('request-history');root.replaceChildren();
  const entries=state.detail?.requests||[];
  if(!entries.length){empty(root,'SQL이나 자연어 요청을 실행하면\n여기에 기록됩니다.');return;}
  const statuses={success:'완료',error:'실패',preview:'변경 미리보기',pending:'처리 상태 미확인'};
  for(const e of [...entries].reverse()){
    const item=node('div',undefined,'request-entry'),button=node('button',undefined,'request-load');
    const changed=e.connectionRevision!==state.detail.connection.revision;
    button.append(node('small',formatDate(e.at)+' · '+(e.inputType==='natural'?'자연어':'SQL')+' · '+(statuses[e.status]||e.status)),node('span',e.input,'request-text'));
    button.title='원문을 입력창에 불러오기';
    button.onclick=()=>{
      if(state.busy||state.loadingConnection)return;
      loadEditor(e.input);if(e.provider&&state.providers[e.provider]){$('provider').value=e.provider;syncProviderPickers();}
      notice(changed?'원문을 불러왔습니다. 연결 설정이 변경된 기록이므로 대상 DB를 확인한 뒤 실행하세요.':'원문을 입력창에 불러왔습니다. 실행 버튼을 누르면 조회합니다.');
    };
    item.append(button);
    const diagnostics=window.RequestDiagnostics.render(e.diagnostics);if(diagnostics)item.append(diagnostics);
    if(e.inputType==='natural'){
      const replay=node('button','당시 문맥으로 재실행','quiet');
      replay.disabled=changed;
      replay.onclick=()=>{if(!state.busy&&!state.loadingConnection)performRequest(replay,'replay',{requestId:e.id,input:e.input});};
      item.append(replay);
    }
    if(changed)item.append(node('small','연결 설정 변경됨 · 복사 후 대상을 확인하세요.'));
    if(e.error)item.append(node('p',e.error,'error'));
    if(e.inputType==='natural'&&e.sql){
      const detail=node('details'),sql=node('button',undefined,'history-sql-load');sql.type='button';
      sql.setAttribute('aria-label','당시 생성된 SQL을 입력창으로 가져오기');
      sql.append(node('pre',e.formattedSql||e.sql),node('span','↙ 클릭하여 입력창으로 가져오기','history-sql-hint'));
      sql.onclick=()=>{if(state.busy||state.loadingConnection)return;loadEditor(e.formattedSql||e.sql);notice(changed?'SQL을 불러왔습니다. 연결 설정이 변경된 기록이므로 대상 DB를 확인한 뒤 실행하세요.':'SQL을 입력창에 불러왔습니다. 실행 버튼을 누르면 조회합니다.');};
      detail.append(node('summary','당시 생성된 SQL'),sql);item.append(detail);
    }
    root.append(item);
  }
}
let analysisTimer=null,analysisEpoch=0;
function renderAnalysis(reset=false){
  clearTimeout(analysisTimer);if(reset)analysisEpoch++;
  const analysis=state.detail?.analysis||{scopes:[],job:{state:'idle'}};
  const guidance=analysis.guidance;
  $('analysis-guidance').hidden=!guidance?.show;
  $('analysis-guidance-text').textContent=guidance?.needsScopes?'먼저 사용할 DB·스키마 범위를 선택하세요. 선택한 범위의 구조만 분석합니다.':'선택한 AI로 테이블·컬럼·관계 후보를 분석하고, 업무 의미가 모호하면 질문을 정리합니다. 실제 데이터 행은 전송하지 않습니다. 아래에서 범위를 확인한 뒤 자동 분석을 시작하세요.';
  if(!guidance?.needsScopes&&analysis.scopes.some(s=>s.needsQualityUpdate))$('analysis-guidance-text').textContent='기존 문서의 관계·조회 범위·예외 항목을 보완하려면 재분석하세요. 기존 문서와 승인한 기억은 유지됩니다.';
  $('review-analysis').textContent=guidance?.needsScopes?'DB·스키마 선택':'분석 범위 선택';
  const interviews=analysis.interviews||[],interviewRoot=$('analysis-interviews');interviewRoot.replaceChildren();$('analysis-interview-section').hidden=!interviews.length;
  // A bounded box in the narrow chat column: one folded row per table (opening one closes the others), finished
  // tables behind 완료 n개 보기, so the conversation below stays in reach however many questions there are.
  const pending=q=>!q.answered&&!q.skipped,groups=new Map();
  for(const q of interviews){const key=q.scope+'.'+q.table;if(!groups.has(key))groups.set(key,[]);groups.get(key).push(q);}
  const blocked=state.busy||state.loadingConnection,action=(label,run,cls='quiet')=>{const b=node('button',label,cls);b.type='button';b.disabled=blocked;b.onclick=()=>run(b);return b;};
  const ordered=[...groups].sort((a,b)=>(b[1].some(pending)-a[1].some(pending))||a[0].localeCompare(b[0]));
  const open=ordered.filter(([,items])=>items.some(pending)),finished=ordered.length-open.length,remaining=interviews.filter(pending).length;
  $('analysis-interview-count').textContent=remaining?'남은 '+remaining+' · 테이블 '+open.length+'개':'모두 확인함';
  const multiSchema=new Set(interviews.map(q=>q.scope)).size>1;
  for(const [name,items] of interviewShowDone?ordered:open){
    const left=items.filter(pending),done=items.filter(q=>!pending(q)),group=node('details',undefined,'interview-group'),summary=node('summary');
    group.open=interviewOpenTable===name;summary.onclick=e=>{e.preventDefault();interviewOpenTable=group.open?null:name;renderAnalysis();};
    summary.append(node('strong',multiSchema?name:items[0].table),node('span',left.length?left.length+' / '+items.length:'완료','interview-badge'+(left.length?'':' done')));summary.title=name;group.append(summary);
    if(group.open){
      for(const q of left){const row=node('div',undefined,'interview-item');row.append(node('p',q.question));
        const actions=node('div',undefined,'interview-actions');actions.append(action('답하기',b=>openInterview(q,b)),action('건너뛰기',b=>skipInterview(q,true,b)));row.append(actions);group.append(row);}
      for(const q of done){const row=node('div',undefined,'interview-done');const text=node('div');
        text.append(node('small',q.skipped?'건너뜀':'답변함 · 기억 승인 전','muted'),node('p',q.question));if(q.answered&&!q.skipped)text.append(node('p','답: '+q.answers[q.answers.length-1],'interview-answer'));
        row.append(text,q.skipped?action('다시 표시',b=>skipInterview(q,false,b)):action('이어가기',b=>openInterview(q,b)));group.append(row);}
    }
    interviewRoot.append(group);
  }
  if(!open.length&&!interviewShowDone)interviewRoot.append(node('p','남은 질문이 없습니다.','muted interview-empty'));
  if(finished){const toggle=node('button',interviewShowDone?'완료한 테이블 숨기기':'완료한 테이블 '+finished+'개 보기','quiet interview-more');toggle.type='button';toggle.onclick=()=>{interviewShowDone=!interviewShowDone;renderAnalysis();};interviewRoot.append(toggle);}
  const choices=$('analysis-scopes');
  if(reset){
    choices.replaceChildren();$('analysis-viewer').hidden=true;$('analysis-document-body').textContent='';$('analysis-doc-empty').hidden=false;$('schema-thread').replaceChildren();schemaThread=null;interviewOpenTable=null;interviewShowDone=false;
    for(const name of state.detail.connection.allowedSchemas){const label=node('label',undefined,'check');const box=node('input');box.type='checkbox';box.value=name;box.checked=true;label.append(box,document.createTextNode(name));choices.append(label);}
  }
  const running=analysis.job.state==='running';choices.inert=running;
  $('start-analysis').disabled=!hasScopes()||running||state.busy||state.loadingConnection||Boolean(state.noModel);
  $('cancel-analysis').hidden=!running;$('cancel-analysis').disabled=Boolean(analysis.job.cancel);
  const job=analysis.job,seconds=job.startedAt?Math.max(0,Math.round((Date.now()-Date.parse(job.startedAt))/1000)):0;
  const elapsed=seconds>=60?Math.floor(seconds/60)+'분 '+seconds%60+'초':seconds+'초';
  $('analysis-progress').textContent=running?(job.cancel?'중지하는 중…':job.phase+(job.total?' · '+job.done+' / '+job.total+' 테이블':'')+' · '+elapsed+' 경과'):
    job.state==='error'?job.error:job.state==='cancelled'?'분석을 중지했습니다. 기존 문서는 유지됩니다.':job.state==='success'?'분석 문서를 생성했습니다.':'분석할 스키마를 선택하세요.';
  $('analysis-current').textContent=running&&job.current?.length?'분석 중: '+job.current.join(', '):'';
  const bar=$('analysis-bar');bar.hidden=!running;if(job.total){bar.max=job.total;bar.value=job.done;}else bar.removeAttribute('value');
  document.querySelector('[data-tab="analysis"]').classList.toggle('running',running);
  const root=$('analysis-documents');root.replaceChildren();
  for(const scope of analysis.scopes){
    const group=node('div',undefined,'analysis-scope');
    group.append(node('strong',scope.name),node('small',formatDate(scope.at)+' · '+scope.provider+(scope.stale?' · 구조 변경됨: 재분석 필요':scope.needsQualityUpdate?' · 관계·범위·예외 보완 권장':''),scope.stale?'error':''));
    for(const file of scope.files){const button=node('button',file.title,'quiet');button.onclick=()=>openAnalysisDocument(file,button);group.append(button);}
    root.append(group);
  }
  if(!analysis.scopes.length)empty(root,'아직 분석 문서가 없습니다.');
  const runs=$('analysis-runs');runs.replaceChildren();const states={success:'완료',error:'실패',cancelled:'중단',running:'진행 중'};
  for(const run of analysis.runs||[]){const item=node('div',undefined,'analysis-run-item'+(run.state==='error'?' error':''));item.append(node('strong',formatDate(run.at)),node('small',(states[run.state]||run.state)+' · '+run.scopes.join(', ')+' · '+run.provider+(run.tables?' · '+run.tables+'개 테이블':'')));if(run.error)item.title=run.error;runs.append(item);}
  if(!(analysis.runs||[]).length)empty(runs,'아직 분석한 기록이 없습니다.');
  renderSchemaThreads();
  if(running){const cid=state.active,version=selectionVersion,epoch=analysisEpoch;analysisTimer=setTimeout(()=>pollAnalysis(cid,version,epoch),2000);}
}
// 스키마 분석 screen: schema conversations (free questions and AI interview questions) use the knowledge chat — no data
// queries without approval; confirmed knowledge comes back as DB 기억 candidates in the 정리 문서 view.
let schemaThread=null;
function openSchemaThread(requestId){schemaThread=requestId;$('schema-thread').replaceChildren(knowledgeThread(requestId));renderSchemaThreads();document.querySelector('[data-tab="analysis"]').click();$('schema-thread').scrollIntoView({block:'nearest',behavior:'smooth'});$('schema-thread').querySelector('textarea')?.focus({preventScroll:true});}
function renderSchemaThreads(){
  const root=$('schema-threads');if(!root)return;root.replaceChildren();
  const roots=(state.detail?.messages||[]).filter(m=>m.role==='assistant'&&(m.kind==='schema_chat'||m.kind==='schema_interview')).reverse();
  for(const m of roots.slice(0,30)){
    const first=(state.detail.messages.find(x=>x.role==='user'&&x.conversationId===m.conversationId)||{}).text;
    const button=node('button',undefined,'schema-thread-item'+(m.requestId===schemaThread?' active':''));button.type='button';
    button.append(node('strong',m.kind==='schema_interview'?m.text.split('\n')[0].replace('스키마 업무 확인 · ','')+' · '+(m.text.split('\n')[1]||'확인 질문'):(first||'새 스키마 대화')),node('small',formatDate(m.at)+(m.kind==='schema_interview'?' · AI 확인 질문':' · 스키마 대화')));
    button.onclick=()=>openSchemaThread(m.requestId);root.append(button);
  }
  if(!roots.length)empty(root,'아직 대화가 없습니다. 위에서 질문해 보세요.');
  if(schemaThread)paintThread(schemaThread);
}
$('schema-question-form').onsubmit=e=>{e.preventDefault();const question=$('schema-question').value.trim();if(!question||state.busy||state.loadingConnection||!state.active)return;
  return busy($('schema-question-send'),'스키마 질문을 보내는 중… 데이터는 조회하지 않습니다.',async()=>{
    const cid=state.active,result=await api(route('/schema-chat'),{question,provider:defaultProvider()});$('schema-question').value='';
    if(cid!==state.active)return;await refreshDetail();openSchemaThread(result.requestId);notice('스키마 대화를 시작했습니다. 확인한 내용은 DB 기억 후보로 제안됩니다.');
  });};
$('schema-question').onkeydown=e=>{if((e.metaKey||e.ctrlKey)&&e.key==='Enter'&&!e.isComposing){e.preventDefault();$('schema-question-form').requestSubmit();}};
function showAnalysisView(view){
  for(const b of document.querySelectorAll('[data-analysis-view]')){const on=b.dataset.analysisView===view;b.classList.toggle('active',on);b.setAttribute('aria-selected',String(on));}
  $('analysis-doc-view').hidden=view!=='doc';$('analysis-er-view').hidden=view!=='er';if(view==='er')renderAnalysisEr();
}
for(const b of document.querySelectorAll('[data-analysis-view]'))b.onclick=()=>showAnalysisView(b.dataset.analysisView);
function renderAnalysisEr(){
  const c=state.detail?.connection,schema=state.detail?.schema||{},select=$('analysis-er-scope');if(!c)return;
  const scopes=c.allowedSchemas||[];if(select.options.length!==scopes.length||[...select.options].some((o,i)=>o.value!==scopes[i])){select.replaceChildren(...scopes.map(s=>Object.assign(document.createElement('option'),{value:s,textContent:s})));}
  const model=ErDiagram.layout((schema.tables||[]).filter(t=>t.schema===select.value),{hops:1}),canvas=$('analysis-er');
  if(model.tooMany){canvas.replaceChildren(node('div','테이블이 '+model.tooMany+'개라 한 화면에 그리지 않습니다(최대 '+model.limit+'개). 탐색기에서 테이블 우클릭 → 주변 보기를 사용하세요.','empty'));return;}
  if(!model.nodes.length){canvas.replaceChildren(node('div','표시할 테이블이 없습니다. 탐색기 ↻로 구조를 수집하세요.','empty'));return;}
  const byKey=new Map((schema.tables||[]).map(t=>[t.schema+'.'+t.name,t]));
  ErDiagram.mount(canvas,model,{onOpen:k=>{const t=byKey.get(k);if(t)showTableProperties(c,t,schema);}});
}
$('analysis-er-scope').onchange=renderAnalysisEr;
$('export-schema-doc').onclick=()=>busy($('export-schema-doc'),'정리 문서를 만드는 중…',async()=>{
  const r=await api(route('/schema-document'),{}),url=URL.createObjectURL(new Blob([r.markdown],{type:'text/markdown;charset=utf-8'})),link=document.createElement('a');
  link.href=url;link.download=r.filename;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);notice('분석 문서와 승인한 DB 기억을 '+r.filename+'로 저장했습니다.');
});
async function pollAnalysis(cid,version,epoch){
  try{
    const analysis=await api('/connections/'+encodeURIComponent(cid)+'/analysis-status',{});
    if(cid!==state.active||version!==selectionVersion||epoch!==analysisEpoch)return;
    state.detail.analysis=analysis;renderAnalysis();
    if(analysis.job.state==='success'){await refreshDetail();if(cid===state.active&&version===selectionVersion)renderSchema();}
  }catch(error){if(cid===state.active&&version===selectionVersion&&epoch===analysisEpoch){$('analysis-progress').textContent='진행 상태를 확인하지 못했습니다: '+error.message;analysisTimer=setTimeout(()=>pollAnalysis(cid,version,epoch),5000);}}
}
$('review-analysis').onclick=()=>{if(state.busy||state.loadingConnection)return;if(!hasScopes()){openScopes();return;}document.querySelector('[data-tab="analysis"]').click();$('start-analysis').focus();};
$('defer-analysis').onclick=()=>busy($('defer-analysis'),'분석 안내를 나중으로 미룹니다.',async()=>{state.detail.analysis=await api(route('/analysis-defer'),{connectionRevision:state.detail.connection.revision,key:state.detail.analysis.guidance.key});renderAnalysis();notice('필요할 때 탐색기의 자동 분석에서 시작할 수 있습니다.');});
$('open-analysis').onclick=()=>{document.querySelector('[data-tab="analysis"]').click();$('start-analysis').focus();};
$('start-analysis').onclick=()=>busy($('start-analysis'),'스키마 자동 분석을 시작합니다.',async()=>{
  const scopes=Array.from($('analysis-scopes').querySelectorAll('input:checked'),x=>x.value);
  if(!scopes.length)throw new Error('분석할 스키마를 선택하세요.');
  analysisEpoch++;clearTimeout(analysisTimer);$('analysis-progress').textContent='분석 시작 중…';
  $('analysis-viewer').hidden=true;
  state.detail.analysis=await api(route('/analysis-start'),{scopes,provider:defaultProvider()});renderAnalysis();notice('분석을 시작했습니다. 진행 상태는 스키마 분석 화면에서 확인할 수 있습니다.');
});
$('cancel-analysis').onclick=()=>busy($('cancel-analysis'),'분석을 중지합니다.',async()=>{state.detail.analysis=await api(route('/analysis-cancel'),{});renderAnalysis();notice('분석을 중지합니다. 실행 중인 AI 응답도 바로 끝냅니다.');});
$('continue-result').onclick=()=>{if(!state.busy&&!state.loadingConnection&&(currentView()||validExportTab(activeResult())))conversation.follow(resultContext());};
$('conversation-form').onsubmit=event=>{event.preventDefault();submitRequest('natural',true);};
$('conversation-input').addEventListener('keydown',event=>{if(!event.isComposing&&event.keyCode!==229&&event.key==='Enter'&&(event.metaKey||event.ctrlKey)){event.preventDefault();submitRequest('natural',true);}});
$('request-form').onsubmit=event=>{event.preventDefault();submitRequest();};
$('request-input').addEventListener('keydown',event=>{const input=$('request-input'),ghost=input.dataset.ghost;if(event.defaultPrevented||event.isComposing||!ghost||input.value||!((event.key==='Tab'&&!event.shiftKey)||event.key==='ArrowRight'))return;event.preventDefault();input.value=ghost;input.setSelectionRange(ghost.length,ghost.length);input.dispatchEvent(new Event('input'));});
// Typing only invalidates an old preview; the full applyPermissions() (which repaints the result grid) is not needed.
$('notice').onclick=()=>{$('notice').hidden=true;};
// The edit hint is one line; its full text stays available on hover.
new MutationObserver(()=>{$('result-edit-hint').title=$('result-edit-hint').textContent;}).observe($('result-edit-hint'),{childList:true,characterData:true,subtree:true});
// Whole tab as one script (reads run, writes preview together); larger tabs go through the .sql file path.
function runScript(){
  if(state.busy||state.loadingConnection)return;const text=$('request-input').value;
  // Same statement boundaries as ⌘/Ctrl+Enter (`;` or a blank line), sent as one `;`-separated script.
  const sql=SqlCompletion.statementRanges(state.detail?.connection?.engine||'mariadb',text).map(r=>text.slice(r.from,r.to)).join(';\n');if(!sql){notice('실행할 내용이 없습니다.',true);return;}
  $('editor-run-info').textContent='전체 실행: '+sheets.title();
  if(sql.length<=20000)return submitRequest('sql',false,sql);
  return performRequest($('run-script'),'script-file',{input:'[편집기 탭] '+sheets.title(),sql,filename:sheets.title()+'.sql',inputType:'sql',connectionRevision:state.detail.connection.revision});
}
$('run-script').onclick=runScript;
$('request-input').addEventListener('input',()=>{sheets.changed();if(state.preview){state.preview=null;$('confirm-write').disabled=true;}$('input-choice').hidden=true;});
$('request-input').addEventListener('keydown',event=>{if(!completion.composing&&!event.isComposing&&event.keyCode!==229&&!event.defaultPrevented&&event.key==='Enter'&&(event.metaKey||event.ctrlKey)){event.preventDefault();if(event.altKey)runScript();else submitRequest();}});
// Tab inserts two spaces in the editor (completion and ghost text handle Tab first when they are open).
$('request-input').addEventListener('keydown',event=>{if(event.defaultPrevented||event.isComposing||event.key!=='Tab'||event.shiftKey||event.metaKey||event.ctrlKey||event.altKey)return;event.preventDefault();document.execCommand('insertText',false,'  ');});
$('choose-sql').onclick=()=>submitRequest('sql');$('choose-natural').onclick=()=>submitRequest('natural');
$('edit-generated').onclick=()=>loadEditor(state.generatedSql);
$('refresh-table').onclick=async()=>{const tab=activeResult();if(!tab?.table||state.busy||state.loadingConnection)return;if(!discardGridPrompt(tab))return;if(tab.connectionId!==state.active){await selectConnection(tab.connectionId);if(state.active!==tab.connectionId||state.activeResultId!==tab.id)return;}tab.connectionRevision=state.detail.connection.revision;tab.connectionName=state.detail.connection.name;tab.editStale=false;tab.grid?.discard();state.preview=null;state.previewCell=null;if(tab.response?.result?.edit)delete tab.response.result.edit;state.selectedTable=tab.table;renderSchema();await busy($('refresh-table'),'테이블의 처음 500행을 읽는 중…',async()=>{tab.status='loading';renderResultTabs();try{const response=await api(route('/browse'),{schema:tab.table.schema,table:tab.table.name});$('request-input').value=response.sql;tab.input=response.sql;displayResponse(response,tab);conversation.received(response);}catch(error){tab.status='error';tab.error=error.message;renderResultTabs();throw error;}finally{try{await refreshDetail();}catch(error){notice('히스토리를 갱신하지 못했습니다: '+error.message,true);}}});};
$('refresh-requests').onclick=()=>busy($('refresh-requests'),'히스토리를 가져오는 중…',async()=>{await refreshDetail();notice('히스토리를 갱신했습니다.');});
$('revoke-knowledge-lookup').onclick=async()=>{await revokeKnowledgeLookup();$('knowledge-lookup-setting').hidden=Boolean(!state.detail?.knowledgeLookup?.always);};
$('add-connection').onclick=$('welcome-add').onclick=()=>openConnection();
for(const button of document.querySelectorAll('[data-close]'))button.onclick=()=>{$(button.dataset.close).close();if(button.dataset.close==='preview-dialog'){state.preview=null;applyPermissions();}};
for(const button of document.querySelectorAll('[data-tab]'))button.onclick=()=>{for(const b of document.querySelectorAll('[data-tab]')){b.classList.toggle('active',b===button);if(b===button)b.setAttribute('aria-current','page');else b.removeAttribute('aria-current');}for(const panel of document.querySelectorAll('.tab-panel'))panel.hidden=panel.id!=='tab-'+button.dataset.tab;};
function updateEngineFields(){
  const f=$('connection-form'),postgres=f.elements.engine.value==='postgres';
  f.elements.database.required=postgres;
  f.elements.database.placeholder=postgres?'접속할 데이터베이스':'비워두면 기본 DB 없이 연결';
  $('database-label').textContent=postgres?'데이터베이스 (필수)':'기본 데이터베이스 (선택)';
  $('database-help').textContent=postgres?'접속할 DB를 지정하세요.':'비워 두고 저장할 수 있습니다. 저장 후 탐색기에서 조회할 DB를 선택하세요.';
}
$('connection-form').elements.engine.onchange=event=>{$('connection-form').elements.port.value=event.target.value==='postgres'?5432:3306;updateEngineFields();};
// Kubernetes mode: host/port mirror the chosen service. Context → namespace → service lists come from kubectl;
// every field also accepts typed values, since listing namespaces may be forbidden on a cluster.
const k8sChoices={contexts:[],services:[]};
function fillList(id,items){$(id).replaceChildren(...items.map(([value,label])=>{const o=document.createElement('option');o.value=value;if(label)o.label=label;return o;}));}
async function loadK8s(kind){
  const f=$('connection-form').elements,context=f.k8sContext.value.trim(),namespace=f.k8sNamespace.value.trim();
  if(kind!=='contexts'&&(!context||(kind==='services'&&!namespace)))return;
  let result={},error='';
  try{result=await api('/kubernetes',kind==='contexts'?{}:kind==='namespaces'?{context}:{context,namespace});}catch(e){error=e.message;}
  // An answer for values the user has since changed is dropped.
  if(kind!=='contexts'&&(context!==f.k8sContext.value.trim()||(kind==='services'&&namespace!==f.k8sNamespace.value.trim())))return;
  $('k8s-status').textContent=error;
  if(kind==='contexts'){k8sChoices.contexts=result.contexts||[];fillList('k8s-contexts',k8sChoices.contexts.map(c=>[c.name,c.namespace]));}
  else if(kind==='namespaces')fillList('k8s-namespaces',(result.namespaces||[]).map(n=>[n]));
  else{k8sChoices.services=result.services||[];fillList('k8s-services',k8sChoices.services.map(s=>[s.name,s.ports.join(', ')]));}
}
function updateK8sFields(){
  const form=$('connection-form'),f=form.elements,on=f.k8sEnabled.checked;
  // Kubernetes mode: the service replaces the host field, and SSH does not apply.
  form.classList.toggle('k8s-mode',on);f.host.required=!on;for(const key of ['k8sContext','k8sNamespace','k8sService'])f[key].required=on;
  $('port-label').textContent=on?'서비스 포트':'포트';$('k8s-settings').open=on;$('k8s-status').textContent='';
  if(on){f.sshEnabled.checked=false;loadK8s('contexts');loadK8s('namespaces');loadK8s('services');}
}
{
  const f=$('connection-form').elements;
  f.k8sEnabled.onchange=()=>{if(f.k8sEnabled.checked)f.host.value=f.k8sService.value.trim();updateK8sFields();};
  f.sshEnabled.onchange=()=>{if(f.sshEnabled.checked&&f.k8sEnabled.checked){f.k8sEnabled.checked=false;updateK8sFields();}};
  f.k8sContext.onchange=()=>{
    const found=k8sChoices.contexts.find(c=>c.name===f.k8sContext.value.trim());
    if(found?.namespace&&!f.k8sNamespace.value)f.k8sNamespace.value=found.namespace;
    fillList('k8s-namespaces',[]);fillList('k8s-services',[]);k8sChoices.services=[];loadK8s('namespaces');loadK8s('services');
  };
  f.k8sNamespace.onchange=()=>{fillList('k8s-services',[]);k8sChoices.services=[];loadK8s('services');};
  f.k8sService.oninput=()=>{
    if(!f.k8sEnabled.checked)return;
    f.host.value=f.k8sService.value.trim();
    const service=k8sChoices.services.find(s=>s.name===f.host.value);if(!service)return;
    const port=service.ports.find(p=>p===3306||p===5432)||service.ports[0];f.port.value=port;
    if(port===3306||port===5432){f.engine.value=port===5432?'postgres':'mariadb';updateEngineFields();}
  };
}
$('suggest-davinci').onclick=()=>{const f=$('connection-form');f.elements.sourceRoot.value=state.defaultSource||'/Users/selee/dev/davinci-ragllm-documents/src_docs';f.elements.sourcePaths.value='050_데이터 설계\n040_시스템 아키텍처/040-090_Database';};
function connectionFormValue(){
  const f=$('connection-form');
  const value=Object.fromEntries(new FormData(f));for(const k of ['savePassword','allowWrites'])value[k]=f.elements[k].checked;value.port=Number(value.port);value.sourcePaths=value.sourcePaths.split('\n').map(x=>x.trim()).filter(Boolean);value.allowedSchemas=value.allowedSchemas.split('\n').map(x=>x.trim()).filter(Boolean);value.database=value.database.trim();if(!value.allowedSchemas.length)value.allowedSchemas=value.engine==='postgres'?['public']:(value.database?[value.database]:[]);value.ssh={enabled:f.elements.sshEnabled.checked,host:value.sshHost,port:Number(value.sshPort||22),user:value.sshUser,keyFile:value.sshKeyFile};if(f.elements.k8sEnabled.checked)value.host=value.k8sService.trim();value.k8s={enabled:f.elements.k8sEnabled.checked,context:value.k8sContext.trim(),namespace:value.k8sNamespace.trim()};for(const key of ['sshEnabled','sshHost','sshPort','sshUser','sshKeyFile','k8sEnabled','k8sContext','k8sNamespace','k8sService'])delete value[key];if(!value.password)delete value.password;if(!value.id)delete value.id;return value;
}
$('connection-form').onsubmit=async event=>{
  event.preventDefault();if(state.busy)return;
  const value=connectionFormValue(),b=event.submitter;
  await busy(b,'연결을 저장하는 중…',async()=>{try{const c=await api('/connections',value);await loadState();$('connection-dialog').close();await selectConnection(c.id);notice('연결을 저장했습니다.');}catch(err){$('form-error').textContent=err.message;throw err;}});
};
$('connection-form').addEventListener('input',()=>{$('form-test-status').textContent='';});
$('connection-form').addEventListener('change',()=>{$('form-test-status').textContent='';});
$('connection-dialog').addEventListener('cancel',event=>{if(state.busy)event.preventDefault();});
$('delete-connection').onclick=()=>{const c=state.detail.connection;if(!window.confirm('“'+c.name+'” 연결과 이 연결의 개인 노트·기록 및 미저장 셀 변경을 삭제할까요? 원격 DB와 원본 문서는 유지됩니다.'))return;busy($('delete-connection'),'연결을 삭제하는 중…',async()=>{const deletedId=c.id;await api(route(),undefined,'DELETE');state.active=null;state.detail=null;memoryPanel.clear();state.preview=null;state.resultTabs=state.resultTabs.filter(t=>t.connectionId!==deletedId);if(!state.resultTabs.some(t=>t.id===state.activeResultId))state.activeResultId=null;renderResultTabs();$('connection-dialog').close();await loadState();$('workspace').hidden=true;$('table-sidebar').hidden=!state.connections.length;clearTimeout(analysisTimer);$('welcome').hidden=false;$('connection-title').textContent='데이터와 대화를 시작하세요';$('connection-meta').textContent='회사와 프로젝트별로 연결을 관리합니다.';notice('연결을 삭제했습니다.');});};
async function applyPreview(preview,cell=null,script=null,confirmName=''){
  state.preview=null;let result;
  try{result=await api(route('/confirm'),{token:preview.token,...(preview.requiresConfirmName?{confirmName}:{})});}
  catch(err){$('preview-error').textContent=err.message;const retry=$('preview-dialog').open&&/연결 이름/.test(err.message);if(retry){state.preview=preview;state.previewScript=script;}
    // A mistyped name keeps the preview and the grid draft usable; other failures invalidate the edit snapshot.
    if(cell&&!retry)invalidateGridEdits();throw err;}
  state.previewScript=null;
  if(cell?.grid)state.resultTabs.find(t=>t.id===cell.resultId)?.grid?.discard();
  if($('preview-dialog').open)$('preview-dialog').close();invalidateGridEdits();let warning=result.auditWarning||'';
  if(cell&&state.active===cell.connectionId&&state.detail.connection.revision===cell.revision){
    const tab=state.resultTabs.find(t=>t.id===cell.resultId);
    if(tab){
      try{tab.response.result=await api(route('/query'),{sql:cell.sql});tab.editStale=false;renderResultTabs();if(cell.grid&&tab.response.result.rowCount===0)warning+=' PK 또는 조건 변경으로 행이 현재 조회 범위에서 빠졌을 수 있습니다.';}
      catch(error){warning+=(warning?' ':'')+'변경은 저장됐지만 조회 결과를 갱신하지 못했습니다. 다시 조회하세요: '+error.message;}
    }
  }
  // A structure change refreshes the collected schema so the explorer and completion see it.
  if(result.ddl||result.restored){try{state.detail.schema=await api(route('/schema'),{});renderSchema();}catch(err){warning+=(warning?' ':'')+'구조 변경은 실행했지만 스키마를 다시 수집하지 못했습니다: '+err.message;}}
  try{await refreshDetail();}catch(err){warning+=(warning?' ':'')+'변경은 적용되었지만 화면 정보를 갱신하지 못했습니다: '+err.message;}
  // Reads in an applied script run afterwards so their results show the new state.
  if(script?.reads?.length){const results=[];for(const sql of script.reads){try{results.push({sql,result:await api(route('/query'),{sql})});}catch(err){warning+=(warning?' ':'')+'적용 후 조회 실패: '+err.message;}}showScriptResults({results},script.label,'적용 후 조회');}
  if(result.restored){notice('덤프를 복원했습니다.'+(warning?' · '+warning:''),Boolean(warning));return;}
  if(result.ddl){notice('구조 변경('+result.action+')을 실행했습니다.'+(warning?' · '+warning:''),Boolean(warning));return;}
  notice('변경을 적용했습니다. '+(result.statements?result.statements+'개 문장 · ':'')+'영향받은 행: '+result.affectedRows+(warning?' · '+warning:''),Boolean(warning));
}
$('confirm-write').onclick=()=>{
  if(!state.preview)return;const preview=state.preview,cell=state.previewCell,script=state.previewScript,confirmName=$('preview-confirm-name').value;
  busy($('confirm-write'),'검토한 변경을 적용하는 중…',()=>applyPreview(preview,cell,script,confirmName));
};
$('refresh-schema').onclick=()=>busy($('refresh-schema'),'실제 DB 스키마와 DDL을 수집하는 중…',async()=>{const schema=await api(route('/schema'),{});state.detail.schema=schema;renderSchema();await refreshDetail();notice('스키마를 갱신했습니다.'+ddlChangeText(schema.ddlChanges));});
function ddlChangeText(changes){if(!changes)return '';const parts=[changes.added?.length&&'추가 '+changes.added.length,changes.changed?.length&&'구조 변경 '+changes.changed.length,changes.removed?.length&&'삭제 '+changes.removed.length].filter(Boolean);return parts.length?' DDL: '+parts.join(' · ')+'개 테이블':'';}
// Read-only DDL viewer from the stored snapshot; no DB query.
async function showDdl(connectionId,table){try{const r=await api('/connections/'+encodeURIComponent(connectionId)+'/ddl',{schema:table.schema,table:table.name});$('ddl-title').textContent=table.schema+'.'+table.name;$('ddl-meta').textContent='수집 '+formatDate(r.collectedAt)+(r.changed?' · 지난 수집 이후 구조 변경':r.added?' · 새로 추가된 테이블':'');$('ddl-body').textContent=r.ddl;$('ddl-dialog').showModal();}catch(err){notice(err.message,true);}}
$('ddl-copy').onclick=async()=>{try{await navigator.clipboard.writeText($('ddl-body').textContent);notice('DDL을 복사했습니다.');}catch{const range=document.createRange();range.selectNodeContents($('ddl-body'));const sel=getSelection();sel.removeAllRanges();sel.addRange(range);notice('DDL이 선택되었습니다. ⌘ / Ctrl + C로 복사하세요.');}};
$('schema-filter').oninput=renderSchema;
$('refresh-sources').onclick=()=>busy($('refresh-sources'),'참조 문서를 읽고 변경 사항을 확인하는 중…',async()=>{state.detail.sources=await api(route('/sources'),{});renderSources();notice('참조 문서를 갱신했습니다. 개인 노트는 보존됩니다.');});
$('test-connection').onclick=()=>{
  if(state.busy||!$('connection-form').reportValidity())return;
  const value=connectionFormValue();
  busy($('test-connection'),'입력한 설정으로 DB 연결을 확인하는 중…',async()=>{
    $('form-test-status').className='';$('form-test-status').textContent='연결 확인 중…';
    try{const result=await api('/connections/test',value);$('form-test-status').textContent='연결 성공 · '+result.version+' · 설정은 저장하지 않았습니다.';notice('연결 테스트가 완료되었습니다.');}
    catch(error){$('form-test-status').className='error';$('form-test-status').textContent='연결 실패 · '+error.message;throw error;}
  });
};
$('new-note').onclick=()=>{$('note-form').reset();$('note-title').focus();};
$('note-form').onsubmit=event=>{event.preventDefault();busy(event.submitter,'개인 노트를 저장하는 중…',async()=>{const body={title:$('note-title').value,body:$('note-body').value};if($('note-id').value)body.id=$('note-id').value;const saved=await api(route('/notes'),body);await refreshDetail();renderNotes();$('note-id').value=saved.id;$('note-title').value=saved.title;$('note-body').value=saved.body;notice('개인 노트를 저장했습니다.');});};
$('refresh-history').onclick=()=>busy($('refresh-history'),'실행 기록을 가져오는 중…',async()=>{await refreshDetail();notice('실행 기록을 갱신했습니다.');});
// Knowledge-tab conversation under a memory card: answer, and approve reads the AI proposes, without leaving the tab.
const knowledgeThreads=new Map();
function knowledgeThread(requestId){
  let t=knowledgeThreads.get(requestId);
  if(!t){
    const el=node('section',undefined,'knowledge-thread'),log=node('div',undefined,'knowledge-log'),status=node('small',undefined,'knowledge-permission'),form=node('form'),input=node('textarea'),send=node('button','보내기','primary'),error=node('p',undefined,'error');
    el.setAttribute('aria-label','기억 확인 대화');log.setAttribute('role','log');log.setAttribute('aria-live','polite');input.rows=2;input.maxLength=10000;input.placeholder='답변이나 추가 정보를 입력하세요';input.setAttribute('aria-label','기억 확인 답변');send.type='submit';error.setAttribute('role','alert');
    form.append(input,send);el.append(status,log,form,error);
    t={el,log,status,input,send,error,busy:false,result:null};knowledgeThreads.set(requestId,t);
    const run=async(path,body)=>{if(t.busy||state.busy||state.loadingConnection)return;t.busy=true;t.error.textContent='';paintThread(requestId);
      const cid=state.active;try{const response=await api('/connections/'+encodeURIComponent(cid)+path,{...body,provider:defaultProvider()});t.result=response.lookupResult||null;if(cid===state.active)await refreshDetail();return response;}
      catch(err){t.error.textContent=err.message;if(cid===state.active)await refreshDetail().catch(()=>{});}finally{t.busy=false;paintThread(requestId);}};
    t.ask=()=>{const question=input.value.trim();if(!question)return;input.value='';return run('/knowledge-chat',{contextRequestId:requestId,question});};
    t.decide=(id,decision)=>run('/knowledge-lookup',{requestId:id,decision});
    form.onsubmit=e=>{e.preventDefault();t.ask();};
    input.onkeydown=e=>{if((e.metaKey||e.ctrlKey)&&e.key==='Enter'&&!e.isComposing){e.preventDefault();t.ask();}};
  }
  const focused=t.el.contains(document.activeElement)?document.activeElement:null;
  paintThread(requestId);
  if(focused)queueMicrotask(()=>focused.isConnected&&focused.focus());
  return t.el;
}
function paintThread(requestId){
  const t=knowledgeThreads.get(requestId);if(!t)return;
  const messages=state.detail?.messages||[],start=messages.findIndex(m=>m.requestId===requestId),conversationId=start<0?null:messages[start].conversationId;
  const thread=start<0?[]:messages.slice(start).filter(m=>m.conversationId===conversationId);
  const permission=state.detail?.knowledgeLookup||{};
  if(state.noModel){t.status.replaceChildren(document.createTextNode(NO_MODEL_HINT));}else t.status.replaceChildren(document.createTextNode(permission.always?'이 DB의 읽기 조회 자동 허용 중 (대화당 3회) ':permission.canAlways?'AI가 조회를 제안하면 허용 여부를 묻습니다.':'운영 DB · 조회할 때마다 확인합니다.'));
  if(permission.always){const off=node('button','허용 해제','quiet');off.type='button';off.onclick=()=>revokeKnowledgeLookup();t.status.append(off);}
  t.log.replaceChildren();
  thread.forEach((m,i)=>{
    const item=node('div',undefined,'knowledge-message '+(m.role==='user'?'from-user':'from-ai'));item.append(node('small',m.role==='user'?'나':'AI'+({codex:' · Codex CLI',claude:' · Claude Code CLI'}[m.provider]||'')),node('p',m.text,'memory-body'));
    if(m.kind==='lookup-request'){
      item.append(node('pre',m.lookupSql,'knowledge-sql'));
      if(i===thread.length-1){const choices=node('div',undefined,'memory-actions');
        for(const [label,decision] of [['이번만 허용','once'],...(m.canAlways?[['이 DB에서 항상 허용','always']]:[]),['거절','deny']]){const b=node('button',label,decision==='deny'?'quiet':'primary');b.type='button';b.disabled=t.busy;b.onclick=()=>t.decide(m.requestId,decision);choices.append(b);}
        item.append(choices);}
    }
    t.log.append(item);
  });
  if(t.result){const r=t.result,box=node('details',undefined,'knowledge-result');box.open=true;box.append(node('summary','조회 결과 · '+r.table+' · '+(r.tooMany?'10행 초과':r.rows.length+'행')));
    const table=node('table');const head=node('tr');r.columns.forEach(c=>head.append(node('th',c)));table.append(head);for(const row of r.rows){const tr=node('tr');row.forEach(v=>tr.append(node('td',v===null?'NULL':String(v))));table.append(tr);}box.append(table);t.log.append(box);}
  if(t.busy)t.log.append(node('small','AI 응답을 기다리는 중…','muted'));
  t.input.disabled=t.busy||Boolean(state.noModel);t.send.disabled=t.busy||Boolean(state.noModel);
}
async function revokeKnowledgeLookup(){try{await api(route('/knowledge-lookup-permission'),{always:false});await refreshDetail();notice('읽기 조회 자동 허용을 해제했습니다.');}catch(err){notice(err.message,true);}}
// Explorer width is stored in the app data folder: the desktop app uses a new port (origin) each launch, so localStorage would not survive.
// Editor height: drag the bar under the editor or use ↑ ↓; saved as a layout preference.
const editorHeight=(()=>{const handle=$('editor-splitter'),column=document.querySelector('.query-column'),min=96,max=()=>Math.max(min,Math.min(1200,window.innerHeight-260));
  const apply=(h,save)=>{h=Math.round(Math.max(min,Math.min(max(),h)));column.style.setProperty('--editor-height',h+'px');handle.setAttribute('aria-valuenow',String(h));$('editor-collapse').textContent=h<=min+4?'편집기 펼치기':'결과 크게';if(save)api('/preferences',{editorHeight:h}).catch(err=>notice('편집기 높이를 저장하지 못했습니다: '+err.message,true));};
  const height=()=>$('request-input').getBoundingClientRect().height;let drag=null;
  handle.onpointerdown=e=>{if(e.button!==0)return;drag={y:e.clientY,h:height()};handle.setPointerCapture(e.pointerId);e.preventDefault();};
  handle.onpointermove=e=>{if(drag)apply(drag.h+e.clientY-drag.y,false);};handle.onpointerup=e=>{if(!drag)return;apply(drag.h+e.clientY-drag.y,true);drag=null;};
  handle.onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();toggle();return;}if(!['ArrowUp','ArrowDown'].includes(e.key))return;e.preventDefault();apply(height()+(e.key==='ArrowDown'?24:-24),true);};
  // Shrink the editor to its minimum to give the results the room; the same button brings the last height back.
  let restore=null;const toggle=()=>{const h=height();if(h>min+4){restore=h;apply(min,true);}else apply(restore||Math.round(window.innerHeight*.22),true);};
  handle.ondblclick=toggle;$('editor-collapse').onclick=toggle;
  return {restore(prefs){if(prefs?.editorHeight)apply(prefs.editorHeight,false);}};})();
// 설정: theme (시스템 설정 따름 / 라이트 / 다크) is applied at once and saved in the app preferences.
$('open-settings').onclick=()=>{for(const radio of document.querySelectorAll('[name="theme"]'))radio.checked=radio.value===DbwTheme.get();
  const models=$('default-provider');models.replaceChildren(...(state.providerCatalog||[]).map(p=>{const o=node('option',p.label+(p.available?'':' · 미설치'));o.value=p.id;o.disabled=!p.available;return o;}));models.value=defaultProvider();models.disabled=Boolean(state.noModel);$('settings-version').textContent=$('app-version').textContent?'DB Workbench '+$('app-version').textContent:'';$('settings-dialog').showModal();};
$('default-provider').onchange=()=>{const value=$('default-provider').value;state.preferences={...state.preferences,defaultProvider:value};$('provider').value=value;syncProviderPickers();
  api('/preferences',{defaultProvider:value}).catch(err=>notice('기본 AI 모델 설정을 저장하지 못했습니다: '+err.message,true));};
for(const radio of document.querySelectorAll('[name="theme"]'))radio.onchange=()=>{DbwTheme.set(radio.value);api('/preferences',{theme:radio.value}).catch(err=>notice('테마 설정을 저장하지 못했습니다: '+err.message,true));};
// Right panel width: drag the bar left of the panel or use ← →; saved as a layout preference.
const sideWidth=(()=>{const handle=$('side-resize'),grid=$('query-work-grid'),panel=$('request-side-panel'),min=260,max=()=>Math.max(min,Math.min(900,Math.floor(window.innerWidth*.5)));
  const apply=(w,save)=>{w=Math.round(Math.max(min,Math.min(max(),w)));grid.style.setProperty('--side-width',w+'px');grid.classList.add('side-sized');handle.setAttribute('aria-valuenow',String(w));if(save)api('/preferences',{sidePanelWidth:w}).catch(err=>notice('오른쪽 패널 너비를 저장하지 못했습니다: '+err.message,true));};
  let drag=null;handle.onpointerdown=e=>{if(e.button!==0)return;drag={x:e.clientX,w:panel.getBoundingClientRect().width};handle.setPointerCapture(e.pointerId);e.preventDefault();};
  handle.onpointermove=e=>{if(drag)apply(drag.w-(e.clientX-drag.x),false);};handle.onpointerup=e=>{if(!drag)return;apply(drag.w-(e.clientX-drag.x),true);drag=null;};
  handle.onkeydown=e=>{if(!['ArrowLeft','ArrowRight'].includes(e.key))return;e.preventDefault();apply(panel.getBoundingClientRect().width+(e.key==='ArrowLeft'?24:-24),true);};
  return {restore(prefs){if(prefs?.sidePanelWidth)apply(prefs.sidePanelWidth,false);}};})();
const sidebarWidth=(()=>{const handle=$('sidebar-resize'),min=220,max=()=>Math.max(min,Math.min(640,Math.floor(window.innerWidth*.5)));
  const apply=(w,save)=>{w=Math.round(Math.max(min,Math.min(max(),w)));document.documentElement.style.setProperty('--sidebar-width',w+'px');handle.setAttribute('aria-valuenow',String(w));if(save)api('/preferences',{sidebarWidth:w}).catch(err=>notice('탐색기 너비를 저장하지 못했습니다: '+err.message,true));};
  let drag=null;handle.onpointerdown=e=>{if(e.button!==0)return;drag={x:e.clientX,w:handle.parentElement.getBoundingClientRect().width};handle.setPointerCapture(e.pointerId);e.preventDefault();};
  handle.onpointermove=e=>{if(drag)apply(drag.w+e.clientX-drag.x,false);};handle.onpointerup=e=>{if(!drag)return;apply(drag.w+e.clientX-drag.x,true);drag=null;};
  handle.onkeydown=e=>{if(!['ArrowLeft','ArrowRight'].includes(e.key))return;e.preventDefault();apply(handle.parentElement.getBoundingClientRect().width+(e.key==='ArrowRight'?16:-16),true);};
  return {restore(prefs){if(prefs?.sidebarWidth)apply(prefs.sidebarWidth,false);else handle.setAttribute('aria-valuenow',String(Math.round(handle.parentElement.getBoundingClientRect().width)));}};})();
// Start with no DB selected; the user picks one from the explorer or the connection dropdown.
$('rail-toggle').onclick=()=>{if(panels.side())panels.setSide(null);else conversation.show(panels.last());};
for(const name of ['conversation','history'])$('rail-'+name).onclick=()=>{if(panels.side()===name)panels.setSide(null);else conversation.show(name);};
$('explorer-collapse').onclick=()=>{panels.setExplorer(true);$('explorer-expand').focus();};
$('explorer-expand').onclick=()=>{panels.setExplorer(false);$('explorer-collapse').focus();};
document.addEventListener('keydown',e=>{if((e.metaKey||e.ctrlKey)&&!e.shiftKey&&!e.altKey&&e.key.toLowerCase()==='b'&&!document.querySelector('dialog[open]')){e.preventDefault();const collapsed=!document.querySelector('.shell').classList.contains('explorer-collapsed');panels.setExplorer(collapsed);}});
(async()=>{try{await loadState();sidebarWidth.restore(state.preferences);editorHeight.restore(state.preferences);sideWidth.restore(state.preferences);if(state.preferences?.theme)DbwTheme.set(state.preferences.theme);panels.restore(state.preferences);}catch(err){notice('앱을 불러오지 못했습니다: '+err.message,true);}finally{document.documentElement.dataset.loaded='true';}})();
