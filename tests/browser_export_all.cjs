// Whole-result row count and streamed CSV/JSON download beyond the 500-row page; SQLite fixture.
const {chromium}=require('playwright'),{spawn}=require('node:child_process'),{once}=require('node:events'),assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs');
(async()=>{const child=spawn(process.env.DBW_TEST_PYTHON||path.resolve(__dirname,'../.venv/bin/python'),[path.join(__dirname,'workspace_fixture.py')]);let browser;child.stderr.on('data',b=>process.stderr.write(b));
try{const [data]=await Promise.race([once(child.stdout,'data'),once(child,'exit').then(([code])=>{throw new Error('Fixture exited before ready: '+code);})]);browser=await chromium.launch({headless:true});const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
await page.goto('http://127.0.0.1:'+Number(String(data).trim()));await require('./browser_start.cjs')(page);const idle=()=>page.waitForFunction(()=>document.querySelector('#workspace').getAttribute('aria-busy')==='false');await idle();
const submit=async text=>{await page.fill('#request-input',text);await page.click('#run-request');await idle();};
const save=async value=>{const [d]=await Promise.all([page.waitForEvent('download'),page.selectOption('#result-download',value)]);await idle();return {name:d.suggestedFilename(),text:fs.readFileSync(await d.path(),'utf8')};};
await submit('SELECT a.id AS a_id, b.id AS b_id FROM main.orders a, main.orders b ORDER BY a.id, b.id');
assert.equal(await page.locator('#count-rows').isVisible(),true,'row count is offered for a truncated result');
await page.click('#count-rows');await idle();assert.match(await page.locator('#result-meta').innerText(),/전체 22,500행/);assert.equal(await page.locator('#count-rows').isVisible(),false);
const csv=await save('all-csv');assert.match(csv.name,/^db-workbench-result-all-\d{14}\.csv$/);const lines=csv.text.trimEnd().split('\r\n');
assert.equal(lines.length,22501);assert.equal(lines[0],'﻿a_id,b_id');assert.equal(lines.at(-1),'150,150');
// Sort and filter apply to the whole export; a filter change resets the count.
await page.fill('#result-filter-input','b_id = 3');await page.press('#result-filter-input','Enter');await idle();
assert.doesNotMatch(await page.locator('#result-meta').innerText(),/전체 22,500행/);
await page.locator('thead th.grid-sortable').filter({hasText:'a_id'}).click();await page.locator('thead th.grid-sortable').filter({hasText:'a_id'}).click();await idle();
await page.waitForFunction(()=>document.querySelector('thead th.grid-sortable')?.getAttribute('aria-sort')==='descending'&&!state.busy);
const json=JSON.parse((await save('all-json')).text);assert.equal(json.length,150);assert.deepEqual(json[0],{a_id:150,b_id:3});assert.deepEqual(json.at(-1),{a_id:1,b_id:3});
// Server-side refusal before streaming shows its message and saves nothing.
await page.route('**/export-stream',route=>route.fulfill({status:400,contentType:'application/json',body:JSON.stringify({error:'테스트 거절'})}));
let downloaded=false;page.on('download',()=>{downloaded=true;});await page.selectOption('#result-download','all-csv');await idle();
assert.match(await page.locator('#notice').innerText(),/테스트 거절/);assert.equal(downloaded,false);await page.unroute('**/export-stream');
// Plan and extraction tabs only offer loaded-row downloads.
await page.fill('#request-input','SELECT * FROM main.orders');await page.click('#explain-request');await idle();
assert.equal(await page.locator('#download-all').evaluate(g=>[...g.children].every(o=>o.disabled)),true);assert.equal(await page.locator('#count-rows').isVisible(),false);
assert.deepEqual(errors,[]);
console.log('Whole-result browser checks passed: count, streamed CSV beyond 500 rows, sort/filter in JSON export, refusal without file, plan tab limits.');
}finally{if(browser)await browser.close();child.kill();}
})().catch(e=>{console.error(e);process.exitCode=1;});
