// Connection helpers for browser tests: connections are picked in the explorer tree (no header dropdown).
const branch=(page,id)=>page.locator('#schema > .connection-branch[data-connection="'+id+'"]');
// Current query target id ('' when none).
const active=page=>page.evaluate(()=>state.active||'');
// Connection id by (part of) its explorer name.
const idByName=(page,text)=>page.locator('#schema > .connection-branch').filter({has:page.locator(':scope > summary .tree-label',{hasText:text})}).first().getAttribute('data-connection');
const ids=page=>page.locator('#schema > .connection-branch').evaluateAll(b=>b.map(x=>x.dataset.connection));
// Make a connection the query target with its row's connect button. `target` is an id or {index:n} (1-based).
async function pick(page,target,{wait=true}={}){
  const id=typeof target==='string'?target:(await ids(page))[target.index-1];
  if(await active(page)===id)return id;
  const row=branch(page,id).locator(':scope > summary');await row.hover();
  await row.locator('.connection-connect').click();if(!wait)return id;
  await page.waitForFunction(id=>state.active===id&&!state.loadingConnection&&document.querySelector('#workspace').getAttribute('aria-busy')==='false',id);
  return id;
}
// Open the settings dialog of the current connection with its row's gear icon.
async function settings(page){const row=branch(page,await active(page)).locator(':scope > summary');await row.hover();await row.locator('.connection-settings').click();await page.locator('#connection-dialog').waitFor();}
module.exports={active,idByName,ids,pick,branch,settings};
