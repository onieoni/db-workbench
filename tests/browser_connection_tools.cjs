// Connection management in the explorer: connect/disconnect, refresh, settings, duplicate; no header dropdown.
const {chromium}=require('playwright'),{spawn}=require('node:child_process'),{once}=require('node:events'),assert=require('node:assert/strict'),path=require('node:path');
const C=require('./connections.cjs');
(async()=>{const child=spawn(process.env.DBW_TEST_PYTHON||path.resolve(__dirname,'../.venv/bin/python'),[path.join(__dirname,'workspace_fixture.py')]);let browser;child.stderr.on('data',b=>process.stderr.write(b));
try{const [data]=await Promise.race([once(child.stdout,'data'),once(child,'exit').then(([code])=>{throw new Error('Fixture exited before ready: '+code);})]);browser=await chromium.launch({headless:true});const page=await browser.newPage({viewport:{width:1440,height:900}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
await page.goto('http://127.0.0.1:'+Number(String(data).trim()));await require('./browser_start.cjs')(page);
const idle=()=>page.waitForFunction(()=>document.querySelector('#workspace').getAttribute('aria-busy')==='false');await idle();
assert.equal(await page.locator('main > header select, main > header button').count(),0,'the header has no connection controls');
const maria=await C.active(page),pg=await C.idByName(page,'PostgreSQL');
const tool=async(id,cls)=>{const row=C.branch(page,id).locator(':scope > summary');await row.hover();return row.locator('.'+cls);};
// The active row offers disconnect; disconnecting closes the workspace and keeps result tabs.
await page.fill('#request-input','SELECT * FROM main.orders');await page.click('#run-request');await idle();
assert.equal(await C.branch(page,maria).locator('.connection-connect').count(),0);
await (await tool(maria,'connection-disconnect')).click();
assert.equal(await C.active(page),'');assert.equal(await page.locator('#workspace').isHidden(),true);assert.equal(await page.locator('#welcome-pick').isVisible(),true);
assert.match(await page.locator('#notice').innerText(),/연결을 해제했습니다/);
await C.pick(page,maria);assert.equal(await page.locator('#result-tabs [role="tab"]').count(),1,'result tabs survive disconnect');
// Refresh on the active connection collects its schema again.
let schemaCalls=0;page.on('request',r=>{if(new URL(r.url()).pathname.endsWith('/schema'))schemaCalls++;});
await (await tool(maria,'connection-refresh')).click();await idle();assert.equal(schemaCalls,1);
// Settings on another connection selects it and opens its dialog.
await (await tool(pg,'connection-settings')).click();await page.locator('#connection-dialog').waitFor();
assert.equal(await C.active(page),pg);assert.equal(await page.locator('#form-title').innerText(),'연결 설정');assert.match(await page.inputValue('[name="name"]'),/PostgreSQL/);
await page.locator('#connection-dialog [data-close], #connection-dialog button[value="cancel"]').first().click().catch(()=>page.keyboard.press('Escape'));
await page.keyboard.press('Escape');
// Duplicate from the row menu: same settings, new name, no id and no saved password.
await C.branch(page,maria).locator(':scope > summary').click({button:'right'});await page.getByRole('menuitem',{name:'연결 복제'}).click();
await page.locator('#connection-dialog').waitFor();assert.equal(await page.locator('#form-title').innerText(),'연결 복제');
assert.equal(await page.inputValue('[name="name"]'),'테스트 MariaDB (복사본)');assert.equal(await page.inputValue('[name="id"]'),'');
assert.equal(await page.inputValue('[name="host"]'),'localhost');assert.equal(await page.locator('[name="savePassword"]').isChecked(),false);
await page.keyboard.press('Escape');
// Right rail toggle reopens the last panel.
assert.equal(await page.locator('#request-history-panel').isVisible(),true);await page.click('#rail-toggle');assert.equal(await page.locator('#request-side-panel').isVisible(),false);
await page.click('#rail-toggle');assert.equal(await page.locator('#request-history-panel').isVisible(),true);
assert.deepEqual(errors,[]);
console.log('Connection tools browser checks passed: no header controls, disconnect keeps tabs, connect, refresh, settings selects, duplicate without id/password, rail toggle.');
}finally{if(browser)await browser.close();child.kill();}
})().catch(e=>{console.error(e);process.exitCode=1;});
