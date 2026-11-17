// Cancel a running read and show an EXPLAIN plan; SQLite fixture with vendor cancel doubles.
const {chromium}=require('playwright'),{spawn}=require('node:child_process'),{once}=require('node:events'),assert=require('node:assert/strict'),path=require('node:path');
const C=require('./connections.cjs');
(async()=>{const child=spawn(process.env.DBW_TEST_PYTHON||path.resolve(__dirname,'../.venv/bin/python'),[path.join(__dirname,'workspace_fixture.py')]);let browser;child.stderr.on('data',b=>process.stderr.write(b));
try{const [data]=await Promise.race([once(child.stdout,'data'),once(child,'exit').then(([code])=>{throw new Error('Fixture exited before ready: '+code);})]);browser=await chromium.launch({headless:true});const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
await page.goto('http://127.0.0.1:'+Number(String(data).trim()));await require('./browser_start.cjs')(page);const idle=()=>page.waitForFunction(()=>document.querySelector('#workspace').getAttribute('aria-busy')==='false');await idle();
const pg=await C.idByName(page,'PostgreSQL'),maria=await C.active(page);
assert.equal(await page.locator('#cancel-query').isVisible(),false,'cancel only appears while busy');
// Both engines: the slow cross join stops on 조회 취소 and the tab shows the cancellation.
for(const cid of [maria,pg]){
  await C.pick(page,cid);await idle();
  await page.fill('#request-input','SELECT COUNT(*) FROM main.orders a, main.orders b, main.orders c, main.orders d');await page.click('#run-request');
  await page.locator('#cancel-query').waitFor({state:'visible'});await page.waitForTimeout(300);const started=Date.now();await page.click('#cancel-query');
  await idle();assert(Date.now()-started<10000,'cancel must stop the read promptly');
  assert.match(await page.locator('#notice').innerText(),/사용자가 조회를 취소/);assert.equal(await page.locator('#cancel-query').isVisible(),false);
}
// Cancel with nothing running in the DB (e.g. while busy elsewhere) is a harmless no-op message.
const empty=await page.evaluate(async()=>{const call=(path,body)=>fetch('/api'+path,{method:'POST',headers:{'X-DB-Workbench':'1','Content-Type':'application/json'},body:JSON.stringify(body)}).then(r=>r.json());return (await call('/connections/'+encodeURIComponent(state.active)+'/cancel-query',{})).cancelled;});assert.equal(empty,0);
// EXPLAIN: a new plan tab, never sortable or pageable, from validated SQL only.
await page.fill('#request-input','SELECT * FROM main.orders WHERE id > 5 ORDER BY amount');let runs=0;page.on('request',r=>{if(/\/(execute|query)$/.test(new URL(r.url()).pathname))runs++;});
await page.click('#explain-request');await idle();
assert.match(await page.locator('#result-tabs [aria-selected="true"]').innerText(),/실행 계획/);assert.match(await page.locator('#answer-text').innerText(),/EXPLAIN · 조회는 실행하지 않음/);
assert(await page.locator('#results tbody tr').count()>0);assert.equal(await page.locator('thead th.grid-sortable').count(),0);assert.equal(await page.locator('#result-pager').isVisible(),false);
assert.equal(await page.locator('#results').evaluate(e=>e.classList.contains('explain-result')),true);assert.equal(runs,0,'EXPLAIN does not run the query');
await page.fill('#request-input','DELETE FROM main.orders WHERE id=1');await page.click('#explain-request');await idle();assert.match(await page.locator('#notice').innerText(),/실행 계획은 조회 SQL만/);
await page.fill('#request-input','');await page.click('#explain-request');assert.match(await page.locator('#notice').innerText(),/조회 SQL에 커서를 두거나 선택/);
await page.fill('#request-input','SELECT * FROM main.orders');await page.click('#run-request');await idle();assert.equal(await page.locator('#results').evaluate(e=>e.classList.contains('explain-result')),false);
assert.deepEqual(errors,[]);
console.log('Cancel/EXPLAIN browser checks passed: busy-only cancel on MariaDB and PostgreSQL doubles, no-op cancel, plan tab without execution/sort/paging, write and empty input rejected.');
}finally{if(browser)await browser.close();child.kill();}
})().catch(e=>{console.error(e);process.exitCode=1;});
