/* Version checks are independent of database activity; credentials stay in the backend. */
(()=>{
  const $=id=>document.getElementById(id);let release=null,checking=false,downloading=false;
  function render(value){
    release=value;$('app-version').textContent=value.currentVersion?'v'+value.currentVersion:'';
    $('update-notice').hidden=value.status!=='available';
    $('update-notice').textContent='↥ 새 버전 '+(value.latestVersion||'')+' 사용 가능';
    const labels={available:'새 버전 v'+value.latestVersion+'을 사용할 수 있습니다.',current:'현재 버전은 v'+value.currentVersion+'입니다. 더 최신인 정식 배포가 없습니다.',unchecked:'업데이트를 확인해 주세요.',unavailable:value.message||'업데이트 확인에 실패했습니다. DB 작업은 계속 사용할 수 있습니다.'};
    $('update-status').textContent=labels[value.status]||labels.unavailable;
    $('update-notes').textContent=value.notes||'';$('update-notes').hidden=!value.notes;
    $('download-update').disabled=downloading||checking||!value.latestVersion||!['available','current'].includes(value.status);
  }
  async function check(manual=false){
    if(checking)return;checking=true;$('check-updates').disabled=true;$('recheck-updates').disabled=true;$('download-update').disabled=true;
    if(manual){$('update-error').textContent='';$('update-status').textContent='새 버전을 확인하는 중…';if(!$('update-dialog').open)$('update-dialog').showModal();}
    try{
      const response=await fetch('/api/updates/check',{method:'POST',headers:{'X-DB-Workbench':'1','Content-Type':'application/json'},body:JSON.stringify({force:manual})});
      if(!response.ok)throw new Error('업데이트 서버에 연결하지 못했습니다.');
      render(await response.json());
    }catch(error){render({currentVersion:release?.currentVersion,status:'unavailable',message:'업데이트를 확인할 수 없습니다. 잠시 후 다시 확인하세요.'});}
    finally{checking=false;$('check-updates').disabled=false;$('recheck-updates').disabled=false;if(release)render(release);}
  }
  $('check-updates').onclick=$('recheck-updates').onclick=()=>check(true);
  $('update-notice').onclick=()=>{if(!$('update-dialog').open)$('update-dialog').showModal();};
  $('close-update-dialog').onclick=()=>$('update-dialog').close();
  $('download-update').onclick=async()=>{
    if(downloading||!release?.latestVersion)return;
    const version=release.latestVersion;downloading=true;$('download-update').disabled=true;$('update-error').textContent='';$('update-status').textContent='배포 파일을 다운로드하고 검증하는 중…';
    try{
      const response=await fetch('/api/updates/download',{method:'POST',headers:{'X-DB-Workbench':'1','Content-Type':'application/json'},body:JSON.stringify({version})});
      if(!response.ok){let message='다운로드하지 못했습니다.';try{message=(await response.json()).error||message;}catch{}throw new Error(message);}
      const url=URL.createObjectURL(await response.blob()),link=document.createElement('a');link.href=url;link.download='db-workbench-'+version+'.zip';document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),60000);
      $('update-status').textContent='다운로드가 완료됐습니다. 아래 안내에 따라 새 폴더에서 실행하세요.';
    }catch(error){$('update-error').textContent=error.message;}
    finally{downloading=false;$('download-update').disabled=checking||!release?.latestVersion;}
  };
  check();setInterval(()=>{if(!document.hidden&&!downloading)check();},4*60*60*1000);
})();
