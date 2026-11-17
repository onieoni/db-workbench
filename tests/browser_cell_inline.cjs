// Cells are edited in place (Excel-style); long/multi-line values and ⤢ / ⌘·Ctrl+Shift+Enter use the expand window.
const {chromium}=require('playwright'),{spawn}=require('node:child_process'),{once}=require('node:events'),assert=require('node:assert/strict'),path=require('node:path');
(async()=>{const child=spawn(process.env.DBW_TEST_PYTHON||path.resolve(__dirname,'../.venv/bin/python'),[path.join(__dirname,'workspace_fixture.py')]);let browser;child.stderr.on('data',b=>process.stderr.write(b));
try{const [data]=await Promise.race([once(child.stdout,'data'),once(child,'exit').then(([code])=>{throw new Error('Fixture exited before ready: '+code);})]);browser=await chromium.launch({headless:true});const page=await browser.newPage({viewport:{width:1440,height:900}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
await page.goto('http://127.0.0.1:'+Number(String(data).trim()));await require('./browser_start.cjs')(page);
const idle=()=>page.waitForFunction(()=>document.querySelector('#workspace').getAttribute('aria-busy')==='false');await idle();
await page.fill('#request-input','SELECT * FROM main.orders WHERE id IN (1,2) ORDER BY id');await page.click('#run-request');await idle();
const cell=(r,name)=>page.locator('#results td[data-row="'+r+'"][data-column="'+name+'"]'),dialog=page.locator('#grid-expand-dialog');
// Selecting cells keeps the text nodes of unchanged cells: WebKit (the macOS app) drops a double-click whose pressed
// text node was replaced between the clicks, so a double-click on the text itself would not open the editor.
await page.evaluate(()=>{window.keptText=document.querySelector('#results td[data-row="0"][data-column="customer"] .grid-cell-value').firstChild;});
await cell(0,'customer').click();await cell(1,'amount').click();await cell(0,'customer').click();
assert.equal(await page.evaluate(()=>document.querySelector('#results td[data-row="0"][data-column="customer"] .grid-cell-value').firstChild===window.keptText),true,'unchanged cell text is not rewritten on selection');
// Double-click edits inside the cell itself: the editor covers exactly that cell, caret at the end.
await cell(0,'customer').dblclick();const inline=cell(0,'customer').locator('.grid-editor-inline');assert.equal(await inline.count(),1);
const [a,b]=[await inline.boundingBox(),await cell(0,'customer').boundingBox()];assert(Math.abs(a.x-b.x)<2&&Math.abs(a.y-b.y)<2&&Math.abs(a.width-b.width)<2,'editor sits on the cell');
assert.equal(await inline.evaluate(e=>[e.selectionStart,e.value.length].join()),'4,4');assert.equal(await page.locator('.grid-editor-panel').count(),0,'no separate editor panel');
await page.keyboard.type('!');await page.keyboard.press('Enter');assert.equal(await cell(0,'customer').innerText(),'고객 1!');assert.equal(await page.locator('#results td:focus').getAttribute('data-row'),'1');
// Typing on a selected cell replaces its value in place.
await cell(1,'customer').click();await page.keyboard.type('N');assert.equal(await cell(1,'customer').locator('.grid-editor-inline').inputValue(),'N');
// ⌘/Ctrl+Shift+Enter moves the text to the expand window; Apply stages it as a draft.
await page.keyboard.press('ControlOrMeta+Shift+Enter');await dialog.waitFor();assert.equal(await cell(1,'customer').locator('.grid-editor-inline').count(),0);
assert.equal(await dialog.locator('.grid-editor').inputValue(),'N');await dialog.locator('.grid-editor').press('Alt+Enter');await page.keyboard.type('둘째 줄');
await dialog.locator('[data-apply]').click();assert.equal(await dialog.isVisible(),false);assert.equal(await cell(1,'customer').textContent(),'N\n둘째 줄');
// A multi-line (or long) value opens the expand window directly; Esc and 취소 keep the value.
await cell(1,'customer').dblclick();await dialog.waitFor();assert.equal(await dialog.locator('.grid-editor').inputValue(),'N\n둘째 줄');
await dialog.locator('.grid-editor').fill('버릴 값');await page.keyboard.press('Escape');assert.equal(await dialog.isVisible(),false);assert.equal(await cell(1,'customer').textContent(),'N\n둘째 줄');
await cell(0,'customer').dblclick();await cell(0,'customer').locator('.grid-editor-inline').click();assert.equal(await cell(0,'customer').locator('.grid-editor-inline').count(),1,'clicking inside the editor keeps editing');await cell(0,'customer').locator('.grid-expand-button').click();await dialog.waitFor();
await dialog.locator('.grid-editor').fill('x'.repeat(300));await dialog.locator('[data-apply]').click();assert.equal(await cell(0,'customer').textContent(),'x'.repeat(300));
await cell(0,'customer').dblclick();await dialog.waitFor();await dialog.locator('[data-cancel]').click();assert.equal(await dialog.isVisible(),false);
assert.equal(await page.locator('.grid-dirty').count(),2,'two edited cells stay as drafts');assert.equal(await page.locator('#results td:focus').getAttribute('data-row'),'0','focus returns to the cell');
assert.deepEqual(errors,[]);
console.log('Inline cell edit browser checks passed: in-cell editor, caret at end, type-to-replace, expand by shortcut/button/long value, apply, Esc/cancel keep value.');
}finally{if(browser)await browser.close();child.kill();}
})().catch(e=>{console.error(e);process.exitCode=1;});
