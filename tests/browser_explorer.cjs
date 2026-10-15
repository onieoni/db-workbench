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
  await root(pg).locator(':scope > summary').click();
  await root(pg).locator('.table-select').first().waitFor({state:'attached'});await expandTables(pg);
  assert.equal(await page.inputValue('#connection-select'),maria);
  assert.equal(await page.inputValue('#request-input'),'입력 중인 질문을 유지합니다');assert.equal(executions.length,0);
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
  await page.route('**/api/connections/'+pg,route=>route.fulfill({status:400,contentType:'application/json',body:JSON.stringify({error:'선택 실패'})}),{times:1});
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
  assert.deepEqual(errors,[]);
  console.log('Persistent explorer checks passed: all DB roots, independent expansion/columns/filter, no query target/editor changes on expansion, dropdown preservation, failed switch prevents wrong-target browse, successful table click targets owner.');
 }finally{if(browser)await browser.close();child.kill();}
})().catch(e=>{console.error(e);process.exitCode=1;});
