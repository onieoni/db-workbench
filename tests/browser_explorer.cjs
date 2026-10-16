// Synthetic local DB only; run with the same environment as browser_workspace.cjs.
const {chromium}=require('playwright');
const {spawn}=require('node:child_process');
const {once}=require('node:events');
const assert=require('node:assert/strict');
const path=require('node:path');
(async()=>{
 const child=spawn(process.env.DBW_TEST_PYTHON||path.resolve(__dirname,'../.venv/bin/python'),[path.join(__dirname,'workspace_fixture.py')]);
 child.stderr.on('data',b=>process.stderr.write(b));let browser;
 try{
  const [data]=await Promise.race([once(child.stdout,'data'),once(child,'exit').then(([code])=>{throw new Error('Fixture startup failed: '+code);})]);
  browser=await chromium.launch({headless:true});const page=await browser.newPage({viewport:{width:1440,height:1000}});
  const errors=[],executions=[];page.on('pageerror',e=>errors.push(e.message));page.on('request',r=>{if(/\/(browse|execute|replay)$/.test(r.url()))executions.push(r.url());});
  await page.goto('http://127.0.0.1:'+Number(String(data).trim()));await require('./browser_start.cjs')(page);
  const idle=()=>page.waitForFunction(()=>!document.querySelector('#workspace').hidden&&document.querySelector('#workspace').getAttribute('aria-busy')==='false');await idle();
  const maria=await page.inputValue('#connection-select');
  const pg=await page.locator('#connection-select option').filter({hasText:'테스트 PostgreSQL'}).getAttribute('value');
  const root=id=>page.locator('#schema > .connection-branch[data-connection="'+id+'"]');
  async function expandTables(id){
    const scope=root(id).locator('[data-scope="main"]');if(!await scope.evaluate(e=>e.open))await scope.locator(':scope > summary').click();
    const folder=scope.locator(':scope > .tables-branch');if(!await folder.evaluate(e=>e.open))await folder.locator(':scope > summary').click();
  }
  assert.equal(await page.locator('#schema > .connection-branch').count(),2);
  await expandTables(maria);await root(maria).locator('.column-toggle').first().click();
  await page.fill('#request-input','입력 중인 질문을 유지합니다');
  // Expanding another connection selects it as the query target (no query runs).
  await root(pg).locator(':scope > summary').click();await idle();
  await root(pg).locator('.table-select').first().waitFor({state:'attached'});await expandTables(pg);
  assert.equal(await page.inputValue('#connection-select'),pg);assert.equal(await root(pg).evaluate(e=>e.classList.contains('query-target')),true);
  // Folding does not switch back.
  await root(maria).locator(':scope > summary').click();assert.equal(await page.inputValue('#connection-select'),pg);await root(maria).locator(':scope > summary').click();await idle();
  assert.equal(await page.inputValue('#connection-select'),maria,'expanding again selects it');await expandTables(maria);
  // Switching the target clears the input exactly like the top dropdown; nothing is executed.
  assert.equal(await page.inputValue('#request-input'),'');assert.equal(executions.length,0);
  assert.equal(await root(maria).locator('.table-select').first().isVisible(),true);
  assert.equal(await root(pg).locator('.table-select').first().isVisible(),true);
  await page.selectOption('#connection-select',pg);await idle();
  assert.equal(await root(maria).locator('.table-select').first().isVisible(),true);
  assert.equal(await root(maria).locator('.table-columns').first().isVisible(),true);
  assert.equal(await root(pg).locator('.table-select').first().isVisible(),true);
  assert.equal(await page.locator('#schema > .connection-branch').count(),2);
  await page.fill('#schema-filter','does_not_exist');assert.equal(await page.locator('#schema > .connection-branch > summary').count(),2);
  await page.selectOption('#connection-select',maria);await idle();
  assert.equal(await page.inputValue('#schema-filter'),'does_not_exist');
  await page.fill('#schema-filter','');
  assert.equal(await root(maria).locator('.table-columns').first().isVisible(),true);
  // Inactive-table selection must stop if loading its connection fails.
  await require('./route_once.cjs')(page,'**/api/connections/'+pg,route=>route.fulfill({status:400,contentType:'application/json',body:JSON.stringify({error:'선택 실패'})}));
  await root(pg).locator('.table-select[data-table="orders"]').click();await idle();
  assert.equal(await page.inputValue('#connection-select'),maria);assert.equal(executions.length,0);
  await root(pg).locator('.table-select[data-table="orders"]').click();await idle();
  await page.waitForFunction(()=>document.querySelectorAll('#results tbody tr').length===100);
  assert.equal(await page.inputValue('#connection-select'),pg);
  assert.equal(executions.length,1);assert(executions[0].endsWith('/connections/'+pg+'/browse'));
  assert.equal(await root(maria).locator('.table-columns').first().isVisible(),true);
  // Explicitly folded connection roots stay folded across dropdown changes.
  await root(maria).locator(':scope > summary').click();
  await page.selectOption('#connection-select',maria);await idle();
  assert.equal(await root(maria).evaluate(e=>e.open),false);
  assert.equal(await root(pg).locator('.table-select').first().isVisible(),true);
  await root(maria).locator(':scope > summary').click();
  await page.screenshot({path:'/private/tmp/db-workbench-persistent-tree.png',fullPage:true});
  // Browsing a table offers its SELECT as ghost text; typing covers it, → makes it real text.
  await page.fill('#request-input','');await root(maria).locator('.table-select').first().click();await idle();
  assert.equal(await page.inputValue('#request-input'),'');const ghost=await page.locator('#request-input').getAttribute('data-ghost');assert.match(ghost,/^SELECT/);
  assert.match(await page.locator('#request-input').getAttribute('placeholder'),/Tab 또는 →/);
  await page.locator('#request-input').focus();await page.keyboard.press('ArrowRight');assert.equal(await page.inputValue('#request-input'),ghost);
  await page.fill('#request-input','');await page.keyboard.press('Tab');assert.equal(await page.inputValue('#request-input'),ghost);await page.fill('#request-input','');
  // Tree context menu: read-only DDL from the stored snapshot.
  await root(maria).locator('.table-row').first().click({button:'right'});await page.getByRole('menuitem',{name:'DDL 보기 · 복사'}).click();
  await page.locator('#ddl-dialog').waitFor();assert.match(await page.locator('#ddl-body').innerText(),/^CREATE TABLE `/);assert.match(await page.locator('#ddl-title').innerText(),/^main\./);
  await page.locator('#ddl-dialog [data-close]').click();assert.equal(await page.locator('#ddl-dialog').isVisible(),false);
  await root(maria).locator('.table-select').first().focus();await page.keyboard.press('Shift+F10');assert.equal(await page.getByRole('menuitem',{name:'DDL 보기 · 복사'}).isVisible(),true);await page.keyboard.press('Escape');
  // Name copy, SQL templates (fill only, never run) and a validated COUNT(*).
  const ordersRow=root(maria).locator('.table-row').filter({has:page.locator('.table-select[data-table="orders"]')}),menu=async item=>{await ordersRow.click({button:'right'});await page.getByRole('menuitem',{name:item,exact:true}).click();};
  await page.evaluate(()=>{window.copied=[];navigator.clipboard.writeText=async text=>window.copied.push(text);});
  await menu('이름 복사');await menu('전체 이름 복사');assert.deepEqual(await page.evaluate(()=>window.copied),['orders','`main`.`orders`']);
  let runs=0;const countRuns=r=>{if(/\/(execute|query|preview|script-preview)$/.test(new URL(r.url()).pathname))runs++;};page.on('request',countRuns);
  await menu('SELECT 문 만들기');assert.equal(await page.inputValue('#request-input'),'SELECT `id`, `customer`, `amount`\nFROM `main`.`orders`');assert.equal(await page.evaluate(()=>document.activeElement.id),'request-input');
  page.once('dialog',d=>d.dismiss());await menu('DELETE 문 만들기');assert.match(await page.inputValue('#request-input'),/^SELECT/,'declining keeps the typed input');
  page.once('dialog',d=>d.accept());await menu('UPDATE 문 만들기');assert.equal(await page.inputValue('#request-input'),'UPDATE `main`.`orders`\nSET `customer` = ?, `amount` = ?\nWHERE `id` = ?');
  assert.match(await page.locator('#notice').innerText(),/아직 실행하지 않았습니다/);assert.equal(runs,0,'templates never run');
  await menu('행 수 조회');await page.waitForFunction(()=>/main\.orders: 150행/.test(document.querySelector('#notice').textContent));assert.equal(runs,1,'row count is one validated query');
  await ordersRow.locator('.table-select').focus();await page.keyboard.press('Shift+F10');await page.keyboard.press('ArrowDown');await page.keyboard.press('End');
  assert.equal(await page.evaluate(()=>document.activeElement.textContent),'DDL 보기 · 복사');await page.keyboard.press('ArrowDown');assert.equal(await page.evaluate(()=>document.activeElement.textContent),'처음 100행 조회','arrow keys wrap');await page.keyboard.press('Escape');
  await page.fill('#request-input','');
  // Read-only table properties from the collected snapshot: tabs with counts, arrow keys, jump to DDL.
  await menu('속성 보기');await page.locator('#table-dialog').waitFor();assert.equal(await page.locator('#table-dialog-title').innerText(),'main.orders');
  assert.deepEqual(await page.locator('#table-dialog-tabs [role=tab]').allInnerTexts(),['컬럼 3','인덱스 0','FK 0','참조됨 0']);
  assert.deepEqual(await page.locator('#table-dialog-panel tbody tr').evaluateAll(r=>r.map(x=>x.children[1].textContent)),['⚿ id','customer','amount']);
  assert.equal(await page.evaluate(()=>document.activeElement.id),'table-tab-0');await page.keyboard.press('ArrowRight');
  assert.equal(await page.locator('#table-tab-1').getAttribute('aria-selected'),'true');assert.match(await page.locator('#table-dialog-panel').innerText(),/인덱스가 없습니다/);
  await page.keyboard.press('End');assert.match(await page.locator('#table-dialog-panel').innerText(),/참조하는 FK가 없습니다/);
  assert.equal(runs,1,'properties never query the DB');
  await page.click('#table-dialog-ddl');await page.locator('#ddl-dialog').waitFor();assert.equal(await page.locator('#table-dialog').isVisible(),false);await page.locator('#ddl-dialog [data-close]').click();
  // Connection order: drag and Alt+arrow both persist through the API and survive a reload; editing keeps the position.
  const order=()=>page.locator('#schema > .connection-branch').evaluateAll(b=>b.map(x=>x.dataset.connection));
  assert.deepEqual(await order(),[maria,pg]);
  await root(pg).locator(':scope > summary').dragTo(root(maria).locator(':scope > summary'),{targetPosition:{x:20,y:3}});
  await page.waitForFunction(m=>document.querySelector('#schema > .connection-branch').dataset.connection!==m,maria);assert.deepEqual(await order(),[pg,maria]);
  assert.equal(await page.locator('#connection-select optgroup option').first().getAttribute('value'),pg,'dropdown follows the explorer order');
  await root(maria).locator(':scope > summary').focus();await page.keyboard.press('Alt+ArrowUp');
  await page.waitForFunction(m=>document.querySelector('#schema > .connection-branch').dataset.connection===m,maria);assert.equal(await page.evaluate(()=>document.activeElement.closest('.connection-branch')?.dataset.connection),maria);
  await root(pg).locator(':scope > summary').focus();await page.keyboard.press('Alt+ArrowDown');await page.waitForTimeout(150);assert.deepEqual(await order(),[maria,pg],'cannot move past the end');
  // Explorer width: drag and keyboard, stored outside the browser origin.
  const handle=page.getByRole('separator',{name:'탐색기 너비 조절'}),sidebarWidth=()=>page.locator('.sidebar').evaluate(e=>Math.round(e.getBoundingClientRect().width));
  const before=await sidebarWidth(),hb=await handle.boundingBox();await page.mouse.move(hb.x+hb.width/2,hb.y+300);await page.mouse.down();await page.mouse.move(hb.x+hb.width/2+120,hb.y+300,{steps:8});await page.mouse.up();
  assert(Math.abs(await sidebarWidth()-(before+120))<=2,'sidebar follows the drag');await page.waitForResponse(r=>r.url().endsWith('/api/preferences')).catch(()=>{});
  await handle.focus();await page.keyboard.press('ArrowLeft');const saved=await sidebarWidth();await page.waitForTimeout(200);
  // Tree scroll position survives re-render now that the tree (not the whole sidebar) scrolls.
  await page.evaluate(()=>{const f=document.createElement('div');f.id='tall';f.style.height='2000px';document.querySelector('#table-sidebar').append(f);document.querySelector('#table-sidebar').scrollTop=400;renderSchema();});
  assert.equal(await page.locator('#table-sidebar').evaluate(e=>e.scrollTop),400);await page.evaluate(()=>document.querySelector('#tall').remove());
  await page.reload();await require('./browser_start.cjs')(page);assert.deepEqual(await order(),[maria,pg]);assert.equal(await sidebarWidth(),saved,'width restored after reload (new origin in the desktop app)');
  assert.deepEqual(errors,[]);
  console.log('Persistent explorer checks passed: all DB roots, expanding selects the query target (folding does not), independent expansion/columns/filter, dropdown preservation, failed switch prevents wrong-target browse, successful table click targets owner.');
 }finally{if(browser)await browser.close();child.kill();}
})().catch(e=>{console.error(e);process.exitCode=1;});
