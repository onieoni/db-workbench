// SQL editor: run the statement under the cursor or the selection, run the whole tab, worksheet tabs saved per
// connection, editor text kept after runs, Tab indents, and the editor height bar.
const {chromium}=require('playwright'),{spawn}=require('node:child_process'),{once}=require('node:events'),assert=require('node:assert/strict'),path=require('node:path');
const C=require('./connections.cjs');
(async()=>{const child=spawn(process.env.DBW_TEST_PYTHON||path.resolve(__dirname,'../.venv/bin/python'),[path.join(__dirname,'workspace_fixture.py')]);let browser;child.stderr.on('data',b=>process.stderr.write(b));
try{const [data]=await Promise.race([once(child.stdout,'data'),once(child,'exit').then(([code])=>{throw new Error('Fixture exited before ready: '+code);})]);browser=await chromium.launch({headless:true});const page=await browser.newPage({viewport:{width:1440,height:900}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
const url='http://127.0.0.1:'+Number(String(data).trim());await page.goto(url);await require('./browser_start.cjs')(page);
const idle=()=>page.waitForFunction(()=>document.querySelector('#workspace').getAttribute('aria-busy')==='false');await idle();
const maria=await C.active(page),pg=await C.idByName(page,'PostgreSQL'),sent=[];
page.on('request',r=>{if(new URL(r.url()).pathname.endsWith('/execute'))sent.push(JSON.parse(r.postData()).input);});
const editor=page.locator('#request-input'),caret=pos=>editor.evaluate((e,p)=>{e.focus();e.setSelectionRange(p,p);},pos);
const text='SELECT customer FROM main.orders WHERE id = 1;\nSELECT customer FROM main.orders WHERE id = 2\n\n\nSELECT customer FROM main.orders WHERE id = 3';
await editor.fill(text);
// ⌘/Ctrl+Enter runs only the statement under the cursor; the editor text stays.
await caret(text.indexOf('id = 2'));await page.keyboard.press('ControlOrMeta+Enter');await idle();
assert.equal(sent.at(-1),'SELECT customer FROM main.orders WHERE id = 2');assert.equal(await editor.inputValue(),text,'running keeps the editor text');
assert.match(await page.locator('#results').innerText(),/고객 2/);assert.match(await page.locator('#editor-run-info').innerText(),/문장 실행: 2행 · SQL 1/);
await caret(text.indexOf(';')+1);await page.click('#run-request');await idle();assert.equal(sent.at(-1),'SELECT customer FROM main.orders WHERE id = 1');
// A selection wins over the statement under the cursor.
const from=text.lastIndexOf('SELECT');await editor.evaluate((e,f)=>{e.focus();e.setSelectionRange(f,f+15);},from);
await page.keyboard.press('ControlOrMeta+Enter');await idle();assert.equal(sent.at(-1),'SELECT customer');
// Cursor in the blank lines between blocks: nothing runs.
const count=sent.length;await caret(text.indexOf('\n\n\n')+2);await page.keyboard.press('ControlOrMeta+Enter');
assert.match(await page.locator('#notice').innerText(),/실행할 문장이 없습니다/);assert.equal(sent.length,count);
// ⌥/Alt+⌘/Ctrl+Enter runs the whole tab as a script.
await page.keyboard.press('Alt+ControlOrMeta+Enter');await idle();assert.equal(sent.at(-1),'SELECT customer FROM main.orders WHERE id = 1;\nSELECT customer FROM main.orders WHERE id = 2;\nSELECT customer FROM main.orders WHERE id = 3','blank lines split statements for the script too');
assert.equal((await page.locator('#result-tabs [role="tab"]').allInnerTexts()).filter(t=>/SQL [123]\/3/.test(t)).length,3);
// Completion opens next to the cursor line, on screen, and never covers the run button.
for(const text of ['SELECT * FROM main.','SELECT 1;\n\n\n\n\n\n\n\nSELECT * FROM main.']){
  await editor.fill(text);await editor.press('ControlOrMeta+End');await page.keyboard.type('o');await page.locator('#sql-completion').waitFor();
  const p=await page.locator('#sql-completion').boundingBox(),run=await page.locator('#run-request').boundingBox();
  assert(p.y>=0&&p.y+p.height<=900,'popup on screen: '+JSON.stringify(p));
  assert(p.y+p.height<=run.y||p.y>=run.y+run.height,'popup must not cover the run button');await page.keyboard.press('Escape');
}
// With the editor shrunk to its minimum (results maximized), the full list is still entirely visible and on top.
await page.click('#editor-collapse');await editor.fill('SELECT 1;\n\n');await editor.press('ControlOrMeta+End');await page.keyboard.press('Control+Space');await page.locator('#sql-completion').waitFor();
{const r=await page.evaluate(()=>{const p=document.getElementById('sql-completion'),b=p.getBoundingClientRect(),inside=(x,y)=>p.contains(document.elementFromPoint(x,y));return {b:b.toJSON(),n:p.querySelectorAll('[role=option]').length,ok:[inside(b.left+12,b.top+4),inside(b.left+12,b.bottom-4),inside(b.right-12,b.top+b.height/2)]};});
  assert(r.n>=5,'a long list: '+r.n);assert(r.b.top>=0&&r.b.bottom<=900,'on screen: '+JSON.stringify(r.b));assert.deepEqual(r.ok,[true,true,true],'nothing clips or covers the popup');
  const run=await page.locator('#run-request').boundingBox();assert(r.b.bottom<=run.y||r.b.top>=run.y+run.height,'does not cover the run button');}
await page.keyboard.press('Escape');await page.click('#editor-collapse');
// Tab indents (no completion open).
await editor.fill('');await page.keyboard.press('Tab');assert.equal(await editor.inputValue(),'  ');
// Worksheet tabs: new tab is empty, switching keeps each tab's text, rename by double-click.
await editor.fill(text);await page.click('.worksheet-add');assert.equal(await page.locator('.worksheet-tab').count(),2);assert.equal(await editor.inputValue(),'');
await editor.fill('SELECT 2');await page.locator('.worksheet-label',{hasText:'SQL 1'}).click();assert.equal(await editor.inputValue(),text);
page.once('dialog',d=>d.accept('주문 확인'));await page.locator('.worksheet-label',{hasText:'SQL 2'}).dblclick();
assert.equal(await page.locator('.worksheet-tab.active .worksheet-label').innerText(),'주문 확인');assert.equal(await editor.inputValue(),'SELECT 2');
// Saved per connection: reload restores both tabs and the active one; another connection has its own tabs.
await page.waitForTimeout(900);await page.reload();await page.waitForFunction(()=>document.documentElement.dataset.loaded==='true');await C.pick(page,maria);await idle();
assert.deepEqual(await page.locator('.worksheet-label').allInnerTexts(),['SQL 1','주문 확인']);assert.equal(await editor.inputValue(),'SELECT 2');
await C.pick(page,pg);await idle();assert.deepEqual(await page.locator('.worksheet-label').allInnerTexts(),['SQL 1']);assert.equal(await editor.inputValue(),'');
await C.pick(page,maria);await idle();assert.equal(await editor.inputValue(),'SELECT 2');
// Closing a tab with content asks first; dismissing keeps it.
page.once('dialog',d=>d.dismiss());await page.locator('.worksheet-tab.active .worksheet-close').click();assert.equal(await page.locator('.worksheet-tab').count(),2);
page.once('dialog',d=>d.accept());await page.locator('.worksheet-tab.active .worksheet-close').click();assert.equal(await page.locator('.worksheet-tab').count(),1);assert.equal(await editor.inputValue(),text);
// Editor height: ↓ on the bar grows it, saved across reloads.
const height=()=>editor.evaluate(e=>Math.round(e.getBoundingClientRect().height));const before=await height();
await page.locator('#editor-splitter').focus();await page.keyboard.press('ArrowDown');await page.keyboard.press('ArrowDown');const after=await height();
assert(Math.abs(after-before-48)<=2,'two steps of 24px: '+before+' → '+after);
await page.waitForTimeout(300);await page.reload();await page.waitForFunction(()=>document.documentElement.dataset.loaded==='true');await C.pick(page,maria);await idle();
assert(Math.abs(await height()-after)<=2,'height restored after reload');
assert.deepEqual(errors,[]);
console.log('Editor browser checks passed: statement under cursor, selection, blank-gap refusal, whole-tab script, text kept, Tab indent, worksheet tabs/rename/close, per-connection persistence, height bar.');
}finally{if(browser)await browser.close();child.kill();}
})().catch(e=>{console.error(e);process.exitCode=1;});
