// Composer SQL format (button and shortcut, undoable, nothing runs) and .sql save; SQLite fixture.
const {chromium}=require('playwright'),{spawn}=require('node:child_process'),{once}=require('node:events'),assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs');
(async()=>{const child=spawn(process.env.DBW_TEST_PYTHON||path.resolve(__dirname,'../.venv/bin/python'),[path.join(__dirname,'workspace_fixture.py')]);let browser;child.stderr.on('data',b=>process.stderr.write(b));
try{const [data]=await Promise.race([once(child.stdout,'data'),once(child,'exit').then(([code])=>{throw new Error('Fixture exited before ready: '+code);})]);browser=await chromium.launch({headless:true});const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
await page.goto('http://127.0.0.1:'+Number(String(data).trim()));await require('./browser_start.cjs')(page);const idle=()=>page.waitForFunction(()=>document.querySelector('#workspace').getAttribute('aria-busy')==='false');await idle();
let runs=0;page.on('request',r=>{if(/\/(execute|query|preview|explain)$/.test(new URL(r.url()).pathname))runs++;});
const raw='select id, customer from main.orders where id != 3 -- 메모';
await page.fill('#request-input',raw);await page.click('#format-request');await page.waitForFunction(r=>document.querySelector('#request-input').value!==r,raw);
assert.equal(await page.inputValue('#request-input'),'SELECT\n  id,\n  customer\nFROM main.orders\nWHERE\n  id <> 3 /* 메모 */');assert.match(await page.locator('#notice').innerText(),/정렬했습니다. 실행하지 않았습니다/);
await page.locator('#request-input').focus();await page.keyboard.press('ControlOrMeta+z');assert.equal(await page.inputValue('#request-input'),raw,'one undo restores the original');
await page.keyboard.press('ControlOrMeta+Shift+F');await page.waitForFunction(r=>document.querySelector('#request-input').value!==r,raw);assert.match(await page.inputValue('#request-input'),/^SELECT\n/);
await page.click('#format-request');await page.waitForFunction(()=>/이미 정렬된/.test(document.querySelector('#notice').textContent));
await page.fill('#request-input','주문 목록 보여줘');await page.click('#format-request');await page.waitForFunction(()=>/정렬하지 않았습니다/.test(document.querySelector('#notice').textContent));
assert.equal(await page.inputValue('#request-input'),'주문 목록 보여줘');assert.equal(runs,0,'formatting never runs anything');
// Save writes exactly the tab text (with a final newline), named after the tab.
await page.fill('#request-input','SELECT 1;\nSELECT 2;');const [download]=await Promise.all([page.waitForEvent('download'),page.click('#save-sql')]);
assert.equal(download.suggestedFilename(),'SQL 1.sql');assert.equal(fs.readFileSync(await download.path(),'utf8'),'SELECT 1;\nSELECT 2;\n');
await page.fill('#request-input','');await page.click('#save-sql');assert.match(await page.locator('#notice').innerText(),/저장할 내용이 없습니다/);
assert.deepEqual(errors,[]);
console.log('Format/save browser checks passed: dialect format with comments, single undo, shortcut, already-formatted and NL refusal, no execution, .sql save.');
}finally{if(browser)await browser.close();child.kill();}
})().catch(e=>{console.error(e);process.exitCode=1;});
