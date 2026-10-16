// Layout panels: the right rail opens conversation/history (closed by default, AI questions open it), the explorer
// folds to a rail (button and ⌘/Ctrl+B), both states persist; closing gives the results the full width.
const {chromium}=require('playwright'),{spawn}=require('node:child_process'),{once}=require('node:events'),assert=require('node:assert/strict'),path=require('node:path');
const C=require('./connections.cjs');
(async()=>{const child=spawn(process.env.DBW_TEST_PYTHON||path.resolve(__dirname,'../.venv/bin/python'),[path.join(__dirname,'workspace_fixture.py')]);let browser;child.stderr.on('data',b=>process.stderr.write(b));
try{const [data]=await Promise.race([once(child.stdout,'data'),once(child,'exit').then(([code])=>{throw new Error('Fixture exited before ready: '+code);})]);browser=await chromium.launch({headless:true});const page=await browser.newPage({viewport:{width:1440,height:900}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
const url='http://127.0.0.1:'+Number(String(data).trim());await page.goto(url);
// Start without the shared helper so the user default (closed) is visible.
await page.waitForFunction(()=>document.documentElement.dataset.loaded==='true');await C.pick(page,{index:1});
const idle=()=>page.waitForFunction(()=>document.querySelector('#workspace').getAttribute('aria-busy')==='false'&&!document.querySelector('#workspace').hidden);await idle();
const width=sel=>page.locator(sel).evaluate(e=>e.getBoundingClientRect().width);
assert.equal(await page.locator('#request-side-panel').isVisible(),false,'side panel starts closed');assert.equal(await page.getAttribute('#rail-history','aria-pressed'),'false');
await page.fill('#request-input','SELECT * FROM main.orders');await page.click('#run-request');await idle();
const wide=await width('.result-card');
await page.click('#rail-history');assert.equal(await page.locator('#request-history-panel').isVisible(),true);assert.equal(await page.getAttribute('#rail-history','aria-pressed'),'true');
assert(await width('.result-card')<wide-200,'the open panel takes width from the results');
await page.click('#rail-conversation');assert.equal(await page.locator('#conversation-panel').isVisible(),true);assert.equal(await page.getAttribute('#rail-history','aria-pressed'),'false');
await page.click('#rail-conversation');assert.equal(await page.locator('#request-side-panel').isVisible(),false,'clicking the active rail item closes the panel');
assert(Math.abs(await width('.result-card')-wide)<2);
// An AI answer that needs a reply opens the conversation by itself.
await page.fill('#request-input','고객 정보는 orders에서 조회해');await page.click('#run-request');await idle();
assert.equal(await page.locator('#conversation-panel').isVisible(),true,'an answer without a result opens the conversation');
// Explorer: button and keyboard toggle, results widen, focus moves to the other toggle.
await page.click('#rail-conversation');const before=await width('.result-card');
await page.click('#explorer-collapse');assert.equal(await page.locator('#table-sidebar').isVisible(),false);assert.equal(await page.locator('#explorer-expand').isVisible(),true);
assert.equal(await page.evaluate(()=>document.activeElement.id),'explorer-expand');assert(await width('.result-card')>before+150,'collapsing the explorer widens the results');
await page.locator('#request-input').focus();await page.keyboard.press('ControlOrMeta+b');assert.equal(await page.locator('#table-sidebar').isVisible(),true);
await page.keyboard.press('ControlOrMeta+b');assert.equal(await page.locator('#table-sidebar').isVisible(),false);
// Both states survive a reload (app preferences, not browser storage).
await page.click('#rail-history');await page.reload();await page.waitForFunction(()=>document.documentElement.dataset.loaded==='true');
// With no DB selected the explorer shows even when folded (otherwise nothing could be picked); it folds again after.
assert.equal(await page.locator('#table-sidebar').isVisible(),true);await C.pick(page,{index:1});await idle();
assert.equal(await page.locator('#explorer-expand').isVisible(),true);assert.equal(await page.locator('#request-history-panel').isVisible(),true);
// Typing stays cheap with a result open: no grid repaint per keystroke; the box still grows and shrinks.
await page.fill('#request-input','SELECT * FROM main.orders');await page.click('#run-request');await idle();
await page.evaluate(()=>{const r=document.getElementById('results'),paint=r.gridUpdate;window.paints=0;r.gridUpdate=()=>{window.paints++;paint();};});
await page.fill('#request-input','');await page.locator('#request-input').focus();await page.keyboard.type('SELECT id');
assert.equal(await page.evaluate(()=>window.paints),0,'typing must not repaint the result grid');
const boxHeight=()=>page.locator('#request-input').evaluate(e=>e.getBoundingClientRect().height);const small=await boxHeight();
for(let i=0;i<5;i++){await page.keyboard.press('Shift+Enter');await page.keyboard.type('line '+i);}
const tall=await boxHeight();assert(tall>small+60,'grows with lines: '+small+' → '+tall);
await page.keyboard.press('ControlOrMeta+a');await page.keyboard.press('Backspace');assert(Math.abs(await boxHeight()-small)<2,'shrinks back when cleared');
// Narrow windows keep the old stacked layout: no rails, panel visible.
await page.setViewportSize({width:820,height:900});await page.click('#explorer-expand').catch(()=>{});
assert.equal(await page.locator('#side-rail').isVisible(),false);
assert.deepEqual(errors,[]);
console.log('Panel browser checks passed: closed by default, rail open/switch/close, AI answer opens conversation, explorer collapse by button and ⌘B, width gains, persisted across reload, narrow layout.');
}finally{if(browser)await browser.close();child.kill();}
})().catch(e=>{console.error(e);process.exitCode=1;});
