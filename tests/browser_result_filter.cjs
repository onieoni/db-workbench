// Result filter: WHERE box and right-click value filters re-run the validated SQL; SQLite fixture.
const {chromium}=require('playwright'),{spawn}=require('node:child_process'),{once}=require('node:events'),assert=require('node:assert/strict'),path=require('node:path');
(async()=>{const child=spawn(process.env.DBW_TEST_PYTHON||path.resolve(__dirname,'../.venv/bin/python'),[path.join(__dirname,'workspace_fixture.py')]);let browser;child.stderr.on('data',b=>process.stderr.write(b));
try{const [data]=await Promise.race([once(child.stdout,'data'),once(child,'exit').then(([code])=>{throw new Error('Fixture exited before ready: '+code);})]);browser=await chromium.launch({headless:true});const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
await page.goto('http://127.0.0.1:'+Number(String(data).trim()));await require('./browser_start.cjs')(page);const idle=()=>page.waitForFunction(()=>document.querySelector('#workspace').getAttribute('aria-busy')==='false');await idle();
const submit=async text=>{await page.fill('#request-input',text);await page.click('#run-request');await idle();};
const ids=()=>page.locator('#results tbody tr').evaluateAll(rows=>rows.map(r=>r.querySelector('td').textContent));
const filterWith=async text=>{await page.fill('#result-filter-input',text);await page.press('#result-filter-input','Enter');await idle();};
await submit('SELECT * FROM main.orders ORDER BY id');assert.equal(await page.locator('#result-filter').isVisible(),true);
// Toolbar: filter first, then the status, then labelled icon actions; the result tab names the result, so no visible title.
const box=sel=>page.locator(sel).boundingBox();
const toolbar=async()=>{const [filter,meta,actions]=await Promise.all(['#result-filter','#result-meta','.result-actions'].map(box));
  assert(filter.x<meta.x&&meta.x+meta.width<=actions.x+1,'filter, status, actions in order');
  assert.equal(await page.locator('.result-toolbar').evaluate(e=>e.scrollWidth<=e.clientWidth&&[...e.children].every(c=>c.getBoundingClientRect().right<=e.getBoundingClientRect().right+1)),true,'toolbar does not overflow');};
await toolbar();assert.equal(await page.locator('#result-title').evaluate(e=>e.parentElement.getBoundingClientRect().width<=1),true,'title is for screen readers only');assert.equal(await page.getByRole('heading',{name:/^SQL 조회 \d+$/}).count(),1);
for(const name of ['필터 적용','필터 지우기','이 결과로 이어서 질문'])assert.equal(await page.getByRole('button',{name,exact:true}).isVisible(),true,name);
assert.equal(await page.getByRole('combobox',{name:'결과 다운로드'}).isVisible(),true);assert.equal(await page.getByRole('group',{name:'결과 작업'}).getByRole('button').count(),1,'count and refresh hidden for a short non-table result');
await page.setViewportSize({width:900,height:1000});await toolbar();await page.setViewportSize({width:1440,height:1000});
await page.fill('#result-filter-input','amount > 147000 OR id = 2');await page.getByRole('button',{name:'필터 적용',exact:true}).click();await idle();assert.deepEqual(await ids(),['2','148','149','150']);
assert.match(await page.locator('#result-meta').innerText(),/필터 적용/);assert.equal(await page.locator('#result-filter').evaluate(e=>e.classList.contains('active')),true);
// Sort keeps the filter; editing stays available on the filtered single-table read.
// Each click re-runs the query; a click while one runs is ignored, so wait for the first sort before the second.
const sortBy=async order=>{await page.locator('thead th.grid-sortable').filter({hasText:'id'}).click();await page.waitForFunction(o=>document.querySelector('thead th.grid-sortable')?.getAttribute('aria-sort')===o&&!state.busy,order);};
await sortBy('ascending');await sortBy('descending');await idle();
await page.waitForFunction(()=>document.querySelector('thead th.grid-sortable')?.getAttribute('aria-sort')==='descending'&&!state.busy);assert.deepEqual(await ids(),['150','149','148','2']);
assert.match(await page.locator('#result-edit-hint').innerText(),/더블클릭/);
// Right-click value filter ANDs onto an OR filter with parentheses, then excludes.
await page.locator('td[data-row="0"][data-column="customer"]').click({button:'right'});await page.getByRole('menuitem',{name:/이 값으로 필터/}).click();await idle();
assert.equal(await page.inputValue('#result-filter-input'),"(amount > 147000 OR id = 2) AND `customer` = '고객 150'");assert.deepEqual(await ids(),['150']);
await page.click('#result-filter-clear');await idle();assert.equal((await ids()).length,150);assert.equal(await page.inputValue('#result-filter-input'),'');
await page.locator('td[data-row="0"][data-column="id"]').click({button:'right'});await page.getByRole('menuitem',{name:/이 값 제외/}).click();await idle();assert.equal((await ids()).length,149);
// Invalid or unsafe conditions never run and keep the last applied filter.
for(const bad of ['id = 1) UNION SELECT 1','id IN (SELECT id FROM secret.t)']){await filterWith(bad);assert.match(await page.locator('#notice').innerText(),/필터 조건|허용하지 않은/);assert.equal((await ids()).length,149);}
// Computed/aliased results are filtered by result names; read-only results still get the value menu.
await submit("SELECT id, amount / 1000 AS k, NULL AS nil FROM main.orders WHERE id < 5");
await page.locator('td[data-row="0"][data-column="nil"]').click({button:'right'});await page.getByRole('menuitem',{name:'NULL 아닌 행만 보기'}).waitFor();await page.keyboard.press('Escape');
await filterWith('k >= 3');assert.deepEqual(await ids(),['3','4']);
// Follow-up questions refer to the filtered read (the request's viewContext); the request is stopped before any AI call.
const followUp=new Promise(resolve=>require('./route_once.cjs')(page,'**/execute',route=>{resolve(route.request().postDataJSON());route.fulfill({status:400,contentType:'application/json',body:JSON.stringify({error:'테스트에서 중단'})});}));
await page.fill('#request-input','이 결과에서 k가 가장 큰 행은?');await page.click('#run-request');
assert.match((await followUp).viewContext.sql,/dbw_filtered.*k >= 3/,'follow-up questions use the filtered read');await idle();
// A fresh run starts unfiltered.
await submit('SELECT * FROM main.orders WHERE id < 3');assert.equal(await page.inputValue('#result-filter-input'),'');assert.equal(await page.locator('#result-filter').evaluate(e=>e.classList.contains('active')),false);
assert.deepEqual(errors,[]);
console.log('Result filter browser checks passed: WHERE box, sort + edit with filter, value filter/exclude/NULL menu, clear, rejected conditions, result-name filters, reset on new run.');
}finally{if(browser)await browser.close();child.kill();}
})().catch(e=>{console.error(e);process.exitCode=1;});
