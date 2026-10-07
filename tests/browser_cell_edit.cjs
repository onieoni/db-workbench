// Synthetic SQLite fixture; vendor metadata/locks are doubles, not live DB integration.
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
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto('http://127.0.0.1:'+Number(String(data).trim()));
  const idle=()=>page.waitForFunction(()=>!document.querySelector('#workspace').hidden&&document.querySelector('#workspace').getAttribute('aria-busy')==='false');await idle();
  let cid=await page.inputValue('#connection-select');
  const call=async(action,data)=>{const r=await page.request.post(new URL('/api/connections/'+cid+'/'+action,page.url()).href,{headers:{'X-DB-Workbench':'1'},data});assert(r.ok(),await r.text());return r.json();};
  const read=async()=>{const r=await call('query',{sql:'SELECT customer, amount FROM main.orders WHERE id=1'});return r.rows[0];};
  const submit=async text=>{await page.fill('#request-input',text);await page.click('#run-request');await idle();};
  const cell=name=>page.locator('#results .editable-cell[data-column="'+name+'"]').first();
  const preview=async(name,value,isNull=false)=>{
    await cell(name).dblclick();if(isNull)await page.check('#cell-null');else{await page.uncheck('#cell-null');await page.fill('#cell-value',value);}
    await page.click('#preview-cell');await idle();
  };
  const apply=async()=>{await page.click('#confirm-write');await idle();};
  await submit('SELECT * FROM main.orders WHERE id=1');
  assert.equal(await page.locator('#results .editable-cell').count(),2);
  assert.equal(await page.locator('#results tbody td').first().getAttribute('tabindex'),null);
  assert.equal(await page.locator('#results th').first().evaluate(e=>getComputedStyle(e).borderRightWidth),'1px');
  assert.equal(await page.locator('#results tbody td').first().evaluate(e=>getComputedStyle(e).borderRightWidth),'1px');
  await preview('customer','취소할 변경');
  assert.equal(await page.locator('#cell-before').innerText(),'고객 1');
  assert.equal(await page.locator('#cell-after').innerText(),'취소할 변경');
  assert.equal((await read())[0],'고객 1');
  await page.locator('#preview-dialog [data-close]').first().click();
  assert.equal((await read())[0],'고객 1');
  await cell('customer').focus();await page.keyboard.press('Enter');
  await page.fill('#cell-value',"고객 '새 값'");await page.click('#preview-cell');await idle();
  await page.screenshot({path:'/private/tmp/db-workbench-cell-preview.png',fullPage:true});
  await apply();
  assert.equal((await read())[0],"고객 '새 값'");
  assert.equal(await cell('customer').innerText(),"고객 '새 값'");
  assert.equal(await page.locator('#result-tabs [role="tab"]').count(),1);
  assert.equal(await page.inputValue('#request-input'),'SELECT * FROM main.orders WHERE id=1');
  await preview('amount','not-a-number');
  assert.equal(await page.locator('#cell-dialog').isVisible(),true);
  assert((await page.locator('#cell-error').innerText()).length>0);
  assert.equal((await read())[1],1000);
  await page.fill('#cell-value','2048');await page.click('#preview-cell');await idle();await apply();
  assert.equal((await read())[1],2048);
  await preview('customer','',true);await apply();assert.equal((await read())[0],null);
  await cell('customer').dblclick();assert.equal(await page.locator('#cell-null').isChecked(),true);
  await page.uncheck('#cell-null');await page.fill('#cell-value','');await page.click('#preview-cell');await idle();await apply();
  assert.equal((await read())[0],'');
  // Another writer changes the displayed row before grid preview.
  const outside=await call('preview',{sql:"UPDATE main.orders SET customer='외부 변경' WHERE id=1"});await call('confirm',{token:outside.token});
  await preview('customer','덮어쓰면 안 됨');
  assert.equal(await page.locator('#preview-dialog').isVisible(),false);
  assert((await page.locator('#cell-error').innerText()).length>0);
  assert.equal((await read())[0],'외부 변경');await page.locator('#cell-dialog [data-close]').first().click();
  await submit('SELECT * FROM main.orders WHERE id=1');
  // A failed result refresh after a committed edit reports success separately.
  await preview('customer','저장 후 갱신 실패');
  await page.route('**/api/connections/'+cid+'/query',route=>route.fulfill({status:400,contentType:'application/json',body:JSON.stringify({error:'갱신 실패 테스트'})}),{times:1});
  await apply();assert.equal((await read())[0],'저장 후 갱신 실패');
  assert.match(await page.locator('#notice').innerText(),/변경은 저장됐지만/);
  assert.equal(await page.locator('#results .editable-cell').count(),0);
  for(const sql of ['SELECT customer FROM main.orders WHERE id=1','SELECT COUNT(*) FROM main.orders','SELECT a.* FROM main.orders a JOIN main.orders b ON a.id=b.id LIMIT 1']){
    await submit(sql);assert.equal(await page.locator('#results .editable-cell').count(),0);
  }
  // Table browse and PostgreSQL quoting use the same editing flow.
  const pg=await page.locator('#connection-select option').filter({hasText:'테스트 PostgreSQL'}).getAttribute('value');
  await page.selectOption('#connection-select',pg);await idle();cid=pg;
  const scope=page.locator('.connection-branch.query-target [data-scope="main"]');await scope.locator(':scope > summary').click();await scope.locator('.tables-branch > summary').click();
  await scope.locator('.table-select[data-table="orders"]').click();await idle();
  assert.equal(await page.locator('#results tbody tr').count(),100);
  await preview('customer','PG 셀 수정');assert.match(await page.locator('#preview-sql').innerText(),/"main"\."orders"/);await apply();
  assert.equal((await read())[0],'PG 셀 수정');assert.equal(await cell('customer').innerText(),'PG 셀 수정');
  await page.screenshot({path:'/private/tmp/db-workbench-editable-grid.png',fullPage:true});
  // Read-only connection configuration removes every edit affordance.
  await page.click('#edit-connection');await page.uncheck('[name="allowWrites"]');await page.fill('[name="user"]','tester');await page.locator('#connection-form [type="submit"]').click();await idle();await page.waitForFunction(()=>!document.querySelector('#connection-dialog').open);
  await submit('SELECT * FROM main.orders WHERE id=1');
  assert.equal(await page.locator('#results .editable-cell').count(),0);assert.match(await page.locator('#result-edit-hint').innerText(),/읽기 전용/);
  assert.deepEqual(errors,[]);
  console.log('Cell edit browser checks passed: single SELECT and table browse, editable non-PK cells, dividers, keyboard, cancel, explicit preview/apply, literal quotes, typed number validation, NULL vs empty, stale read rejection, same-tab refresh, refresh failure after commit, complex query/read-only exclusion, PostgreSQL quoted UPDATE.');
 }finally{if(browser)await browser.close();child.kill();}
})().catch(e=>{console.error(e);process.exitCode=1;});
