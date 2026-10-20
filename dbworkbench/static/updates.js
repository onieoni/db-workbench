/* The native host owns download, validation, replacement and restart. */
// Release notes are remote text: a small Markdown subset becomes plain data and then DOM text nodes (never HTML),
// so markup in the notes is shown, not run. Links keep their text with the address as a tooltip; the app window
// never navigates away.
function parseReleaseNotes(text){
  const blocks=[],inline=s=>{
    const out=[],re=/\*\*([^*]+)\*\*|`([^`]+)`|\[([^\]]+)\]\(([^)\s]+)\)/g;let at=0,m;
    while((m=re.exec(s))){if(m.index>at)out.push({text:s.slice(at,m.index)});out.push(m[1]!==undefined?{text:m[1],bold:true}:m[2]!==undefined?{text:m[2],code:true}:{text:m[3],href:m[4]});at=re.lastIndex;}
    if(at<s.length)out.push({text:s.slice(at)});return out;
  };
  let para=null,list=null,fence=null;
  const close=()=>{para=null;list=null;};
  for(const raw of String(text||'').replace(/\r\n?/g,'\n').split('\n')){
    const line=raw.trim();let m;
    if(fence){if(/^```/.test(line))fence=null;else fence.text+=(fence.text?'\n':'')+raw;continue;}
    if(/^```/.test(line)){close();fence={type:'pre',text:''};blocks.push(fence);continue;}
    if(!line){close();continue;}
    if((m=/^>\s?(.*)$/.exec(line))){if(!para||para.type!=='quote'){close();para={type:'quote',content:[]};blocks.push(para);}else para.content.push({text:' '});para.content.push(...inline(m[1]));continue;}
    if((m=/^(#{1,6})\s+(.*)$/.exec(line))){close();blocks.push({type:'heading',level:m[1].length,content:inline(m[2])});continue;}
    if((m=/^(?:[-*+]|(\d+)[.)])\s+(.*)$/.exec(line))){const type=m[1]?'ol':'ul';para=null;
      if(!list||list.type!==type){list={type,items:[]};blocks.push(list);}list.items.push(inline(m[2]));continue;}
    if(list&&/^\s{2,}/.test(raw)){list.items[list.items.length-1].push({text:' '},...inline(line));continue;}
    list=null;if(!para){para={type:'p',content:[]};blocks.push(para);}else para.content.push({text:' '});para.content.push(...inline(line));
  }
  return blocks;
}
function renderReleaseNotes(target,text){
  const make=(tag,cls)=>{const el=document.createElement(tag);if(cls)el.className=cls;return el;};
  const fill=(el,parts)=>{for(const part of parts){const node=part.bold?make('strong'):part.code?make('code'):part.href?make('span','note-link'):null;
    if(!node){el.append(document.createTextNode(part.text));continue;}node.textContent=part.text;if(part.href)node.title=part.href;el.append(node);}return el;};
  target.replaceChildren(...parseReleaseNotes(text).map(block=>{
    if(block.type==='heading')return fill(make(block.level<=1?'h3':'h4'),block.content);
    if(block.type==='p')return fill(make('p'),block.content);
    if(block.type==='quote')return fill(make('blockquote'),block.content);
    if(block.type==='pre'){const pre=make('pre');pre.textContent=block.text;return pre;}
    const list=make(block.type);for(const item of block.items)list.append(fill(make('li'),item));return list;
  }));
}
if(typeof module!=='undefined'&&module.exports)module.exports={parseReleaseNotes};
else (()=>{
  const $=id=>document.getElementById(id),native=()=>window.webkit?.messageHandlers?.dbWorkbenchUpdate;
  let release=null,checking=false,updating=false;
  const enabled=()=>Boolean(native()&&release?.installable&&release.status==='available');
  function controls(){
    $('download-update').disabled=updating||checking||!enabled();
    $('check-updates').disabled=$('recheck-updates').disabled=updating||checking;
  }
  function render(value){
    release=value;$('app-version').textContent=value.currentVersion?'v'+value.currentVersion:'';
    $('update-notice').hidden=value.status!=='available';
    $('update-notice').textContent='↥ 새 버전 '+(value.latestVersion||'')+' 사용 가능';
    const labels={available:'새 버전 v'+value.latestVersion+'을 사용할 수 있습니다.',current:'현재 버전은 v'+value.currentVersion+'입니다. 더 최신인 정식 배포가 없습니다.',unchecked:'업데이트를 확인해 주세요.',unavailable:value.message||'업데이트 확인에 실패했습니다. DB 작업은 계속 사용할 수 있습니다.'};
    $('update-status').textContent=labels[value.status]||labels.unavailable;
    renderReleaseNotes($('update-notes'),value.notes||'');$('update-notes').hidden=!value.notes;
    $('update-description').textContent=native()?'업데이트 파일을 검증한 뒤 앱이 종료되고 자동으로 다시 실행됩니다. 연결 설정과 개인 데이터는 유지됩니다. 메모리에만 보관한 비밀번호는 다시 입력해야 합니다.':'자동 업데이트는 설치된 macOS 앱에서 사용할 수 있습니다. 소스 실행 환경에서는 지원하지 않습니다.';
    controls();
  }
  async function check(manual=false){
    if(checking||updating)return;checking=true;controls();
    if(manual){$('update-error').textContent='';$('update-status').textContent='새 버전을 확인하는 중…';if(!$('update-dialog').open)$('update-dialog').showModal();}
    try{
      const response=await fetch('/api/updates/check',{method:'POST',headers:{'X-DB-Workbench':'1','Content-Type':'application/json'},body:JSON.stringify({force:manual})});
      if(!response.ok)throw Error();render(await response.json());
    }catch{render({currentVersion:release?.currentVersion,status:'unavailable',message:'업데이트를 확인할 수 없습니다. 잠시 후 다시 확인하세요.'});}
    finally{checking=false;controls();}
  }
  window.DBWorkbenchUpdateEvent=value=>{
    if(!value||typeof value.phase!=='string')return;
    const phases={cancelling:'업데이트 도우미를 취소하고 정리하는 중…',downloading:'새 버전을 다운로드하고 검증하는 중…',preparing:'앱 교체를 준비하는 중…',restarting:'진행 중인 요청을 마무리한 뒤 자동으로 다시 실행합니다.',cancelled:'업데이트를 취소했습니다. 기존 앱을 계속 사용할 수 있습니다.'};
    if(value.phase==='failed'||value.phase==='cancelled'){
      updating=false;window.DBWorkbenchUpdateReset?.();
      if(value.phase==='failed')$('update-error').textContent=value.message||'업데이트에 실패했습니다. 기존 앱은 유지됩니다.';
    }
    if(phases[value.phase])$('update-status').textContent=phases[value.phase];controls();
  };
  $('check-updates').onclick=$('recheck-updates').onclick=()=>check(true);
  $('update-notice').onclick=()=>{if(!$('update-dialog').open)$('update-dialog').showModal();};
  $('close-update-dialog').onclick=()=>$('update-dialog').close();
  $('download-update').onclick=()=>{
    if(updating||checking||!enabled()||!window.DBWorkbenchBeforeUpdate?.())return;
    updating=true;controls();$('update-error').textContent='';$('update-status').textContent='업데이트를 준비하는 중…';
    try{native().postMessage({action:'requestUpdate',version:release.latestVersion});}
    catch{window.DBWorkbenchUpdateEvent({phase:'failed',message:'네이티브 업데이트를 시작하지 못했습니다.'});}
  };
  check();setInterval(()=>{if(!document.hidden&&!updating)check();},4*60*60*1000);
})();
