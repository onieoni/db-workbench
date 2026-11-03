// Offline SQLite fixture with real HTTP/UI; vendor locks/metadata are doubles.
const {chromium}=require('playwright');const {spawn}=require('node:child_process');const {once}=require('node:events');const assert=require('node:assert/strict');const path=require('node:path');
const C=require('./connections.cjs');
(async()=>{const child=spawn(process.env.DBW_TEST_PYTHON||path.resolve(__dirname,'../.venv/bin/python'),[path.join(__dirname,'workspace_fixture.py')]);child.stderr.on('data',b=>process.stderr.write(b));let browser;
try{const [data]=await once(child.stdout,'data');browser=await chromium.launch({headless:true});const page=await browser.newPage({viewport:{width:1440,height:1000}});const pending=new Set();page.on('request',r=>pending.add(r.url()));page.on('requestfinished',r=>pending.delete(r.url()));page.on('requestfailed',r=>pending.delete(r.url()));const errors=[];page.on('pageerror',e=>{errors.push(e.message);console.error('PAGE ERROR',e.stack);});await page.goto('http://127.0.0.1:'+Number(String(data).trim()));await require('./browser_start.cjs')(page);
const idle=async()=>{try{await page.waitForFunction(()=>!document.querySelector('#workspace').hidden&&document.querySelector('#workspace').getAttribute('aria-busy')==='false');}catch(e){console.error('IDLE DIAGNOSTIC', [...pending],await page.evaluate(()=>({busy:state.busy,loading:state.loadingConnection,notice:document.querySelector('#notice').textContent,preview:document.querySelector('#preview-dialog').open,active:state.active})));throw e;}};await idle();const cid=await C.active(page);
const call=async(action,data)=>{const r=await page.request.post(new URL('/api/connections/'+cid+'/'+action,page.url()).href,{headers:{'X-DB-Workbench':'1'},data});assert(r.ok(),await r.text());return r.json();};
const submit=async sql=>{await page.fill('#request-input',sql);await page.click('#run-request');await idle();};
const cell=(r,name)=>page.locator('#results td[data-row="'+r+'"][data-column="'+name+'"]');
const edit=async(r,name,value)=>{await cell(r,name).dblclick();await page.locator('.grid-editor:visible').fill(value);if(await page.locator('#grid-expand-dialog').isVisible())await page.locator('#grid-expand-dialog [data-apply]').click();else await page.keyboard.press('Tab');};
const paste=async text=>page.locator('#results table').evaluate((el,text)=>{const clipboardData=new DataTransfer();clipboardData.setData('text/plain',text);el.dispatchEvent(new ClipboardEvent('paste',{bubbles:true,clipboardData}));},text);
await submit('SELECT * FROM main.orders WHERE id IN (1,2) ORDER BY id');const firstTab=await page.locator('#result-tabs [aria-selected="true"]').getAttribute('id');
await cell(0,'customer').click();await page.keyboard.press('F2');assert.equal(await page.locator('.grid-editor:visible').count(),1);await page.locator('.grid-editor:visible').fill('cancel');await page.keyboard.press('Escape');assert.equal(await cell(0,'customer').innerText(),'고객 1');
await cell(0,'customer').dblclick();await page.keyboard.press('Alt+Enter');await page.keyboard.press('Tab');assert.equal(await cell(0,'customer').textContent(),'고객 1\n','editing starts with the caret at the end; Alt+Enter inserts a draft newline');await page.click('#grid-undo');
await cell(0,'customer').click();await page.keyboard.press('ArrowRight');assert.equal(await page.locator('#results td:focus').getAttribute('data-column'),'amount');await page.keyboard.press('Enter');assert.equal(await page.locator('#results td:focus').getAttribute('data-row'),'1');
await cell(0,'customer').click();await paste('first\t111\r\nsecond\t222');assert.equal(await page.locator('.grid-dirty').count(),4);
assert.equal((await call('query',{sql:'SELECT amount FROM main.orders WHERE id=1'})).rows[0][0],1000);
await page.click('#grid-undo');assert.equal(await page.locator('.grid-dirty').count(),0);await page.click('#grid-redo');assert.equal(await page.locator('.grid-dirty').count(),4);
// Atomic paste rejection: a valid first cell followed by an out-of-range column must not change anything.
await cell(0,'amount').click();await paste('bad\toutside');assert.equal(await cell(0,'amount').innerText(),'111');
// Selected range copy is TSV with exact text.
await cell(0,'customer').click();await page.keyboard.press('Shift+ArrowRight');const copied=await page.locator('#results table').evaluate(el=>{const clipboardData=new DataTransfer();el.dispatchEvent(new ClipboardEvent('copy',{bubbles:true,clipboardData}));return clipboardData.getData('text/plain');});assert.equal(copied,'first\t111');
await edit(0,'id','151');assert.equal(await page.locator('.grid-dirty').count(),5);
const pg=await C.idByName(page,'PostgreSQL');await C.pick(page,pg);await idle();await submit('SELECT * FROM main.orders WHERE id=2');await page.locator('#'+firstTab).click();await idle();assert.equal(await C.active(page),cid);assert.equal(await page.locator('.grid-dirty').count(),5);
page.once('dialog',d=>d.dismiss());await page.locator('#'+firstTab).locator('..').locator('.close-result-tab').click();assert.equal(await page.locator('#'+firstTab).count(),1);
await page.click('#grid-preview');await idle();assert.equal(await page.locator('#preview-dialog').isVisible(),true);assert.match(await page.locator('#preview-sql').innerText(),/151/);assert.equal((await call('query',{sql:'SELECT amount FROM main.orders WHERE id=1'})).rows[0][0],1000);
await page.locator('#preview-dialog [data-close]').first().click();assert.equal(await page.locator('.grid-dirty').count(),5);await page.click('#grid-preview');await idle();await page.click('#confirm-write');await idle();
assert.deepEqual((await call('query',{sql:'SELECT id,customer,amount FROM main.orders WHERE id IN (151,2) ORDER BY id'})).rows,[[2,'second',222],[151,'first',111]]);assert.equal(await page.locator('.grid-dirty').count(),0);assert.equal(await page.locator('#results tbody tr').count(),1);
await cell(0,'customer').click();await page.click('#grid-null');await page.click('#grid-preview');await idle();await page.click('#confirm-write');await idle();assert.equal((await call('query',{sql:'SELECT customer FROM main.orders WHERE id=2'})).rows[0][0],null);
await cell(0,'customer').dblclick();await page.keyboard.press('Tab');assert.equal(await page.locator('.grid-dirty').count(),0,'Untouched NULL stays NULL');
await cell(0,'customer').click();const nullClipboard=await page.locator('#results table').evaluate(el=>{const clipboardData=new DataTransfer();el.dispatchEvent(new ClipboardEvent('copy',{bubbles:true,clipboardData}));return {plain:clipboardData.getData('text/plain'),typed:clipboardData.getData('application/x-dbworkbench-cells')};});
await page.keyboard.press('Delete');assert.equal(await page.locator('.grid-dirty').count(),1);
await page.locator('#results table').evaluate((el,v)=>{const clipboardData=new DataTransfer();clipboardData.setData('text/plain',v.plain);clipboardData.setData('application/x-dbworkbench-cells',v.typed);el.dispatchEvent(new ClipboardEvent('paste',{bubbles:true,clipboardData}));},nullClipboard);assert.equal(await page.locator('.grid-dirty').count(),0,'Internal clipboard keeps NULL');
// Keyboard save approves existing cell updates without opening the preview.
await cell(0,'customer').click();await page.keyboard.press('Delete');await page.keyboard.press('Meta+s');await idle();assert.equal(await page.locator('#preview-dialog').isVisible(),false);assert.equal((await call('query',{sql:'SELECT customer FROM main.orders WHERE id=2'})).rows[0][0],'');
// ⌘Enter inside the inline editor saves immediately as well.
await cell(0,'customer').dblclick();await page.locator('.grid-editor:visible').fill('via shortcut');await page.keyboard.press('Meta+Enter');await idle();assert.equal(await page.locator('#preview-dialog').isVisible(),false);assert.equal((await call('query',{sql:'SELECT customer FROM main.orders WHERE id=2'})).rows[0][0],'via shortcut');
// Repeated shortcuts while the preview request is in flight must create only one application.
let confirmCount=0;page.on('request',r=>{if(r.url().endsWith('/confirm'))confirmCount++;});
let release;const gate=new Promise(resolve=>release=resolve);
await require('./route_once.cjs')(page,'**/grid-preview',async route=>{await gate;await route.continue();});
await cell(0,'customer').dblclick();await page.locator('.grid-editor:visible').fill('once');await page.keyboard.press('Control+s');
await page.keyboard.press('Control+Enter');release();await idle();assert.equal(confirmCount,1);
assert.equal((await call('query',{sql:'SELECT customer FROM main.orders WHERE id=2'})).rows[0][0],'once');
// Expanded editor Enter saves, too; unchanged saves do nothing.
await cell(0,'customer').dblclick();await page.keyboard.press('Control+Shift+Enter');
await page.locator('#grid-expand-dialog .grid-editor').fill('long\nvalue');await page.keyboard.press('Control+Enter');await idle();
assert.equal(await page.locator('#preview-dialog').isVisible(),false);assert.equal(await page.locator('#grid-expand-dialog').isVisible(),false);
assert.equal((await call('query',{sql:'SELECT customer FROM main.orders WHERE id=2'})).rows[0][0],'long\nvalue');assert.equal(confirmCount,2);
await cell(0,'customer').click();await page.keyboard.press('Control+s');await idle();assert.equal(confirmCount,2);
await cell(0,'customer').dblclick();await page.locator('#grid-expand-dialog .grid-editor').fill('short value');await page.keyboard.press('Meta+s');await idle();assert.equal(confirmCount,3);assert.equal(await cell(0,'customer').innerText(),'short value');
await edit(0,'id','151');await page.click('#grid-preview');await idle();assert.equal(await page.locator('#preview-dialog').isVisible(),false);assert.match(await page.locator('#notice').innerText(),/기본키/);
page.once('dialog',d=>d.accept());await page.click('#grid-discard');
await edit(0,'amount','wrong');await page.keyboard.press('Meta+s');await idle();assert.equal(await page.locator('.grid-dirty').count(),1);assert.equal(await page.locator('#preview-dialog').isVisible(),false);assert.match(await page.locator('#notice').innerText(),/정수/);
page.once('dialog',d=>d.accept());await page.click('#grid-discard');
const p=await call('preview',{sql:'UPDATE main.orders SET amount=77 WHERE id=2'});await call('confirm',{token:p.token});await edit(0,'customer','stale');await page.keyboard.press('Meta+Enter');await idle();assert.equal(await page.locator('.grid-dirty').count(),1);assert.match(await page.locator('#notice').innerText(),/조회 이후/);
await submit('SELECT customer FROM main.orders');assert.equal(await page.locator('.editable-cell').count(),0);assert.equal(await page.locator('#grid-preview').isDisabled(),true);
await submit('SELECT * FROM main.orders WHERE id=2');await edit(0,'customer','must not retry');
const beforeFailure=confirmCount;
await require('./route_once.cjs')(page,'**/confirm',route=>route.fulfill({status:400,contentType:'application/json',body:JSON.stringify({error:'커밋 결과를 확인하지 못했습니다. 자동 재실행하지 마세요.'})}));
await page.keyboard.press('Meta+s');await idle();assert.equal(confirmCount,beforeFailure+1);
assert.equal(await page.locator('.grid-dirty').count(),1);assert.equal(await page.locator('#grid-preview').isDisabled(),true);
await cell(0,'customer').click();await page.keyboard.press('Meta+s');await idle();assert.equal(confirmCount,beforeFailure+1);
await submit('SELECT * FROM main.orders WHERE id=2');await edit(0,'customer','saved despite refresh failure');
await require('./route_once.cjs')(page,'**/api/connections/'+cid+'/query',route=>route.fulfill({status:400,contentType:'application/json',body:JSON.stringify({error:'refresh failure'})}));await page.keyboard.press('Meta+s');await idle();assert.match(await page.locator('#notice').innerText(),/저장됐지만/);assert.equal(await page.locator('#grid-preview').isDisabled(),true);assert.equal((await call('query',{sql:'SELECT customer FROM main.orders WHERE id=2'})).rows[0][0],'saved despite refresh failure');
await submit('SELECT * FROM main.orders WHERE id=2');await edit(0,'customer','미저장 예시');await page.screenshot({path:'/private/tmp/dbw-grid.png',fullPage:true});
// Row delete via right-click and new row via toolbar, applied together after preview.
page.once('dialog',d=>d.accept());await page.click('#grid-discard');
await submit('SELECT * FROM main.orders WHERE id IN (2,3) ORDER BY id');
await cell(1,'customer').click({button:'right'});await page.getByRole('menuitem',{name:'행 삭제'}).click();
assert.equal(await page.locator('#results tbody tr').nth(1).getAttribute('class'),'grid-deleted');assert.match(await page.locator('#grid-change-count').innerText(),/1행 삭제/);
await cell(1,'customer').dblclick();assert.equal(await page.locator('.grid-editor:visible').count(),0,'deleted rows are not editable');
await page.getByRole('button',{name:'새 행 추가'}).click();assert.equal(await page.locator('#results tbody tr.grid-added').count(),1);assert.equal(await cell(2,'customer').innerText(),'기본값');
await edit(2,'id','300');await edit(2,'customer','새 고객');await edit(2,'amount','10');assert.match(await page.locator('#grid-change-count').innerText(),/1행 삭제 · 1행 추가/);
await page.keyboard.press('Meta+s');await idle();const previewText=await page.locator('#preview-dialog').innerText();assert.match(previewText,/삭제/);assert.match(previewText,/새 행 1/);assert.match(await page.locator('#preview-sql').innerText(),/DELETE FROM[\s\S]*INSERT INTO/);
assert.equal((await call('query',{sql:'SELECT COUNT(*) FROM main.orders WHERE id IN (3,300)'})).rows[0][0],1,'preview does not write');
await page.click('#confirm-write');await idle();
assert.deepEqual((await call('query',{sql:'SELECT id, customer FROM main.orders WHERE id IN (3,300) ORDER BY id'})).rows,[[300,'새 고객']]);
assert.deepEqual(errors,[]);console.log('Spreadsheet browser passed: keyboard, inline cancel, atomic paste, exact copy, undo/redo, drafts across DB tabs, close guard, preview cancel/apply, PK, NULL/empty, collision, type/stale checks, read-only projection, row delete/add.');
}finally{if(browser)await browser.close();child.kill();}})().catch(e=>{console.error(e);process.exitCode=1;});
