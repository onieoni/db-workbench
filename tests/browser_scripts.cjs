// Multi-statement input and local .sql files: synthetic SQLite fixture, one preview for all writes.
const {chromium}=require('playwright'),{spawn}=require('node:child_process'),{once}=require('node:events'),assert=require('node:assert/strict'),path=require('node:path');
const C=require('./connections.cjs');
(async()=>{const child=spawn(process.env.DBW_TEST_PYTHON||path.resolve(__dirname,'../.venv/bin/python'),[path.join(__dirname,'workspace_fixture.py')]);let browser;child.stderr.on('data',b=>process.stderr.write(b));
try{const [data]=await once(child.stdout,'data');browser=await chromium.launch({headless:true});const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
await page.goto('http://127.0.0.1:'+Number(String(data).trim()));await require('./browser_start.cjs')(page);
const idle=()=>page.waitForFunction(()=>document.querySelector('#workspace').getAttribute('aria-busy')==='false');
const cid=await C.active(page);
const call=async(action,body)=>{const r=await page.request.post(new URL('/api/connections/'+cid+'/'+action,page.url()).href,{headers:{'X-DB-Workbench':'1'},data:body});assert(r.ok(),await r.text());return r.json();};
// 전체 실행 runs the whole editor tab as one script.
const submit=async text=>{await page.fill('#request-input',text);await page.click('#run-script');await idle();};
const tabTitles=()=>page.locator('#result-tabs [role="tab"]').allInnerTexts();
// Several SELECTs: one tab each.
await submit("SELECT customer FROM main.orders WHERE id=2; SELECT customer FROM main.orders WHERE id=3");
const titles=await tabTitles();assert(titles.some(t=>/SQL 1\/2/.test(t))&&titles.some(t=>/SQL 2\/2/.test(t)),titles.join('|'));
assert.match(await page.locator('#results').innerText(),/고객 3/);
// Writes + DDL + read: one preview, DDL listed as not run, read shown after apply.
await submit("INSERT INTO main.orders (id, customer, amount) VALUES (900,'스크립트 고객',1); UPDATE main.orders SET amount=5 WHERE id=3; CREATE TABLE main.x (id int); SELECT customer FROM main.orders WHERE id=900");
assert.equal(await page.locator('#preview-dialog').isVisible(),true);assert.match(await page.locator('#preview-context').innerText(),/스크립트 2문장/);assert.match(await page.locator('#preview-notice').innerText(),/DDL 1개 문장\(3번\)은 실행하지 않습니다[\s\S]*조회 1개는 적용 후 실행/);
assert.match(await page.locator('#preview-rows').innerText(),/INSERT[\s\S]*UPDATE/);assert.match(await page.locator('#notice').innerText(),/DDL 1개 문장은 실행하지 않았습니다/);
assert.equal(await page.locator('#preview-confirm-name-row').isVisible(),false,'name only for production');
assert.equal((await call('query',{sql:'SELECT COUNT(*) FROM main.orders WHERE id=900'})).rows[0][0],0,'preview does not write');
await page.click('#confirm-write');await idle();
assert.equal((await call('query',{sql:'SELECT amount FROM main.orders WHERE id=3'})).rows[0][0],5);
assert((await tabTitles()).some(t=>/적용 후 조회 1\/1/.test(t)));assert.match(await page.locator('#results').innerText(),/스크립트 고객/);
// Local .sql file: opens in a new editor tab without running; 전체 실행 then runs it.
const file="-- codes\nSELECT customer FROM main.orders WHERE id=900;\nSELECT COUNT(*) AS n FROM main.orders;";
await page.setInputFiles('#sql-file-input',{name:'codes.sql',mimeType:'application/sql',buffer:Buffer.from(file)});
await page.waitForFunction(()=>document.querySelector('.worksheet-tab.active .worksheet-label')?.textContent==='codes');
assert.equal(await page.inputValue('#request-input'),file);assert.match(await page.locator('#notice').innerText(),/아직 실행하지 않았습니다/);
await page.click('#run-script');await idle();
assert.equal((await page.locator('#result-tabs [role="tab"]').allInnerTexts()).filter(t=>/SQL [12]\/2/.test(t)).length,4);
assert.deepEqual(errors,[]);console.log('Script browser checks passed: multi-SELECT tabs, single preview for writes, DDL skipped, reads after apply, .sql file opens in a tab');
}finally{if(browser)await browser.close();child.kill();}})().catch(e=>{console.error(e);process.exitCode=1;});
