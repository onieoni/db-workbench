// Right panel: history content wraps to the panel width (no sideways scrolling); width is adjustable and saved.
const {chromium}=require('playwright'),{spawn}=require('node:child_process'),{once}=require('node:events'),assert=require('node:assert/strict'),path=require('node:path');
const C=require('./connections.cjs');
(async()=>{const child=spawn(process.env.DBW_TEST_PYTHON||path.resolve(__dirname,'../.venv/bin/python'),[path.join(__dirname,'workspace_fixture.py')]);let browser;child.stderr.on('data',b=>process.stderr.write(b));
try{const [data]=await Promise.race([once(child.stdout,'data'),once(child,'exit').then(([code])=>{throw new Error('Fixture exited before ready: '+code);})]);browser=await chromium.launch({headless:true});const page=await browser.newPage({viewport:{width:1440,height:900}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
await page.goto('http://127.0.0.1:'+Number(String(data).trim()));await require('./browser_start.cjs')(page);
const idle=()=>page.waitForFunction(()=>document.querySelector('#workspace').getAttribute('aria-busy')==='false');await idle();
const maria=await C.active(page),long='SELECT '+Array.from({length:40},(_,i)=>'`amount` AS amount_alias_number_'+i).join(', ')+' FROM main.orders';
await page.fill('#request-input',long);await page.click('#run-request');await idle();
await page.fill('#request-input','최근 주문 보여줘');await page.click('#run-request');await idle();
await page.locator('.request-entry summary',{hasText:'당시 생성된 SQL'}).first().click();
const overflow=()=>page.evaluate(()=>['request-history-panel','request-side-panel'].map(id=>{const e=document.getElementById(id);return e.scrollWidth-e.clientWidth;}));
assert.deepEqual(await overflow(),[0,0],'history and panel never scroll sideways');
// Drag the bar left of the panel: wider panel, saved across reload; keyboard steps too.
const width=()=>page.locator('#request-side-panel').evaluate(e=>Math.round(e.getBoundingClientRect().width)),before=await width(),h=await page.locator('#side-resize').boundingBox();
await page.mouse.move(h.x+4,h.y+200);await page.mouse.down();await page.mouse.move(h.x-146,h.y+200,{steps:5});await page.mouse.up();
const dragged=await width();assert(Math.abs(dragged-before-150)<=3,before+' → '+dragged);assert.deepEqual(await overflow(),[0,0]);
await page.locator('#side-resize').focus();await page.keyboard.press('ArrowRight');assert(Math.abs(await width()-(dragged-24))<=2,'→ narrows by 24px');
const saved=await width();await page.waitForTimeout(300);await page.reload();await page.waitForFunction(()=>document.documentElement.dataset.loaded==='true');await C.pick(page,maria);await idle();
assert(Math.abs(await width()-saved)<=2,'width restored after reload');
// Closed panel: no handle, results take the full width.
const rail=await page.locator('#rail-history').getAttribute('aria-pressed')==='true'?'#rail-history':'#rail-conversation';await page.click(rail);
assert.equal(await page.locator('#side-resize').isVisible(),false);
assert.deepEqual(errors,[]);
console.log('Side panel width browser checks passed: wrapped history without sideways scroll, drag and keyboard resize, saved across reload, hidden when closed.');
}finally{if(browser)await browser.close();child.kill();}
})().catch(e=>{console.error(e);process.exitCode=1;});
