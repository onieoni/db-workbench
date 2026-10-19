const {chromium}=require('playwright'),{spawn}=require('node:child_process'),{once}=require('node:events'),assert=require('node:assert/strict'),path=require('node:path');
(async()=>{const child=spawn(process.env.DBW_TEST_PYTHON||path.resolve(__dirname,'../.venv/bin/python'),[path.join(__dirname,'workspace_fixture.py')]);let browser;
try{const [data]=await once(child.stdout,'data');browser=await chromium.launch({headless:true});const page=await browser.newPage({viewport:{width:1440,height:1000}});
await page.goto('http://127.0.0.1:'+Number(String(data).trim()));await require('./browser_start.cjs')(page);
const idle=()=>page.waitForFunction(()=>document.querySelector('#workspace').getAttribute('aria-busy')==='false');await idle();
// Editor on top, results filling the rest down to the window bottom (one-screen layout).
const pinned=async label=>{await page.waitForTimeout(100);const e=await page.locator('#composer-home').boundingBox(),r=await page.locator('.result-card').boundingBox();assert(e.y+e.height<=r.y+1,label+': editor must sit above the results');assert(Math.abs(r.y+r.height+16-page.viewportSize().height)<=4,label+': results end 16px above the window bottom, got '+(r.y+r.height));};
await pinned('before any result');
await page.fill('#request-input','SELECT * FROM main.orders WHERE id IN (1,2) ORDER BY id');await page.click('#run-request');await idle();
await pinned('short result');await page.click('[data-tab="knowledge"]');await page.click('[data-tab="query"]');await pinned('after tab switch');
const check=async()=>{const values=await page.locator('.result-grid tr').evaluateAll(rows=>rows.map(r=>r.getBoundingClientRect().height));assert(values.length>=2);assert(values.every(v=>Math.abs(v-32)<.5),values.join(','));};
await check();const cell=page.locator('td[data-row="0"][data-column="customer"]');await cell.dblclick();
const value='아주 긴 값 '.repeat(80)+'\n두 번째 줄\n세 번째 줄';await page.locator('.grid-editor').fill(value);await check();
await page.locator('.grid-editor').evaluate(el=>el.style.height='220px');await check();await page.keyboard.press('Tab');await check();assert.equal(await cell.textContent(),value);
await cell.click();const copy=await page.locator('.result-grid').evaluate(el=>{const clipboardData=new DataTransfer();el.dispatchEvent(new ClipboardEvent('copy',{bubbles:true,clipboardData}));return clipboardData.getData('application/x-dbworkbench-cells');});assert.equal(JSON.parse(copy).rows[0][0],value);
await cell.dblclick();assert.equal(await page.locator('.grid-editor').inputValue(),value);await page.keyboard.press('Escape');await check();
await page.screenshot({path:'/private/tmp/dbw-fixed-grid.png'});
const header='긴컬럼'.repeat(40);await page.fill('#request-input','SELECT customer AS "'+header+'" FROM main.orders WHERE id=1');await page.click('#run-request');await idle();await check();
await page.locator('.result-grid td').dblclick();assert.equal(await page.locator('.grid-editor').inputValue(),'고객 1');assert.equal(await page.locator('.grid-editor').getAttribute('readonly'),'');await check();await page.keyboard.press('Escape');
await page.fill('#request-input','SELECT * FROM main.orders ORDER BY id');await page.click('#run-request');await idle();
const results=page.locator('#results');await results.hover();await page.mouse.wheel(0,350);await page.waitForTimeout(250);
const layers=await results.evaluate(root=>{const head=root.querySelector('thead th:nth-child(2)'),row=root.querySelector('tbody th'),r=head.getBoundingClientRect();return {top:document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)?.closest('th')===head,rowTop:getComputedStyle(row).top,resize:getComputedStyle(root).resize};});
assert.equal(layers.top,true,'column header must cover scrolling cells');
{const box=await results.boundingBox(),bar=await page.locator('.grid-toolbar').boundingBox(),head=await page.locator('.result-grid thead th').nth(1).boundingBox();assert(await results.evaluate(e=>e.scrollTop)>0,'rows scrolled');assert(Math.abs(bar.y-box.y)<=2,'toolbar stays pinned at the top while rows scroll');assert(Math.abs(head.y-(bar.y+bar.height))<=2,'headers sit right below the toolbar');}
assert.equal(layers.rowTop,'auto','row numbers must scroll vertically');assert.equal(layers.resize,'none','one-screen layout sizes the grid itself');
await results.evaluate(el=>el.scrollTop=0);const box=await results.boundingBox(),view=page.viewportSize();
// One screen: the page never scrolls and a taller window gives the grid the extra height.
assert(await page.evaluate(()=>document.scrollingElement.scrollHeight<=innerHeight+1),'the page itself does not scroll');
await page.setViewportSize({width:view.width,height:view.height+200});assert((await results.boundingBox()).height>box.height+150,'the grid takes the extra window height');
assert(await page.evaluate(()=>document.scrollingElement.scrollHeight<=innerHeight+1));await page.setViewportSize(view);await check();
console.log('Fixed grid height passed: 32px, multiline, editing, exact copy, sticky layers and viewport resizing');
}finally{if(browser)await browser.close();child.kill();}})().catch(e=>{console.error(e);process.exitCode=1;});
